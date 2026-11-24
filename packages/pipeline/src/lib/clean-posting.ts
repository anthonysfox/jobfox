/*
 * Trims a posting before it goes to the model: legal disclaimers, benefits
 * lists, and leftover HTML cost tokens on every call and say nothing about
 * fit. The title, responsibilities, requirements, and anything about the
 * company or team stay, since the hiring manager message draws on those.
 *
 * Only the prompt gets the cleaned text. The check that a quoted phrase really
 * appears in the posting runs against the original, so cleaning can never make
 * a phrase look real.
 */

// Headings that start a section worth dropping, up to the next heading.
const BOILERPLATE_HEADING =
  /^(benefits|perks|perks (and|&) benefits|benefits (and|&) perks|what we offer|our benefits|compensation (and|&) benefits|total rewards|why you'?ll love working here|equal (employment )?opportunity|eeo( statement)?|legal|privacy( notice| policy)?|accommodations?|e-verify|disclaimer)\b/i;

// Paragraphs that are legal text wherever they appear.
const BOILERPLATE_PARAGRAPH =
  /\b(equal opportunity employer|regardless of (race|age|sex|gender)|without regard to (race|age|sex|gender)|reasonable accommodations?|e-verify|protected veteran|applicant privacy|privacy notice|fair chance|criminal histor(y|ies)|arrest (and|&) conviction)\b/i;

/** A line that reads like a section heading: Markdown, all caps, or short and ending in a colon. */
function isHeading(line: string): boolean {
  const text = line.trim();
  if (!text || text.length > 70) return false;
  if (/^#{1,6}\s/.test(text)) return true;
  if (/:$/.test(text)) return true;
  return /[A-Z]/.test(text) && text === text.toUpperCase() && !/[.!?]$/.test(text);
}

const headingText = (line: string) =>
  line
    .trim()
    .replace(/^#{1,6}\s*/, "")
    .replace(/[:*]+$/g, "")
    .replace(/^\*+/, "")
    .trim();

export function cleanJobDescription(raw: string): string {
  const text = raw
    .replace(/<\s*(br|\/p|\/li|\/h\d|\/div)\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&rsquo;/g, "'")
    .replace(/&quot;|&ldquo;|&rdquo;/g, '"');

  const kept: string[] = [];
  let dropping = false;
  for (const line of text.split("\n")) {
    if (isHeading(line)) dropping = BOILERPLATE_HEADING.test(headingText(line));
    if (dropping || BOILERPLATE_PARAGRAPH.test(line)) continue;
    kept.push(line.replace(/[ \t]+/g, " ").trim());
  }
  return kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
