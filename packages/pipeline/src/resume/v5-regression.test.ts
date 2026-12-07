import { describe, expect, it } from "vitest";
import { formatGapAnalysis } from "../drafting/prompt.ts";
import { formatGapReport, type StoredGapReport } from "../drafting/report.ts";
import {
  assertValid,
  MAX_RETRIES,
  MissingRequiredPhraseError,
  ResumeValidationExhaustedError,
  SummaryFramingError,
  validateWithRetries,
} from "../drafting/validate.ts";
import { clientReturningSequence, jsonMessage } from "../test/fake-anthropic-sequence.ts";
import { buildDropPlan, buildTailoredResume, MIN_SPACING } from "./build.ts";
import {
  SCALR_GAP_ANALYSIS,
  SCALR_JD,
  SCALR_RESUME_SOURCE,
  SCALR_V4_BAD_DRAFT as SCALR_BAD_V4_DRAFT,
} from "./fixtures/scalr.ts";
import { renderResumePdf } from "./render.ts";
import {
  parseResume,
  ROLE_CATEGORIES,
  rulesSchema,
  SKILLS_ORDER,
  type RoleCategory,
} from "./rules.ts";
import { tailorResume } from "./tailor.ts";

const parsed = parseResume(SCALR_RESUME_SOURCE);
const rules = rulesSchema.parse({});
const facts = {
  resume: parsed.text,
  profile: "",
  entries: [
    "Full-Stack Engineer, July 2025 - Present",
    "Software Engineer, January 2019 - July 2025",
  ],
};

function bulletsUnder(markdown: string, heading: string): string[] {
  const start = markdown.indexOf(heading);
  if (start === -1) return [];
  const rest = markdown.slice(start + heading.length);
  const nextSection = rest.search(/\n### |\n## /);
  const block = nextSection === -1 ? rest : rest.slice(0, nextSection);
  return block
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2));
}

const badSummary = SCALR_BAD_V4_DRAFT.summary ?? { text: "", sources: [], issues: [] };
const jobfoxBullet = SCALR_BAD_V4_DRAFT.bullets.find((b) => b.id === "exp_jobfox_pipeline");

