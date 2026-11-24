import { describe, expect, it } from "vitest";
import type { PrismaClient } from "../lib/db.ts";
import type { ScorableJob } from "../scoring/prompt.ts";
import { clientReturningSequence, jsonMessage } from "../test/fake-anthropic-sequence.ts";
import {
  allowedJdPhrases,
  analyzeGaps,
  type GapAnalysisOutput,
  gapTagsOf,
  gateGapAnalysis,
  getOrCreateGapAnalysis,
} from "./gaps.ts";

const RAW_JD = `We need someone who can build
REST   APIs in Node.js
and ship React and
TypeScript features.

Benefits:
- Unlimited PTO

Acme is an equal opportunity employer.`;

const VALID = new Set(["exp_pf_core", "skill_react", "profile_laravel_caching_fix"]);

const output: GapAnalysisOutput = {
  roleCategory: "fullstack",
  verifiedMatches: [
    // Spans a line break and extra spaces in the posting: still verbatim.
    {
      jdRequirement: "REST APIs",
      exactJdPhrase: "REST APIs in Node.js",
      profileEvidenceId: "exp_pf_core",
    },
    {
      jdRequirement: "React",
      exactJdPhrase: "React and TypeScript",
      profileEvidenceId: "skill_react",
    },
    // Not in the posting.
    {
      jdRequirement: "Caching",
      exactJdPhrase: "Redis caching at scale",
      profileEvidenceId: "profile_laravel_caching_fix",
    },
    // Evidence that doesn't exist.
    { jdRequirement: "GraphQL", exactJdPhrase: "GraphQL", profileEvidenceId: "exp_made_up" },
  ],
  adjacentBridges: [
    {
      jdRequirement: "Kafka",
      closestProfileEquivalent: "Shared rate limiting",
      evidenceId: "exp_nope",
    },
  ],
  trueGaps: [
    { jdRequirement: "Python", normalizedTag: "python", rawLabel: "Python", category: "language" },
  ],
};

describe("gateGapAnalysis", () => {
  const gated = gateGapAnalysis(output, RAW_JD, VALID);

  it("keeps phrases that are verbatim once whitespace is normalized, across line breaks", () => {
    expect(allowedJdPhrases(gated)).toEqual(["REST APIs in Node.js", "React and TypeScript"]);
  });

  it("strips a phrase that isn't in the posting but keeps the match", () => {
    const caching = gated.verifiedMatches.find((m) => m.jdRequirement === "Caching");
    expect(caching?.exactJdPhrase).toBe("");
    expect(gated.rejected).toContain(
      `"Redis caching at scale" isn't in the posting, so the draft can't use it.`,
    );
  });

  it("turns a match with made-up evidence into a gap", () => {
    expect(gated.verifiedMatches.some((m) => m.jdRequirement === "GraphQL")).toBe(false);
    expect(gated.trueGaps.map((g) => g.jdRequirement)).toEqual(["Python", "GraphQL"]);
    expect(gated.rejected.some((r) => r.includes("exp_made_up"))).toBe(true);
  });

  it("clears an invalid evidence ID on a bridge", () => {
    expect(gated.adjacentBridges[0]?.evidenceId).toBe("");
  });

  it("collects the gap tags", () => {
    expect(gapTagsOf(gated)).toEqual(["python", "other"]);
  });
});

const job: ScorableJob = {
  companyName: "Acme",
  title: "Full-Stack Engineer",
  location: "Remote",
  workplaceType: "REMOTE",
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  description: RAW_JD,
  descriptionSource: "GREENHOUSE",
};

describe("analyzeGaps", () => {
  it("sends the cleaned posting with a cached system prompt, and checks against the raw one", async () => {
    const { client, requests } = clientReturningSequence([jsonMessage(output)]);
    const outcome = await analyzeGaps(
      { client, model: "claude-haiku-5-5", systemPrompt: "SYSTEM", validIds: VALID },
      job,
    );
    expect(outcome.ok && allowedJdPhrases(outcome.result)).toEqual([
      "REST APIs in Node.js",
      "React and TypeScript",
    ]);
    const request = requests[0] as {
      model: string;
      system: { cache_control?: unknown }[];
      messages: { content: string }[];
    };
    expect(request.model).toBe("claude-haiku-5-5");
    expect(request.system[0]?.cache_control).toEqual({ type: "ephemeral" });
    expect(request.messages[0]?.content).toContain("REST APIs in Node.js");
    expect(request.messages[0]?.content).not.toMatch(/PTO|equal opportunity/);
  });
});

describe("getOrCreateGapAnalysis", () => {
  function fakeDb() {
    const rows = new Map<string, { result: unknown }>();
    const key = (w: { jobId: string; promptHash: string; model: string }) =>
      `${w.jobId}|${w.promptHash}|${w.model}`;
    const db = {
      gapAnalysis: {
        findUnique: ({ where }: { where: { jobId_promptHash_model: Parameters<typeof key>[0] } }) =>
          Promise.resolve(rows.get(key(where.jobId_promptHash_model)) ?? null),
        upsert: ({
          where,
          create,
        }: {
          where: { jobId_promptHash_model: Parameters<typeof key>[0] };
          create: { result: unknown };
        }) => {
          rows.set(key(where.jobId_promptHash_model), { result: create.result });
          return Promise.resolve(create);
        },
      },
    };
    return { db: db as unknown as PrismaClient, rows };
  }

  it("reuses a cached result unless forced", async () => {
    const { db, rows } = fakeDb();
    const { client, requests } = clientReturningSequence([
      jsonMessage(output),
      jsonMessage(output),
    ]);
    const options = {
      db,
      client,
      jobId: "job1",
      job,
      model: "m",
      systemPrompt: "S",
      validIds: VALID,
    };

    const first = await getOrCreateGapAnalysis(options);
    expect(first.ok && first.cached).toBe(false);
    expect(rows.size).toBe(1);

    const second = await getOrCreateGapAnalysis(options);
    expect(second.ok && second.cached).toBe(true);
    expect(requests).toHaveLength(1);

    const forced = await getOrCreateGapAnalysis({ ...options, force: true });
    expect(forced.ok && forced.cached).toBe(false);
    expect(requests).toHaveLength(2);
  });

  it("runs again when the prompt changes", async () => {
    const { db } = fakeDb();
    const { client, requests } = clientReturningSequence([
      jsonMessage(output),
      jsonMessage(output),
    ]);
    const options = { db, client, jobId: "job1", job, model: "m", validIds: VALID };
    await getOrCreateGapAnalysis({ ...options, systemPrompt: "resume v1" });
    await getOrCreateGapAnalysis({ ...options, systemPrompt: "resume v2" });
    expect(requests).toHaveLength(2);
  });
});
