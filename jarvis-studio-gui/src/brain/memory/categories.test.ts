import { describe, expect, it } from "vitest";
import { canAutoApplyLearned, categorizeFact, isSensitiveFact } from "./categories";
import { PersistentStore, makeKV } from "./store";

describe("categorizeFact", () => {
  it("sorts facts into the five categories", () => {
    expect(categorizeFact("I prefer short answers in Roman English")).toBe("preferences");
    expect(categorizeFact("My website project deadline is Friday")).toBe("projects");
    expect(categorizeFact("My sister's name is Priya")).toBe("people");
    expect(categorizeFact("When I say lights out, run the bedtime routine")).toBe("commands");
    expect(categorizeFact("I live in Rajouri")).toBe("facts");
  });
});

describe("sensitive facts", () => {
  it("are never auto-promoted, only saved on an explicit remember", async () => {
    const store = new PersistentStore(makeKV());
    expect(isSensitiveFact("My bank account number is 1234")).toBe(true);
    const auto = await store.remember("My bank account number is 1234");
    expect(auto.ok).toBe(false);
    expect(await store.facts()).toEqual([]);
    const explicit = await store.remember("My bank account number is 1234", undefined, {
      explicit: true,
    });
    expect(explicit.ok).toBe(true);
    expect(await store.facts()).toEqual(["My bank account number is 1234"]);
  });
});

describe("preference-learning guardrail", () => {
  it("never auto-applies learned settings, permissions or approvals", () => {
    expect(canAutoApplyLearned("phrasing")).toBe(true);
    expect(canAutoApplyLearned("response-style")).toBe(true);
    expect(canAutoApplyLearned("setting")).toBe(false);
    expect(canAutoApplyLearned("permission")).toBe(false);
    expect(canAutoApplyLearned("approval")).toBe(false);
  });
});

describe("Phase 3 store: categories, edit, clear, temporary, search", () => {
  it("lists category and scope, honours an override, edits in place", async () => {
    const store = new PersistentStore(makeKV());
    await store.remember("I prefer tea", undefined, { explicit: true });
    await store.remember("I live in Rajouri", undefined, {
      explicit: true,
      category: "projects",
    });
    let listed = await store.listFacts();
    expect(listed[0]).toMatchObject({ category: "preferences", scope: "long-term" });
    expect(listed[1]).toMatchObject({ category: "projects", scope: "long-term" });

    const edited = await store.editFact!("I prefer tea", "I prefer green tea", {
      category: "facts",
    });
    expect(edited.ok).toBe(true);
    listed = await store.listFacts();
    expect(listed.map((f) => f.text)).toEqual(["I prefer green tea", "I live in Rajouri"]);
    expect(listed[0].category).toBe("facts");
    expect((await store.editFact!("gone", "x")).ok).toBe(false);
    expect((await store.editFact!("I prefer green tea", "I live in Rajouri")).ok).toBe(false);
  });

  it("clears one category and leaves the rest", async () => {
    const store = new PersistentStore(makeKV());
    await store.remember("I prefer tea", undefined, { explicit: true });
    await store.remember("I love coffee", undefined, { explicit: true });
    await store.remember("My brother is Sameer", undefined, { explicit: true });
    const res = await store.clearCategory!("preferences");
    expect(res).toMatchObject({ ok: true, removed: 2 });
    expect((await store.listFacts()).map((f) => f.text)).toEqual(["My brother is Sameer"]);
  });

  it("temporary facts are session-only and die with the conversation", async () => {
    const kv = makeKV();
    const store = new PersistentStore(kv);
    await store.remember("The meeting moved to 5pm", undefined, { scope: "temporary" });
    expect(await store.facts()).toEqual(["The meeting moved to 5pm"]);
    expect((await store.listFacts())[0].scope).toBe("temporary");
    // A fresh store over the same storage never sees it: not persisted.
    expect(await new PersistentStore(kv).facts()).toEqual([]);
    await store.clearConversation();
    expect(await store.facts()).toEqual([]);
  });

  it("searches facts and conversation bodies", async () => {
    const store = new PersistentStore(makeKV());
    await store.remember("My website project uses Netlify", undefined, { explicit: true });
    await store.appendTurn({ role: "user", content: "the hotel design from yesterday" });
    await store.archiveConversation();
    const hits = await store.searchMemory!("hotel");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: "conversation" });
    expect(hits[0].snippet).toContain("hotel design");
    const factHits = await store.searchMemory!("netlify");
    expect(factHits[0]).toMatchObject({ kind: "fact", category: "projects" });
    expect(await store.searchMemory!("")).toEqual([]);
  });
});
