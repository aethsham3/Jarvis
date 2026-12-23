/**
 * Memory categories, sensitivity and preference-learning guardrails (Phase 3).
 *
 * Facts stay plain strings in the store (recall, prompts and PC sync all read
 * that shape); a fact's category is derived deterministically here, with a
 * user-chosen override kept beside it in store.ts. Nothing here calls a model:
 * categorising must be instant, offline and explainable in the Memory view.
 */

export const MEMORY_CATEGORIES = [
  "preferences",
  "projects",
  "people",
  "commands",
  "facts",
] as const;

export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  preferences: "Preferences",
  projects: "Projects",
  people: "People",
  commands: "Commands",
  facts: "Facts",
};

/** Long-term facts persist and sync; temporary ones are session context only. */
export type MemoryScope = "long-term" | "temporary";

const RULES: Array<[MemoryCategory, RegExp]> = [
  // Commands first: "when I say X, do Y" often mentions an app or a person too.
  [
    "commands",
    /\b(when i say|whenever i say|if i say|saying .+ (means|should)|shortcut|command|phrase|always (open|run|start|play)|routine|workflow)\b/i,
  ],
  [
    "people",
    /\b(mother|father|mom|dad|sister|brother|wife|husband|friend|son|daughter|family|colleague|boss|teacher|neighbou?r|partner|girlfriend|boyfriend)\b/i,
  ],
  [
    "projects",
    /\b(project|website|app|building|working on|deadline|client|school|business|channel|video|design|code|deploy|launch)\b/i,
  ],
  [
    "preferences",
    /\b(prefer|preference|favourite|favorite|like|love|hate|dislike|always|never|style|language|voice|dark mode|vegetarian|allergic|call me|my name is|i am called)\b/i,
  ],
];

/** The category a fact belongs to, unless the user overrode it. */
export function categorizeFact(text: string): MemoryCategory {
  const t = String(text ?? "");
  for (const [category, pattern] of RULES) if (pattern.test(t)) return category;
  return "facts";
}

export function isMemoryCategory(value: unknown): value is MemoryCategory {
  return typeof value === "string" && (MEMORY_CATEGORIES as readonly string[]).includes(value);
}

const SENSITIVE =
  /\b(password|passcode|otp|one[- ]time code|pin code|api key|secret key|bank account|account number|card number|cvv|aadhaar|aadhar|passport number|social security|medical|diagnosis|illness|disease|salary|income|debt|loan amount)\b/i;

/**
 * Facts that must never be auto-promoted from conversation context: the nightly
 * digest may not save them. Only an explicit "remember…" (or the user typing
 * the fact in the Memory view) may store one.
 */
export function isSensitiveFact(text: string): boolean {
  return SENSITIVE.test(String(text ?? ""));
}

/**
 * Preference-learning guardrail: what JARVIS may apply on its own from what it
 * learned, and what always needs the user's tap first. Learned phrasings and
 * response style may apply (they only repeat what already ran / how replies
 * sound); settings, permissions and approvals may NEVER change from learning.
 */
export type LearnedKind =
  "phrasing" | "response-style" | "contact-choice" | "setting" | "permission" | "approval";

export function canAutoApplyLearned(kind: LearnedKind): boolean {
  return kind === "phrasing" || kind === "response-style" || kind === "contact-choice";
}
