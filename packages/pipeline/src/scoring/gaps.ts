import type { PrismaClient } from "../lib/db.ts";
import type { GapTag } from "../resume/rules.ts";

export interface RecurringGap {
  tag: GapTag;
  /** Distinct postings whose score carries the tag. */
  count: number;
}

type Queryable = Pick<PrismaClient, "$queryRaw">;

/**
 * Gaps that keep coming up across postings, most frequent first: the things
 * worth learning next. Counts distinct jobs, so a job scored twice (after a
 * resume edit) counts once. "other" is left out, since it lumps unrelated gaps.
 */
export async function getRecurringSkillGaps(db: Queryable, minCount = 3): Promise<RecurringGap[]> {
  const rows = await db.$queryRaw<{ tag: GapTag; count: number }[]>`
    SELECT tag, COUNT(DISTINCT s."jobId")::int AS count
    FROM "JobScore" s
    CROSS JOIN LATERAL unnest(s."gapTags") AS tag
    WHERE tag <> 'other'
    GROUP BY tag
    HAVING COUNT(DISTINCT s."jobId") >= ${minCount}
    ORDER BY count DESC, tag`;
  return rows;
}
