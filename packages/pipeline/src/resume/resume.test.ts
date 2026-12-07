import { describe, expect, it } from "vitest";
import type { DraftBullet } from "../drafting/drafter.ts";
import { buildTailoredResume, MAX_SPACING, MIN_SPACING } from "./build.ts";
import { inlineRuns, renderResumePdf, splitDates } from "./render.ts";
import { parseResume, type RoleCategory } from "./rules.ts";
import {
  contactFromEnv,
  contactLines,
  resumeFileName,
  roleFromTitle,
  tailorResume,
} from "./tailor.ts";

const resume = `# Sam Doe

Emerson, NJ · github.com/samdoe

## Technical skills
- **Languages:** PHP, Python, TypeScript
- **Cloud:** Docker, AWS (Certified Solutions Architect), Linux

## Experience

### Acme — New York, NY
- Onboarded engineers onto the Laravel services.
- Rebuilt the **camera dashboard** in React, cutting load time by 40%.
- Built a Node.js API serving 1,200 customers.

## Projects
- Built a CLI in Go.`;

const bullet = (text: string, source: string, issues: string[] = []): DraftBullet => ({
  text,
  source,
  issues,
});

const posting = "We use TypeScript and AWS. Python is a plus.";

describe("tailorResume", () => {
  it("replaces source lines and moves them to the top of their list in draft order", () => {
    const { markdown, replaced } = tailorResume({
      resume,
      posting,
      bullets: [
        bullet(
          "Shipped a Node.js API to 1,200 customers.",
          "Built a Node.js API serving 1,200 customers.",
        ),
        bullet(
          "Cut load time 40% by rebuilding the dashboard in React.",
          "Rebuilt the camera dashboard in React, cutting load time by 40%",
        ),
      ],
    });
    expect(replaced).toBe(2);
    expect(markdown).toContain(
      [
        "- Shipped a Node.js API to 1,200 customers.",
        "- Cut load time 40% by rebuilding the dashboard in React.",
        "- Onboarded engineers onto the Laravel services.",
      ].join("\n"),
    );
    expect(markdown).not.toContain("camera dashboard");
  });

  it("matches a source that quotes most of a line", () => {
    const { replaced } = tailorResume({
      resume,
      posting,
      bullets: [bullet("Rewrote it.", "Rebuilt the camera dashboard in React")],
    });
    expect(replaced).toBe(1);
  });

  it("leaves lines alone when the bullet was flagged or the source doesn't match", () => {
    const { markdown, replaced } = tailorResume({
      resume,
      posting: "",
      bullets: [
        bullet("Served 5,000 customers.", "Built a Node.js API serving 1,200 customers.", [
          "Numbers not in your resume: 5000.",
        ]),
        bullet("Led a team.", "Led a team of five."),
        bullet("Built a tool.", "Built"),
      ],
    });
    expect(replaced).toBe(0);
    // Everything below the contact header is unchanged.
    const body = (text: string) => text.slice(text.indexOf("## "));
    expect(body(markdown)).toBe(body(resume));
  });

  it("adds new bullets under their entry, after rewrites and before untouched lines", () => {
    const { markdown, added } = tailorResume({
      resume,
      posting: "",
      bullets: [
        bullet(
          "Shipped a Node.js API to 1,200 customers.",
          "Built a Node.js API serving 1,200 customers.",
        ),
        {
          ...bullet("Demoed features to clients.", "Demoed the features I built."),
          entry: "acme — new york, ny",
        },
        { ...bullet("Wrote Go tests.", "Wrote tests."), entry: "Projects" },
      ],
    });
    expect(added).toBe(2);
    expect(markdown).toContain(
      [
        "- Shipped a Node.js API to 1,200 customers.",
        "- Demoed features to clients.",
        "- Onboarded engineers onto the Laravel services.",
      ].join("\n"),
    );
    expect(markdown).toContain("- Wrote Go tests.\n- Built a CLI in Go.");
  });

  it("uses only the first maxAdditions new bullets", () => {
    const { added, markdown } = tailorResume({
      resume,
      posting: "",
      maxAdditions: 1,
      bullets: [
        { ...bullet("First.", "a"), entry: "Projects" },
        { ...bullet("Second.", "b"), entry: "Projects" },
      ],
    });
    expect(added).toBe(1);
    expect(markdown).not.toContain("Second.");
  });

  it("puts skills the posting mentions first, only in the skills section", () => {
    const { markdown } = tailorResume({ resume, posting, bullets: [] });
    expect(markdown).toContain("- **Languages:** Python, TypeScript, PHP");
    expect(markdown).toContain("- **Cloud:** AWS (Certified Solutions Architect), Docker, Linux");
    expect(markdown).toContain("- Built a CLI in Go.");
  });

  it("matches punctuated skill names like Next.js and C++ accurately", () => {
    const techResume = resume.replace(
      "- **Languages:** PHP, Python, TypeScript",
      "- **Languages:** C++, Next.js, TypeScript",
    );
    const { markdown } = tailorResume({
      resume: techResume,
      posting: "Looking for NextJS and strong C fundamentals.",
      bullets: [],
    });
    expect(markdown).toContain("- **Languages:** Next.js, C++, TypeScript");
  });

  it("adds contact details to the line under the name", () => {
    const { markdown } = tailorResume({
      resume,
      posting,
      bullets: [],
      contact: contactFromEnv({
        RESUME_EMAIL: "sam@example.com",
        RESUME_LINKS: " samdoe.dev, ",
      }),
    });
    expect(markdown).toContain("Emerson, NJ | sam@example.com\nsamdoe.dev | github.com/samdoe");
  });
});

