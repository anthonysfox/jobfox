import Anthropic from "@anthropic-ai/sdk";
import userConfig from "../../jobfox.config.ts";
import { parseConfig, parseEnv } from "../core/config.ts";
import {
  storedBulletsSchema,
  storedMessageSchema,
  storedSummarySchema,
} from "../drafting/drafter.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { formatGapReport, storedGapReportSchema } from "../drafting/report.ts";
import { draftForJob } from "../drafting/run.ts";
import { ResumeValidationExhaustedError } from "../drafting/validate.ts";
import { createDb } from "../lib/db.ts";
import { readRules } from "../resume/rules.ts";
import { readProfile, readResumeSource, readVoice } from "../scoring/context.ts";
import { getRecurringSkillGaps } from "../scoring/gaps.ts";

/*
 * Draft tailored resume bullets and answers for one job. The dashboard's job
 * page does the same thing; this is for the terminal.
 *
 *   pnpm draft <job id>
 *   pnpm draft <job id> -q "Why do you want to work here?" -q "Describe a hard bug."
 *   pnpm draft <job id> --force    (re-run the cached gap analysis)
 */

async function main(): Promise<void> {
  const env = parseEnv(process.env);
  if (!env.ANTHROPIC_API_KEY) throw new Error("Add ANTHROPIC_API_KEY to .env to draft.");
  const [jobId] = process.argv.slice(2);
  if (!jobId || jobId.startsWith("-")) throw new Error("Usage: pnpm draft <job id> [-q question]…");
  const config = parseConfig(userConfig);
  const asked = process.argv.flatMap((arg, i, argv) => (arg === "-q" ? (argv[i + 1] ?? []) : []));
  const questions = asked.length > 0 ? asked : config.drafting.defaultQuestions;
  const db = createDb();

  try {
    console.log(`Drafting with ${config.drafting.model}…`);
    const result = await draftForJob({
      db,
      client: new Anthropic(),
      config,
      resume: readResumeSource(),
      profile: readProfile(),
      voice: readVoice(),
      rules: readRules(),
      jobId,
      questions,
      force: process.argv.includes("--force"),
    }).catch((error: unknown) => {
      if (error instanceof ResumeValidationExhaustedError) {
        for (const v of error.violations)
          console.error(
            `  ! ${v.label}: ${[
              ...v.blocked,
              ...(v.dashes ? ["dash"] : []),
              ...(v.missingPhrases?.map((p) => `missing "${p}"`) ?? []),
              ...(v.summaryFraming ? [`${v.summaryFraming} framing`] : []),
            ].join(", ")}`,
          );
        throw new Error(`${error.message} (draft ${error.savedDraftId ?? "not saved"})`);
      }
      throw error;
    });
    if (!result.ok) throw new Error(`Couldn't draft: ${result.reason}`);

    const report = storedGapReportSchema.safeParse(result.draft.gapReport).data;
    if (report) {
      const recurring = new Set(
        (await getRecurringSkillGaps(db, 3, { minFitScore: config.scoring.possibleThreshold })).map(
          (g) => g.tag,
        ),
      );
      const job = await db.job.findUniqueOrThrow({
        where: { id: jobId },
        include: { company: true },
      });
      const markdown = formatGapReport(`${job.title} at ${job.company.name}`, report, recurring);
      const file = path.join("data/reports", `${jobId}.md`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, markdown);
      console.log(`\n${markdown}\nSaved the gap report to ${file}.`);
    }

    const summary = storedSummarySchema.nullable().parse(result.draft.summary);
    if (summary) {
      console.log(`\nSummary\n  ${summary.text}`);
      for (const issue of summary.issues) console.log(`    ! ${issue}`);
    }
    console.log("\nResume bullets");
    for (const bullet of storedBulletsSchema.parse(result.draft.bullets)) {
      console.log(`  ${bullet.entry ? `+ [${bullet.entry}]` : "-"} ${bullet.text}`);
      for (const issue of bullet.issues) console.log(`    ! ${issue}`);
    }
    result.draft.questions.forEach((question, i) => {
      console.log(`\n${question}\n${result.draft.answers[i] ?? ""}`);
    });
    const message = storedMessageSchema.nullable().parse(result.draft.message);
    if (message) {
      console.log(
        `\nMessage to the hiring manager\nSubject: ${message.subject}\n\n${message.text}`,
      );
      for (const issue of message.issues) console.log(`  ! ${issue}`);
    }
    if (result.draft.costUsd !== null) console.log(`\n~$${result.draft.costUsd.toFixed(3)}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
