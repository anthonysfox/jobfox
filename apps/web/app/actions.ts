"use server";

import Anthropic from "@anthropic-ai/sdk";
import { draftForJob, parseQuestions } from "@jobfox/pipeline/drafting/run";
import { ResumeValidationExhaustedError } from "@jobfox/pipeline/drafting/validate";
import { readRules } from "@jobfox/pipeline/resume/rules";
import { pastedJobSchema, savePastedJob } from "@jobfox/pipeline/pipeline/manual";
import {
  loadScoringContext,
  readProfile,
  readResumeSource,
  readVoice,
} from "@jobfox/pipeline/scoring/context";
import { createLocalEmbedder, type Embedder } from "@jobfox/pipeline/scoring/embed";
import { scoreJobs } from "@jobfox/pipeline/scoring/run";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import {
  config,
  PREFERENCES_FILE,
  PROFILE_FILE,
  RESUME_FILE,
  RULES_EXAMPLE_FILE,
  RULES_FILE,
  VOICE_FILE,
} from "@/lib/queries";

/** The files drafting reads, fresh each time so edits apply without a restart. */
function draftInputs() {
  return {
    resume: readResumeSource(RESUME_FILE),
    profile: readProfile(PROFILE_FILE),
    voice: readVoice(VOICE_FILE),
    rules: readRules(RULES_FILE, RULES_EXAMPLE_FILE),
  };
}

// Server actions are POST endpoints, even on localhost, so validate what comes in.
const jobId = z.string().min(1).max(64);
const status = z.enum(["NEW", "SAVED", "APPLIED", "SKIPPED"]);
const verdict = z.enum(["STRONG", "POSSIBLE", "WEAK"]);

export async function setStatus(id: string, next: string): Promise<void> {
  await db.job.update({
    where: { id: jobId.parse(id) },
    data: { status: status.parse(next), statusChangedAt: new Date() },
  });
  refresh();
}

export async function saveLabel(id: string, label: string, formData: FormData): Promise<void> {
  const note = z
    .string()
    .max(2000)
    .optional()
    .parse(formData.get("note") ?? undefined)
    ?.trim();
  const data = { label: verdict.parse(label), note: note || null };
  await db.jobLabel.upsert({
    where: { jobId: jobId.parse(id) },
    create: { jobId: id, ...data },
    update: data,
  });
  refresh();
}

export interface DraftState {
  error?: string;
}

/** Calls Claude, so it takes a few seconds; the form shows its pending state meanwhile. */
export async function generateDraft(
  id: string,
  _previous: DraftState,
  formData: FormData,
): Promise<DraftState> {
  const questions = parseQuestions(
    z
      .string()
      .max(10_000)
      .parse(formData.get("questions") ?? ""),
  );
  const force = formData.get("force") === "on";
  try {
    const result = await draftForJob({
      db,
      client: new Anthropic(),
      config,
      ...draftInputs(),
      jobId: jobId.parse(id),
      questions,
      force,
    });
    if (!result.ok) return { error: `Couldn't draft: ${result.reason}.` };
  } catch (error) {
    // The rejected draft was saved, so show it alongside the error.
    if (error instanceof ResumeValidationExhaustedError) refresh();
    return { error: error instanceof Error ? error.message : "Drafting failed." };
  }
  refresh();
  return {};
}

// The model takes a few seconds to load; reuse one instance across requests and dev HMR,
// clearing it on failure so a transient load error doesn't poison the process.
const globalForEmbedder = globalThis as unknown as {
  jobfoxEmbedder?: Promise<Embedder> | undefined;
};

function getEmbedder(): Promise<Embedder> {
  globalForEmbedder.jobfoxEmbedder ??= createLocalEmbedder().catch((error: unknown) => {
    globalForEmbedder.jobfoxEmbedder = undefined;
    throw error;
  });
  return globalForEmbedder.jobfoxEmbedder;
}

/** Scores one job the same way pnpm score does. Returns why it failed, if it did. */
async function scoreJob(client: Anthropic, id: string): Promise<string | null> {
  const job = await db.job.findUniqueOrThrow({
    where: { id },
    include: { company: true, scores: true, label: true },
  });
  const result = await scoreJobs({
    db,
    client,
    embedder: await getEmbedder(),
    config,
    context: loadScoringContext(config, { resume: RESUME_FILE, preferences: PREFERENCES_FILE }),
    jobs: [job],
    alwaysInclude: new Set([id]),
  });
  return result.failures[0] ?? null;
}

export interface ScoreState {
  error?: string;
}

/** Scores a single unscored job directly from its detail page. */
export async function scoreOneJob(id: string): Promise<ScoreState> {
  try {
    const error = await scoreJob(new Anthropic(), jobId.parse(id));
    if (error) return { error };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Scoring failed." };
  }
  refresh();
  return {};
}

export interface PasteState {
  error?: string;
  /** Set once the job is saved, so the form can link to it if a later step failed. */
  jobId?: string;
  /** What was submitted. React resets the form after an action, so it refills from these. */
  values?: Record<string, string>;
}

const PASTE_FIELDS = ["company", "title", "location", "url", "description", "questions"] as const;

/**
 * Saves a pasted posting, then scores and drafts it like a discovered job. The
 * score's strengths and gaps feed the draft, so scoring goes first; a failed
 * score still drafts, since the draft works without them.
 */
export async function addPastedJob(_previous: PasteState, formData: FormData): Promise<PasteState> {
  const field = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : undefined;
  };
  const values = Object.fromEntries(PASTE_FIELDS.map((name) => [name, field(name) ?? ""]));
  const input = pastedJobSchema.safeParse({
    companyName: field("company"),
    title: field("title"),
    location: field("location"),
    url: field("url"),
    description: field("description"),
  });
  if (!input.success) {
    return { values, error: input.error.issues[0]?.message ?? "Check the form." };
  }
  const questions = parseQuestions(
    z
      .string()
      .max(10_000)
      .parse(field("questions") ?? ""),
  );

  const id = await savePastedJob(db, input.data);
  const client = new Anthropic();
  try {
    const scoreError = await scoreJob(client, id).catch((error: unknown) =>
      error instanceof Error ? error.message : String(error),
    );
    const result = await draftForJob({
      db,
      client,
      config,
      ...draftInputs(),
      jobId: id,
      questions,
    });
    if (!result.ok) {
      return { jobId: id, values, error: `Saved the job, but couldn't draft: ${result.reason}.` };
    }
    if (scoreError) {
      return { jobId: id, values, error: `Drafted, but scoring failed: ${scoreError}` };
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : "drafting failed";
    return { jobId: id, values, error: `Saved the job, but couldn't draft: ${reason}` };
  }
  // Outside the try: redirect works by throwing.
  redirect(`/jobs/${id}`);
}
