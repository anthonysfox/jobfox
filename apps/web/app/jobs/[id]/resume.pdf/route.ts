import { parseEnv } from "@jobfox/pipeline/core/config";
import { buildTailoredResume } from "@jobfox/pipeline/resume/build";
import { contactFromEnv, resumeFileName } from "@jobfox/pipeline/resume/tailor";
import { parseResume } from "@jobfox/pipeline/resume/rules";
import { readResumeSource } from "@jobfox/pipeline/scoring/context";
import { getJob, RESUME_FILE } from "@/lib/queries";

/** The tailored resume for a job, built from its latest draft. No model call. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const found = await getJob((await params).id, { includeRecurringGaps: false });
  if (!found) return new Response("Job not found.", { status: 404 });
  if (!found.draft) return new Response("Draft this job first.", { status: 404 });
  if (found.draft.validation?.ok === false) {
    return new Response(
      "This draft still broke the resume rules after retries, so no PDF is built from it. Redraft it, or fix the flagged text.",
      { status: 409 },
    );
  }

  const parsed = parseResume(readResumeSource(RESUME_FILE));
  const resume = parsed.text;
  const { pdf } = await buildTailoredResume({
    resume,
    resumeBullets: parsed.bullets,
    roleCategory: found.draft.gapReport?.roleCategory ?? found.draft.gapReport?.analysis.roleCategory,
    bullets: found.draft.bullets,
    summary: found.draft.summary,
    posting: found.job.description ?? "",
    contact: contactFromEnv(parseEnv(process.env)),
  });
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      // attachment: some viewers save an inline PDF as "resume.pdf", ignoring the name.
      "Content-Disposition": `attachment; filename="${resumeFileName(resume, found.job.title, found.job.company.name)}"`,
      "Cache-Control": "no-store",
    },
  });
}
