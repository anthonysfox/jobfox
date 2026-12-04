import {
  SOURCE_PRIORITY,
  type Job,
  type Salary,
  type EmploymentType,
  type Source,
  type WorkplaceType,
} from "../core/job.ts";
import { dedupeKey } from "../lib/normalize.ts";

/** Postings from one run that describe the same real-world job. */
export interface JobGroup {
  key: string;
  postings: Job[];
}

/** The merged view of a group, which becomes the Job row. */
export interface CanonicalJob {
  companyName: string;
  title: string;
  location: string | null;
  workplaceType: WorkplaceType;
  employmentType: EmploymentType;
  description: string | null;
  descriptionSource: Source | null;
  applyUrl: string;
  salary: Salary | null;
  postedAt: Date | null;
}

const ATS_SOURCES = new Set<Source>(["GREENHOUSE", "LEVER", "ASHBY"]);

export function isAtsSource(source: Source): boolean {
  return ATS_SOURCES.has(source);
}

/** Groups jobs by dedupe key, keeping first-seen order. */
export function groupJobs(jobs: Job[]): JobGroup[] {
  const groups = new Map<string, JobGroup>();
  for (const job of jobs) {
    const key = dedupeKey(job);
    const group = groups.get(key);
    if (group) group.postings.push(job);
    else groups.set(key, { key, postings: [job] });
  }
  return [...groups.values()];
}

/** Higher source priority first; then full descriptions before truncated ones; then longer. */
function compareQuality(a: Job, b: Job): number {
  return (
    SOURCE_PRIORITY[b.source] - SOURCE_PRIORITY[a.source] ||
    Number(a.descriptionTruncated) - Number(b.descriptionTruncated) ||
    (b.description?.length ?? 0) - (a.description?.length ?? 0)
  );
}

export function canonicalize(postings: Job[]): CanonicalJob {
  const ranked = [...postings].sort(compareQuality);
  const best = ranked[0];
  if (!best) throw new Error("canonicalize() needs at least one posting");

  const withDescription = ranked.find((p) => p.description);
  const ats = ranked.find((p) => isAtsSource(p.source));
  const postedDates = ranked.flatMap((p) => (p.postedAt ? [p.postedAt.getTime()] : []));

  return {
    companyName: best.companyName,
    title: best.title,
    location: best.location,
    workplaceType: ranked.find((p) => p.workplaceType !== "UNKNOWN")?.workplaceType ?? "UNKNOWN",
    employmentType: ranked.find((p) => p.employmentType !== "UNKNOWN")?.employmentType ?? "UNKNOWN",
    description: withDescription?.description ?? null,
    descriptionSource: withDescription?.source ?? null,
    // Himalayas' terms say to use their link for every Apply button, so it goes first.
    applyUrl:
      ranked.find((p) => p.source === "HIMALAYAS")?.url ??
      ats?.url ??
      ranked.find((p) => p.applyUrl)?.applyUrl ??
      best.url,
    salary: ranked.find((p) => p.salary)?.salary ?? null,
    postedAt: postedDates.length > 0 ? new Date(Math.min(...postedDates)) : null,
  };
}

function rank(source: Source | null): number {
  return source ? SOURCE_PRIORITY[source] : 0;
}

function earliest(a: Date | null, b: Date | null): Date | null {
  if (!a || !b) return a ?? b;
  return a < b ? a : b;
}

function isHimalayasUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "himalayas.app" || host.endsWith(".himalayas.app");
  } catch {
    return false;
  }
}

/**
 * Merge a new sighting into a job already in the database. Whichever side has
 * the better description source wins the main fields; gaps are filled from the other.
 */
export function mergeCanonical(existing: CanonicalJob, incoming: CanonicalJob): CanonicalJob {
  const incomingWins = rank(incoming.descriptionSource) >= rank(existing.descriptionSource);
  const [winner, other] = incomingWins ? [incoming, existing] : [existing, incoming];
  const description = winner.description ? winner : other;
  // Himalayas' terms require using their link even when an ATS posting is also known.
  const himalayasUrl = isHimalayasUrl(incoming.applyUrl)
    ? incoming.applyUrl
    : isHimalayasUrl(existing.applyUrl)
      ? existing.applyUrl
      : null;

  return {
    ...winner,
    description: description.description,
    descriptionSource: description.descriptionSource,
    // A pasted job may have no link; keep the one a source found.
    applyUrl: himalayasUrl ?? (winner.applyUrl || other.applyUrl),
    workplaceType: winner.workplaceType !== "UNKNOWN" ? winner.workplaceType : other.workplaceType,
    employmentType:
      winner.employmentType !== "UNKNOWN" ? winner.employmentType : other.employmentType,
    salary: winner.salary ?? other.salary,
    postedAt: earliest(winner.postedAt, other.postedAt),
  };
}
