import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import userConfig from "../../jobfox.config.ts";
import { parseConfig, parseEnv } from "../core/config.ts";
import { storedBulletsSchema, storedSummarySchema } from "../drafting/drafter.ts";
import { createDb } from "../lib/db.ts";
import { buildTailoredResume } from "../resume/build.ts";
import { contactFromEnv, resumeFileName } from "../resume/tailor.ts";
import { storedGapReportSchema, storedValidationSchema } from "../drafting/report.ts";
import { parseResume, resumeProblems, readRules } from "../resume/rules.ts";
import { readResumeSource } from "../scoring/context.ts";

/*
 * Write a tailored resume PDF for one job from its latest draft. No model
 * call: the draft already has the bullets. Run `pnpm draft <job id>` first.
 * Without a job, write the master resume as it is, for anything not tied to a posting.
 *
 *   pnpm resume <job id>     # writes data/resumes/<Name>_Resume_<Company>.pdf
 *   pnpm resume              # writes data/resumes/<Name>_Resume.pdf
 */

const OUT_DIR = "data/resumes";

async function main(): Promise<void> {
  parseConfig(userConfig);
  const [jobId] = process.argv.slice(2);
  if (!jobId) {
    return writeMaster(
      contactFromEnv({
        RESUME_EMAIL: process.env.RESUME_EMAIL || undefined,
        RESUME_PHONE: process.env.RESUME_PHONE || undefined,
        RESUME_LINKS: process.env.RESUME_LINKS || undefined,
      }),
    );
  }
  const env = parseEnv(process.env);
  const db = createDb();

  try {
    const job = await db.job.findUnique({
      where: { id: jobId },
      include: { company: true, drafts: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
    if (!job) throw new Error("Job not found.");
    const [draft] = job.drafts;
    if (!draft) throw new Error(`No draft for this job yet. Run pnpm draft ${jobId} first.`);
    if (storedValidationSchema.safeParse(draft.validation).data?.ok === false) {
      throw new Error("This draft failed the resume rules after retries. Redraft it first.");
    }

    const parsed = parseResume(readResumeSource());
    const resume = parsed.text;
    const gapReport = storedGapReportSchema.safeParse(draft.gapReport).data;
    const tailored = await buildTailoredResume({
      resume,
      resumeBullets: parsed.bullets,
      roleCategory: gapReport?.roleCategory ?? gapReport?.analysis.roleCategory,
      bullets: storedBulletsSchema.parse(draft.bullets),
      summary: storedSummarySchema.nullable().parse(draft.summary),
      posting: job.description ?? "",
      contact: contactFromEnv(env),
    });
    const file = path.join(OUT_DIR, resumeFileName(resume, job.title, job.company.name));
    mkdirSync(OUT_DIR, { recursive: true });
    writeFileSync(file, tailored.pdf);
    console.log(
      `Wrote ${file}: ${tailored.summarized ? "tailored summary, " : ""}${tailored.replaced} rewritten bullets, ${tailored.added} new, ${tailored.pages} page(s), spacing at ${Math.round(tailored.spacing * 100)}%${tailored.dropped ? `, ${tailored.dropped} bullet(s) left out to fit` : ""}.`,
    );
  } finally {
    await db.$disconnect();
  }
}

/** The master resume, untailored: same layout and page fit, contact details added. */
async function writeMaster(contact: ReturnType<typeof contactFromEnv>): Promise<void> {
  const parsed = parseResume(readResumeSource());
  for (const problem of resumeProblems(parsed, readRules())) console.warn(`! ${problem}`);
  const resume = parsed.text;
  const built = await buildTailoredResume({
    resume,
    bullets: [],
    posting: "",
    contact,
    resumeBullets: parsed.bullets,
  });
  const file = path.join(OUT_DIR, resumeFileName(resume, "", ""));
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(file, built.pdf);
  console.log(
    `Wrote ${file}: master resume, ${built.pages} page(s), spacing at ${Math.round(built.spacing * 100)}%.`,
  );
  // The master is the resume as written, so losing a bullet to fit deserves a warning.
  if (built.dropped > 0) {
    console.warn(
      `! ${built.dropped} bullet(s) left out to fit one page (lowest priority first). Shorten something in data/resume.md to keep them.`,
    );
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
