import { describe, expect, it, vi } from "vitest";

// Phase 5 proactive logic, with the Rust core stubbed at the ops these paths
// use (the real core carries the same paused exclusions; this proves the TS
// layer never schedules, fires or taps a paused routine even on its own).
const alarmsSeen = vi.hoisted(() => [] as unknown[][]);
vi.mock("../core", () => ({
  coreCall: (op: string, ...args: unknown[]) => {
    switch (op) {
      case "schedule.with_starters":
        return args[1];
      case "schedule.resolve_routine": {
        const names = args[0] as string[];
        const hit = names.findIndex((n) => n.toLowerCase() === String(args[1]).toLowerCase());
        return hit >= 0 ? { hit } : { error: "No such routine." };
      }
      case "schedule.routine_alarms":
        alarmsSeen.push(args[0] as unknown[]);
        return (args[0] as { name: string }[]).map((r) => ({ name: r.name }));
      case "schedule.home_routines":
        return (args[0] as { name: string; trigger?: string }[])
          .filter((r) => r.trigger === "home")
          .map((r) => ({ name: r.name, lastRun: "" }));
      case "schedule.due_routines":
        return (args[0] as unknown[]).map((_, i) => i);
      case "schedule.local_iso_date": {
        const [y, m, d] = args as number[];
        return `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      }
      case "schedule.prune_past":
        return args[0];
      case "schedule.normalise_time":
        return args[0];
      case "schedule.normalise_day":
        return "wednesday";
      case "schedule.agenda_time_parts":
        return [9, 0];
      case "schedule.agenda_day_delta":
        return 0;
      case "schedule.run_schedule": {
        const data = args[0] as Record<string, unknown[]>;
        const payload = args[1] as { task?: string; time?: string };
        const ctx = args[2] as { addDate: string };
        const item = { time: payload.time ?? "", task: payload.task ?? "", date: ctx.addDate };
        data.wednesday = [...(data.wednesday ?? []), item];
        return { data, result: { ok: true, summary: "Added.", item }, write: true };
      }
      default:
        throw new Error(`unstubbed core op ${op}`);
    }
  },
}));
vi.mock("../platform", () => ({
  scheduleRoutineAlarms: vi.fn(async () => null),
  syncArrivals: vi.fn(async () => null),
  takePlanRuns: vi.fn(async () => []),
}));

import {
  dueRoutines,
  listRoutines,
  recordRoutineRun,
  routineAlarms,
  routineHistory,
  setRoutinePaused,
  tappedRoutine,
} from "./routines";
import { runSchedule, upcomingItems, upcomingSummary } from "./store";

describe("routine pause/resume", () => {
  it("paused routine gets no alarm, is never due, and a tap does not run it", () => {
    const name = listRoutines()[0]!.name;
    expect(setRoutinePaused(name, true).ok).toBe(true);
    expect(listRoutines().find((r) => r.name === name)?.paused).toBe(true);
    // Idempotent, and honest about it.
    expect(setRoutinePaused(name, true).summary).toMatch(/already paused/);
    expect(routineAlarms(listRoutines()).map((a) => a.name)).not.toContain(name);
    expect(dueRoutines(new Date()).map((r) => r.name)).not.toContain(name);
    expect(tappedRoutine(name, "2026-12-23")).toBeUndefined();
    // Resume restores scheduling.
    expect(setRoutinePaused(name, false).ok).toBe(true);
    expect(listRoutines().find((r) => r.name === name)?.paused).toBeUndefined();
    expect(tappedRoutine(name, "2026-12-23")?.name).toBe(name);
  });

  it("refuses an unknown routine", () => {
    expect(setRoutinePaused("no such routine xyz", true).ok).toBe(false);
  });
});

describe("routine run history", () => {
  it("records real outcomes newest first, with the failure note", () => {
    recordRoutineRun("brief", true, undefined, new Date(2026, 11, 23, 8, 0));
    recordRoutineRun(
      "brief",
      false,
      "Failed; handed back for one retry today.",
      new Date(2026, 11, 24, 8, 0),
    );
    const rows = routineHistory(5);
    expect(rows[0]).toMatchObject({ name: "brief", ok: false, day: "2026-12-24" });
    expect(rows[0]!.note).toMatch(/retry/);
    expect(rows[1]).toMatchObject({ name: "brief", ok: true, day: "2026-12-23" });
  });
});

describe("upcoming summary", () => {
  it("lists dated items inside the window and summarises them", () => {
    runSchedule({ do: "add", day: "today", time: "09:00", task: "dentist" });
    const now = new Date();
    const items = upcomingItems(7, now);
    expect(items.some((i) => i.task === "dentist")).toBe(true);
    expect(upcomingSummary(7, now)).toMatch(/dentist/);
    // Outside the window it is not claimed.
    const later = new Date(now);
    later.setDate(later.getDate() + 30);
    expect(upcomingSummary(7, later)).toMatch(/Nothing on your agenda/);
  });
});
