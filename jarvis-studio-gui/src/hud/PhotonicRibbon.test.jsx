import { describe, expect, it } from "vitest";
import { ribbonLabel, ribbonParams, RIBBON_STATES } from "./photonicRibbonState";

describe("photonic ribbon voice states", () => {
  it("every voice state has distinct motion", () => {
    const seen = new Set(RIBBON_STATES.map((s) => JSON.stringify(ribbonParams(s))));
    // thinking and working deliberately share the travelling pulse
    expect(seen.size).toBe(RIBBON_STATES.length - 1);
    expect(ribbonParams("speaking").amp).toBeGreaterThan(ribbonParams("idle").amp);
    expect(ribbonParams("interrupted").amp).toBeLessThan(ribbonParams("idle").amp);
    expect(ribbonParams("thinking").pulse).toBe(1);
    expect(ribbonParams("unknown")).toEqual(ribbonParams("idle"));
  });

  it("labels name the state in mono uppercase", () => {
    expect(ribbonLabel("idle")).toBe("PHOTONIC CORE // IDLE · HARMONIC SYNC");
    expect(ribbonLabel("listening")).toContain("LISTENING");
    expect(ribbonLabel("interrupted")).toContain("INTERRUPTED");
    expect(ribbonLabel("bogus")).toContain("IDLE");
  });
});
