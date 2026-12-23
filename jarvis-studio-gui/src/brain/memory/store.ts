/**
 * On-device memory + conversation history.
 *
 * Port of `reference/python-backend-spec/memory_store.py`. The LOGIC ports directly;
 * only the STORAGE backend changes: the Python version writes JSON files in an
 * app-data dir, the Android version persists to the WebView's `localStorage` (the
 * phone's app-private storage — survives relaunch). If storage is unavailable
 * (blocked, or a non-DOM dev context) it transparently falls back to in-memory, so
 * the brain still runs.
 *
 * Two things live here (as in the Python brain):
 *   1. durable FACTS about the user (remember/forget),
 *   2. CONVERSATION history (recent turns, archived "Recents").
 * (Playbooks live in ./playbooks.ts — a separate small store, not part of this class.)
 *
 * Context tuning carried from project memory: store ~40 turns, keep replies clipped
 * to ~2800 chars so a long answer can't blow up the persisted history.
 */

import { coreCall } from "../core";
import type { ChatMessage, ToolResult } from "../types";
import {
  categorizeFact,
  isMemoryCategory,
  isSensitiveFact,
  type MemoryCategory,
  type MemoryScope,
} from "./categories";

export type { MemoryCategory, MemoryScope };

/** How a fact is being saved. `explicit` = the user asked to remember it (or
 *  typed it in the Memory view); sensitive facts require it. `temporary`
 *  scope is session context: never persisted, never synced to the PC. */
export interface RememberOptions {
  category?: MemoryCategory;
  scope?: MemoryScope;
  explicit?: boolean;
}

export interface ListedFact {
  text: string;
  ts?: number;
  category: MemoryCategory;
  scope: MemoryScope;
}

export interface MemorySearchHit {
  kind: "fact" | "conversation";
  /** Fact text, or the saved chat's id. */
  id: string;
  title: string;
  snippet: string;
  ts?: number;
  category?: MemoryCategory;
  scope?: MemoryScope;
}

export interface MemoryStore {
  // ── Durable facts ──
  remember(text: string, saJson?: string, options?: RememberOptions): Promise<ToolResult>;
  forget(text: string): Promise<ToolResult>;
  facts(query?: string, saJson?: string): Promise<string[]>;
  /** Every fact with when it was learned (ms; absent for facts older than the
   *  timestamps), its category and scope — for the Memory view. */
  listFacts(): Promise<ListedFact[]>;
  /** Forget exactly this fact — never a substring twin (the Memory view's Forget). */
  deleteFact(text: string): Promise<ToolResult>;
  /** Edit one fact in place (optionally recategorising it). Optional so test
   *  doubles stay small; PersistentStore implements it. */
  editFact?(
    oldText: string,
    newText: string,
    options?: { category?: MemoryCategory; saJson?: string },
  ): Promise<ToolResult>;
  /** Forget every long-term fact in one category. Returns how many went. */
  clearCategory?(category: MemoryCategory): Promise<ToolResult & { removed?: number }>;
  /** Search facts and saved/current conversation bodies. */
  searchMemory?(query: string): Promise<MemorySearchHit[]>;

  // ── Conversation history ──
  /** The recent turns to send to the model (clipped). */
  recentTurns(limit?: number, excludeUiIds?: string[]): Promise<ChatMessage[]>;
  appendTurn(message: ChatMessage): Promise<void>;
  recentChatTurns?(): Promise<ChatMessage[]>;
  readChatTurns?(): ChatMessage[];
  saveChatTurn?(message: ChatMessage): Promise<boolean>;
  beginChatTurn?(user: ChatMessage, reply: ChatMessage): Promise<boolean>;
  updateChatTurn?(message: ChatMessage): Promise<boolean>;
  /** "New chat" archives; voice "clear" destroys (mirrors S39 behaviour). FALSE when
   *  the chat couldn't be saved: it stays the active one. */
  archiveConversation(): Promise<boolean>;
  clearConversation(): Promise<ToolResult>;
  /** Saved threads for the chat Recents drawer. */
  listRecents(): Promise<ArchivedThread[]>;
  loadRecent(id: string): Promise<ChatMessage[] | null>;
  deleteRecent(id: string): Promise<void>;
  clearRecents(): Promise<void>;
  /** Make a saved thread the active conversation, saving the one it replaces. FALSE when
   *  the thread is gone or the swap couldn't be saved: both stay where they were. */
  restoreRecent(id: string): Promise<boolean>;
}