describe("tailored summary", () => {
  const withSummary = resume.replace(
    "## Technical skills",
    "## Summary\nFull-stack engineer.\nSecond paragraph.\n\n## Technical skills",
  );
  const summary = {
    text: "React engineer who rebuilt a camera dashboard.",
    sources: ["x"],
    issues: [],
  };

  it("replaces the text under the Summary heading with one paragraph", () => {
    const { markdown, summarized } = tailorResume({
      resume: withSummary,
      posting: "",
      bullets: [],
      summary,
    });
    expect(summarized).toBe(true);
    expect(markdown).toContain("## Summary\nReact engineer who rebuilt a camera dashboard.\n");
    expect(markdown).not.toContain("Full-stack engineer.");
    expect(markdown).not.toContain("Second paragraph.");
  });

  it("keeps the original when the summary was flagged", () => {
    const { markdown, summarized } = tailorResume({
      resume: withSummary,
      posting: "",
      bullets: [],
      summary: { ...summary, issues: ["Numbers not in your resume or profile: 9."] },
    });
    expect(summarized).toBe(false);
    expect(markdown).toContain("Full-stack engineer.");
  });

  it("falls back to the original summary when the tailored one won't fit", async () => {
    const filler = Array.from({ length: 30 }, (_, i) => `- Existing line ${i}.`).join("\n");
    const long = { ...summary, text: "Long summary text. ".repeat(60) };
    const tooLong = tailorResume({
      resume: `${withSummary}\n${filler}`,
      posting: "",
      bullets: [],
      summary: long,
    });
    expect((await renderResumePdf(tooLong.markdown)).pages).toBe(2);
    const result = await buildTailoredResume({
      resume: `${withSummary}\n${filler}`,
      posting: "",
      bullets: [],
      summary: long,
    });
    expect(result.pages).toBe(1);
    expect(result.summarized).toBe(false);
  });
});

describe("contactLines", () => {
  it("puts location, phone, and email on one line and links on the next", () => {
    expect(
      contactLines("Emerson, NJ · github.com/me · playlistfox.com", [
        "linkedin.com/in/me",
        "me@example.com",
        "201-555-0100",
      ]),
    ).toEqual([
      "Emerson, NJ | 201-555-0100 | me@example.com",
      "linkedin.com/in/me | github.com/me | playlistfox.com",
    ]);
  });
});

