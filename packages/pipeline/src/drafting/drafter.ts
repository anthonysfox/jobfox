import type Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { JobfoxConfig } from "../core/config.ts";
import { readStructured } from "../lib/structured.ts";
import { cleanJobDescription } from "../lib/clean-posting.ts";
import type { Evidence, ParsedResume, ResumeRules } from "../resume/rules.ts";
import type { ScorableJob } from "../scoring/prompt.ts";
import type { GapAnalysisResult } from "./gaps.ts";
import { bulletIssues, messageIssues, summaryIssues, type Facts } from "./checks.ts";
import { buildDraftMessage, type FitNotes } from "./prompt.ts";

/**
 * What the writer returns: only the parts that change, keyed by ID. Rewrites
 * name the bullet they replace instead of copying it back, and claims cite
 * evidence IDs instead of quoting lines, which keeps the output short.
 */
export const draftSchema = z.object({
  summary: z.array(z.object({ text: z.string(), evidenceIds: z.array(z.string()) })),
  rewrites: z.array(z.object({ bulletId: z.string(), text: z.string() })),
  additions: z.array(z.object({ text: z.string(), evidenceId: z.string(), entry: z.string() })),
  bridgeTalkTracks: z.array(
    z.object({ jdRequirement: z.string(), interviewTalkTrack: z.string() }),
  ),
  answers: z.array(z.object({ question: z.string(), answer: z.string() })),
  message: z.object({ subject: z.string(), text: z.string() }),
});

/**
 * How bullets are stored in ApplicationDraft.bullets; also used to read them back.
 * Rewrites replace their source line; new bullets (with an entry) go under that entry.
 */
export const storedBulletsSchema = z.array(
  z.object({
    text: z.string(),
    source: z.string(),
    entry: z.string().optional(),
    /** For a rewrite: the ID of the resume bullet it replaces. Missing on older drafts. */
    id: z.string().optional(),
    /** For a new bullet: the ID of the line it's based on. */
    evidenceId: z.string().optional(),
    issues: z.array(z.string()),
  }),
);
export type DraftBullet = z.output<typeof storedBulletsSchema>[number];

/**
 * How the tailored summary is stored in ApplicationDraft.summary: the
 * sentences joined, with every line they cite. Issues are checked per sentence.
 */
export const storedSummarySchema = z.object({
  text: z.string(),
  sources: z.array(z.string()),
  issues: z.array(z.string()),
});
export type DraftSummary = z.output<typeof storedSummarySchema>;

/** How the hiring manager message is stored in ApplicationDraft.message. */
export const storedMessageSchema = z.object({
  // Drafts from before subject lines have none.
  subject: z.string().default(""),
  text: z.string(),
  issues: z.array(z.string()),
});
export type DraftMessage = z.output<typeof storedMessageSchema>;

export interface TalkTrack {
  jdRequirement: string;
  interviewTalkTrack: string;
}

export interface Draft {
  /** Null when the model left it blank. */
  summary: DraftSummary | null;
  bullets: DraftBullet[];
  /** Two-sentence phone-screen answers for adjacent experience. */
  talkTracks: TalkTrack[];
  /** One per question, in the order asked. */
  answers: string[];
  /** A short note to the hiring manager; null when the model left it blank. */
  message: DraftMessage | null;
}

export type DraftOutcome =
  | { ok: true; draft: Draft; usage: Anthropic.Usage }
  | { ok: false; reason: string; usage: Anthropic.Usage | null };

export interface DrafterOptions {
  client: Anthropic;
  facts: Facts;
  systemPrompt: string;
  config: JobfoxConfig["drafting"];
  parsed: ParsedResume;
  evidence: Map<string, Evidence>;
  /** Required summary phrases (from resume-rules.json), surfaced in the user turn. */
  summaryMustRetain?: ResumeRules["summaryMustRetain"] | undefined;
}

