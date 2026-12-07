import { dashIssues } from "@jobfox/pipeline/drafting/checks";
import type { DraftBullet, DraftMessage, DraftSummary } from "@jobfox/pipeline/drafting/drafter";
import {
  formatGapReport,
  type StoredGapReport,
  type StoredValidation,
} from "@jobfox/pipeline/drafting/report";
import type { GapTag } from "@jobfox/pipeline/resume/rules";
import { CopyButton } from "./CopyButton";
import { DraftForm } from "./DraftForm";

interface Draft {
  summary: DraftSummary | null;
  bullets: DraftBullet[];
  questions: string[];
  answers: string[];
  message: DraftMessage | null;
  gapReport: StoredGapReport | null;
  validation: StoredValidation | null;
  model: string;
  costUsd: number | null;
  createdAt: Date;
}

const heading = "text-sm font-semibold uppercase tracking-wide text-stone-500";

/** Tailored bullets and answers to copy into my resume and the real form. Nothing is submitted. */
export function DraftPanel({
  jobId,
  title,
  recurringGaps,
  draft,
  defaultQuestions,
}: {
  jobId: string;
  title: string;
  /** Gap tags that appear in 3 or more scored postings. */
  recurringGaps: ReadonlySet<string>;
  draft: Draft | undefined;
  defaultQuestions: string[];
}) {
  const failed = draft?.validation?.ok === false;
  return (
    <section className="space-y-5 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
      <h2 className="font-semibold">Application draft</h2>
      <DraftForm
        jobId={jobId}
        questions={draft?.questions ?? defaultQuestions}
        hasDraft={draft !== undefined}
      />

      {draft && (
        <>
          {failed && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
              <p className="font-medium">
                This draft still broke the resume rules after {draft.validation?.retries} retries,
                so no PDF is built from it.
              </p>
              <ul className="mt-1 list-disc pl-4 text-xs">
                {draft.validation?.violations.map((v) => (
                  <li key={v.field}>
                    {v.label}:{" "}
                    {[
                      ...v.blocked,
                      ...(v.dashes ? ["em or en dash"] : []),
                      ...(v.missingPhrases?.map((p) => `missing "${p}"`) ?? []),
                      ...(v.summaryFraming ? [`${v.summaryFraming} framing`] : []),
                    ].join(", ")}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {draft.summary && (
            <div>
              <div className="mb-2 flex items-center justify-between">
                <h3 className={heading}>Summary</h3>
                <CopyButton text={draft.summary.text} />
              </div>
              <p className="text-sm">{draft.summary.text}</p>
              <details className="mt-1 text-xs text-stone-500">
                <summary className="cursor-pointer">Based on</summary>
                <ul className="mt-1 list-disc space-y-1 pl-4">
                  {draft.summary.sources.map((source) => (
                    <li key={source}>{source}</li>
                  ))}
                </ul>
              </details>
              {draft.summary.issues.map((issue) => (
                <p key={issue} className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                  Check this: {issue}
                </p>
              ))}
            </div>
          )}

          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className={heading}>Resume bullets</h3>
              <CopyButton
                text={draft.bullets.map((b) => `- ${b.text}`).join("\n")}
                label="Copy all"
              />
            </div>
            <ul className="space-y-3">
              {draft.bullets.map((bullet, i) => (
                <li key={`${bullet.id ?? bullet.evidenceId ?? i}-${bullet.text}`} className="flex gap-3">
                  <div className="flex-1 text-sm">
                    <p>
                      {bullet.entry !== undefined && (
                        <span className="mr-2 rounded bg-sky-100 px-1.5 py-0.5 text-xs font-medium text-sky-800 dark:bg-sky-950 dark:text-sky-300">
                          New · {bullet.entry}
                        </span>
                      )}
                      {bullet.text}
                    </p>
                    <details className="mt-1 text-xs text-stone-500">
                      <summary className="cursor-pointer">
                        {bullet.entry === undefined ? "Original" : "Based on"}
                      </summary>
                      <p className="mt-1">{bullet.source}</p>
                    </details>
                    {bullet.issues.map((issue) => (
                      <p key={issue} className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                        Check this: {issue}
                      </p>
                    ))}
                  </div>
                  <CopyButton text={bullet.text} />
                </li>
              ))}
            </ul>
          </div>

          {draft.questions.length > 0 && (
            <div className="space-y-4">
              <h3 className={heading}>Answers</h3>
              {draft.questions.map((question, i) => {
                const answer = draft.answers[i] ?? "";
                return (
                  <div key={`${i}-${question}`}>
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-sm font-medium">{question}</p>
                      {answer && <CopyButton text={answer} />}
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">
                      {answer || <span className="text-stone-500">No answer drafted.</span>}
                    </p>
                    {/* Answers have no stored issues, so this check runs when the page renders. */}
                    {dashIssues(answer).map((issue) => (
                      <p key={issue} className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                        Check this: {issue}
                      </p>
                    ))}
                  </div>
                );
              })}
            </div>
          )}

          {draft.message && (
            <div>
              <div className="flex items-start justify-between gap-3">
                <h3 className={heading}>Message to the hiring manager</h3>
                <CopyButton text={draft.message.text} />
              </div>
              {draft.message.subject && (
                <div className="mt-1 flex items-center justify-between gap-3">
                  <p className="text-sm">
                    <span className="text-stone-500">Subject: </span>
                    <span className="font-medium">{draft.message.subject}</span>
                  </p>
                  <CopyButton text={draft.message.subject} label="Copy subject" />
                </div>
              )}
              <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">
                {draft.message.text}
              </p>
              {draft.message.issues.map((issue) => (
                <p key={issue} className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                  Check this: {issue}
                </p>
              ))}
              <p className="mt-1 text-xs text-stone-500">
                For email or LinkedIn after you apply. The subject is for email and InMail; LinkedIn
                connection requests don't have one. Fill in the bracketed parts and send it
                yourself.
              </p>
            </div>
          )}

          {draft.gapReport && (
            <GapReportSection
              report={draft.gapReport}
              recurringGaps={recurringGaps}
              markdown={formatGapReport(
                title,
                draft.gapReport,
                recurringGaps as ReadonlySet<GapTag>,
              )}
            />
          )}

          <div className="flex flex-wrap items-center gap-3 border-t border-stone-200 pt-4 dark:border-stone-800">
            {failed ? (
              <span className="text-xs text-stone-500">
                No PDF for this draft. Redraft it to try again.
              </span>
            ) : (
              <a
                href={`/jobs/${jobId}/resume.pdf`}
                className="rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-stone-300"
              >
                Download tailored resume (PDF)
              </a>
            )}
            <span className="text-xs text-stone-500">
              Your resume with the tailored summary and rewrites swapped in, as many new bullets as
              fit on one page, and matching skills listed first. Anything flagged is left out.
            </span>
          </div>

          <p className="text-xs text-stone-500">
            {draft.model} · {draft.createdAt.toLocaleString("en-US")}
            {draft.costUsd !== null && ` · ~$${draft.costUsd.toFixed(3)}`} · Review and edit before
            you use any of it.
          </p>
        </>
      )}
    </section>
  );
}

const tag =
  "rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[11px] text-stone-600 dark:bg-stone-800 dark:text-stone-400";

/** What matched, what to bridge in a phone screen and how, and the true gaps. */
function GapReportSection({
  report,
  recurringGaps,
  markdown,
}: {
  report: StoredGapReport;
  recurringGaps: ReadonlySet<string>;
  markdown: string;
}) {
  const { analysis } = report;
  const track = new Map(report.talkTracks.map((t) => [t.jdRequirement, t.interviewTalkTrack]));
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className={heading}>Gap &amp; screen prep</h3>
        <CopyButton text={markdown} label="Copy as Markdown" />
      </div>
      <p className="text-xs text-stone-500">
        Role read as <span className={tag}>{report.roleCategory ?? analysis.roleCategory}</span>
        {report.cached && " · analysis reused from the cache"}
      </p>

      {analysis.verifiedMatches.length > 0 && (
        <div>
          <p className="text-sm font-medium">Verified matches</p>
          <ul className="mt-1 space-y-1 text-sm">
            {analysis.verifiedMatches.map((m) => (
              <li key={`${m.jdRequirement}-${m.profileEvidenceId}`}>
                {m.jdRequirement}
                {m.exactJdPhrase && (
                  <span className="text-stone-500"> · “{m.exactJdPhrase}”</span>
                )}{" "}
                <span className={tag}>{m.profileEvidenceId}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {analysis.adjacentBridges.length > 0 && (
        <div>
          <p className="text-sm font-medium">Bridge in a phone screen</p>
          <ul className="mt-1 space-y-2 text-sm">
            {analysis.adjacentBridges.map((b) => (
              <li key={b.jdRequirement}>
                <span className="font-medium">{b.jdRequirement}</span>
                <span className="text-stone-500"> · closest: {b.closestProfileEquivalent}</span>
                {track.get(b.jdRequirement) && (
                  <p className="mt-0.5 italic text-stone-700 dark:text-stone-300">
                    “{track.get(b.jdRequirement)}”
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {analysis.trueGaps.length > 0 && (
        <div>
          <p className="text-sm font-medium">True gaps</p>
          <ul className="mt-1 flex flex-wrap gap-2 text-sm">
            {analysis.trueGaps.map((g) => (
              <li
                key={`${g.rawLabel}-${g.normalizedTag}`}
                className={
                  recurringGaps.has(g.normalizedTag)
                    ? "rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 dark:border-amber-800 dark:bg-amber-950"
                    : "rounded-md border border-stone-200 px-2 py-0.5 dark:border-stone-700"
                }
                title={recurringGaps.has(g.normalizedTag) ? "Shows up in 3+ postings" : undefined}
              >
                {g.rawLabel}
                {recurringGaps.has(g.normalizedTag) && (
                  <span className="ml-1 text-xs text-amber-700 dark:text-amber-400">recurring</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {analysis.rejected.length > 0 && (
        <details className="text-xs text-stone-500">
          <summary className="cursor-pointer">
            Removed by the checks ({analysis.rejected.length})
          </summary>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {analysis.rejected.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
