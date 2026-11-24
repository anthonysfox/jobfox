import { describe, expect, it } from "vitest";
import { parseConfig } from "../core/config.ts";
import type { ScorableJob } from "../scoring/prompt.ts";
import { clientReturning } from "../test/fake-anthropic.ts";
import { bulletIssues, dashIssues, messageIssues, numbersIn, summaryIssues } from "./checks.ts";
import { createDrafter } from "./drafter.ts";
import { buildEvidence, parseProfile, parseResume } from "../resume/rules.ts";
import { gateGapAnalysis } from "./gaps.ts";
import {
  buildDraftMessage,
  buildDraftSystemPrompt,
  formatGapAnalysis,
  isLikelyRecruiter,
} from "./prompt.ts";
import { parseQuestions } from "./run.ts";

const config = parseConfig({ adzuna: { searches: [{ what: "x" }] }, filters: {} }).drafting;

const resume = `# Sam Doe
## Experience
- Rebuilt the **camera dashboard** in React and TypeScript, cutting load time by 40%.
- Built a Node.js API on AWS Lambda serving 1,200 customers.`;

const profile = `- Demoed the features I built to 3 client teams.
- Accuracy: I did not own requirements gathering.`;

const facts = { resume, profile, entries: ["Experience"] };

// The same resume as written on disk, with ID markers; parseResume strips them back to `resume`.
const resumeSource = resume
  .replace("load time by 40%.", "load time by 40%. <!-- id:exp_dash priority:1 -->")
  .replace("1,200 customers.", "1,200 customers. <!-- id:exp_api priority:2 immutable -->");
const parsed = parseResume(resumeSource);
const profileSource = `## Work
- Demos: demoed the features I built to 3 client teams.

## Boundaries
- Accuracy: I did not own requirements gathering.`;
const evidence = buildEvidence(parsed, profileSource);
const idFacts = { resume: parsed.text, profile: profileSource, entries: ["Experience"] };

const job: ScorableJob = {
  companyName: "Acme",
  title: "Full Stack Engineer",
  location: "New York, NY",
  workplaceType: "HYBRID",
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  description: "React, TypeScript, AWS.",
  descriptionSource: "GREENHOUSE",
};

describe("bulletIssues", () => {
  it("accepts a rewrite whose source is in the resume, ignoring Markdown and punctuation", () => {
    const bullet = {
      text: "Cut dashboard load time 40% by rebuilding it in React and TypeScript.",
      source: "Rebuilt the camera dashboard in React and TypeScript, cutting load time by 40%",
    };
    expect(bulletIssues(bullet, facts)).toEqual([]);
  });

  it("accepts a new bullet drawn from the profile under a real entry", () => {
    const bullet = {
      text: "Demoed new features to 3 client teams.",
      source: "Demoed the features I built to 3 client teams.",
      entry: "experience",
    };
    expect(bulletIssues(bullet, facts)).toEqual([]);
  });

  it("flags a new bullet that repeats a resume bullet", () => {
    const bullet = {
      text: "Rebuilt the React and TypeScript camera dashboard, cutting its load time.",
      source: "Demoed the features I built to 3 client teams.",
      entry: "Experience",
    };
    expect(bulletIssues(bullet, facts)).toEqual([
      'It repeats a bullet already on your resume: "Rebuilt the **camera dashboard** in React and TypeScript, cutting load time by 40%."',
    ]);
  });

  it("requires rewrites to come from the resume, not the profile", () => {
    const bullet = { text: "Ran demos.", source: "Demoed the features I built to 3 client teams." };
    expect(bulletIssues(bullet, facts)).toEqual(["The source line isn't in your resume."]);
  });

  it("flags a new bullet with an unknown source or entry", () => {
    const bullet = { text: "Led a team.", source: "Led a team.", entry: "Leadership" };
    expect(bulletIssues(bullet, facts)).toEqual([
      "The source isn't in your resume or profile.",
      '"Leadership" isn\'t a section of your resume.',
    ]);
  });

  it("flags a source line that isn't in the resume", () => {
    const bullet = { text: "Led a team.", source: "Led a team of five engineers." };
    expect(bulletIssues(bullet, facts)).toEqual(["The source line isn't in your resume."]);
  });

  it("flags numbers that appear nowhere in the resume", () => {
    const bullet = {
      text: "Served 5,000 customers with a Node.js API, cutting load time by 40%.",
      source: "Built a Node.js API on AWS Lambda serving 1,200 customers.",
    };
    expect(bulletIssues(bullet, facts)).toEqual(["Numbers not in your resume or profile: 5000."]);
  });

  it("reads numbers with separators and decimals", () => {
    expect(numbersIn("1,200 users, 99.9% uptime, $3")).toEqual(["1200", "99.9", "3"]);
  });

  it('reads spelled-out counts, but not "one"', () => {
    expect(numbersIn("Six years, hundreds of clients, one of two apps")).toEqual([
      "six",
      "hundreds",
      "two",
    ]);
  });
});