/** Turns the writer's ID-keyed output into checked draft parts. */
export function toDraft(
  data: z.output<typeof draftSchema>,
  questions: string[],
  { facts, parsed, evidence }: Pick<DrafterOptions, "facts" | "parsed" | "evidence">,
): Draft {
  const sentences = data.summary
    .map((s) => ({ text: s.text.trim(), ids: s.evidenceIds.map((x) => x.trim()).filter(Boolean) }))
    .filter((s) => s.text);
  const unknown = [...new Set(sentences.flatMap((s) => s.ids).filter((id) => !evidence.has(id)))];
  const withSources = sentences.map((s) => ({
    text: s.text,
    sources: s.ids.flatMap((id) => evidence.get(id)?.text ?? []),
  }));

  return {
    summary:
      sentences.length > 0
        ? {
            text: sentences.map((s) => s.text).join(" "),
            sources: [...new Set(withSources.flatMap((s) => s.sources))],
            issues: [
              ...(unknown.length > 0
                ? [`It cites evidence that doesn't exist: ${unknown.join(", ")}.`]
                : []),
              ...summaryIssues(withSources, facts),
            ],
          }
        : null,
    bullets: [
      ...data.rewrites.slice(0, 6).map((b) => rewriteBullet(b, parsed, facts)),
      ...data.additions.slice(0, 5).map((b) => {
        const source = evidence.get(b.evidenceId.trim())?.text ?? "";
        const bullet = { text: b.text.trim(), source, entry: b.entry.trim() };
        return { ...bullet, evidenceId: b.evidenceId.trim(), issues: bulletIssues(bullet, facts) };
      }),
    ],
    talkTracks: data.bridgeTalkTracks
      .map((t) => ({
        jdRequirement: t.jdRequirement.trim(),
        interviewTalkTrack: t.interviewTalkTrack.trim(),
      }))
      .filter((t) => t.interviewTalkTrack),
    // Keyed to my questions by position, so a reworded echo can't misalign them.
    answers: questions.map((_, i) => data.answers[i]?.answer.trim() ?? ""),
    message: data.message.text.trim()
      ? {
          subject: data.message.subject.trim(),
          text: data.message.text.trim(),
          issues: messageIssues(data.message, facts),
        }
      : null,
  };
}

/** A rewrite, checked: it must name a real bullet, and never an immutable one. */
function rewriteBullet(
  { bulletId, text }: { bulletId: string; text: string },
  parsed: ParsedResume,
  facts: Facts,
): DraftBullet {
  const id = bulletId.trim();
  const original = parsed.bullets.find((b) => b.id === id);
  if (!original) {
    return { text: text.trim(), source: "", id, issues: [`${id} isn't a bullet on your resume.`] };
  }
  if (original.immutable) {
    return {
      text: text.trim(),
      source: original.text,
      id,
      issues: [`${id} is immutable, so it stays exactly as written.`],
    };
  }
  const bullet = { text: text.trim(), source: original.text };
  return { ...bullet, id, issues: bulletIssues(bullet, facts) };
}

export function createDrafter({
  client,
  facts,
  systemPrompt,
  config,
  parsed,
  evidence,
  summaryMustRetain = [],
}: DrafterOptions) {
  return async function draft(
    job: ScorableJob,
    questions: string[],
    fit?: FitNotes,
    analysis?: GapAnalysisResult,
  ): Promise<DraftOutcome> {
    const response = await client.messages.create({
      model: config.model,
      // Thinking is on by default and counts toward this limit, so leave headroom.
      max_tokens: 16000,
      output_config: { effort: config.effort, format: zodOutputFormat(draftSchema) },
      system: [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }],
      messages: [
        {
          role: "user",
          content: buildDraftMessage(
            { ...job, description: job.description && cleanJobDescription(job.description) },
            questions,
            fit,
            analysis,
            job.description,
            summaryMustRetain,
          ),
        },
      ],
    });

    const result = readStructured(response, draftSchema);
    if (!result.ok) return { ok: false, reason: result.reason, usage: response.usage };
    return {
      ok: true,
      draft: toDraft(result.data, questions, { facts, parsed, evidence }),
      usage: response.usage,
    };
  };
}
