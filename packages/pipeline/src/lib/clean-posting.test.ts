import { describe, expect, it } from "vitest";
import { cleanJobDescription } from "./clean-posting.ts";

const POSTING = `<h2>About the team</h2>
<p>We build tools for construction crews.</p>
<h2>What you'll do</h2>
<ul><li>Build React and TypeScript features</li><li>Own REST APIs in Node.js</li></ul>

BENEFITS
- Unlimited PTO
- 401(k) match

Requirements:
- 3+ years with React

Acme is an equal opportunity employer. We consider applicants regardless of race, religion, or sex.
We provide reasonable accommodations on request.`;

describe("cleanJobDescription", () => {
  const cleaned = cleanJobDescription(POSTING);

  it("keeps the company, responsibilities, and requirements", () => {
    expect(cleaned).toContain("We build tools for construction crews.");
    expect(cleaned).toContain("- Build React and TypeScript features");
    expect(cleaned).toContain("- Own REST APIs in Node.js");
    expect(cleaned).toContain("- 3+ years with React");
  });

  it("drops benefits sections, legal paragraphs, and HTML", () => {
    expect(cleaned).not.toMatch(/PTO|401\(k\)|equal opportunity|accommodations|<|>/);
  });

  it("collapses extra blank lines and spaces", () => {
    expect(cleaned).not.toMatch(/\n{3,}| {2,}/);
  });

  it("drops bold-only boilerplate headings and decodes entities in a single pass", () => {
    const md = `**About us**\nWe ship &amp;lt;fast&amp;gt;.\n\n**Benefits**\n- Free snacks\n\n**Requirements**\n- TypeScript`;
    const result = cleanJobDescription(md);
    expect(result).toContain("We ship &lt;fast&gt;.");
    expect(result).not.toContain("Free snacks");
    expect(result).toContain("- TypeScript");
  });
});
