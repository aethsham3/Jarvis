import { describe, expect, it, vi } from "vitest";
import {
  chunkSentences, clamp01, echoGuardOnset, elevenConfigured,
  elevenLastError, normalizeVoiceMode, onElevenTrouble, setElevenLabsConfig, speakEleven, stopEleven,
} from "./elevenTts";

describe("elevenTts", () => {
  it("chunks sentences and respects max", () => {
    expect(chunkSentences("Hello sir. Kaise ho? Theek hai।")).toHaveLength(1);
    expect(chunkSentences("a".repeat(600)).every((c) => c.length <= 280)).toBe(true);
    expect(chunkSentences("")).toEqual([]);
  });
  it("normalizes mode and clamps settings", () => {
    expect(normalizeVoiceMode("text-only")).toBe("text-only");
    expect(normalizeVoiceMode("bogus")).toBe("continuous");
    expect(clamp01(2, 0.5)).toBe(1);
    expect(clamp01("x", 0.5)).toBe(0.5);
  });
  it("echo guard needs sustained level above baseline", () => {
    expect(echoGuardOnset([0.02,0.02,0.02,0.02,0.02,0.09,0.09,0.09])).toBe(true);
    expect(echoGuardOnset([0.05,0.05,0.05,0.05,0.05,0.06,0.06,0.06])).toBe(false);
    expect(echoGuardOnset([0.09,0.09])).toBe(false);
  });
  it("falls back without key and in text-only mode", async () => {
    setElevenLabsConfig({ apiKey: "", mode: "continuous" });
    expect(elevenConfigured()).toBe(false);
    await expect(speakEleven("hello")).resolves.toBe(false);
    setElevenLabsConfig({ apiKey: "test", mode: "text-only" });
    await expect(speakEleven("hello")).resolves.toBe(false);
  });
  it("falls back on API failure without throwing", async () => {
    setElevenLabsConfig({ apiKey: "test", mode: "continuous" });
    const fetchFn = vi.fn(async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    await expect(speakEleven("hello", fetchFn)).resolves.toBe(false);
    stopEleven();
  });
  it("reports the failure visibly instead of silent fallback", async () => {
    const seen: string[] = [];
    onElevenTrouble((m) => seen.push(m));
    setElevenLabsConfig({ apiKey: "fresh-key", mode: "continuous" });
    const fetchFn = vi.fn(async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    await expect(speakEleven("hello", fetchFn)).resolves.toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("401");
    expect(elevenLastError()).toContain("401");
    onElevenTrouble(null);
  });
});
