import { describe, expect, it } from "vitest";
import {
  buildEvidence,
  findBlockedTokens,
  GAP_TAG_ENUM,
  parseProfile,
  parseResume,
  resumeProblems,
  rulesSchema,
  stripMarkers,
  tokenPattern,
  validEvidenceIds,
} from "./rules.ts";

export const RESUME = `# Sam Doe

Emerson, NJ · github.com/samdoe

## Summary
Full-stack engineer with 6+ years building web apps.

## Technical skills
- **Frontend:** React, Next.js, Zustand
- **Languages:** TypeScript, PHP, Python

## Experience

### Independent Software Development - Emerson, NJ
**Full-Stack Engineer**, July 2025 - Present
- Built PlaylistFox, a Next.js app that syncs playlists. <!-- id:exp_pf_core priority:2 -->
- Shipped an MCP server with six typed tools. <!-- id:exp_pf_mcp priority:4 -->

### Acme - New York, NY
**Software Engineer**, January 2019 - July 2025
- Led the frontend rebuild, cutting load time from 60+ seconds to under 2. <!-- id:exp_ec_modernization priority:1 immutable -->
- Built the alert dashboard in Laravel. <!-- id:exp_ec_alert priority:3 -->
- Onboarded engineers onto the codebase.

## Certifications & education
AWS Certified Solutions Architect - Associate (SAA-C03), 2026`;

export const PROFILE = `# Profile

## Boundaries and approved framing
- Python: minimal. Do not list as a core skill.

## Acme
- Laravel caching fix: traced a cache failure to a resource loaded twice.
  - Context: the team had been stuck on it.
- **Public camera links rewrite (Laravel):** fixed multi-minute loads.
- Alert configuration dashboard (PHP/Laravel and vanilla JavaScript), used across hundreds of projects: customers set rules.
- In progress: a Java sync worker.`;

describe("parseResume", () => {
  const parsed = parseResume(RESUME);

  it("reads IDs, project, anchor, pairWith, retain, priority, and immutable from markers", () => {
    expect(parsed.bullets.map((b) => [b.id, b.priority, b.immutable])).toEqual([
      ["exp_pf_core", 2, false],
      ["exp_pf_mcp", 4, false],
      ["exp_ec_modernization", 1, true],
      ["exp_ec_alert", 3, false],
      [expect.stringMatching(/^exp_software_engineer/), expect.any(Number), false],
    ]);

    const extended = parseResume(`## Experience
### Independent
- Built PlaylistFox. <!-- id:exp_pf_core project:playlistfox anchor priority:2 -->
- Wrote API clients respecting compliance terms. <!-- id:exp_pf_api project:playlistfox priority:9 retain:"compliance terms|API clients" -->
- Modernized app. <!-- id:exp_mod project:ec priority:1 immutable pairWith:exp_flag -->
- Built flag. <!-- id:exp_flag project:ec priority:4 -->
- Ramped team onto migrated app. <!-- id:exp_onboard project:ec priority:11 after:exp_mod -->`);
    expect(extended.bullets[0]).toMatchObject({
      id: "exp_pf_core",
      project: "playlistfox",
      anchor: true,
      mustRetain: [],
    });
    expect(extended.bullets[1]).toMatchObject({
      id: "exp_pf_api",
      project: "playlistfox",
      anchor: false,
      mustRetain: ["compliance terms", "API clients"],
    });
    expect(extended.bullets[2]).toMatchObject({
      id: "exp_mod",
      pairWith: "exp_flag",
      immutable: true,
    });
    expect(extended.bullets[4]).toMatchObject({
      id: "exp_onboard",
      after: "exp_mod",
    });
    expect(extended.text).not.toContain("<!--");
  });

  it("puts unmarked bullets after every marked one in drop order", () => {
    const unmarked = parsed.bullets.at(-1);
    expect(unmarked?.marked).toBe(false);
    expect(unmarked?.priority).toBeGreaterThan(100);
  });

  it("strips markers from the text the model and the PDF see", () => {
    expect(parsed.text).not.toContain("<!--");
    expect(parsed.text).toContain("- Built the alert dashboard in Laravel.\n");
    expect(stripMarkers(RESUME)).toBe(parsed.text);
  });

  it("derives skill IDs and keeps the contact line out of the evidence", () => {
    expect(parsed.skills.map((g) => g.id)).toEqual(["skills_frontend", "skills_languages"]);
    expect(parsed.skills[0]?.items.map((i) => i.id)).toEqual([
      "skill_react",
      "skill_next_js",
      "skill_zustand",
    ]);
    const ids = parsed.evidence.map((e) => e.id);
    expect(ids).toContain("resume_summary");
    expect(ids.some((id) => id.startsWith("resume_certifications"))).toBe(true);
    expect(parsed.evidence.some((e) => e.text.includes("github.com/samdoe"))).toBe(false);
  });
});

