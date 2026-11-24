import { describe, expect, it } from "vitest";
import { createDb } from "../lib/db.ts";
import { getRecurringSkillGaps } from "./gaps.ts";

class Rollback extends Error {}

// Needs Postgres: DB_TESTS=1 pnpm test. Everything runs in a transaction that's rolled back.
describe.skipIf(!process.env.DB_TESTS)("getRecurringSkillGaps", () => {
  it("counts tags across distinct jobs, skips 'other', and applies the minimum", async () => {
    const db = createDb();
    let result: Awaited<ReturnType<typeof getRecurringSkillGaps>> = [];
    try {
      await db.$transaction(async (tx) => {
        // Existing rows would change the counts, so start from an empty table inside the transaction.
        await tx.jobScore.deleteMany({});
        const company = await tx.company.create({
          data: { name: "Gap Test Co", normalizedName: `gap-test-${Date.now()}` },
        });
        const tagsPerJob = [
          ["graphql", "other"],
          ["graphql", "python"],
          ["graphql", "other"],
          ["python", "other"],
        ];
        for (const [i, gapTags] of tagsPerJob.entries()) {
          const job = await tx.job.create({
            data: {
              dedupeKey: `gap-test-${Date.now()}-${i}`,
              companyId: company.id,
              title: "Engineer",
              applyUrl: "https://example.com",
            },
          });
          const score = {
            jobId: job.id,
            model: "m",
            similarity: 0,
            fitScore: 50,
            summary: "",
            strengths: [],
            gaps: [],
            gapTags,
          };
          await tx.jobScore.create({ data: { ...score, resumeHash: "a" } });
          // A second score for the same job (after a resume edit) doesn't double count.
          await tx.jobScore.create({ data: { ...score, resumeHash: "b" } });
        }
        result = await getRecurringSkillGaps(tx, 2);
        throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    } finally {
      await db.$disconnect();
    }
    expect(result).toEqual([
      { tag: "graphql", count: 3 },
      { tag: "python", count: 2 },
    ]);
  });
});
