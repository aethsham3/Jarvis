/* ElevenLabs TTS engine (Phase 2): streaming fetch, sentence chunks, instant cancel.
 * API key comes from Keystore-hydrated config at call time (setElevenLabsConfig);
 * never hardcoded, never logged. Falls back (returns false) so caller uses Android TTS. */
import { speechText } from "../formatting";
import { platformFetch } from "../tools/httpClient";

export type VoiceMode = "continuous" | "push-to-talk" | "text-only" | "disabled";
export type VoiceState = "listening" | "thinking" | "speaking" | "interrupted" | "idle";
export const VOICE_MODES: VoiceMode[] = ["continuous", "push-to-talk", "text-only", "disabled"];
export const DEFAULT_ELEVEN_VOICE_ID = "nPczCjzI2devNBz1zQrb"; // Brian, supplied by owner

export interface ElevenConfig {
  apiKey?: string;
  voiceId?: string;
  stability?: number;
  similarityBoost?: number;
  style?: number;
  modelId?: string;
  mode?: VoiceMode;
}
let config: ElevenConfig = { voiceId: DEFAULT_ELEVEN_VOICE_ID, mode: "continuous" };
let generation = 0;
let controller: AbortController | null = null;
let audio: HTMLAudioElement | null = null;
let charsUsed = 0;
let state: VoiceState = "idle";
const listeners = new Set<(s: VoiceState) => void>();
let onTrouble: ((message: string) => void) | null = null;
let warnedTrouble = false;
let lastError = "";
/** Where an ElevenLabs failure is reported (HUD warnings), once per session.
 *  Without this the fallback to phone TTS was silent and looked like the key
 *  simply "didn't work". */
export function onElevenTrouble(fn: ((message: string) => void) | null): void { onTrouble = fn; }
export function elevenLastError(): string { return lastError; }
function reportTrouble(reason: string): void {
  lastError = reason;
  if (warnedTrouble || !onTrouble) return;
  warnedTrouble = true;
  onTrouble(`ElevenLabs voice failed (${reason}); using phone voice. Check the ElevenLabs key, quota and internet in Settings.`);
}

export function normalizeVoiceMode(v: unknown): VoiceMode {
  return VOICE_MODES.includes(v as VoiceMode) ? (v as VoiceMode) : "continuous";
}
export function clamp01(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
}
export function setElevenLabsConfig(next: ElevenConfig): void {
  // A freshly saved key deserves a fresh failure warning, not session silence.
  if (next.apiKey !== undefined && next.apiKey !== config.apiKey) warnedTrouble = false;
  config = {
    ...config,
    ...next,
    voiceId: next.voiceId?.trim() || config.voiceId || DEFAULT_ELEVEN_VOICE_ID,
    stability: clamp01(next.stability, config.stability ?? 0.5),
    similarityBoost: clamp01(next.similarityBoost, config.similarityBoost ?? 0.75),
    style: clamp01(next.style, config.style ?? 0),
    modelId: next.modelId?.trim() || config.modelId || "eleven_multilingual_v2",
    mode: normalizeVoiceMode(next.mode ?? config.mode),
  };
}
export function elevenConfigured(): boolean {
  return Boolean(config.apiKey?.trim() && config.voiceId?.trim());
}
export function elevenCharsUsed(): number { return charsUsed; }
export function voiceState(): VoiceState { return state; }
export function onVoiceState(fn: (s: VoiceState) => void): () => void {
  listeners.add(fn); return () => listeners.delete(fn);
}
export function setVoiceState(next: VoiceState): void {
  if (state === next) return;
  state = next;
  for (const fn of listeners) { try { fn(next); } catch { /* ignore */ } }
}