describe("resumeFileName", () => {
  it("builds a safe file name from the name and company", () => {
    expect(resumeFileName(resume, "Forward Deployed Engineer | NY, USA", "Acme, Inc. (NYC)")).toBe(
      "Sam_Doe_Forward_Deployed_Engineer_Resume_Acme_Inc_NYC.pdf",
    );
  });

  it("leaves the role out when the posting doesn't name one", () => {
    expect(resumeFileName(resume, "(role not stated)", "Acme")).toBe("Sam_Doe_Resume_Acme.pdf");
  });
});

describe("roleFromTitle", () => {
  it.each([
    ["Full Stack Developer (React/Node/AWS) (Newark)", "Full Stack Developer"],
    ["Full-Stack Engineer / Senior Full-Stack Engineer", "Full-Stack Engineer"],
    ["Software Engineer - Payments", "Software Engineer"],
    ["Senior React Developer (Jersey City)", "Senior React Developer"],
    ["Engineer, Platform", "Engineer"],
  ])("%s -> %s", (title, role) => {
    expect(roleFromTitle(title)).toBe(role);
  });
});

describe("buildTailoredResume", () => {
  it("adds new bullets only while the resume fits on one page", async () => {
    const many = Array.from({ length: 5 }, (_, i) => ({
      ...bullet(`New bullet ${"long text ".repeat(40)} ${i}`, "x"),
      entry: "Projects",
    }));
    const filler = Array.from({ length: 30 }, (_, i) => `- Existing line ${i}.`).join("\n");
    const result = await buildTailoredResume({
      resume: `${resume}\n${filler}`,
      posting: "",
      bullets: many,
    });
    expect(result.pages).toBe(1);
    expect(result.added).toBeGreaterThan(0);
    expect(result.added).toBeLessThan(5);
  });
});

describe("splitDates", () => {
  it.each([
    [
      "**Full-Stack Engineer**, July 2025 – Present",
      ["**Full-Stack Engineer**", "July 2025 – Present"],
    ],
    [
      "**Software Engineer** (promoted from Associate Software Engineer, 2025), January 2019 – July 2025",
      [
        "**Software Engineer** (promoted from Associate Software Engineer, 2025)",
        "January 2019 – July 2025",
      ],
    ],
    ["Rowan University — BA, December 2018", null],
  ])("%s", (line, expected) => {
    expect(splitDates(line)).toEqual(expected);
  });
});

describe("filling the page", () => {
  it("grows the spacing when there's room, and never past one page", async () => {
    const short = await buildTailoredResume({ resume, posting: "", bullets: [] });
    expect(short.spacing).toBeCloseTo(MAX_SPACING);
    expect(short.pages).toBe(1);

    const filler = Array.from({ length: 34 }, (_, i) => `- Existing line ${i}.`).join("\n");
    const full = await buildTailoredResume({
      resume: `${resume}\n${filler}`,
      posting: "",
      bullets: [],
    });
    expect(full.pages).toBe(1);
    expect(full.spacing).toBeLessThan(MAX_SPACING);
  });

  it("tightens the spacing when the resume is a little over a page", async () => {
    const filler = Array.from({ length: 37 }, (_, i) => `- Existing line ${i}.`).join("\n");
    const over = `${resume}\n${filler}`;
    expect((await renderResumePdf(over)).pages).toBe(2);

    const result = await buildTailoredResume({ resume: over, posting: "", bullets: [] });
    expect(result.pages).toBe(1);
    expect(result.spacing).toBeLessThan(1);
    expect(result.spacing).toBeGreaterThanOrEqual(MIN_SPACING);
  });
});

describe("renderResumePdf", () => {
  it("splits bold runs", () => {
    expect(inlineRuns("**Languages:** TypeScript, *Go*")).toEqual([
      { text: "Languages:", bold: true },
      { text: " TypeScript, Go", bold: false },
    ]);
  });

  it("produces a PDF", async () => {
    const { pdf, pages } = await renderResumePdf(resume);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pages).toBe(1);
  });
});

