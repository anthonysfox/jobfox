import { describe, expect, it } from "vitest";
import { rulesSchema } from "../resume/rules.ts";
import { clientReturningSequence, jsonMessage } from "../test/fake-anthropic-sequence.ts";
import { DASH_ISSUE } from "./checks.ts";
import type { Draft } from "./drafter.ts";
import {
  assertValid,
  BlockedTokenError,
  findViolations,
  MAX_RETRIES,
  ResumeValidationExhaustedError,
  validateWithRetries,
} from "./validate.ts";

const rules = rulesSchema.parse({
  blockedTokens: ["Python", "Three.js", "RAG"].map((token) => ({
    token,
    reason: "",
    lastReviewed: "",
  })),
});

const resume = `## Experience
- Built a Node.js API serving 1,200 customers.
- Rebuilt the dashboard in React.`;
const facts = { resume, profile: "", entries: ["Experience"] };

function draft(overrides: Partial<Draft> = {}): Draft {
  return {
    summary: {
      text: "Full-stack engineer shipping React apps.",
      sources: ["Rebuilt the dashboard in React."],
      issues: [],
    },
    bullets: [
      {
        id: "exp_api",
        text: "Shipped a Node.js API to 1,200 customers.",
        source: "Built a Node.js API serving 1,200 customers.",
        issues: [],
      },
      {
        id: "exp_dash",
        text: "Rebuilt the dashboard in React.",
        source: "Rebuilt the dashboard in React.",
        issues: [],
      },
    ],
    talkTracks: [],
    answers: [],
    message: null,
    ...overrides,
  };
}

describe("findViolations", () => {
  it("finds blocked tokens and dashes in the summary and bullets", () => {
    const bad = draft({
      summary: { text: "Engineer building RAG search — in Python.", sources: [], issues: [] },
    });
    expect(findViolations(bad, rules)).toEqual([
      { field: "summary", label: "summary", blocked: ["Python", "RAG"], dashes: true },
    ]);
    expect(() => {
      assertValid(bad, rules);
    }).toThrow(BlockedTokenError);
    expect(() => {
      assertValid(draft(), rules);
    }).not.toThrow();
  });

  it("skips rejected rewrites of immutable bullets, which never reach the page", () => {
    const withImmutable = draft({
      bullets: [
        {
          id: "exp_ec_modernization",
          text: "Rebuilt it in Three.js.",
          source: "x",
          issues: ["exp_ec_modernization is immutable, so it stays exactly as written."],
        },
      ],
    });
    expect(findViolations(withImmutable, rules)).toEqual([]);
  });

  it("doesn't check talk tracks or answers, which may name a gap honestly", () => {
    const honest = draft({
      talkTracks: [
        { jdRequirement: "Python", interviewTalkTrack: "I haven't used Python in production." },
      ],
      answers: ["I haven't built RAG systems."],
    });
    expect(findViolations(honest, rules)).toEqual([]);
  });
});

describe("validateWithRetries", () => {
  const options = (client: ReturnType<typeof clientReturningSequence>["client"]) => ({
    client,
    model: "claude-haiku-5-5",
    rules,
    facts,
  });

  it("retries only the failing field on the fast model, naming the offending words", async () => {
    const bad = draft({
      bullets: [
        {
          id: "exp_api",
          text: "Shipped a Python API to 1,200 customers — fast.",
          source: "Built a Node.js API serving 1,200 customers.",
          issues: [DASH_ISSUE],
        },
        ...draft().bullets.slice(1),
      ],
    });
    const { client, requests } = clientReturningSequence([
      jsonMessage({ text: "Shipped a Node.js API to 1,200 customers." }),
    ]);
    const { draft: fixed, record } = await validateWithRetries(bad, options(client));

    expect(requests).toHaveLength(1);
    const request = requests[0] as { model: string; messages: { content: string }[] };
    expect(request.model).toBe("claude-haiku-5-5");
    expect(request.messages[0]?.content).toContain("Python");
    expect(request.messages[0]?.content).toContain("em or en dash");
    expect(fixed.bullets[0]).toMatchObject({
      text: "Shipped a Node.js API to 1,200 customers.",
      issues: [],
    });
    expect(fixed.bullets[1]).toBe(bad.bullets[1]);
    expect(fixed.summary).toBe(bad.summary);
    expect(record).toEqual({ ok: true, retries: 1, repaired: ["exp_api"], violations: [] });
  });

  it("reruns the code checks on a repaired field, clearing stale issues and checking length", async () => {
    const bad = draft({
      summary: {
        text: "Python engineer.",
        sources: ["Rebuilt the dashboard in React."],
        issues: [
          "Sentence 1 has numbers its sources don't: 5.",
          "It's 90 words; keep it under 80.",
        ],
      },
    });
    const { client } = clientReturningSequence([
      jsonMessage({ text: "Engineer serving 9,000 users." }),
    ]);
    const { draft: fixed } = await validateWithRetries(bad, options(client));
    expect(fixed.summary?.issues).toEqual(["Its numbers aren't in its sources: 9000."]);

    const { client: longClient } = clientReturningSequence([
      jsonMessage({ text: "word ".repeat(85).trim() }),
    ]);
    const { draft: tooLong } = await validateWithRetries(bad, options(longClient));
    expect(tooLong.summary?.issues).toEqual(["It's 85 words; keep it under 80."]);
  });

  it("throws with the last rejected draft and keeps fields repaired in earlier rounds", async () => {
    const bad = draft({
      summary: { text: "Built RAG search.", sources: [], issues: [] },
      bullets: [
        {
          id: "exp_api",
          text: "Shipped Python API to 1,200 customers.",
          source: "Built a Node.js API serving 1,200 customers.",
          issues: [],
        },
      ],
    });
    const { client, requests } = clientReturningSequence([
      jsonMessage({ text: "Built a RAG pipeline." }),
      jsonMessage({ text: "Shipped Node.js API to 1,200 customers." }),
      jsonMessage({ text: "Built retrieval (RAG)." }),
    ]);
    const error = await validateWithRetries(bad, options(client)).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ResumeValidationExhaustedError);
    const exhausted = error as ResumeValidationExhaustedError;
    expect(requests).toHaveLength(3);
    expect(exhausted.retries).toBe(MAX_RETRIES);
    expect(exhausted.repaired).toEqual(["summary", "exp_api"]);
    expect(exhausted.violations).toEqual([
      { field: "summary", label: "summary", blocked: ["RAG"], dashes: false },
    ]);
    expect(exhausted.draft.summary?.text).toBe("Built retrieval (RAG).");
  });

  it("makes no calls when the draft already passes", async () => {
    const { client, requests } = clientReturningSequence([]);
    const { record } = await validateWithRetries(draft(), options(client));
    expect(requests).toHaveLength(0);
    expect(record.retries).toBe(0);
  });
});