describe("parseProfile", () => {
  const ids = parseProfile(PROFILE).map((e) => e.id);

  it("derives IDs from bold or plain labels, and joins context notes to their parent", () => {
    expect(ids).toContain("profile_laravel_caching_fix");
    expect(ids).toContain("profile_public_camera_links_rewrite");
    const caching = parseProfile(PROFILE).find((e) => e.id === "profile_laravel_caching_fix");
    expect(caching?.text).toContain("the team had been stuck on it");
  });

  it("uses the first words when a colon comes too late to be a label", () => {
    expect(ids).toContain("profile_alert_configuration_dashboard_used");
  });

  it("leaves out rules sections and unfinished work", () => {
    expect(ids.some((id) => id.includes("python"))).toBe(false);
    expect(ids.some((id) => id.includes("progress") || id.includes("java"))).toBe(false);
  });

  it("builds one set of valid IDs from the resume and profile", () => {
    const valid = validEvidenceIds(buildEvidence(parseResume(RESUME), PROFILE));
    expect(valid.has("exp_ec_alert")).toBe(true);
    expect(valid.has("profile_laravel_caching_fix")).toBe(true);
    expect(valid.has("exp_made_up")).toBe(false);
  });
});

describe("tokenPattern", () => {
  it.each(["Three.js", "ThreeJS", "three js", "three-js", "THREE.JS"])(
    "Three.js matches %s",
    (text) => {
      expect(tokenPattern("Three.js").test(`Built scenes in ${text}.`)).toBe(true);
    },
  );

  it.each([
    ["Three.js", "Threexjs"],
    ["Java", "JavaScript"],
    ["RAG", "storage"],
    ["RAG", "leverage"],
    ["Go", "Google"],
  ])("%s does not match %s", (token, text) => {
    expect(tokenPattern(token).test(`Worked with ${text} daily.`)).toBe(false);
  });

  it("matches tokens that end in symbols, like C++", () => {
    expect(tokenPattern("C++").test("Wrote C++ tools.")).toBe(true);
    expect(tokenPattern("C++").test("Wrote C tools.")).toBe(false);
  });

  it("lists every blocked token found", () => {
    const rules = rulesSchema.parse({
      blockedTokens: [
        { token: "Java", reason: "", lastReviewed: "" },
        { token: "RAG", reason: "", lastReviewed: "" },
        { token: "Kafka", reason: "", lastReviewed: "" },
      ],
    });
    expect(findBlockedTokens("Built a RAG pipeline in Java and JavaScript.", rules)).toEqual([
      "Java",
      "RAG",
    ]);
  });
});

describe("resumeProblems", () => {
  const rules = (blocked: string[], requiredHeaders: string[] = []) =>
    rulesSchema.parse({
      blockedTokens: blocked.map((token) => ({ token, reason: "", lastReviewed: "" })),
      requiredHeaders,
    });

  it("passes a resume whose immutable bullets avoid blocked words and that has its headers", () => {
    expect(
      resumeProblems(
        parseResume(RESUME),
        rules(["Python", "Laravel"], ["Independent Software Development - Emerson, NJ"]),
      ),
    ).toEqual([]);
  });

  it("flags a blocked word in an immutable bullet, since no retry could fix it", () => {
    expect(resumeProblems(parseResume(RESUME), rules(["frontend"]))).toEqual([
      "Immutable bullet exp_ec_modernization uses blocked words: frontend.",
    ]);
  });

  it("flags a missing required header", () => {
    const renamed = RESUME.replace(
      "Independent Software Development - Emerson, NJ",
      "Independent Software Development (PlaylistFox) - Emerson, NJ",
    );
    expect(
      resumeProblems(
        parseResume(renamed),
        rules([], ["Independent Software Development - Emerson, NJ"]),
      ),
    ).toEqual([
      'The resume needs the exact header "Independent Software Development - Emerson, NJ".',
    ]);
  });

  it("flags invalid or cyclic after dependencies", () => {
    const cyclic = parseResume(`## Experience
### Acme
- First bullet. <!-- id:a after:b -->
- Second bullet. <!-- id:b after:a -->
- Third bullet. <!-- id:c after:nonexistent -->`);
    const found = resumeProblems(cyclic, rules([]));
    expect(found.some((p) => p.includes("cycle"))).toBe(true);
    expect(found.some((p) => p.includes('after:"nonexistent"'))).toBe(true);
  });
});

describe("GAP_TAG_ENUM", () => {
  it("accepts known tags and rejects synonyms", () => {
    expect(GAP_TAG_ENUM.safeParse("graphql").success).toBe(true);
    expect(GAP_TAG_ENUM.safeParse("GraphQL APIs").success).toBe(false);
  });
});
