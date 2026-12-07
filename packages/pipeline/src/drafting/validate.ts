import type Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { readStructured } from "../lib/structured.ts";
import {
  findBlockedTokens,
  matchesSummaryFraming,
  missingSummaryPhrases,
  requiredPhrasesFor,
  SUMMARY_FRAMING,
  type ResumeBullet,
  type ResumeRules,
  type RoleCategory,
} from "../resume/rules.ts";
import {
  bulletIssues,
  DASH_ISSUE,
  dashIssues,
  MAX_SUMMARY_WORDS,
  numbersIn,
  type Facts,
} from "./checks.ts";
import type { Draft, DraftBullet } from "./drafter.ts";
import { normalizeWs } from "./gaps.ts";

/*
 * Deterministic checks on the resume text the model wrote (the summary and
 * the bullets), with field-level retries.
 *
 * - Blocked words are matched per token (see tokenPattern). They're never
 *   regex-stripped, which would leave dangling commas and broken sentences;
 *   the field is rewritten instead.
 * - Em and en dashes count as violations too, so the sentence gets rewritten
 *   rather than patched with a hyphen that still reads as a dash.
 * - Only the failing fields are retried, on the fast model, up to twice. A
 *   bullet or summary is a few dozen words, so a retry costs a fraction of a
 *   cent instead of a whole new draft.
 * - Immutable bullets are never checked here: they can't be rewritten, so a
 *   violation in one could never be fixed. resumeProblems checks them once,
 *   before drafting.
 * - If retries run out, ResumeValidationExhaustedError carries the violations
 *   and the last rejected draft, so the caller can save it for review instead
 *   of silently building a PDF from it.
 */

export const MAX_RETRIES = 2;

export interface Violation {
  /** "summary" or "bullet:<index>" (an index into draft.bullets). */
  field: string;
  /** What the field is, for messages: "summary" or the bullet's ID. */
  label: string;
  blocked: string[];
  dashes: boolean;
  /** Required phrases (`mustRetain`) missing from a rewritten bullet. */
  missingPhrases?: string[] | undefined;
  /** Role category whose required summary opening framing did not match. */
  summaryFraming?: RoleCategory | undefined;
}

export class BlockedTokenError extends Error {
  constructor(readonly violations: Violation[]) {
    super(`Blocked words or dashes in ${violations.map(describe).join("; ")}.`);
    this.name = "BlockedTokenError";
  }
}

export class MissingRequiredPhraseError extends Error {
  constructor(readonly violations: Violation[]) {
    const relevant = violations.filter((v) => (v.missingPhrases?.length ?? 0) > 0);
    super(
      `Missing required phrases in ${relevant
        .map((v) => `${v.label} (${(v.missingPhrases ?? []).map((p) => `"${p}"`).join(", ")})`)
        .join("; ")}.`,
    );
    this.name = "MissingRequiredPhraseError";
  }
}

export class SummaryFramingError extends Error {
  constructor(
    readonly roleCategory: RoleCategory,
    readonly violations: Violation[],
  ) {
    super(
      `Summary does not match required ${roleCategory} framing. ${SUMMARY_FRAMING[roleCategory].guidance}`,
    );
    this.name = "SummaryFramingError";
  }
}

export class ResumeValidationExhaustedError extends Error {
  /** Set once the rejected draft is saved, so the caller can point to it. */
  savedDraftId: string | undefined;

  constructor(
    readonly violations: Violation[],
    readonly draft: Draft,
    readonly retries: number,
    readonly repaired: string[] = [],
  ) {
    super(
      `The draft still breaks the resume rules after ${retries} retries: ${violations.map(describe).join("; ")}. It was saved for review, and no PDF will be built from it.`,
    );
    this.name = "ResumeValidationExhaustedError";
  }
}

function describe(v: Violation): string {
  const what = [
    ...v.blocked,
    ...(v.dashes ? ["em or en dash"] : []),
    ...(v.missingPhrases?.map((p) => `missing "${p}"`) ?? []),
    ...(v.summaryFraming ? [`${v.summaryFraming} framing`] : []),
  ].join(", ");
  return `${v.label} (${what})`;
}

export interface ValidationContext {
  /** Parsed resume bullets with mustRetain metadata. */
  resumeBullets?: ResumeBullet[] | undefined;
  /** Resolved role category from Pass 1, used to assert summary opening framing. */
  roleCategory?: RoleCategory | undefined;
}

function checkText(
  field: string,
  label: string,
  text: string,
  rules: ResumeRules,
  extra: { missingPhrases?: string[]; summaryFraming?: RoleCategory } = {},
): Violation | null {
  const blocked = findBlockedTokens(text, rules);
  const dashes = dashIssues(text).length > 0;
  const missingPhrases = extra.missingPhrases?.length ? extra.missingPhrases : undefined;
  const summaryFraming = extra.summaryFraming;
  if (blocked.length === 0 && !dashes && !missingPhrases && !summaryFraming) return null;
  return {
    field,
    label,
    blocked,
    dashes,
    ...(missingPhrases ? { missingPhrases } : {}),
    ...(summaryFraming ? { summaryFraming } : {}),
  };
}

