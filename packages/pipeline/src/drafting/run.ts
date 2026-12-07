import type Anthropic from "@anthropic-ai/sdk";
import type { JobfoxConfig } from "../core/config.ts";
import { Prisma, type PrismaClient } from "../lib/db.ts";
import { addUsage, emptyUsage, estimateCost } from "../scoring/cost.ts";
import { resumeEntries } from "../resume/entries.ts";
import { resumeHash } from "../scoring/embed.ts";
import {
  buildEvidence,
  parseProfile,
  parseResume,
  profileRules,
  type ResumeRules,
  resumeProblems,
  validEvidenceIds,
} from "../resume/rules.ts";
import { createDrafter, type Draft, type TalkTrack } from "./drafter.ts";
import { buildGapSystemPrompt, type GapAnalysisResult, getOrCreateGapAnalysis } from "./gaps.ts";
import { buildDraftSystemPrompt } from "./prompt.ts";
import {
  ResumeValidationExhaustedError,
  type ValidationRecord,
  validateWithRetries,
} from "./validate.ts";

export const MAX_QUESTIONS = 10;

/** One question per line; blank lines dropped. */
export function parseQuestions(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_QUESTIONS);
}

export interface DraftForJobOptions {
  db: PrismaClient;
  client: Anthropic;
  config: JobfoxConfig;
  /** The resume file as written, ID markers included (readResumeSource). */
  resume: string;
  /** Optional extra detail beyond the resume; see data/profile.md. */
  profile: string;
  /** Optional: how I write; see data/voice.md. */
  voice?: string;
  /** Blocked words, claim limits, required headers; see data/resume-rules.json. */
  rules: ResumeRules;
  jobId: string;
  questions: string[];
  /** Re-run the gap analysis even when a cached one exists. */
  force?: boolean;
}

/** What's stored in ApplicationDraft.gapReport. */
export interface GapReport {
  /** Resolved role category from Pass 1, surfaced at the top level for diagnostics. */
  roleCategory: GapAnalysisResult["roleCategory"];
  analysis: GapAnalysisResult;
  talkTracks: TalkTrack[];
  /** Whether the analysis came from the cache. */
  cached: boolean;
}

/**
 * Drafts one job and saves it as a new ApplicationDraft:
 *
 * 1. Checks the resume itself (blocked words in immutable bullets, required headers).
 * 2. Pass 1, the gap analysis, on the fast model, cached per job and prompt.
 * 3. Pass 2, the draft, on the writer model, given only the verified posting phrases.
 * 4. Blocked word and dash checks, retrying only failing fields on the fast model.
 *
 * When retries run out, the rejected draft is still saved (marked as failed,
 * so no PDF is built) and ResumeValidationExhaustedError is thrown.
 */
export async function draftForJob({
  db,
  client,
  config,
  resume,
  profile,
  voice = "",
  rules,
  jobId,
  questions,
  force = false,
}: DraftForJobOptions) {
  const job = await db.job.findUnique({
    where: { id: jobId },
    include: {
      company: true,
      scores: { where: { model: config.scoring.model }, orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  if (!job) return { ok: false as const, reason: "job not found" };

  const parsed = parseResume(resume);
  const problems = resumeProblems(parsed, rules);
  if (problems.length > 0) return { ok: false as const, reason: problems.join(" ") };

  const evidence = buildEvidence(parsed, profile);
  const scorable = { ...job, companyName: job.company.name };
  const costs: (number | null)[] = [];

  const gaps = await getOrCreateGapAnalysis({
    db,
    client,
    model: config.drafting.fastModel,
    systemPrompt: buildGapSystemPrompt([...evidence.values()], rules, profileRules(profile)),
    validIds: validEvidenceIds(evidence),
    jobId,
    job: scorable,
    force,
  });
  costs.push(gaps.costUsd);
  if (!gaps.ok) return { ok: false as const, reason: `gap analysis failed: ${gaps.reason}` };

  const systemPrompt = buildDraftSystemPrompt({
    parsed,
    profileEvidence: parseProfile(profile),
    profile,
    rules,
    voice,
  });
  const facts = { resume: parsed.text, profile, entries: resumeEntries(parsed.text) };
  const draft = createDrafter({
    client,
    facts,
    systemPrompt,
    config: config.drafting,
    parsed,
    evidence,
    summaryMustRetain: rules.summaryMustRetain,
  });
  const outcome = await draft(scorable, questions, job.scores[0], gaps.result);

  const writerUsage = emptyUsage();
  if (outcome.usage) addUsage(writerUsage, outcome.usage);
  costs.push(estimateCost(config.drafting.model, writerUsage));
  if (!outcome.ok) return { ok: false as const, reason: outcome.reason };

  const retryUsage = emptyUsage();
  const save = (final: Draft, validation: ValidationRecord) => {
    const known = [...costs, estimateCost(config.drafting.fastModel, retryUsage)];
    const report: GapReport = {
      roleCategory: gaps.result.roleCategory,
      analysis: gaps.result,
      talkTracks: final.talkTracks,
      cached: gaps.cached,
    };
    return db.applicationDraft.create({
      data: {
        jobId,
        model: config.drafting.model,
        promptHash: resumeHash(systemPrompt),
        questions,
        bullets: final.bullets,
        summary: final.summary ?? Prisma.DbNull,
        message: final.message ?? Prisma.DbNull,
        answers: final.answers,
        gapReport: report as unknown as Prisma.InputJsonValue,
        validation: validation as unknown as Prisma.InputJsonValue,
        costUsd: known.every((c) => c === null)
          ? null
          : known.reduce<number>((sum, c) => sum + (c ?? 0), 0),
      },
    });
  };

  try {
    const validated = await validateWithRetries(outcome.draft, {
      client,
      model: config.drafting.fastModel,
      rules,
      facts,
      resumeBullets: parsed.bullets,
      roleCategory: gaps.result.roleCategory,
      onUsage: (usage) => {
        addUsage(retryUsage, usage);
      },
    });
    const saved = await save(validated.draft, validated.record);
    return { ok: true as const, draft: saved };
  } catch (error) {
    if (!(error instanceof ResumeValidationExhaustedError)) throw error;
    const saved = await save(error.draft, {
      ok: false,
      retries: error.retries,
      repaired: error.repaired,
      violations: error.violations,
    });
    error.savedDraftId = saved.id;
    throw error;
  }
}