describe("summaryIssues", () => {
  const dashboard =
    "Rebuilt the camera dashboard in React and TypeScript, cutting load time by 40%.";
  const demos = "Demoed the features I built to 3 client teams.";

  it("accepts sentences that each cite real lines", () => {
    expect(
      summaryIssues(
        [
          { text: "React engineer who cut dashboard load time 40%.", sources: [dashboard] },
          { text: "Demos features to 3 client teams.", sources: [demos] },
        ],
        facts,
      ),
    ).toEqual([]);
  });

  it("requires each number to come from the sentence's own sources", () => {
    // 40% is on the resume, but not in the line this sentence cites.
    expect(
      summaryIssues(
        [{ text: "Demoed to clients, cutting load time 40%.", sources: [demos] }],
        facts,
      ),
    ).toEqual(["Sentence 1 has numbers its sources don't: 40."]);
  });

  it("flags missing or unknown sources and length", () => {
    expect(
      summaryIssues(
        [
          { text: "Engineer.", sources: [] },
          { text: "word ".repeat(80), sources: ["Led a team of five."] },
        ],
        facts,
      ),
    ).toEqual([
      "Sentence 1 doesn't say what it's based on.",
      'Sentence 2 cites a line that isn\'t in your resume or profile: "Led a team of five."',
      "It's 81 words; keep it under 80.",
    ]);
  });
});

describe("dashIssues", () => {
  it.each([
    "Rebuilt the dashboard \u2014 in React.",
    "Rebuilt the dashboard\u2013in React.",
    "Rebuilt the dashboard -- in React.",
  ])("flags %s", (text) => {
    expect(dashIssues(text)).toHaveLength(1);
  });

  it("allows hyphens in compound words and date ranges", () => {
    expect(dashIssues("Built client-facing full-stack tools, January 2019 - July 2025.")).toEqual(
      [],
    );
  });

  it("runs on bullets, summaries, and messages", () => {
    const text = "Cut load time by 40% \u2014 in React.";
    expect(bulletIssues({ text, source: "x" }, facts)).toContain(dashIssues(text)[0]);
    expect(summaryIssues([{ text, sources: ["x"] }], facts)).toContain(dashIssues(text)[0]);
    expect(messageIssues({ subject: "", text }, facts)).toContain(dashIssues(text)[0]);
  });
});

describe("messageIssues", () => {
  it("accepts a short note with known numbers and flags a long one", () => {
    expect(
      messageIssues({ subject: "React role", text: "Hi [name], I cut load time by 40%." }, facts),
    ).toEqual([]);
    expect(messageIssues({ subject: "", text: "word ".repeat(151) }, facts)).toEqual([
      "It's 151 words; keep it under 150.",
    ]);
  });

  it("checks the subject's length and numbers too", () => {
    expect(
      messageIssues({ subject: `Served 9,000 users ${"word ".repeat(8)}`, text: "Hi." }, facts),
    ).toEqual([
      "The subject is 11 words; keep it under 10.",
      "Numbers not in your resume or profile: 9000.",
    ]);
  });
});

describe("parseQuestions", () => {
  it("takes one question per line and drops blanks", () => {
    expect(parseQuestions("  Why us?\n\nWhat's your stack?  \n")).toEqual([
      "Why us?",
      "What's your stack?",
    ]);
  });

  it("caps the number of questions", () => {
    expect(parseQuestions(Array.from({ length: 20 }, (_, i) => `Q${i}`).join("\n"))).toHaveLength(
      10,
    );
  });
});