// A rewrite of an immutable or unknown bullet is already rejected and never
// used, so retrying it would spend money on text that can't reach the page.
const STRUCTURAL = /isn't a bullet on your resume|is immutable/;
const isStructural = (issue: string) => STRUCTURAL.test(issue);

/** The violations in the resume fields the model wrote. */
export function findViolations(
  draft: Draft,
  rules: ResumeRules,
  context: ValidationContext = {},
): Violation[] {
  const found: (Violation | null)[] = [];
  if (draft.summary) {
    const summaryFraming =
      context.roleCategory && !matchesSummaryFraming(draft.summary.text, context.roleCategory)
        ? context.roleCategory
        : undefined;
    const missingPhrases = missingSummaryPhrases(draft.summary.text, rules, context.roleCategory);
    found.push(
      checkText("summary", "summary", draft.summary.text, rules, {
        ...(missingPhrases.length > 0 ? { missingPhrases } : {}),
        ...(summaryFraming ? { summaryFraming } : {}),
      }),
    );
  }
  const byId = new Map((context.resumeBullets ?? []).map((b) => [b.id, b]));
  draft.bullets.forEach((bullet, i) => {
    if (bullet.issues.some(isStructural)) return;
    const label = bullet.id ?? bullet.evidenceId ?? `bullet ${i + 1}`;
    const meta = bullet.id ? byId.get(bullet.id) : undefined;
    const required = meta
      ? requiredPhrasesFor(meta, rules)
      : bullet.id
        ? (rules.mustRetain[bullet.id] ?? [])
        : [];
    const normalized = normalizeWs(bullet.text);
    const missingPhrases = required.filter((phrase) => !normalized.includes(normalizeWs(phrase)));
    found.push(
      checkText(`bullet:${i}`, label, bullet.text, rules, {
        ...(missingPhrases.length > 0 ? { missingPhrases } : {}),
      }),
    );
  });
  return found.filter((v): v is Violation => v !== null);
}

/** Throws on any rule violation (missing required phrase, summary framing, or blocked token/dash). */
export function assertValid(
  draft: Draft,
  rules: ResumeRules,
  context: ValidationContext = {},
): void {
  const violations = findViolations(draft, rules, context);
  if (violations.length === 0) return;
  if (violations.some((v) => (v.missingPhrases?.length ?? 0) > 0)) {
    throw new MissingRequiredPhraseError(violations);
  }
  const framing = violations.find((v) => v.summaryFraming !== undefined);
  const hasBlockedOrDash = violations.some((v) => v.blocked.length > 0 || v.dashes);
  if (framing?.summaryFraming && !hasBlockedOrDash) {
    throw new SummaryFramingError(framing.summaryFraming, violations);
  }
  throw new BlockedTokenError(violations);
}

const repairSchema = z.object({ text: z.string() });

export interface RepairOptions extends ValidationContext {
  client: Anthropic;
  /** The fast model. */
  model: string;
  rules: ResumeRules;
  facts: Facts;
  /** Called with each retry's usage, for the cost estimate. */
  onUsage?: (usage: Anthropic.Usage) => void;
}

/** One field rewritten by the fast model, with the exact problems named. */
async function repairText(
  kind: "summary" | "bullet",
  text: string,
  sources: string[],
  violation: Violation,
  { client, model, onUsage }: RepairOptions,
): Promise<string | null> {
  const problems = [
    ...(violation.blocked.length > 0
      ? [
          `It uses words the candidate must not claim: ${violation.blocked.join(", ")}. Remove those claims entirely; don't swap in a synonym.`,
        ]
      : []),
    ...(violation.dashes
      ? ['It uses an em or en dash. Rewrite the sentence with a comma, period, colon, or "and".']
      : []),
    ...(violation.missingPhrases && violation.missingPhrases.length > 0
      ? [
          `It dropped required phrases that must appear verbatim: ${violation.missingPhrases.map((p) => `"${p}"`).join(", ")}. Keep those exact verified phrases in the rewritten ${kind} without inventing new facts${kind === "summary" ? ` (stay under ${MAX_SUMMARY_WORDS} words)` : ""}.`,
        ]
      : []),
    ...(violation.summaryFraming
      ? [
          `It does not open with the required framing for the ${violation.summaryFraming} role category. ${SUMMARY_FRAMING[violation.summaryFraming].guidance}`,
        ]
      : []),
  ];
  const response = await client.messages.create({
    model,
    max_tokens: 2000,
    output_config: { effort: "low", format: zodOutputFormat(repairSchema) },
    system: `You fix one line of a resume. Keep every fact, number, and tool that's allowed, and the same length and voice. Add nothing that isn't in the facts.`,
    messages: [
      {
        role: "user",
        content: `Resume ${kind}:\n${text}\n\nFacts it's based on:\n${sources.map((s) => `- ${s}`).join("\n") || "(none)"}\n\nProblems to fix:\n${problems.map((p) => `- ${p}`).join("\n")}`,
      },
    ],
  });
  onUsage?.(response.usage);
  const parsed = readStructured(response, repairSchema);
  return parsed.ok && parsed.data.text.trim() ? parsed.data.text.trim() : null;
}