describe("IDs, roles, and immutable bullets", () => {
  const source = `# Sam Doe

Emerson, NJ

## Technical skills
- **Languages:** TypeScript, PHP
- **Frontend:** React, Next.js
- **Backend & APIs:** Node.js, REST
- **AI & Practices:** MCP, Vercel AI SDK

## Experience

### Acme - New York, NY
**Software Engineer**, January 2019 - July 2025
- Led the frontend rebuild, cutting load time from 60+ seconds to under 2. <!-- id:exp_mod priority:1 immutable -->
- Built the alert dashboard in Laravel. <!-- id:exp_alert priority:2 -->
- Onboarded engineers onto the codebase. <!-- id:exp_onboard priority:9 -->
- Automated internal workflows. <!-- id:exp_auto priority:5 -->`;
  const parsed = parseResume(source);
  const skillOrder = (markdown: string) =>
    [...markdown.matchAll(/^- \*\*([^:*]+):\*\*/gm)].map((m) => m[1]);

  it("orders skills categories strictly by SKILLS_ORDER for each role", () => {
    const tailor = (roleCategory?: RoleCategory) =>
      skillOrder(
        tailorResume({ resume: parsed.text, bullets: [], posting: "", roleCategory }).markdown,
      );
    expect(tailor()).toEqual(["Languages", "Frontend", "Backend & APIs", "AI & Practices"]);
    expect(tailor("fullstack")).toEqual([
      "Languages",
      "Frontend",
      "Backend & APIs",
      "AI & Practices",
    ]);
    expect(tailor("ai_llm")).toEqual(["AI & Practices", "Backend & APIs", "Frontend", "Languages"]);
    expect(tailor("forward_deployed")).toEqual([
      "Backend & APIs",
      "AI & Practices",
      "Languages",
      "Frontend",
    ]);
  });

  it("never replaces an immutable bullet, even with an unflagged rewrite", () => {
    const immutable = parsed.bullets.filter((b) => b.immutable).map((b) => b.text);
    const { markdown, replaced } = tailorResume({
      resume: parsed.text,
      posting: "",
      immutable,
      bullets: [
        { text: "Rewrote the frontend.", source: immutable[0] ?? "", issues: [] },
        {
          text: "Shipped alerts in Laravel.",
          source: "Built the alert dashboard in Laravel.",
          issues: [],
        },
      ],
    });
    expect(replaced).toBe(1);
    expect(markdown).toContain(
      "- Led the frontend rebuild, cutting load time from 60+ seconds to under 2.",
    );
    expect(markdown).toContain("- Shipped alerts in Laravel.");
    expect(markdown).not.toContain("Rewrote the frontend.");
  });

  it("drops mutable bullets by priority, highest number first, only when nothing else fits", async () => {
    // The smallest resume that runs onto a second page even at the tightest spacing.
    let long = parsed.text;
    for (
      let lines = 30;
      (await renderResumePdf(long, { spacing: MIN_SPACING })).pages < 2;
      lines++
    ) {
      const filler = Array.from({ length: lines }, (_, i) => `- Existing line ${i}.`).join("\n");
      long = `${parsed.text}\n\n## Projects\n${filler}`;
    }

    const result = await buildTailoredResume({
      resume: long,
      posting: "",
      bullets: [],
      resumeBullets: parsed.bullets,
    });
    expect(result.pages).toBe(1);
    expect(result.dropped).toBeGreaterThan(0);
    const kept = (text: string) => result.markdown.includes(text);
    // Priority 9 goes first, then 5; the immutable bullet always stays.
    expect(kept("Onboarded engineers onto the codebase.")).toBe(false);
    expect(kept("Led the frontend rebuild, cutting load time from 60+ seconds to under 2.")).toBe(
      true,
    );
    if (result.dropped === 1) expect(kept("Automated internal workflows.")).toBe(true);

    // Deterministic: the same input loses the same bullets.
    const again = await buildTailoredResume({
      resume: long,
      posting: "",
      bullets: [],
      resumeBullets: parsed.bullets,
    });
    expect(again.markdown).toBe(result.markdown);
  });

  it("keeps every bullet when the page fits", async () => {
    const result = await buildTailoredResume({
      resume: parsed.text,
      posting: "",
      bullets: [],
      resumeBullets: parsed.bullets,
    });
    expect(result.dropped).toBe(0);
  });
});