describe("prompts", () => {
  const system = (voice = "", profile = profileSource) =>
    buildDraftSystemPrompt({
      parsed,
      profileEvidence: parseProfile(profile),
      profile,
      rules: { claimBoundaries: ["Never attach year counts to a technology."] },
      voice,
    });

  it("shows resume and profile lines tagged with IDs, marks immutable bullets, and hides markers", () => {
    const prompt = system();
    expect(prompt).toContain("- [exp_dash] Rebuilt the **camera dashboard**");
    expect(prompt).toContain("- [exp_api, immutable] Built a Node.js API");
    expect(prompt).toContain(
      "- [profile_demos] Demos: demoed the features I built to 3 client teams.",
    );
    expect(prompt).not.toContain("<!--");
    expect(prompt).toContain("from this list:\n- Experience\n");
  });

  it("puts claim boundaries and the profile's rules in the limits", () => {
    const limits = /<limits>([\s\S]*)<\/limits>/.exec(system())?.[1] ?? "";
    expect(limits).toContain("Never attach year counts to a technology.");
    expect(limits).toContain("I did not own requirements gathering.");
    // Rules aren't evidence, so they get no ID.
    expect(system()).not.toContain("[profile_accuracy]");
  });

  it("adds the candidate's voice when there is one, and leaves the profile out when there isn't", () => {
    expect(system("Warm, a little casual.")).toContain("<voice>\nWarm, a little casual.\n</voice>");
    expect(system()).not.toContain("<voice>");
    expect(system("", "")).not.toContain("<profile>");
  });

  it("gives the draft only verified posting phrases, plus bridges and gaps", () => {
    const analysis = gateGapAnalysis(
      {
        roleCategory: "frontend_ui",
        verifiedMatches: [
          {
            jdRequirement: "React",
            exactJdPhrase: "React, TypeScript",
            profileEvidenceId: "exp_dash",
          },
          { jdRequirement: "AWS", exactJdPhrase: "cloud-native AWS", profileEvidenceId: "exp_api" },
        ],
        adjacentBridges: [
          { jdRequirement: "Kafka", closestProfileEquivalent: "Lambda API", evidenceId: "exp_api" },
        ],
        trueGaps: [
          {
            jdRequirement: "GraphQL",
            normalizedTag: "graphql",
            rawLabel: "GraphQL",
            category: "framework",
          },
        ],
      },
      job.description ?? "",
      new Set(evidence.keys()),
    );
    const block = formatGapAnalysis(analysis);
    expect(block).toContain("Role category: frontend_ui");
    expect(block).toContain("Allowed posting phrases:\n- React, TypeScript\nAdjacent");
    expect(block).not.toContain("cloud-native AWS");
    expect(block).toContain("- Kafka (closest: Lambda API [exp_api])");
    expect(block).toContain("True gaps (don't claim these):\n- GraphQL");
    expect(buildDraftMessage(job, [], undefined, analysis)).toContain("<gap_analysis>");
  });

  it("includes the job, the fit assessment, and numbered questions", () => {
    const message = buildDraftMessage(job, ["Why us?", "Biggest project?"], {
      strengths: ["React rebuild"],
      gaps: [],
    });
    expect(message).toContain("Title: Full Stack Engineer");
    expect(message).toContain("Strengths:\n- React rebuild\nGaps:\n(none)");
    expect(message).toContain("<questions>\n1. Why us?\n2. Biggest project?\n</questions>");
  });

  it("flags jobs a recruiter likely posted", () => {
    const posted = (companyName: string, description: string) =>
      isLikelyRecruiter({ companyName, description });
    expect(posted("Zensho Agency", "Hiring Company: Confidential")).toBe(true);
    expect(posted("Acme", "We're hiring on behalf of our client, a fintech.")).toBe(true);
    expect(posted("TTG Talent Solutions", "")).toBe(true);
    expect(posted("Coast", "Our customers run fleets.")).toBe(false);
    expect(posted("Search Atlas", "")).toBe(false);
    expect(posted("Fruition Executive Search", "")).toBe(true);
    expect(buildDraftMessage({ ...job, companyName: "Zensho Agency" }, [], undefined)).toContain(
      "<poster>",
    );
    expect(buildDraftMessage(job, [], undefined)).not.toContain("<poster>");
    // Detection reads the original posting, even when the cleaned one lost the agency line.
    expect(
      buildDraftMessage(job, [], undefined, undefined, "We hire on behalf of our client."),
    ).toContain("<poster>");
  });

  it("leaves the fit assessment out for unscored jobs", () => {
    expect(buildDraftMessage(job, ["Why us?"], undefined)).not.toContain("fit_assessment");
  });
});

