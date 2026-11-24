import "server-only";
import path from "node:path";
import userConfig from "@jobfox/pipeline/config";
import { parseConfig } from "@jobfox/pipeline/core/config";
import {
  storedBulletsSchema,
  storedMessageSchema,
  storedSummarySchema,
} from "@jobfox/pipeline/drafting/drafter";
import { storedGapReportSchema, storedValidationSchema } from "@jobfox/pipeline/drafting/report";
import { containsPhrase } from "@jobfox/pipeline/lib/normalize";
import { isCoreTitle, isTechTitle } from "@jobfox/pipeline/pipeline/filters";
import { RULES_EXAMPLE_PATH, RULES_PATH } from "@jobfox/pipeline/resume/rules";
import { findCurrentMatches, type MatchedJob } from "@jobfox/pipeline/pipeline/matches";
import {
  PREFERENCES_PATH,
  PROFILE_PATH,
  RESUME_PATH,
  VOICE_PATH,
} from "@jobfox/pipeline/scoring/context";
import { getRecurringSkillGaps } from "@jobfox/pipeline/scoring/gaps";
import { spreadEvenly } from "@jobfox/pipeline/scoring/metrics";
import { toVerdict, type Verdict } from "@jobfox/pipeline/scoring/scorer";
import { db } from "./db";

export const config = parseConfig(userConfig);

// Next runs from apps/web; the resume lives with the pipeline.
export const RESUME_FILE = path.join(process.cwd(), "../../packages/pipeline", RESUME_PATH);
export const PROFILE_FILE = path.join(process.cwd(), "../../packages/pipeline", PROFILE_PATH);
export const VOICE_FILE = path.join(process.cwd(), "../../packages/pipeline", VOICE_PATH);
export const RULES_FILE = path.join(process.cwd(), "../../packages/pipeline", RULES_PATH);
export const RULES_EXAMPLE_FILE = path.join(
  process.cwd(),
  "../../packages/pipeline",
  RULES_EXAMPLE_PATH,
);
export const PREFERENCES_FILE = path.join(
  process.cwd(),
  "../../packages/pipeline",
  PREFERENCES_PATH,
);

export type Score = MatchedJob["scores"][number] & { verdict: Verdict };
export interface JobRow {
  job: MatchedJob;
  score: Score | undefined;
}

/**
 * The newest score from the configured model, with its verdict under the current
 * thresholds. The CLI matches on the exact prompt hash; the dashboard shows the
 * latest so it doesn't need the resume file.
 */
export function latestScore(scores: MatchedJob["scores"]): Score | undefined {
  const latest = scores
    .filter((s) => s.model === config.scoring.model)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  return latest && { ...latest, verdict: toVerdict(latest.fitScore, config.scoring) };
}

export const TABS = [
  "strong",
  "possible",
  "weak",
  "unscored",
  "other",
  "nontech",
  "saved",
  "applied",
] as const;
export type Tab = (typeof TABS)[number];

export interface JobFilters {
  area: "all" | "local" | "remote";
  source: "all" | "ats" | "hn" | "adzuna";
  /** Same meaning as the employment filter in the config: "permanent" hides only known contract jobs. */
  type: "all" | "contract" | "permanent";
  minScore: number;
}

export function parseFilters(params: Record<string, string | string[] | undefined>): {
  tab: Tab;
  filters: JobFilters;
} {
  const one = (key: string) => (typeof params[key] === "string" ? params[key] : undefined);
  const tab = TABS.find((t) => t === one("tab")) ?? "strong";
  const area = one("area");
  const source = one("source");
  const type = one("type");
  return {
    tab,
    filters: {
      area: area === "local" || area === "remote" ? area : "all",
      source: source === "ats" || source === "hn" || source === "adzuna" ? source : "all",
      type: type === "contract" || type === "permanent" ? type : "all",
      minScore: Math.min(100, Math.max(0, Number(one("min")) || 0)),
    },
  };
}

export function isLocal(location: string | null): boolean {
  return config.filters.locations.some((place) => containsPhrase(location ?? "", place));
}