describe("v5 regression: Scalr Forward Deployed Engineer fixture", () => {
  it("1. Grouping: places exp_pf_core first, keeps PlaylistFox contiguous, and never interleaves JobFox", () => {
    const { markdown } = tailorResume({
      resume: parsed.text,
      resumeBullets: parsed.bullets,
      bullets: SCALR_BAD_V4_DRAFT.bullets,
      posting: SCALR_JD,
      roleCategory: "forward_deployed",
    });

    const independent = bulletsUnder(markdown, "### Independent Software Development - Emerson, NJ");
    expect(independent).toHaveLength(6);

    // Anchor bullet introducing PlaylistFox must be first in Independent.
    expect(independent[0]).toContain("Built PlaylistFox (playlistfox.com)");

    // All 5 PlaylistFox bullets are contiguous (indices 0..4), JobFox is last (index 5).
    const jobfoxIndex = independent.findIndex((b) => b.includes("data pipeline"));
    expect(jobfoxIndex).toBe(5);
    expect(independent.slice(0, 5).some((b) => b.includes("data pipeline"))).toBe(false);
    // Rewritten PlaylistFox bullets come after the anchor in score order, ahead of untouched semantic search.
    expect(independent[1]).toContain("Vercel AI SDK");
    expect(independent[2]).toContain("MCP server");
    expect(independent[3]).toContain("Spotify, MusicBrainz, and Last.fm");
    expect(independent[4]).toContain("semantic track search");
  });

  it("2. Pairing: moves exp_ec_feature_flag to immediately follow exp_ec_modernization", () => {
    const { markdown } = tailorResume({
      resume: parsed.text,
      resumeBullets: parsed.bullets,
      bullets: SCALR_BAD_V4_DRAFT.bullets,
      posting: SCALR_JD,
      roleCategory: "forward_deployed",
    });

    const earthcam = bulletsUnder(markdown, "### EarthCam - Upper Saddle River, NJ");
    const modIndex = earthcam.findIndex((b) => b.includes("Led the frontend modernization"));
    const flagIndex = earthcam.findIndex((b) =>
      b.includes("feature flags to roll out rebuilt enterprise apps"),
    );
    expect(modIndex).toBeGreaterThanOrEqual(0);
    expect(flagIndex).toBe(modIndex + 1);
  });

  it("3. Orphan guard: truncation that would drop an anchor drops the entire project instead", async () => {
    // Construct a project whose anchor has a higher drop priority number (drops sooner) than its child.
    const orphanSource = SCALR_RESUME_SOURCE.replace(
      "<!-- id:exp_pf_core project:playlistfox anchor priority:2 -->",
      "<!-- id:exp_pf_core project:playlistfox anchor priority:99 -->",
    );
    const orphanParsed = parseResume(orphanSource);

    // First step of buildDropPlan picks priority 99 (exp_pf_core, anchor) while 4 non-anchor PlaylistFox
    // bullets survive -> must drop the entire playlistfox project atomically, never orphaning children.
    const plan = buildDropPlan(orphanParsed.bullets);
    const firstStep = plan[0] ?? [];
    const playlistFoxTexts = orphanParsed.bullets
      .filter((b) => b.project === "playlistfox")
      .map((b) => b.text);
    for (const text of playlistFoxTexts) {
      expect(firstStep).toContain(text);
    }

    // Force an actual page overflow so buildTailoredResume triggers truncation.
    let overflowing = orphanSource;
    for (
      let lines = 12;
      (await renderResumePdf(parseResume(overflowing).text, { spacing: MIN_SPACING })).pages < 2;
      lines++
    ) {
      const filler = Array.from(
        { length: lines },
        (_, i) => `- Filler item ${i}. <!-- id:filler_${i} priority:1 immutable -->`,
      ).join("\n");
      overflowing = `${orphanSource}\n\n## Projects\n${filler}`;
    }
    const overParsed = parseResume(overflowing);
    const built = await buildTailoredResume({
      resume: overParsed.text,
      resumeBullets: overParsed.bullets,
      bullets: [],
      posting: SCALR_JD,
      roleCategory: "forward_deployed",
    });
    expect(built.pages).toBe(1);
    const remainingIndependent = bulletsUnder(
      built.markdown,
      "### Independent Software Development - Emerson, NJ",
    );
    // None of the non-anchor PlaylistFox bullets may survive without exp_pf_core.
    expect(remainingIndependent.some((b) => b.includes("PlaylistFox"))).toBe(false);
    expect(remainingIndependent.some((b) => b.includes("Vercel AI SDK"))).toBe(false);
    expect(remainingIndependent.some((b) => b.includes("MCP"))).toBe(false);
    expect(remainingIndependent.some((b) => b.includes("semantic track search"))).toBe(false);
    expect(remainingIndependent.some((b) => b.includes("Spotify"))).toBe(false);
  });

  it("4. mustRetain: throws MissingRequiredPhraseError, never patches text, and exhausts with rejected draft", async () => {
    // Direct assertion throws MissingRequiredPhraseError naming bullet ID and missing phrase.
    const directError = (() => {
      try {
        assertValid(SCALR_BAD_V4_DRAFT, rules, { resumeBullets: parsed.bullets });
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(directError).toBeInstanceOf(MissingRequiredPhraseError);
    const message = (directError as MissingRequiredPhraseError).message;
    expect(message).toContain("exp_jobfox_pipeline");
    expect(message).toContain("job-market");
    expect(message).toContain("exp_pf_api_clients");
    expect(message).toContain("compliance terms");

    // Isolate the JobFox bullet with "job-market" stripped and fail both retry attempts.
    expect(jobfoxBullet).toBeDefined();
    if (!jobfoxBullet) return;
    const missingJobMarket = {
      ...SCALR_BAD_V4_DRAFT,
      summary: {
        ...badSummary,
        text: "Customer-facing full-stack engineer with 6+ years building enterprise web applications.",
      },
      bullets: [jobfoxBullet],
    };
    const { client, requests } = clientReturningSequence([
      jsonMessage({
        text: "Designed a scalable data pipeline (TypeScript, Node.js, PostgreSQL) that ingests postings.",
      }),
      jsonMessage({
        text: "Built a multi-source data pipeline (TypeScript, Node.js, PostgreSQL) with LLM evaluation.",
      }),
    ]);

    const exhausted = await validateWithRetries(missingJobMarket, {
      client,
      model: "claude-haiku-5-5",
      rules,
      facts,
      resumeBullets: parsed.bullets,
      roleCategory: "forward_deployed",
    }).catch((e: unknown) => e);

    expect(requests).toHaveLength(MAX_RETRIES);
    // Retry prompt must explicitly call out the missing phrase.
    const firstRetryContent = (requests[0] as { messages: { content: string }[] }).messages[0]
      ?.content;
    expect(firstRetryContent).toContain("job-market");

    expect(exhausted).toBeInstanceOf(ResumeValidationExhaustedError);
    const err = exhausted as ResumeValidationExhaustedError;
    expect(err.retries).toBe(MAX_RETRIES);
    // Never patched in programmatically: rejected draft still holds the last model output without "job-market".
    expect(err.draft.bullets[0]?.text).toBe(
      "Built a multi-source data pipeline (TypeScript, Node.js, PostgreSQL) with LLM evaluation.",
    );
    expect(err.draft.bullets[0]?.text.toLowerCase()).not.toContain("job-market");
    expect(err.violations).toEqual([
      {
        field: "bullet:0",
        label: "exp_jobfox_pipeline",
        blocked: [],
        dashes: false,
        missingPhrases: ["job-market"],
      },
    ]);
  });

  it("5. Whitespace: mustRetain passes when a required phrase wraps across a line break", () => {
    const wrapped = {
      ...SCALR_BAD_V4_DRAFT,
      summary: {
        ...badSummary,
        text: "Customer-facing full-stack engineer with 6+ years building enterprise web applications.",
      },
      bullets: [
        {
          id: "exp_pf_api_clients",
          text: "Wrote resilient API clients shaped around each API's storage and AI-use compliance\n  terms.",
          source:
            "Wrote resilient Spotify, MusicBrainz, and Last.fm API clients with shared rate limiting, exponential backoff, and Retry-After handling, shaping the data model around each API's storage and AI-use compliance terms.",
          issues: [],
        },
        {
          id: "exp_jobfox_pipeline",
          text: "Designed a JOB-MARKET\n data pipeline in TypeScript and PostgreSQL.",
          source:
            "Designed a job-market data pipeline (TypeScript, Node.js, PostgreSQL) that ingests and normalizes postings from multiple sources and scores role alignment against a structured profile using LLM evaluation.",
          issues: [],
        },
      ],
    };

    expect(() => {
      assertValid(wrapped, rules, {
        resumeBullets: parsed.bullets,
        roleCategory: "forward_deployed",
      });
    }).not.toThrow();
  });

  it("6. Summary framing: validates every roleCategory and retries on a non-matching opening", async () => {
    const goodSummaries: Record<RoleCategory, string> = {
      frontend_ui: "Frontend-focused full-stack engineer with 6+ years building enterprise web apps.",
      fullstack: "Full-stack software engineer with 6+ years building enterprise web apps.",
      ai_llm: "Full-stack engineer shipping LLM features with 6+ years building web applications.",
      forward_deployed:
        "Customer-facing full-stack engineer with 6+ years delivering enterprise web applications.",
      product: "Product-minded full-stack engineer with 6+ years building enterprise web apps.",
    };
    const badSummaries: Record<RoleCategory, string> = {
      frontend_ui: "Full-stack software engineer with 6+ years building enterprise web apps.",
      fullstack: "Backend systems specialist with 6+ years building web apps.",
      ai_llm: "Full-stack software engineer with 6+ years building enterprise web apps.",
      forward_deployed: badSummary.text,
      product: "Full-stack software engineer with 6+ years building enterprise web apps.",
    };

    for (const roleCategory of ROLE_CATEGORIES) {
      const validDraft = {
        ...SCALR_BAD_V4_DRAFT,
        summary: { ...badSummary, text: goodSummaries[roleCategory] },
        bullets: [],
      };
      expect(() => {
        assertValid(validDraft, rules, { roleCategory });
      }).not.toThrow();

      const invalidDraft = {
        ...SCALR_BAD_V4_DRAFT,
        summary: { ...badSummary, text: badSummaries[roleCategory] },
        bullets: [],
      };
      expect(() => {
        assertValid(invalidDraft, rules, { roleCategory });
      }).toThrow(SummaryFramingError);

      // Verify throw-and-retry repairs the summary to match the role category framing.
      const { client, requests } = clientReturningSequence([
        jsonMessage({ text: goodSummaries[roleCategory] }),
      ]);
      const { draft: repaired, record } = await validateWithRetries(invalidDraft, {
        client,
        model: "claude-haiku-5-5",
        rules,
        facts,
        roleCategory,
      });
      expect(requests).toHaveLength(1);
      expect(record).toMatchObject({ ok: true, retries: 1, repaired: ["summary"] });
      expect(repaired.summary?.text).toBe(goodSummaries[roleCategory]);
    }
  });

  it("7. Skills order: renders categories strictly in SKILLS_ORDER for every roleCategory", () => {
    const skillCategories = (markdown: string) =>
      [...markdown.matchAll(/^- \*\*([^:*]+):\*\*/gm)].map((m) => m[1]);

    for (const roleCategory of ROLE_CATEGORIES) {
      const { markdown } = tailorResume({
        resume: parsed.text,
        resumeBullets: parsed.bullets,
        bullets: [],
        posting: SCALR_JD,
        roleCategory,
      });
      const expected = SKILLS_ORDER[roleCategory].filter((cat) =>
        SCALR_RESUME_SOURCE.includes(`**${cat}:**`),
      );
      expect(skillCategories(markdown)).toEqual(expected);
    }

    // Explicit Scalr check: Data & Cloud is position 2, Languages is position 4, Frontend last.
    const { markdown } = tailorResume({
      resume: parsed.text,
      resumeBullets: parsed.bullets,
      bullets: [],
      posting: SCALR_JD,
      roleCategory: "forward_deployed",
    });
    expect(skillCategories(markdown)).toEqual([
      "Backend & APIs",
      "Data & Cloud",
      "AI & Practices",
      "Languages",
      "Frontend",
    ]);
  });

  it("writes the resolved roleCategory into the Gap & Screen Prep Report output bundle", () => {
    const report: StoredGapReport = {
      roleCategory: "forward_deployed",
      cached: false,
      analysis: {
        roleCategory: "forward_deployed",
        verifiedMatches: [],
        adjacentBridges: [],
        trueGaps: [],
        rejected: [],
      },
      talkTracks: [],
    };
    const md = formatGapReport("Forward Deployed Engineer at Scalr", report, new Set());
    expect(md).toContain("Role category: forward_deployed");
    expect(md).toContain("Expected summary framing:");
  });

  it("enforces after:<id> before pairWith so onboarding never precedes modernization", () => {
    // Simulate EarthCam with alert dashboard #1 and onboarding #2 (rewritten ahead of immutable modernization).
    const featureFlag = SCALR_BAD_V4_DRAFT.bullets.find((b) => b.id === "exp_ec_feature_flag");
    if (!featureFlag) throw new Error("missing exp_ec_feature_flag fixture");
    const bullets = [
      {
        id: "exp_ec_alert_dashboard",
        text: "Engineered the client-facing alert dashboard across hundreds of projects.",
        source:
          "Engineered the client-facing alert configuration dashboard in Laravel and JavaScript, used across hundreds of construction projects, where customers configured notifications for AI-detected job site events, time windows, recipient routing, and product upgrade paths.",
        issues: [],
      },
      {
        id: "exp_ec_onboarding",
        text: "Ramped the wider engineering team onto the migrated React and TypeScript codebase and demoed shipped features to clients.",
        source:
          "Ramped the wider engineering team onto the migrated React and TypeScript codebase, onboarded incoming developers onto the team's Laravel services, and demoed shipped features to clients and other departments.",
        issues: [],
      },
      featureFlag,
    ];

    const { markdown } = tailorResume({
      resume: parsed.text,
      resumeBullets: parsed.bullets,
      bullets,
      posting: SCALR_JD,
      roleCategory: "forward_deployed",
    });

    const earthcam = bulletsUnder(markdown, "### EarthCam - Upper Saddle River, NJ");
    const alertIdx = earthcam.findIndex((b) => b.includes("client-facing alert dashboard"));
    const modIdx = earthcam.findIndex((b) => b.includes("Led the frontend modernization"));
    const flagIdx = earthcam.findIndex((b) => b.includes("feature flags to roll out rebuilt"));
    const onboardIdx = earthcam.findIndex((b) => b.includes("migrated React and TypeScript"));

    expect(alertIdx).toBe(0);
    expect(modIdx).toBe(1);
    expect(flagIdx).toBe(2);
    expect(onboardIdx).toBe(3);
  });

  it("enforces summaryMustRetain (role-scoped and whenContains) via throw-and-retry", async () => {
    const summaryRules = rulesSchema.parse({
      summaryMustRetain: [
        {
          phrase: "AWS Certified Solutions Architect - Associate",
          roleCategories: ["forward_deployed", "fullstack", "ai_llm"],
        },
        {
          phrase: "music web app",
          whenContains: "PlaylistFox",
        },
      ],
    });

    const baseSummary = SCALR_BAD_V4_DRAFT.summary;
    if (!baseSummary) throw new Error("missing summary fixture");

    const droppedBoth = {
      ...SCALR_BAD_V4_DRAFT,
      summary: {
        ...baseSummary,
        text: "Customer-facing full-stack engineer with 6+ years building enterprise web applications. Built PlaylistFox in Next.js and PostgreSQL with an MCP server.",
      },
      bullets: [],
    };

    // On forward_deployed, both AWS cert and "music web app" (triggered by PlaylistFox) are required.
    const err = (() => {
      try {
        assertValid(droppedBoth, summaryRules, { roleCategory: "forward_deployed" });
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(MissingRequiredPhraseError);
    expect((err as MissingRequiredPhraseError).message).toContain(
      "AWS Certified Solutions Architect - Associate",
    );
    expect((err as MissingRequiredPhraseError).message).toContain("music web app");

    // On frontend_ui without mentioning PlaylistFox, neither conditional rule fires.
    const frontendOnly = {
      ...SCALR_BAD_V4_DRAFT,
      summary: {
        ...baseSummary,
        text: "Frontend-focused full-stack engineer with 6+ years building enterprise React applications.",
      },
      bullets: [],
    };
    expect(() => {
      assertValid(frontendOnly, summaryRules, { roleCategory: "frontend_ui" });
    }).not.toThrow();

    // Retry repairs the summary to restore both phrases (including across a line break).
    const { client, requests } = clientReturningSequence([
      jsonMessage({
        text: "Customer-facing full-stack engineer with 6+ years building enterprise web applications. Built PlaylistFox, a music\n web app, in Next.js and PostgreSQL. AWS Certified Solutions Architect - Associate.",
      }),
    ]);
    const { draft: repaired, record } = await validateWithRetries(droppedBoth, {
      client,
      model: "claude-haiku-5-5",
      rules: summaryRules,
      facts,
      roleCategory: "forward_deployed",
    });
    expect(requests).toHaveLength(1);
    const retryPrompt = (requests[0] as { messages: { content: string }[] }).messages[0]?.content;
    // Supporting resume lines (like Certifications) are passed to repairText even if uncited.
    expect(retryPrompt).toContain("AWS Certified Solutions Architect - Associate");
    expect(retryPrompt).toContain("under 80 words");
    expect(record).toMatchObject({ ok: true, retries: 1, repaired: ["summary"] });
    expect(repaired.summary?.text).toContain("AWS Certified Solutions Architect - Associate");

    // Pass 2 prompt surfaces applicable summaryMustRetain rules upfront.
    const fdeBlock = formatGapAnalysis(SCALR_GAP_ANALYSIS, summaryRules.summaryMustRetain);
    expect(fdeBlock).toContain('Include "AWS Certified Solutions Architect - Associate".');
    expect(fdeBlock).toContain('Include "music web app" whenever mentioning "PlaylistFox".');
    const feBlock = formatGapAnalysis(
      { ...SCALR_GAP_ANALYSIS, roleCategory: "frontend_ui" },
      summaryRules.summaryMustRetain,
    );
    expect(feBlock).not.toContain("AWS Certified Solutions Architect - Associate");
    expect(feBlock).toContain('Include "music web app" whenever mentioning "PlaylistFox".');

    // Stray space in "Playlist Fox" still triggers whenContains: "PlaylistFox",
    // and an en-dash in the AWS cert is caught as a dash issue rather than a spurious missing phrase.
    const spacedAndEnDash = {
      ...SCALR_BAD_V4_DRAFT,
      summary: {
        ...baseSummary,
        text: "Customer-facing full-stack engineer with 6+ years building apps. Built Playlist Fox in Next.js. AWS Certified Solutions Architect \u2013 Associate.",
      },
      bullets: [],
    };
    const spacedErr = (() => {
      try {
        assertValid(spacedAndEnDash, summaryRules, { roleCategory: "forward_deployed" });
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(spacedErr).toBeInstanceOf(MissingRequiredPhraseError);
    const spacedViolation = (spacedErr as MissingRequiredPhraseError).violations[0];
    expect(spacedViolation?.dashes).toBe(true);
    expect(spacedViolation?.missingPhrases).toEqual(["music web app"]);
  });
});