/** Lines from the resume that back required phrases missing from a summary. */
function supportingResumeLines(resume: string, phrases: string[]): string[] {
  if (phrases.length === 0) return [];
  const needles = phrases.map(normalizeWs);
  return resume
    .split("\n")
    .map((line) => line.replace(/^\s*[-*]\s+/, "").trim())
    .filter((line) => line && !line.startsWith("#"))
    .filter((line) => {
      const norm = normalizeWs(line);
      return needles.some((n) => norm.includes(n));
    });
}

const SUMMARY_RECHECKED =
  /^(Its numbers aren't in its sources|Sentence \d+ has numbers its sources don't|It's \d+ words; keep it under )/;

/** The draft with one field replaced, its code checks run again. */
function withField(
  draft: Draft,
  field: string,
  text: string,
  facts: Facts,
  extraSources: string[] = [],
): Draft {
  if (field === "summary" && draft.summary) {
    const sources = [...new Set([...draft.summary.sources, ...extraSources])];
    const known = new Set(numbersIn(sources.join("\n")));
    const unsupported = [...new Set(numbersIn(text))].filter((n) => !known.has(n));
    const words = text.split(/\s+/).filter(Boolean).length;
    return {
      ...draft,
      summary: {
        ...draft.summary,
        text,
        sources,
        issues: [
          // Citation issues still stand; dash, number, and length checks run on the new text.
          ...draft.summary.issues.filter((i) => i !== DASH_ISSUE && !SUMMARY_RECHECKED.test(i)),
          ...(unsupported.length > 0
            ? [`Its numbers aren't in its sources: ${unsupported.join(", ")}.`]
            : []),
          ...(words > MAX_SUMMARY_WORDS
            ? [`It's ${words} words; keep it under ${MAX_SUMMARY_WORDS}.`]
            : []),
          ...dashIssues(text),
        ],
      },
    };
  }
  const index = Number(field.split(":")[1]);
  const bullets = draft.bullets.map((bullet, i): DraftBullet => {
    if (i !== index) return bullet;
    // Structural issues (unknown or immutable ID) still stand; re-run the content checks.
    const structural = bullet.issues.filter(isStructural);
    const content = structural.length > 0 ? [] : bulletIssues({ ...bullet, text }, facts);
    return { ...bullet, text, issues: [...structural, ...content] };
  });
  return { ...draft, bullets };
}

export interface ValidationRecord {
  ok: boolean;
  /** Rounds of retries used. */
  retries: number;
  /** Fields that were rewritten to pass. */
  repaired: string[];
  /** What still breaks the rules; empty when ok. */
  violations: Violation[];
}

/**
 * Checks the draft and retries only the failing fields until it passes or
 * MAX_RETRIES rounds are used. Returns the passing draft, or throws
 * ResumeValidationExhaustedError with the last rejected one.
 */
export async function validateWithRetries(
  initial: Draft,
  options: RepairOptions,
): Promise<{ draft: Draft; record: ValidationRecord }> {
  let draft = initial;
  const repaired = new Set<string>();
  for (let round = 0; ; round++) {
    try {
      assertValid(draft, options.rules, {
        resumeBullets: options.resumeBullets,
        roleCategory: options.roleCategory,
      });
      return {
        draft,
        record: { ok: true, retries: round, repaired: [...repaired], violations: [] },
      };
    } catch (error) {
      if (
        !(
          error instanceof BlockedTokenError ||
          error instanceof MissingRequiredPhraseError ||
          error instanceof SummaryFramingError
        )
      ) {
        throw error;
      }
      if (round >= MAX_RETRIES) {
        throw new ResumeValidationExhaustedError(error.violations, draft, round, [...repaired]);
      }
      const fixes = await Promise.all(
        error.violations.map(async (v) => {
          const isSummary = v.field === "summary";
          const bullet = isSummary ? undefined : draft.bullets[Number(v.field.split(":")[1])];
          const text = isSummary ? (draft.summary?.text ?? "") : (bullet?.text ?? "");
          const extraSources =
            isSummary && v.missingPhrases?.length
              ? supportingResumeLines(options.facts.resume, v.missingPhrases)
              : [];
          const sources = isSummary
            ? [...new Set([...(draft.summary?.sources ?? []), ...extraSources])]
            : bullet?.source
              ? [bullet.source]
              : [];
          const fixed = await repairText(
            isSummary ? "summary" : "bullet",
            text,
            sources,
            v,
            options,
          );
          return { field: v.field, label: v.label, fixed, extraSources };
        }),
      );
      for (const { field, label, fixed, extraSources } of fixes) {
        if (fixed === null) continue;
        draft = withField(draft, field, fixed, options.facts, extraSources);
        repaired.add(label);
      }
    }
  }
}