function matchesFilters({ job, score }: JobRow, filters: JobFilters): boolean {
  if (filters.area === "local" && !isLocal(job.location)) return false;
  if (filters.area === "remote" && job.workplaceType !== "REMOTE") return false;
  if (filters.type === "contract" && job.employmentType !== "CONTRACT") return false;
  if (filters.type === "permanent" && job.employmentType === "CONTRACT") return false;
  const source = job.descriptionSource;
  if (filters.source === "hn" && source !== "HN_HIRING") return false;
  if (filters.source === "adzuna" && source !== "ADZUNA") return false;
  if (
    filters.source === "ats" &&
    !(source === "GREENHOUSE" || source === "LEVER" || source === "ASHBY")
  ) {
    return false;
  }
  return filters.minScore === 0 || (score?.fitScore ?? 0) >= filters.minScore;
}

function tabOf({ job, score }: JobRow): Tab {
  if (job.status === "APPLIED") return "applied";
  if (job.status === "SAVED") return "saved";
  // Pasted jobs are ones I picked, so they stay with the main search whatever the title.
  if (job.descriptionSource !== "MANUAL" && !isCoreTitle(job.title, config.filters)) {
    return isTechTitle(job.title, config.filters) ? "other" : "nontech";
  }
  if (!score) return "unscored";
  return score.verdict === "STRONG" ? "strong" : score.verdict === "POSSIBLE" ? "possible" : "weak";
}

export async function listJobs(tab: Tab, filters: JobFilters) {
  const include = { company: true, scores: true, label: true } as const;
  const [current, applied] = await Promise.all([
    findCurrentMatches(db, config.filters),
    db.job.findMany({
      where: { status: "APPLIED" },
      include,
      orderBy: { statusChangedAt: "desc" },
    }),
  ]);

  const rows = [...current, ...applied]
    .map((job): JobRow => ({ job, score: latestScore(job.scores) }))
    .filter((row) => matchesFilters(row, filters));

  const counts = Object.fromEntries(TABS.map((t) => [t, 0])) as Record<Tab, number>;
  for (const row of rows) counts[tabOf(row)]++;

  const inTab = rows.filter((row) => tabOf(row) === tab);
  if (tab !== "applied") inTab.sort((a, b) => (b.score?.fitScore ?? 0) - (a.score?.fitScore ?? 0));
  return { rows: inTab, counts };
}

export async function getJob(id: string) {
  const job = await db.job.findUnique({
    where: { id },
    include: {
      company: true,
      scores: true,
      label: true,
      postings: { select: { source: true, url: true } },
      drafts: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  if (!job) return null;
  const [latest] = job.drafts;
  const bullets = latest && storedBulletsSchema.safeParse(latest.bullets);
  // Older drafts have no summary; an unreadable one is treated the same way.
  const summary = storedSummarySchema.safeParse(latest?.summary);
  const message = storedMessageSchema.safeParse(latest?.message);
  // Drafts from before gap analysis have neither.
  const gapReport = storedGapReportSchema.safeParse(latest?.gapReport);
  const validation = storedValidationSchema.safeParse(latest?.validation);
  const draft =
    latest && bullets?.success
      ? {
          ...latest,
          bullets: bullets.data,
          summary: summary.success ? summary.data : null,
          message: message.success ? message.data : null,
          gapReport: gapReport.success ? gapReport.data : null,
          validation: validation.success ? validation.data : null,
        }
      : undefined;
  const recurringGaps = draft?.gapReport
    ? new Set((await getRecurringSkillGaps(db)).map((g) => g.tag))
    : new Set<string>();
  return { job, score: latestScore(job.scores), draft, recurringGaps };
}

export const DEFAULT_LABEL_TARGET = 30;

/**
 * The labeling queue: scored current matches spread evenly across the similarity
 * range, so the set includes clear misses. Stable as labels accumulate, because
 * labeled jobs stay in the candidate list.
 */
export async function getLabelQueue(target: number, skipped: Set<string>) {
  const jobs = await findCurrentMatches(db, config.filters);
  const candidates = jobs
    .map((job) => ({ job, score: latestScore(job.scores) }))
    .filter((row): row is { job: MatchedJob; score: Score } => row.score !== undefined)
    .sort((a, b) => b.score.similarity - a.score.similarity);

  const queue = spreadEvenly(candidates, target);
  const labeled = queue.filter((row) => row.job.label).length;
  const next = queue.find((row) => !row.job.label && !skipped.has(row.job.id));
  const totalLabels = await db.jobLabel.count();
  return { next: next?.job, labeled, size: queue.length, totalLabels };
}

export function listEvalRuns() {
  return db.evalRun.findMany({ orderBy: { createdAt: "desc" }, take: 10 });
}
