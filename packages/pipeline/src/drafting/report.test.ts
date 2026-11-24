import { describe, expect, it } from "vitest";
import { formatGapReport, type StoredGapReport } from "./report.ts";

const report: StoredGapReport = {
  cached: false,
  analysis: {
    roleCategory: "fullstack",
    verifiedMatches: [
      {
        jdRequirement: "React",
        exactJdPhrase: "React and TypeScript",
        profileEvidenceId: "skill_react",
      },
    ],
    adjacentBridges: [
      {
        jdRequirement: "Kafka",
        closestProfileEquivalent: "Shared rate limiting",
        evidenceId: "exp_pf_api_clients",
      },
    ],
    trueGaps: [
      {
        jdRequirement: "GraphQL",
        normalizedTag: "graphql",
        rawLabel: "GraphQL",
        category: "framework",
      },
      { jdRequirement: "Go", normalizedTag: "go_rust", rawLabel: "Go", category: "language" },
    ],
    rejected: ["\"Redis at scale\" isn't in the posting, so the draft can't use it."],
  },
  talkTracks: [
    {
      jdRequirement: "Kafka",
      interviewTalkTrack: "I haven't run Kafka in production. I built shared rate limiting.",
    },
  ],
};

describe("formatGapReport", () => {
  const markdown = formatGapReport("Engineer at Acme", report, new Set(["graphql"]));

  it("lists matches with their evidence and posting phrase", () => {
    expect(markdown).toContain('- React (posting: "React and TypeScript"), evidence `skill_react`');
  });

  it("puts each bridge's talk track under it", () => {
    expect(markdown).toContain(
      "- **Kafka**, closest: Shared rate limiting\n  - Say: I haven't run Kafka in production. I built shared rate limiting.",
    );
  });

  it("flags only recurring gaps", () => {
    expect(markdown).toContain(
      "- GraphQL (`graphql`, framework) **(recurring across 3+ postings)**",
    );
    expect(markdown).toContain("- Go (`go_rust`, language)\n");
  });

  it("shows what the checks removed", () => {
    expect(markdown).toContain("## Removed by the checks");
  });
});