describe("createDrafter", () => {
  const output = {
    summary: [
      { text: " Ships React dashboards. ", evidenceIds: [" profile_demos "] },
      { text: "", evidenceIds: [] },
    ],
    rewrites: [
      {
        bulletId: "exp_dash",
        text: "  Cut dashboard load time by 40% with a React and TypeScript rebuild. ",
      },
      { bulletId: "exp_api", text: "Served 1,200 customers from a Lambda API." },
      { bulletId: "exp_ghost", text: "Mentored engineers." },
    ],
    additions: [
      {
        text: "Demoed features to 3 client teams.",
        evidenceId: "profile_demos",
        entry: "Experience",
      },
    ],
    bridgeTalkTracks: [
      {
        jdRequirement: "Kafka",
        interviewTalkTrack:
          " I haven't run Kafka in production. I built a Lambda API that handled bursts. ",
      },
    ],
    answers: [{ question: "Why do you want this job (reworded)?", answer: " Because… " }],
    message: {
      subject: " Full Stack Engineer application ",
      text: " Hi [hiring manager's name], I applied for the role and served 9,000 users. ",
    },
  };
  const drafter = (client: ReturnType<typeof clientReturning>["client"]) =>
    createDrafter({ client, facts: idFacts, systemPrompt: "SYSTEM", config, parsed, evidence });
  const respond = (data: unknown, stop_reason = "end_turn") =>
    clientReturning({ content: [{ type: "text", text: JSON.stringify(data) }], stop_reason });

  it("sends a cached system prompt with structured output and the cleaned posting", async () => {
    const { client, requests } = respond(output);
    await drafter(client)(
      { ...job, description: "React, TypeScript, AWS.\n\nBenefits:\n- Free lunch" },
      ["Why?"],
    );

    expect(requests[0]).toMatchObject({
      model: "claude-sonnet-5-5",
      system: [{ type: "text", text: "SYSTEM", cache_control: { type: "ephemeral" } }],
      output_config: { effort: "medium", format: { type: "json_schema" } },
    });
    const content = (requests[0] as { messages: { content: string }[] }).messages[0]?.content;
    expect(content).toContain("React, TypeScript, AWS.");
    expect(content).not.toContain("Free lunch");
  });

  it("resolves IDs to the lines they name and checks each part", async () => {
    const { client } = respond(output);
    const outcome = await drafter(client)(job, [
      "Why do you want this job?",
      "What's your notice period?",
    ]);

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const [rewrite, immutable, ghost, addition] = outcome.draft.bullets;
    expect(rewrite).toEqual({
      id: "exp_dash",
      text: "Cut dashboard load time by 40% with a React and TypeScript rebuild.",
      source: "Rebuilt the **camera dashboard** in React and TypeScript, cutting load time by 40%.",
      issues: [],
    });
    expect(immutable?.issues).toEqual(["exp_api is immutable, so it stays exactly as written."]);
    expect(ghost?.issues).toEqual(["exp_ghost isn't a bullet on your resume."]);
    expect(addition).toMatchObject({
      entry: "Experience",
      evidenceId: "profile_demos",
      source: "Demos: demoed the features I built to 3 client teams.",
      issues: [],
    });
    expect(outcome.draft.summary).toEqual({
      text: "Ships React dashboards.",
      sources: ["Demos: demoed the features I built to 3 client teams."],
      issues: [],
    });
    expect(outcome.draft.talkTracks).toEqual([
      {
        jdRequirement: "Kafka",
        interviewTalkTrack:
          "I haven't run Kafka in production. I built a Lambda API that handled bursts.",
      },
    ]);
    // The model answered one of two questions; the second stays empty rather than shifting.
    expect(outcome.draft.answers).toEqual(["Because…", ""]);
    expect(outcome.draft.message).toEqual({
      subject: "Full Stack Engineer application",
      text: "Hi [hiring manager's name], I applied for the role and served 9,000 users.",
      issues: ["Numbers not in your resume or profile: 9000."],
    });
  });

  it("flags a summary that cites evidence that doesn't exist", async () => {
    const { client } = respond({
      ...output,
      summary: [{ text: "Ships dashboards.", evidenceIds: ["profile_demos", "profile_made_up"] }],
    });
    const outcome = await drafter(client)(job, []);
    expect(outcome.ok && outcome.draft.summary?.issues).toEqual([
      "It cites evidence that doesn't exist: profile_made_up.",
    ]);
  });

  it("reports truncated responses", async () => {
    const { client } = clientReturning({
      content: [{ type: "text", text: '{"bullets": [' }],
      stop_reason: "max_tokens",
    });
    const outcome = await drafter(client)(job, []);
    expect(outcome).toMatchObject({ ok: false, reason: "hit max_tokens" });
  });
});
