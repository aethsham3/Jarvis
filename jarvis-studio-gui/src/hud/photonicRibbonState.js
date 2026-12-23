/* photonicRibbonState.js — voice-state motion + labels for the photonic ribbon.
   Pure, so the state mapping is unit-tested without a canvas. */

export const RIBBON_STATES = [
  "idle",
  "listening",
  "thinking",
  "speaking",
  "working",
  "interrupted",
];

/** Motion per voice state: amplitude (of half-height), speed, strand spread, glow. */
export function ribbonParams(status) {
  switch (status) {
    case "listening":
      return { amp: 0.62, speed: 1.7, spread: 0.34, glow: 26, pulse: 0 };
    case "thinking":
    case "working":
      return { amp: 0.34, speed: 2.6, spread: 0.22, glow: 20, pulse: 1 };
    case "speaking":
      return { amp: 0.78, speed: 2.1, spread: 0.42, glow: 32, pulse: 0 };
    case "interrupted":
      return { amp: 0.1, speed: 0.5, spread: 0.08, glow: 12, pulse: 0 };
    default: // idle
      return { amp: 0.42, speed: 0.55, spread: 0.28, glow: 22, pulse: 0 };
  }
}

export function ribbonLabel(status) {
  const name = RIBBON_STATES.includes(status) ? status.toUpperCase() : "IDLE";
  const tail =
    status === "listening"
      ? "VOICE CAPTURE"
      : status === "thinking" || status === "working"
        ? "NEURAL SYNC"
        : status === "speaking"
          ? "HARMONIC OUTPUT"
          : status === "interrupted"
            ? "SIGNAL HELD"
            : "HARMONIC SYNC";
  return `PHOTONIC CORE // ${name} · ${tail}`;
}
