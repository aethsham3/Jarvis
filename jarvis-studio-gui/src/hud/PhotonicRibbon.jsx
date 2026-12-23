/* PhotonicRibbon.jsx — the liquid-aurora photonic core (Zero-UI redesign).
   A sculptural ribbon of silver-platinum / ice-cyan / sapphire caustic light,
   drawn on canvas: horizontal across a wide screen, vertical down a phone.
   Its motion IS the voice state — idle harmonic drift, listening swell,
   thinking travelling pulse, speaking amplitude, interrupted collapse —
   so no status bar or mascot is needed. Motion params: photonicRibbonState.js. */
import { useEffect, useRef } from "react";
import { ribbonParams } from "./photonicRibbonState";

// Dimmer than the first design: the conversation sits over this, and a bright
// centre band read as strange behind the words (owner report 2026-12-23).
const STRANDS = [
  { color: "232,238,245", alpha: 0.55, width: 2.2, phase: 0, freq: 1 },
  { color: "56,189,248", alpha: 0.5, width: 2.8, phase: 1.3, freq: 1.18 },
  { color: "37,99,235", alpha: 0.45, width: 3.8, phase: 2.6, freq: 0.86 },
  { color: "125,211,252", alpha: 0.3, width: 1.4, phase: 4.1, freq: 1.42 },
  { color: "191,219,254", alpha: 0.22, width: 1.1, phase: 5.4, freq: 0.64 },
];
// Path steps per strand edge. 90 with shadowBlur at full DPR made mid phones
// hang (owner report); 44 steps + no shadow + capped DPR looks the same at
// this alpha and costs a fraction.
const STEPS = 44;

function draw(ctx, w, h, t, status, vertical, level) {
  const p = ribbonParams(status);
  ctx.clearRect(0, 0, w, h);
  const along = vertical ? h : w;
  const across = vertical ? w : h;
  const mid = across / 2;
  // Speaking rides a lively pseudo-level; listening breathes; both ease via `level`.
  const amp = p.amp * (across / 2) * level;
  ctx.lineCap = "round";
  for (const s of STRANDS) {
    // Filled caustic band between two phase-shifted edges, then a bright spine.
    const edge = (sign) => {
      ctx.beginPath();
      for (let i = 0; i <= STEPS; i++) {
        const u = i / STEPS;
        const taper = Math.sin(Math.PI * Math.min(1, Math.max(0, u))) ** 0.55;
        const wave =
          Math.sin(u * Math.PI * 2 * 1.35 * s.freq + t * p.speed + s.phase) * 0.72 +
          Math.sin(u * Math.PI * 2 * 2.9 * s.freq - t * p.speed * 0.63 + s.phase * 1.7) * 0.28;
        const off =
          wave * amp * taper +
          sign * p.spread * (across / 2) * taper * (0.35 + 0.65 * Math.abs(wave));
        const a = u * along;
        const b = mid + off;
        if (i === 0) vertical ? ctx.moveTo(b, a) : ctx.moveTo(a, b);
        else vertical ? ctx.lineTo(b, a) : ctx.lineTo(a, b);
      }
    };
    edge(1);
    // close back along the other edge
    for (let i = STEPS; i >= 0; i--) {
      const u = i / STEPS;
      const taper = Math.sin(Math.PI * Math.min(1, Math.max(0, u))) ** 0.55;
      const wave =
        Math.sin(u * Math.PI * 2 * 1.35 * s.freq + t * p.speed + s.phase) * 0.72 +
        Math.sin(u * Math.PI * 2 * 2.9 * s.freq - t * p.speed * 0.63 + s.phase * 1.7) * 0.28;
      const off =
        wave * amp * taper - p.spread * (across / 2) * taper * (0.35 + 0.65 * Math.abs(wave));
      const a = u * along;
      const b = mid + off;
      vertical ? ctx.lineTo(b, a) : ctx.lineTo(a, b);
    }
    ctx.closePath();
    const grad = vertical
      ? ctx.createLinearGradient(0, 0, 0, h)
      : ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, `rgba(${s.color},0)`);
    grad.addColorStop(0.22, `rgba(${s.color},${s.alpha * 0.34})`);
    grad.addColorStop(0.5, `rgba(${s.color},${s.alpha * 0.52})`);
    grad.addColorStop(0.78, `rgba(${s.color},${s.alpha * 0.34})`);
    grad.addColorStop(1, `rgba(${s.color},0)`);
    ctx.fillStyle = grad;
    // No shadowBlur: it is the most expensive canvas op on phone GPUs and the
    // gradient already gives the glow.
    ctx.fill();
    // Bright spine down the middle of the band.
    edge(0);
    ctx.strokeStyle = `rgba(${s.color},${s.alpha})`;
    ctx.lineWidth = s.width;
    ctx.stroke();
  }
  if (p.pulse) {
    // Thinking: a bright packet travels the ribbon.
    const u = (t * 0.22) % 1;
    const a = u * along;
    const r = across * 0.16;
    const g = vertical
      ? ctx.createRadialGradient(mid, a, 0, mid, a, r)
      : ctx.createRadialGradient(a, mid, 0, a, mid, r);
    g.addColorStop(0, "rgba(232,238,245,0.85)");
    g.addColorStop(0.4, "rgba(56,189,248,0.35)");
    g.addColorStop(1, "rgba(37,99,235,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
}

export default function PhotonicRibbon({ status = "idle", vertical = false, paused = false }) {
  const ref = useRef(null);
  const stateRef = useRef(status);
  const pausedRef = useRef(paused);
  useEffect(() => {
    stateRef.current = status;
  }, [status]);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    let raf = 0;
    let level = 1;
    const resize = () => {
      const dpr = Math.min(1.25, window.devicePixelRatio || 1);
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
    };
    resize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);
    let lastDraw = 0;
    const frame = (now) => {
      raf = requestAnimationFrame(frame);
      if (pausedRef.current || document.hidden) return;
      // ~30 fps is plenty for a slow aurora and halves the GPU work.
      if (!reduced && now - lastDraw < 33) return;
      lastDraw = now;
      const statusNow = stateRef.current;
      const target =
        statusNow === "speaking"
          ? 0.72 + 0.38 * Math.abs(Math.sin(now / 210) * Math.sin(now / 97))
          : statusNow === "listening"
            ? 0.85 + 0.2 * Math.sin(now / 420)
            : 1;
      level += (target - level) * 0.08; // ease, so state changes never snap
      draw(
        ctx,
        canvas.width,
        canvas.height,
        reduced ? 1.2 : now / 1000,
        statusNow,
        vertical,
        level,
      );
      if (reduced) cancelAnimationFrame(raf);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [vertical]);

  return (
    <canvas
      ref={ref}
      className={`photonic-ribbon${vertical ? " photonic-ribbon--vertical" : ""}`}
      data-voice-state={status}
      aria-hidden="true"
    />
  );
}