const FACTS_KEY = "jarvis.android.facts.v1";
/** fact text → when it was learned. Separate from FACTS_KEY so the fact list keeps
 *  its plain string[] shape (recall, prompts and existing installs all read it). */
const FACT_TIMES_KEY = "jarvis.android.facts.at.v1";
/** fact key → when it was forgotten (ms). Tombstones, so a fact forgotten here doesn't
 *  come back from the PC (memory/sync.ts). */
const FACT_GONE_KEY = "jarvis.android.facts.gone.v1";
/** fact text → user-chosen category override (derived otherwise, categories.ts). */
const FACT_CATS_KEY = "jarvis.android.facts.cats.v1";
// Tombstones live 90 days and a turn is clipped at 2800 chars: both limits are in
// core/src/memory/keyword.rs (GONE_KEEP_MS, CLIP_CHARS).
const TURNS_KEY = "jarvis.android.turns.v1";
const RECENTS_KEY = "jarvis.android.recents.v1";

const MAX_TURNS = 40; // store ~40 turns (project context-tuning note)
const MAX_RECENTS = 30; // cap the archived "Recents" list

/** Minimal string KV — localStorage when available, else an in-process Map. */
export interface KV {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export function makeKV(): KV {
  try {
    if (typeof localStorage !== "undefined") {
      const probe = "__jarvis_probe__";
      localStorage.setItem(probe, "1");
      localStorage.removeItem(probe);
      return {
        get: (k) => localStorage.getItem(k),
        set: (k, v) => localStorage.setItem(k, v),
        remove: (k) => localStorage.removeItem(k),
      };
    }
  } catch {
    /* storage blocked (private mode / no DOM) — fall through to memory */
  }
  const mem = new Map<string, string>();
  return {
    get: (k) => (mem.has(k) ? (mem.get(k) as string) : null),
    set: (k, v) => {
      mem.set(k, v);
    },
    remove: (k) => {
      mem.delete(k);
    },
  };
}

export function readJson<T>(kv: KV, key: string, fallback: T): T {
  try {
    const raw = kv.get(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Persist `value`. Returns FALSE when the write failed (quota exceeded, storage
 *  blocked, unserialisable value) so callers that report success to the user can
 *  tell the truth. Callers that genuinely don't care may ignore the result. */
export function writeJson(kv: KV, key: string, value: unknown): boolean {
  try {
    kv.set(key, JSON.stringify(value));
    return true;
  } catch {
    /* quota / serialization failure — the caller decides whether it matters */
    return false;
  }
}

/** Dynamically import vectorStore.ts and run `fn`, swallowing any failure. */
async function withVectorStore<T>(
  fn: (mod: typeof import("./vectorStore")) => Promise<T> | T,
  onError?: (e: unknown) => void,
): Promise<T | undefined> {
  try {
    const mod = await import("./vectorStore");
    return await fn(mod);
  } catch (e) {
    onError?.(e);
    return undefined;
  }
}

/** Clip a turn's content (CLIP_CHARS) before persisting. Logic: core/src/memory/keyword.rs. */
function clip(text: string): string {
  return coreCall("memory.clip", text);
}

/**
 * Embeddings-free fact ranker for tiers without Vertex (no semantic search
 * available): the top `k` facts by shared keywords, or all of them when nothing
 * overlaps. One call over every fact. Logic: core/src/memory/keyword.rs.
 */
export function keywordRank(query: string, facts: string[], k = 3): string[] {
  return coreCall("memory.keyword_rank", query, facts, k);
}

/** `factKey` over many texts in one call. */
function factKeys(texts: string[]): string[] {
  return coreCall("memory.fact_keys", texts);
}

export interface ArchivedThread {
  id: string;
  title: string;
  savedAt: number;
  turns: ChatMessage[];
}

/** A fact's identity across devices: its text, lower-cased, spacing collapsed, no
 *  trailing full stop. Mirrors the desktop's memory_sync.fact_key. */
export function factKey(text: string): string {
  return coreCall("memory.fact_key", text);
}

const goneKv = makeKV();

/** Forgotten facts (key → ms), for memory/sync.ts. */
export function factTombstones(): Record<string, number> {
  return readJson<Record<string, number>>(goneKv, FACT_GONE_KEY, {});
}

/** Record (or with `at` 0, clear) a forgotten fact. Old tombstones age out
 *  (GONE_KEEP_MS) and only the newest 2000 are kept — the merge is in
 *  core/src/memory/keyword.rs, which takes and returns `[key, ms]` pairs so the
 *  stored order survives. */
export function markFactGone(keys: string[], at: number = Date.now()): void {
  const stored = Object.entries(factTombstones()).filter((entry): entry is [string, number] =>
    Number.isFinite(entry[1]),
  );
  const merged = coreCall<Array<[string, number]>>(
    "memory.merge_tombstones",
    stored,
    keys,
    at,
    Date.now(),
  );
  writeJson(goneKv, FACT_GONE_KEY, Object.fromEntries(merged));
}

/** Persistent store backed by localStorage (with an in-memory fallback). */
export class PersistentStore implements MemoryStore {
  private kv: KV;
  /** Temporary (session) facts: in memory only, cleared with the conversation. */
  private temporary: Array<{ text: string; ts: number; category: MemoryCategory }> = [];

  constructor(kv?: KV) {
    this.kv = kv ?? makeKV();
  }

  // ── Durable facts ──
  async remember(
    text: string,
    saJson?: string,
    options: RememberOptions = {},
  ): Promise<ToolResult> {
    const t = text.trim();
    if (!t) return { ok: false, summary: "Nothing to remember." };
    // Sensitive facts are never auto-promoted from conversation context
    // (the nightly digest): only an explicit "remember…" may store one.
    if (isSensitiveFact(t) && !options.explicit) {
      return {
        ok: false,
        summary: "That looks sensitive, so I won't save it unless you ask me to remember it.",
        error: "sensitive_needs_explicit",
      };
    }
    if (options.scope === "temporary") {
      if (!this.temporary.some((f) => f.text === t)) {
        this.temporary.push({
          text: t,
          ts: Date.now(),
          category: options.category ?? categorizeFact(t),
        });
      }
      return { ok: true, summary: "Noted for this conversation." };
    }
    const facts = readJson<string[]>(this.kv, FACTS_KEY, []);
    if (!facts.includes(t)) {
      facts.push(t);
      const times = readJson<Record<string, number>>(this.kv, FACT_TIMES_KEY, {});
      times[t] = Date.now();
      writeJson(this.kv, FACT_TIMES_KEY, times);
      if (options.category) {
        const cats = readJson<Record<string, string>>(this.kv, FACT_CATS_KEY, {});
        cats[t] = options.category;
        writeJson(this.kv, FACT_CATS_KEY, cats);
      }
      // The write can genuinely fail (localStorage quota is shared with archived
      // threads and fills up). Reporting ok:true regardless meant JARVIS promised to
      // remember something that was gone on the next read.
      if (!writeJson(this.kv, FACTS_KEY, facts)) {
        return {
          ok: false,
          summary: "I couldn't save that, sir — my on-device storage is full.",
          error: "storage_full",
        };
      }
      markFactGone([factKey(t)], 0); // known again: no longer forgotten

      // Also index it for semantic search when there's a Vertex credential. Not waited
      // for: the fact is saved, and the embedding is a network round trip the reply
      // shouldn't sit behind.
      if (saJson) this.embedLater(t, saJson);
    }
    return { ok: true, summary: "Got it — I'll remember that." };
  }

  /** Embed a saved fact for semantic search, after the current work: one at a time (a PC
   *  sync can bring many), and only if it is still a fact by then, so a forget that lands
   *  while the request is out can't bring it back through semantic recall. */
  private embedLater(text: string, saJson: string): void {
    this.embedding = this.embedding.then(() =>
      withVectorStore(
        async (m) => {
          const vector = await m.generateEmbedding(text, saJson);
          if (readJson<string[]>(this.kv, FACTS_KEY, []).includes(text))
            m.addVectorRecord(String(Date.now()), text, vector);
        },
        (e) => console.error("Vector embedding failed, but fact was saved:", e),
      ),
    );
  }
  /** Background embeddings, in order (withVectorStore never rejects). */
  private embedding: Promise<unknown> = Promise.resolve();

  async forget(text: string): Promise<ToolResult> {
    const t = text.trim().toLowerCase();
    if (t === "everything") {
      markFactGone(factKeys(readJson<string[]>(this.kv, FACTS_KEY, [])));
      writeJson(this.kv, FACTS_KEY, []);
      writeJson(this.kv, FACT_CATS_KEY, {});
      this.temporary = [];
      await withVectorStore((m) => m.clearVectors());
      return { ok: true, summary: "Forgotten everything I knew about you." };
    }
    const facts = readJson<string[]>(this.kv, FACTS_KEY, []);
    const { kept, removed } = coreCall<{ kept: string[]; removed: string[] }>(
      "memory.split_forgotten",
      facts,
      text,
    );
    writeJson(this.kv, FACTS_KEY, kept);
    markFactGone(factKeys(removed));
    const tempBefore = this.temporary.length;
    this.temporary = this.temporary.filter((f) => !f.text.toLowerCase().includes(t));
    const tempRemoved = tempBefore - this.temporary.length;

    await withVectorStore((m) => {
      for (const factText of removed) m.deleteVectorRecordByText(factText);
    });

    // A no-op deletion is not a success: the model is told tool results are the
    // source of truth, so ok:true here had it report the fact as deleted.
    return kept.length === facts.length && !tempRemoved
      ? { ok: false, summary: "I don't have anything matching that, sir.", error: "no_match" }
      : { ok: true, summary: "Forgotten." };
  }

  private categoryOf(text: string, cats: Record<string, string>): MemoryCategory {
    const override = cats[text];
    return isMemoryCategory(override) ? override : categorizeFact(text);
  }

  async listFacts(): Promise<ListedFact[]> {
    const times = readJson<Record<string, number>>(this.kv, FACT_TIMES_KEY, {});
    const cats = readJson<Record<string, string>>(this.kv, FACT_CATS_KEY, {});
    const longTerm = readJson<string[]>(this.kv, FACTS_KEY, []).map((text) => ({
      text,
      ts: times[text],
      category: this.categoryOf(text, cats),
      scope: "long-term" as MemoryScope,
    }));
    const temporary = this.temporary.map((f) => ({
      ...f,
      scope: "temporary" as MemoryScope,
    }));
    return [...longTerm, ...temporary];
  }

  async editFact(
    oldText: string,
    newText: string,
    options: { category?: MemoryCategory; saJson?: string } = {},
  ): Promise<ToolResult> {
    const next = newText.trim();
    if (!next) return { ok: false, summary: "Nothing to save.", error: "empty" };
    const temp = this.temporary.find((f) => f.text === oldText);
    if (temp) {
      temp.text = next;
      if (options.category) temp.category = options.category;
      return { ok: true, summary: "Updated." };
    }
    const facts = readJson<string[]>(this.kv, FACTS_KEY, []);
    const index = facts.indexOf(oldText);
    if (index < 0) return { ok: false, summary: "That fact is already gone.", error: "no_match" };
    if (next !== oldText && facts.includes(next))
      return { ok: false, summary: "That is already remembered.", error: "duplicate" };
    facts[index] = next;
    if (!writeJson(this.kv, FACTS_KEY, facts))
      return {
        ok: false,
        summary: "I couldn't save that — storage is full.",
        error: "storage_full",
      };
    const times = readJson<Record<string, number>>(this.kv, FACT_TIMES_KEY, {});
    if (times[oldText] !== undefined) {
      times[next] = times[oldText];
      delete times[oldText];
      writeJson(this.kv, FACT_TIMES_KEY, times);
    }
    const cats = readJson<Record<string, string>>(this.kv, FACT_CATS_KEY, {});
    const category =
      options.category ?? (isMemoryCategory(cats[oldText]) ? cats[oldText] : undefined);
    delete cats[oldText];
    if (category) cats[next] = category;
    writeJson(this.kv, FACT_CATS_KEY, cats);
    if (next !== oldText) {
      markFactGone([factKey(oldText)]);
      markFactGone([factKey(next)], 0);
      await withVectorStore((m) => m.deleteVectorRecordByText(oldText));
      if (options.saJson) this.embedLater(next, options.saJson);
    }
    return { ok: true, summary: "Updated." };
  }

  async clearCategory(category: MemoryCategory): Promise<ToolResult & { removed?: number }> {
    const cats = readJson<Record<string, string>>(this.kv, FACT_CATS_KEY, {});
    const facts = readJson<string[]>(this.kv, FACTS_KEY, []);
    const removed = facts.filter((text) => this.categoryOf(text, cats) === category);
    const kept = facts.filter((text) => !removed.includes(text));
    if (removed.length) {
      if (!writeJson(this.kv, FACTS_KEY, kept))
        return {
          ok: false,
          summary: "I couldn't save that — storage is full.",
          error: "storage_full",
          removed: 0,
        };
      const times = readJson<Record<string, number>>(this.kv, FACT_TIMES_KEY, {});
      for (const text of removed) {
        delete times[text];
        delete cats[text];
      }
      writeJson(this.kv, FACT_TIMES_KEY, times);
      writeJson(this.kv, FACT_CATS_KEY, cats);
      markFactGone(factKeys(removed));
      await withVectorStore((m) => {
        for (const text of removed) m.deleteVectorRecordByText(text);
      });
    }
    const tempBefore = this.temporary.length;
    this.temporary = this.temporary.filter((f) => f.category !== category);
    const total = removed.length + (tempBefore - this.temporary.length);
    return {
      ok: true,
      summary: `Forgotten ${total} ${category} ${total === 1 ? "memory" : "memories"}.`,
      removed: total,
    };
  }

  async searchMemory(query: string): Promise<MemorySearchHit[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hits: MemorySearchHit[] = [];
    for (const fact of await this.listFacts()) {
      if (fact.text.toLowerCase().includes(q) || fact.category.includes(q)) {
        hits.push({
          kind: "fact",
          id: fact.text,
          title: fact.text,
          snippet: fact.text,
          ts: fact.ts,
          category: fact.category,
          scope: fact.scope,
        });
      }
    }
    const threads: Array<{ id: string; title: string; ts?: number; turns: ChatMessage[] }> = [
      {
        id: "current",
        title: "This conversation",
        turns: readJson<ChatMessage[]>(this.kv, TURNS_KEY, []),
      },
      ...(await this.listRecents()).map((r) => ({
        id: r.id,
        title: r.title,
        ts: r.savedAt,
        turns: r.turns,
      })),
    ];
    for (const thread of threads) {
      const turn = thread.turns.find((t) =>
        String(t.display ?? t.content ?? "")
          .toLowerCase()
          .includes(q),
      );
      if (turn) {
        const text = String(turn.display ?? turn.content ?? "");
        const at = text.toLowerCase().indexOf(q);
        hits.push({
          kind: "conversation",
          id: thread.id,
          title: thread.title,
          snippet: text.slice(Math.max(0, at - 60), at + q.length + 80),
          ts: thread.ts,
        });
      }
    }
    return hits;
  }

  async deleteFact(text: string): Promise<ToolResult> {
    if (this.temporary.some((f) => f.text === text)) {
      this.temporary = this.temporary.filter((f) => f.text !== text);
      return { ok: true, summary: "Forgotten." };
    }
    const facts = readJson<string[]>(this.kv, FACTS_KEY, []);
    if (!facts.includes(text))
      return { ok: false, summary: "That fact is already gone.", error: "no_match" };
    writeJson(
      this.kv,
      FACTS_KEY,
      facts.filter((f) => f !== text),
    );
    const times = readJson<Record<string, number>>(this.kv, FACT_TIMES_KEY, {});
    delete times[text];
    writeJson(this.kv, FACT_TIMES_KEY, times);
    const cats = readJson<Record<string, string>>(this.kv, FACT_CATS_KEY, {});
    delete cats[text];
    writeJson(this.kv, FACT_CATS_KEY, cats);
    markFactGone([factKey(text)]);
    await withVectorStore((m) => m.deleteVectorRecordByText(text));
    return { ok: true, summary: "Forgotten." };
  }

  async facts(query?: string, saJson?: string): Promise<string[]> {
    const allFacts = [
      ...readJson<string[]>(this.kv, FACTS_KEY, []),
      ...this.temporary.map((f) => f.text),
    ];
    if (!query || allFacts.length < 5) {
      // Fast path: if no query or very few facts, just return all of them
      return allFacts;
    }
    if (!saJson) return keywordRank(query, allFacts);

    const top = await withVectorStore(
      // Nothing embedded yet (facts from before the credential, or synced from the PC):
      // the embedding round trip could only come back empty and fall back to keywords.
      async (m) =>
        m.loadVectors().length ? m.searchTopK(await m.generateEmbedding(query, saJson), 3) : [],
      (e) => console.error("Semantic search failed, falling back to keyword rank:", e),
    );
    if (top && top.length > 0) return top.map((r) => r.text);

    return keywordRank(query, allFacts);
  }

  // ── Conversation history ──
  async recentTurns(limit = MAX_TURNS, excludeUiIds: string[] = []): Promise<ChatMessage[]> {
    const turns = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    return turns
      .filter(
        (turn) => !turn.external && !turn.uiPending && !excludeUiIds.includes(turn.uiId ?? ""),
      )
      .slice(-limit)
      .map(({ uiId: _id, uiPending: _pending, ...turn }) => turn);
  }

  readChatTurns(): ChatMessage[] {
    return readJson<ChatMessage[]>(this.kv, TURNS_KEY, []).slice(-MAX_TURNS);
  }
  async recentChatTurns(): Promise<ChatMessage[]> {
    return this.readChatTurns();
  }

  async saveChatTurn(message: ChatMessage): Promise<boolean> {
    const turns = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    const clean = {
      role: message.role,
      content: clip(message.content),
      ...(message.display ? { display: message.display } : {}),
      ...(message.external ? { external: true } : {}),
      ...(message.routine ? { routine: message.routine } : {}),
      uiId: message.uiId,
      uiPending: message.uiPending === true,
    };
    const index = turns.findIndex((t) => t.uiId && t.uiId === message.uiId);
    if (index >= 0) turns[index] = clean;
    else turns.push(clean);
    return writeJson(this.kv, TURNS_KEY, turns.slice(-MAX_TURNS));
  }
  async beginChatTurn(user: ChatMessage, reply: ChatMessage): Promise<boolean> {
    const clean = (message: ChatMessage): ChatMessage => ({
      role: message.role,
      content: clip(message.content),
      ...(message.display ? { display: message.display } : {}),
      ...(message.external ? { external: true } : {}),
      ...(message.routine ? { routine: message.routine } : {}),
      uiId: message.uiId,
      uiPending: message.uiPending === true,
    });
    const turns = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    return writeJson(this.kv, TURNS_KEY, [...turns, clean(user), clean(reply)].slice(-MAX_TURNS));
  }

  /** Patches active or archived turns; a deleted/switched chat is never recreated. */
  async updateChatTurn(message: ChatMessage): Promise<boolean> {
    if (!message.uiId) return false;
    const update = (turn: ChatMessage) => ({
      ...turn,
      content: clip(message.content),
      ...(message.display ? { display: message.display } : {}),
      ...(message.trace ? { trace: message.trace } : {}),
      uiPending: false,
    });
    const turns = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    if (turns.some((t) => t.uiId === message.uiId))
      return writeJson(
        this.kv,
        TURNS_KEY,
        turns.map((t) => (t.uiId === message.uiId ? update(t) : t)),
      );
    const recents = readJson<ArchivedThread[]>(this.kv, RECENTS_KEY, []);
    if (!recents.some((r) => r.turns.some((t) => t.uiId === message.uiId))) return false;
    return writeJson(
      this.kv,
      RECENTS_KEY,
      recents.map((r) => ({
        ...r,
        turns: r.turns.map((t) => (t.uiId === message.uiId ? update(t) : t)),
      })),
    );
  }

  async appendTurn(message: ChatMessage): Promise<void> {
    const turns = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    turns.push({ ...message, content: clip(message.content) });
    // Keep only the last MAX_TURNS so persisted history stays bounded.
    writeJson(this.kv, TURNS_KEY, turns.slice(-MAX_TURNS));
  }

  async archiveConversation(): Promise<boolean> {
    this.temporary = []; // session context ends with the conversation
    const turns = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    if (!turns.length) return true;
    const recents = readJson<ArchivedThread[]>(this.kv, RECENTS_KEY, []);
    const saved = [...recents, asThread(turns)].slice(-MAX_RECENTS);
    // Clear the chat only once its copy is stored: a full storage used to lose it.
    if (!writeJson(this.kv, RECENTS_KEY, saved)) return false;
    return writeJson(this.kv, TURNS_KEY, []);
  }

  async clearConversation(): Promise<ToolResult> {
    this.temporary = [];
    writeJson(this.kv, TURNS_KEY, []);
    return { ok: true, summary: "Conversation cleared." };
  }

  async listRecents(): Promise<ArchivedThread[]> {
    return readJson<ArchivedThread[]>(this.kv, RECENTS_KEY, []).slice().reverse();
  }

  async loadRecent(id: string): Promise<ChatMessage[] | null> {
    const recents = readJson<ArchivedThread[]>(this.kv, RECENTS_KEY, []);
    const hit = recents.find((r) => r.id === id);
    return hit ? [...hit.turns] : null;
  }

  async deleteRecent(id: string): Promise<void> {
    const recents = readJson<ArchivedThread[]>(this.kv, RECENTS_KEY, []);
    writeJson(
      this.kv,
      RECENTS_KEY,
      recents.filter((r) => r.id !== id),
    );
  }

  async clearRecents(): Promise<void> {
    writeJson(this.kv, RECENTS_KEY, []);
  }

  async restoreRecent(id: string): Promise<boolean> {
    const recents = readJson<ArchivedThread[]>(this.kv, RECENTS_KEY, []);
    const opened = recents.find((r) => r.id === id);
    if (!opened) return false;
    const current = readJson<ChatMessage[]>(this.kv, TURNS_KEY, []);
    // The opened thread leaves the list while it's the active one (the desktop's
    // pop_conversation), or New chat would save it a second time.
    const rest = recents.filter((r) => r.id !== id);
    if (current.length) rest.push(asThread(current));
    if (!writeJson(this.kv, RECENTS_KEY, rest)) return false;
    if (writeJson(this.kv, TURNS_KEY, opened.turns)) return true;
    writeJson(this.kv, RECENTS_KEY, recents);
    return false;
  }
}

/** The active conversation as an entry of the Recents list. */
function asThread(turns: ChatMessage[]): ArchivedThread {
  const firstUser = turns.find((t) => t.role === "user");
  const title = (firstUser?.display ?? firstUser?.content ?? "Conversation").slice(0, 60);
  return { id: `t_${Date.now().toString(36)}`, title, savedAt: Date.now(), turns };
}

/** The default store the brain uses: persistent when storage is available. */
export function createStore(): MemoryStore {
  return new PersistentStore();
}
