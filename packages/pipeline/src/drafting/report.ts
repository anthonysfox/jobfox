import { z } from "zod";
import { ROLE_CATEGORY_ENUM, SUMMARY_FRAMING, type GapTag } from "../resume/rules.ts";
import { storedGapAnalysisSchema } from "./gaps.ts";

/** ApplicationDraft.gapReport as stored; null for drafts from before gap analysis. */
export const storedGapReportSchema = z.object({
  /** Resolved role category, surfaced at top level for diagnostics (falls back to analysis.roleCategory). */
  roleCategory: ROLE_CATEGORY_ENUM.optional(),
  analysis: storedGapAnalysisSchema,
  talkTracks: z.array(z.object({ jdRequirement: z.string(), interviewTalkTrack: z.string() })),
  cached: z.boolean().default(false),
});
export type StoredGapReport = z.output<typeof storedGapReportSchema>;

/** ApplicationDraft.validation as stored. */
export const storedValidationSchema = z.object({
  ok: z.boolean(),
  retries: z.number(),
  repaired: z.array(z.string()).default([]),
  violations: z
    .array(
      z.object({
        field: z.string(),
        label: z.string(),
        blocked: z.array(z.string()),
        dashes: z.boolean(),
        missingPhrases: z.array(z.string()).optional(),
        summaryFraming: ROLE_CATEGORY_ENUM.optional(),
      }),
    )
    .default([]),
});
export type StoredValidation = z.output<typeof storedValidationSchema>;

/**
 * The gap and screen prep report as Markdown: what matched (with the evidence
 * and the posting's exact words), what to bridge in a phone screen and how,
 * and the true gaps, flagging any that keep coming up across postings.
 */
export function formatGapReport(
  title: string,
  report: StoredGapReport,
  recurring: ReadonlySet<GapTag>,
): string {
  const { analysis, talkTracks } = report;
  const roleCategory = report.roleCategory ?? analysis.roleCategory;
  const track = new Map(talkTracks.map((t) => [t.jdRequirement, t.interviewTalkTrack]));
  const lines = [
    `# Gap & screen prep: ${title}`,
    "",
    `Role category: ${roleCategory}`,
    `Expected summary framing: ${SUMMARY_FRAMING[roleCategory].guidance}`,
    "",
  ];

  lines.push("## Verified matches", "");
  for (const m of analysis.verifiedMatches) {
    const phrase = m.exactJdPhrase ? ` (posting: "${m.exactJdPhrase}")` : "";
    lines.push(`- ${m.jdRequirement}${phrase}, evidence \`${m.profileEvidenceId}\``);
  }
  if (analysis.verifiedMatches.length === 0) lines.push("- None");

  lines.push("", "## Adjacent experience to bridge", "");
  for (const b of analysis.adjacentBridges) {
    lines.push(`- **${b.jdRequirement}**, closest: ${b.closestProfileEquivalent}`);
    const said = track.get(b.jdRequirement);
    if (said) lines.push(`  - Say: ${said}`);
  }
  if (analysis.adjacentBridges.length === 0) lines.push("- None");

  lines.push("", "## True gaps", "");
  for (const g of analysis.trueGaps) {
    const flag = recurring.has(g.normalizedTag) ? " **(recurring across 3+ postings)**" : "";
    lines.push(`- ${g.rawLabel} (\`${g.normalizedTag}\`, ${g.category})${flag}`);
  }
  if (analysis.trueGaps.length === 0) lines.push("- None");

  if (analysis.rejected.length > 0) {
    lines.push("", "## Removed by the checks", "", ...analysis.rejected.map((r) => `- ${r}`));
  }
  return `${lines.join("\n")}\n`;
}
