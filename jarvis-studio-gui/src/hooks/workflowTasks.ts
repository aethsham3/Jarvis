import type { Workflow } from "../brain/workflow";
import { recoveryFacts } from "../brain/recovery";

export type TaskDisplayState =
  "queued" | "running" | "needs_you" | "completed" | "partial" | "failed" | "cancelled";
export const TASK_LABELS: Record<TaskDisplayState, string> = {
  queued: "Queued",
  running: "Running",
  needs_you: "Needs you",
  completed: "Completed",
  partial: "Partially completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function taskDisplayState(task: {
  status?: string;
  displayState?: TaskDisplayState;
}): TaskDisplayState {
  if (task.displayState) return task.displayState;
  const state = task.status ?? "";
  if (["queued", "accepted"].includes(state)) return "queued";
  if (["succeeded", "done", "completed"].includes(state)) return "completed";
  if (["partial", "partially_completed"].includes(state)) return "partial";
  if (["failed"].includes(state)) return "failed";
  if (["cancelled", "stopped"].includes(state)) return "cancelled";
  if (
    [
      "needs_you",
      "suspended",
      "recovering",
      "blocked",
      "unverified",
      "waiting_for_unlock",
      "waiting_for_approval",
    ].includes(state)
  )
    return "needs_you";
  return ["planning", "policy_check", "executing", "verifying", "running", "cancelling"].includes(
    state,
  )
    ? "running"
    : "needs_you";
}

export function workflowTask(run: Workflow) {
  const { completed, uncertain } = recoveryFacts(run);
  const remaining = [
    ...new Set([
      ...(run.completion?.remaining ?? []),
      ...run.results.filter((r) => !r.ok).map((r) => r.summary),
      ...(run.pending
        ? [
            run.pending.effect === false
              ? "A read was interrupted; check saved work before continuing."
              : "Check the recorded action with its executing device before another attempt.",
          ]
        : []),
    ]),
  ];
  let status: string = run.state;
  if (run.state === "running") status = run.cancelRequested ? "cancelling" : "running";
  else if (run.pending) status = "suspended";
  else if (run.outcome === "cancelled") status = "cancelled";
  else if (run.state === "succeeded") status = "succeeded";
  else if (completed.length && (remaining.length || run.outcome === "partial")) status = "partial";
  else if (run.outcome === "failed") status = "failed";
  else status = "suspended";
  const delegated = run.plan.includes("pc_task");
  return {
    id: `workflow:${run.id}`,
    workflowId: run.id,
    source: "workflow",
    kind: "workflow",
    goal: run.objective,
    status,
    state: status,
    updatedAt: run.updated,
    deviceLabel: delegated ? "This phone · Windows steps" : "On this phone",
    completed,
    uncertain,
    hasWork: run.plan.length > 0 || !!run.pending,
    canCheck: run.state === "suspended",
    remaining,
    items: run.results.map((r) => ({
      kind: "step",
      line: r.summary,
      ok: r.ok,
      receiptKey: r.result_id,
    })),
    summary: run.reason || run.completion?.completed.join("; ") || "",
    recoveryInfo:
      status === "suspended" || status === "partial"
        ? "Review the saved results and check pending actions. No step is automatically repeated."
        : "",
    metrics: run.metrics,
  };
}

/** Which named agent a task belongs to, from its real kind/source — display only,
 *  derived from the journal record, never invented progress. */
export function agentLabelForTask(task: {
  kind?: string;
  source?: string;
  agent?: string;
}): string {
  if (task.agent) return task.agent;
  switch (task.kind) {
    case "browser":
      return "Browser";
    case "computer":
    case "desktop":
      return "Desktop";
    case "research":
      return "Research";
    case "phone":
      return "Device Control";
    case "tv":
      return "Device Control";
    case "workflow":
      return "Automation";
    default:
      return task.source === "pc" ? "Desktop" : "Main";
  }
}

export interface TaskDashboardSummary {
  running: number;
  completed: number;
  failed: number;
  pendingApproval: number;
  stepsDone: number;
  stepsFailed: number;
  activeAgents: string[];
}

/** Dashboard counts from the actual task records: display states, approval
 *  records and step receipts (items with ok true/false). Nothing estimated. */
export function taskDashboardSummary(
  tasks: Array<{
    status?: string;
    displayState?: TaskDisplayState;
    kind?: string;
    source?: string;
    agent?: string;
    approval?: unknown;
    waitingReason?: string;
    items?: Array<{ ok?: boolean }>;
  }>,
): TaskDashboardSummary {
  const summary: TaskDashboardSummary = {
    running: 0,
    completed: 0,
    failed: 0,
    pendingApproval: 0,
    stepsDone: 0,
    stepsFailed: 0,
    activeAgents: [],
  };
  for (const task of tasks || []) {
    const state = taskDisplayState(task);
    if (state === "running" || state === "queued") {
      summary.running += 1;
      const label = agentLabelForTask(task);
      if (!summary.activeAgents.includes(label)) summary.activeAgents.push(label);
    } else if (state === "completed") summary.completed += 1;
    else if (state === "failed" || state === "cancelled") summary.failed += 1;
    if (task.approval || task.status === "waiting_for_approval") summary.pendingApproval += 1;
    for (const item of task.items || []) {
      if (item.ok === true) summary.stepsDone += 1;
      else if (item.ok === false) summary.stepsFailed += 1;
    }
  }
  return summary;
}
