import { Prisma, type PrismaClient } from "../lib/db.ts";
import type { GapTag } from "../resume/rules.ts";

export interface RecurringGap {
  tag: GapTag;
  /** Distinct postings whose score carries the tag. */
  count: number;
}

export interface RecurringGapFilters {
  /** Only count scores at or above this fitScore (e.g. possibleThreshold), so weak fits don't skew gaps. */
  minFitScore?: number;
  /** Only count scores from this scoring prompt hash. */
  resumeHash?: string;
}

type Queryable = Pick<PrismaClient, "$queryRaw">;

/**
 * Gaps that keep coming up across postings, most frequent first: the things
 * worth learning next. Counts distinct jobs, so a job scored twice (after a
 * resume edit) counts once. "other" is left out, since it lumps unrelated gaps.
 */
export async function getRecurringSkillGaps(
  db: Queryable,
  minCount = 3,
  filters: RecurringGapFilters = {},
): Promise<RecurringGap[]> {
  const conditions = [Prisma.sql`tag <> 'other'`];
  if (filters.minFitScore !== undefined) {
    conditions.push(Prisma.sql`s."fitScore" >= ${filters.minFitScore}`);
  }
  if (filters.resumeHash !== undefined) {
    conditions.push(Prisma.sql`s."resumeHash" = ${filters.resumeHash}`);
  }
  const where = Prisma.join(conditions, " AND ");
  const rows = await db.$queryRaw<{ tag: GapTag; count: number }[]>`
    SELECT tag, COUNT(DISTINCT s."jobId")::int AS count
    FROM "JobScore" s
    CROSS JOIN LATERAL unnest(s."gapTags") AS tag
    WHERE ${where}
    GROUP BY tag
    HAVING COUNT(DISTINCT s."jobId") >= ${minCount}
    ORDER BY count DESC, tag`;
  return rows;
}