/** Sentence chunks so first audio starts fast and cancel lands between sentences. */
export function chunkSentences(text: string, max = 280): string[] {
  const clean = speechText(text);
  if (!clean) return [];
  const parts = clean.match(/[^.!?।\n]+[.!?।]?/g) ?? [clean];
  const out: string[] = [];
  let cur = "";
  for (const p of parts) {
    const piece = p.trim();
    if (!piece) continue;
    if (cur && (cur + " " + piece).length > max) { out.push(cur); cur = piece; }
    else cur = cur ? cur + " " + piece : piece;
    while (cur.length > max) { out.push(cur.slice(0, max)); cur = cur.slice(max).trim(); }
  }
  if (cur) out.push(cur);
  return out;
}

/** Echo guard for loudspeaker barge-in: require sustained level well above the
 *  recent baseline (JARVIS's own speaker output), not a single onset tick. */
export function echoGuardOnset(levels: number[], factor = 2.2, minLevel = 0.06): boolean {
  const clean = levels.filter((n) => Number.isFinite(n) && n >= 0);
  if (clean.length < 8) return false;
  const recent = clean.slice(-3);
  const baseline = clean.slice(0, -3).sort((a, b) => a - b)[Math.floor((clean.length - 3) / 2)] ?? 0;
  const threshold = Math.max(minLevel, baseline * factor);
  return recent.every((n) => n > threshold);
}

export function stopEleven(): void {
  generation++;
  controller?.abort();
  controller = null;
  if (audio) { try { audio.pause(); audio.src = ""; } catch { /* ignore */ } audio = null; }
  if (state === "speaking") setVoiceState("interrupted");
}

async function speakChunk(text: string, mine: number, fetchFn: typeof fetch): Promise<boolean> {
  controller = new AbortController();
  const res = await fetchFn(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(config.voiceId!)}/stream`,
    {
      method: "POST",
      signal: controller.signal,
      headers: { "xi-api-key": config.apiKey!, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({
        text,
        model_id: config.modelId || "eleven_multilingual_v2",
        voice_settings: {
          stability: config.stability ?? 0.5,
          similarity_boost: config.similarityBoost ?? 0.75,
          style: config.style ?? 0,
          use_speaker_boost: true,
        },
      }),
    },
  );
  if (!res.ok || !res.body) {
    reportTrouble(res.status === 401 ? "key rejected, HTTP 401"
      : res.status === 429 ? "quota/rate limit, HTTP 429"
      : `HTTP ${res.status}`);
    return false;
  }
  charsUsed += text.length;
  const blob = await new Response(res.body).blob();
  if (mine !== generation) return false;
  const url = URL.createObjectURL(blob);
  try {
    await new Promise<void>((resolve, reject) => {
      audio = new Audio(url);
      audio.onended = () => resolve();
      audio.onerror = () => reject(new Error("audio"));
      void audio.play().catch(reject);
    });
    return mine === generation;
  } finally {
    URL.revokeObjectURL(url);
    audio = null;
  }
}

/** True = spoken by ElevenLabs. False = caller falls back to Android TTS. */
export async function speakEleven(
  text: string,
  // Plain WebView fetch is blocked by the app CSP (api.elevenlabs.io is not a
  // connect-src origin the WebView may call directly for audio) — route through
  // the Tauri HTTP plugin like every other provider (capability-whitelisted).
  fetchFn: typeof fetch = platformFetch(45_000),
): Promise<boolean> {
  if (!elevenConfigured() || config.mode === "disabled" || config.mode === "text-only") return false;
  const chunks = chunkSentences(text);
  if (!chunks.length) return false;
  const mine = ++generation;
  setVoiceState("speaking");
  try {
    for (const chunk of chunks) {
      if (mine !== generation) return false;
      if (!(await speakChunk(chunk, mine, fetchFn))) return false;
    }
    if (mine === generation) setVoiceState("idle");
    return mine === generation;
  } catch (err) {
    // User interrupt/STOP is not a failure; anything else must be visible.
    if (mine === generation) {
      reportTrouble(err instanceof Error ? err.message.slice(0, 120) : "network error");
    }
    return false; // fallback to phone TTS, never log key or error body
  }
}
