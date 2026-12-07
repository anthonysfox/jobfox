import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { entryLabel, LIST_ITEM, listEntries } from "./entries.ts";

/*
 * Stable IDs, drop priority, and the immutable flag live in data/resume.md
 * itself, as a hidden marker at the end of a bullet:
 *
 *   - Led the frontend modernization ... <!-- id:exp_ec_modernization priority:1 immutable -->
 *
 * One file means a bullet and its ID can't drift apart, which a separate
 * config holding a second copy of every bullet would allow. Markers are
 * stripped before the resume reaches the model's prompt, the scorer, or the
 * PDF. Skills and profile items get IDs derived from their text, so they need
 * no markers.
 *
 * Personal rules (blocked words, claim boundaries) live in the gitignored
 * data/resume-rules.json; resume-rules.example.json shows the shape.
 */

const MARKER = /\s*<!--\s*(.*?)\s*-->\s*$/;

/** The resume without ID markers: what the model, the scorer, and the PDF see. */
export function stripMarkers(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(MARKER, ""))
    .join("\n");
}

interface Marker {
  id?: string;
  project?: string;
  anchor: boolean;
  pairWith?: string;
  after?: string;
  mustRetain: string[];
  priority?: number;
  immutable: boolean;
}

function parseMarker(line: string): Marker {
  const body = MARKER.exec(line)?.[1] ?? "";
  const marker: Marker = { anchor: false, mustRetain: [], immutable: false };
  for (const match of body.matchAll(/(\w+):"([^"]*)"|(\S+)/g)) {
    const quotedKey = match[1];
    const quotedVal = match[2];
    if (quotedKey !== undefined && quotedVal !== undefined) {
      if (quotedKey === "retain") {
        marker.mustRetain.push(
          ...quotedVal
            .split("|")
            .map((p) => p.trim())
            .filter(Boolean),
        );
      }
      continue;
    }
    const part = match[3] ?? "";
    const colon = part.indexOf(":");
    const key = colon === -1 ? part : part.slice(0, colon);
    const value = colon === -1 ? undefined : part.slice(colon + 1);
    if (key === "id" && value) marker.id = value;
    if (key === "project" && value) marker.project = value;
    if (key === "anchor") marker.anchor = true;
    if (key === "pairWith" && value) marker.pairWith = value;
    if (key === "after" && value) marker.after = value;
    if (key === "retain" && value) {
      marker.mustRetain.push(
        ...value
          .split("|")
          .map((p) => p.trim())
          .filter(Boolean),
      );
    }
    if (key === "priority" && value && Number.isFinite(Number(value))) {
      marker.priority = Number(value);
    }
    if (key === "immutable") marker.immutable = true;
  }
  return marker;
}

export function slug(text: string, maxLength = 40): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, maxLength)
    .replace(/_+$/, "");
}

export interface ResumeBullet {
  id: string;
  /** The bullet text, without the list marker or ID marker. */
  text: string;
  /** The entry (role or project line) the bullet sits under. */
  entry: string;
  /** Project group within an entry (e.g. "playlistfox", "jobfox"). */
  project?: string | undefined;
  /** The bullet that introduces the project; always leads its project group. */
  anchor: boolean;
  /** ID of a bullet that must immediately follow this one. */
  pairWith?: string | undefined;
  /** ID of a bullet that this bullet must appear somewhere after (avoiding forward references). */
  after?: string | undefined;
  /** Phrases that must survive rewriting and compression (whitespace-normalized). */
  mustRetain: string[];
  /** 1 is most important; higher numbers are dropped first when the page overflows. */
  priority: number;
  /** Passed through verbatim: never sent to the model as rewritable. */
  immutable: boolean;
  /** Whether the ID came from a marker rather than being derived. */
  marked: boolean;
}

export interface SkillGroup {
  id: string;
  category: string;
  items: { id: string; name: string }[];
}

export interface Evidence {
  id: string;
  text: string;
  from: "resume" | "profile";
  /** For resume evidence that's a whole line: its index, so the prompt can tag it. */
  line?: number;
}

export interface ParsedResume {
  /** The resume without markers. */
  text: string;
  bullets: ResumeBullet[];
  skills: SkillGroup[];
  evidence: Evidence[];
}

// Unmarked bullets sort after every marked one, in resume order.
const UNMARKED_PRIORITY = 1000;
const SKILL_LINE = /^\s*[-*]\s+\*\*([^*]+?):?\*\*:?\s*(.+)$/;

function unique(id: string, taken: Set<string>): string {
  let candidate = id;
  for (let n = 2; taken.has(candidate); n++) candidate = `${id}_${n}`;
  taken.add(candidate);
  return candidate;
}

export function parseResume(raw: string): ParsedResume {
  const lines = raw.split("\n");
  const entryOf = listEntries(lines.map((line) => line.replace(MARKER, "")));
  const taken = new Set<string>();
  const bullets: ResumeBullet[] = [];
  const skills: SkillGroup[] = [];
  const evidence: Evidence[] = [];
  let section = "";

  lines.forEach((line, index) => {
    const clean = line.replace(MARKER, "");
    if (clean.startsWith("## ")) {
      section = entryLabel(clean);
      return;
    }
    // Before the first section: the name and contact line, not evidence.
    if (clean.startsWith("#") || clean.trim() === "" || section === "") return;
    const item = LIST_ITEM.exec(clean);

    if (/skill/i.test(section)) {
      const skill = SKILL_LINE.exec(clean);
      if (!skill) return;
      const category = (skill[1] ?? "").trim();
      const group: SkillGroup = {
        id: unique(`skills_${slug(category)}`, taken),
        category,
        items: (skill[2] ?? "")
          .split(/,\s*/)
          .map((name) => name.trim())
          .filter(Boolean)
          .map((name) => ({
            id: unique(`skill_${slug(name.replace(/\([^)]*\)/g, " "))}`, taken),
            name,
          })),
      };
      skills.push(group);
      evidence.push({
        id: group.id,
        text: `${category}: ${group.items.map((i) => i.name).join(", ")}`,
        from: "resume",
        line: index,
      });
      for (const s of group.items) evidence.push({ id: s.id, text: s.name, from: "resume" });
      return;
    }

    if (item) {
      const entry = entryOf[index] ?? section;
      const marker = parseMarker(line);
      const text = (item[2] ?? "").trim();
      const id = unique(marker.id ?? `exp_${slug(entry, 20)}_${slug(text, 20)}`, taken);
      bullets.push({
        id,
        text,
        entry,
        project: marker.project,
        anchor: marker.anchor,
        pairWith: marker.pairWith,
        after: marker.after,
        mustRetain: marker.mustRetain,
        priority: marker.priority ?? UNMARKED_PRIORITY + bullets.length,
        immutable: marker.immutable,
        marked: marker.id !== undefined,
      });
      evidence.push({ id, text, from: "resume", line: index });
      return;
    }

    // Paragraphs: the summary, and lines such as certifications and education.
    // Entry lines (a role or project heading) aren't evidence on their own.
    const isEntry = lines.slice(index + 1).find((l) => l.trim() !== "");
    if (isEntry && LIST_ITEM.test(isEntry) && !/summary|profile|about/i.test(section)) return;
    const id = /summary|profile|about/i.test(section)
      ? unique("resume_summary", taken)
      : unique(`resume_${slug(section, 20)}_${slug(clean, 20)}`, taken);
    evidence.push({ id, text: clean.trim(), from: "resume", line: index });
  });

  return { text: stripMarkers(raw), bullets, skills, evidence };
}

/**
 * The resume as the drafting model sees it: no markers, and each citable line
 * tagged with its ID, e.g. "- [exp_pf_core] Built PlaylistFox ...". Immutable
 * bullets say so, so the model knows not to offer rewrites of them.
 */
export function resumeForPrompt(parsed: ParsedResume): string {
  const lines = parsed.text.split("\n");
  const immutable = new Set(parsed.bullets.filter((b) => b.immutable).map((b) => b.id));
  for (const e of parsed.evidence) {
    if (e.line === undefined) continue;
    const tag = `[${e.id}${immutable.has(e.id) ? ", immutable" : ""}]`;
    const line = lines[e.line] ?? "";
    const item = LIST_ITEM.exec(line);
    lines[e.line] = item ? `${item[1] ?? ""}${tag} ${item[2] ?? ""}` : `${tag} ${line}`;
  }
  return lines.join("\n");
}

// "**Laravel caching fix:** ..." or "Laravel caching fix: ...". A plain label
// must be short, so a sentence with a colon late in it isn't taken as one.
const BOLD_LABEL = /^\*\*([^*]+?):?\*\*:?\s/;
const PLAIN_LABEL = /^([^:]{3,60}):\s/;

function profileLabel(body: string): string | undefined {
  const label = BOLD_LABEL.exec(body)?.[1] ?? PLAIN_LABEL.exec(body)?.[1];
  if (!label) return undefined;
  const words = label.replace(/\([^)]*\)/g, " ").trim();
  return words.split(/\s+/).length <= 6 ? words : undefined;
}

/**
 * Profile facts with derived IDs: "- Laravel caching fix: ..." becomes
 * profile_laravel_caching_fix. Indented sub-bullets (context notes) join their
 * parent. Sections of rules rather than facts (boundaries, output rules) are
 * left out, so the model can't cite a "don't claim Python" note as evidence
 * of Python, and so are "In progress" and "Planned" items.
 */
export function parseProfile(profile: string): Evidence[] {
  const evidence: Evidence[] = [];
  const taken = new Set<string>();
  let rulesSection = false;
  let last: Evidence | undefined;

  for (const line of profile.split("\n")) {
    if (line.startsWith("## ")) {
      rulesSection = /boundar|rule/i.test(entryLabel(line));
      last = undefined;
      continue;
    }
    if (rulesSection || line.startsWith("#") || line.trim() === "") continue;
    const item = LIST_ITEM.exec(line);
    if (item && /^\s+/.test(item[1] ?? "") && last) {
      last.text += ` ${(item[2] ?? "").trim()}`;
      continue;
    }
    const body = (item ? (item[2] ?? "") : line).trim();
    const label = profileLabel(body);
    // Planned or unfinished work isn't evidence of a skill.
    if (label && /in progress|planned/i.test(label)) {
      last = undefined;
      continue;
    }
    const base = slug(
      label ??
        body
          .replace(/\([^)]*\)/g, " ")
          .split(/\s+/)
          .slice(0, 5)
          .join(" "),
    );
    last = {
      id: unique(`profile_${base}`, taken),
      text: body.replace(/\*\*/g, ""),
      from: "profile",
    };
    evidence.push(last);
  }
  return evidence;
}

/** Every fact the drafts may cite, keyed by ID. */
export function buildEvidence(parsed: ParsedResume, profile: string): Map<string, Evidence> {
  return new Map([...parsed.evidence, ...parseProfile(profile)].map((e) => [e.id, e]));
}

/** IDs a gap analysis may cite as evidence. */
export function validEvidenceIds(evidence: Map<string, Evidence>): Set<string> {
  return new Set(evidence.keys());
}

// ---------------------------------------------------------------------------
// Gap vocabulary. Fixed tags, so recurring gaps count up in SQL instead of
// splitting across synonyms ("GraphQL", "GraphQL APIs", "Apollo").

export const GAP_TAGS = [
  "graphql",
  "accessibility_wcag",
  "aws_production_ops",
  "python",
  "java",
  "nextjs_ssg_isr",
  "e2e_testing_playwright_cypress",
  "message_brokers",
  "iot_hardware",
  "design_systems_storybook",
  "kubernetes_terraform_prod",
  "mobile_native",
  "go_rust",
  "data_engineering_spark",
  "ml_model_training",
  "security_compliance",
  "domain_knowledge",
  "seniority_leadership",
  "other",
] as const;
export const GAP_TAG_ENUM = z.enum(GAP_TAGS);
export type GapTag = z.infer<typeof GAP_TAG_ENUM>;

export const ROLE_CATEGORIES = [
  "frontend_ui",
  "fullstack",
  "ai_llm",
  "forward_deployed",
  "product",
] as const;
export const ROLE_CATEGORY_ENUM = z.enum(ROLE_CATEGORIES);
export type RoleCategory = z.infer<typeof ROLE_CATEGORY_ENUM>;

/**
 * Explicit skills category render order per role category, tuned by hand rather
 * than inferred by the model. Unlisted categories keep their original order after these.
 */
export const SKILLS_ORDER: Record<RoleCategory, readonly string[]> = {
  frontend_ui: [
    "Frontend",
    "State & Rendering",
    "Backend & APIs",
    "Data & Cloud",
    "Languages",
    "AI & Practices",
  ],
  ai_llm: ["AI & Practices", "Backend & APIs", "Data & Cloud", "Frontend", "Languages"],
  forward_deployed: ["Backend & APIs", "Data & Cloud", "AI & Practices", "Languages", "Frontend"],
  fullstack: ["Languages", "Frontend", "Backend & APIs", "Data & Cloud", "AI & Practices"],
  product: ["Frontend", "Backend & APIs", "Languages", "Data & Cloud", "AI & Practices"],
};

export interface SummaryFramingRule {
  /** Deterministic pattern the tailored summary's opening must satisfy. */
  pattern: RegExp;
  /** Explicit prompt & retry instruction for this role category. */
  guidance: string;
}

/** Required opening framing per role category, checked in code after generation. */
export const SUMMARY_FRAMING: Record<RoleCategory, SummaryFramingRule> = {
  frontend_ui: {
    pattern: /^frontend[- ]focused\b/i,
    guidance: 'Open with "Frontend-focused" (for example: "Frontend-focused full-stack engineer...").',
  },
  fullstack: {
    pattern: /^full[- ]stack\b/i,
    guidance: 'Open with "Full-stack" (for example: "Full-stack software engineer...").',
  },
  ai_llm: {
    pattern: /^(?:ai|llm|full[- ]stack\b[^.]{0,60}\b(?:llm|ai))/i,
    guidance:
      'Lead the opening sentence with shipped LLM/AI work (for example: "Full-stack engineer shipping LLM features...").',
  },
  forward_deployed: {
    pattern: /^(?:customer[- ]facing|client[- ]facing|forward[- ]deployed)\b/i,
    guidance:
      'Open with customer-facing or forward-deployed delivery framing (for example: "Customer-facing full-stack engineer...").',
  },
  product: {
    pattern: /^product[- ](?:minded|focused|oriented)\b/i,
    guidance: 'Open with "Product-minded" (for example: "Product-minded full-stack engineer...").',
  },
};

export function matchesSummaryFraming(text: string, roleCategory: RoleCategory): boolean {
  const normalized = text.trim().replace(/\s+/g, " ");
  return SUMMARY_FRAMING[roleCategory].pattern.test(normalized);
}

// ---------------------------------------------------------------------------
// Rules config: data/resume-rules.json.

const summaryRetainRuleSchema = z.object({
  phrase: z.string().min(1),
  /** Only enforce for these role categories; omit to enforce for every role. */
  roleCategories: z.array(ROLE_CATEGORY_ENUM).optional(),
  /** Only enforce when the summary mentions this text (case/whitespace-insensitive). */
  whenContains: z.string().min(1).optional(),
});
export type SummaryRetainRule = z.output<typeof summaryRetainRuleSchema>;

export const rulesSchema = z.object({
  blockedTokens: z
    .array(z.object({ token: z.string().min(1), reason: z.string(), lastReviewed: z.string() }))
    .default([]),
  /** Semantic limits word matching can't catch, given to the model as binding rules. */
  claimBoundaries: z.array(z.string()).default([]),
  /** Entry headers that must appear exactly, e.g. "Independent Software Development - Emerson, NJ". */
  requiredHeaders: z.array(z.string()).default([]),
  /** Optional extra required phrases per bullet ID (merged with inline `retain:"..."` markers). */
  mustRetain: z.record(z.string(), z.array(z.string().min(1))).default({}),
  /** Required phrases in the tailored summary, optionally scoped by roleCategory or whenContains. */
  summaryMustRetain: z.array(summaryRetainRuleSchema).default([]),
});
export type ResumeRules = z.output<typeof rulesSchema>;

export const RULES_PATH = "data/resume-rules.json";
export const RULES_EXAMPLE_PATH = "resume-rules.example.json";

/** data/resume-rules.json when it exists, else the committed example. */
export function readRules(path = RULES_PATH, fallback = RULES_EXAMPLE_PATH): ResumeRules {
  const file = existsSync(path) ? path : existsSync(fallback) ? fallback : null;
  if (!file) return rulesSchema.parse({});
  const result = rulesSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
  if (!result.success) {
    throw new Error(`Invalid ${file}:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A case-insensitive pattern for one blocked token. Inner dots, spaces, and
 * hyphens become optional separators ("Three.js" matches "ThreeJS" and
 * "three js"), while the outer edges must not touch a letter or digit, so
 * "Java" doesn't match "JavaScript" and "RAG" doesn't match "storage".
 * Lookarounds rather than \b, so tokens like "C++" work too.
 */
export function tokenPattern(token: string): RegExp {
  const parts = token
    .trim()
    .split(/[\s.-]+/)
    .filter(Boolean)
    .map(escapeRegExp);
  return new RegExp(`(?<![\\p{L}\\p{N}])${parts.join("[\\s.-]*")}(?![\\p{L}\\p{N}])`, "iu");
}

/** The blocked tokens that appear in the text. */
export function findBlockedTokens(
  text: string,
  rules: Pick<ResumeRules, "blockedTokens">,
): string[] {
  return rules.blockedTokens.filter((b) => tokenPattern(b.token).test(text)).map((b) => b.token);
}

/** All phrases that must survive rewriting for a bullet (from its marker and rules). */
export function requiredPhrasesFor(
  bullet: Pick<ResumeBullet, "id" | "mustRetain">,
  rules?: Pick<ResumeRules, "mustRetain">,
): string[] {
  return [...new Set([...bullet.mustRetain, ...(rules?.mustRetain[bullet.id] ?? [])])];
}

const normalizeWsText = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const normalizeSummaryText = (s: string) => normalizeWsText(s.replace(/[\u2013\u2014]/g, "-"));

/** Matches `trigger` tolerating camelCase spacing ("PlaylistFox" matches "Playlist Fox" / "Playlist\nFox"). */
function matchesSummaryTrigger(text: string, trigger: string): boolean {
  return tokenPattern(trigger.replace(/([a-z])([A-Z])/g, "$1 $2")).test(text);
}

/** Required summary phrases missing from `summaryText`, respecting roleCategory and whenContains. */
export function missingSummaryPhrases(
  summaryText: string,
  rules: Pick<ResumeRules, "summaryMustRetain">,
  roleCategory?: RoleCategory,
): string[] {
  const normalized = normalizeSummaryText(summaryText);
  const missing: string[] = [];
  for (const rule of rules.summaryMustRetain) {
    if (rule.roleCategories && (!roleCategory || !rule.roleCategories.includes(roleCategory))) {
      continue;
    }
    if (rule.whenContains && !matchesSummaryTrigger(summaryText, rule.whenContains)) {
      continue;
    }
    if (!normalized.includes(normalizeSummaryText(rule.phrase))) {
      missing.push(rule.phrase);
    }
  }
  return [...new Set(missing)];
}

/**
 * Problems in the resume and rules themselves, as opposed to in a draft.
 * Checked before drafting, so a blocked word in an immutable bullet fails once
 * here instead of sending the model into a retry loop it can't win.
 */
export function resumeProblems(parsed: ParsedResume, rules: ResumeRules): string[] {
  const problems: string[] = [];
  const byId = new Map(parsed.bullets.map((b) => [b.id, b]));
  for (const bullet of parsed.bullets.filter((b) => b.immutable)) {
    const blocked = findBlockedTokens(bullet.text, rules);
    if (blocked.length > 0) {
      problems.push(`Immutable bullet ${bullet.id} uses blocked words: ${blocked.join(", ")}.`);
    }
  }
  for (const bullet of parsed.bullets) {
    if (bullet.pairWith) {
      const partner = byId.get(bullet.pairWith);
      if (!partner || partner.id === bullet.id || partner.entry !== bullet.entry) {
        problems.push(
          `Bullet ${bullet.id} pairs with "${bullet.pairWith}", which isn't another bullet in the same entry.`,
        );
      }
    }
    if (bullet.after) {
      const prereq = byId.get(bullet.after);
      if (!prereq || prereq.id === bullet.id || prereq.entry !== bullet.entry) {
        problems.push(
          `Bullet ${bullet.id} depends on after:"${bullet.after}", which isn't another bullet in the same entry.`,
        );
      } else {
        // Detect cycles along `after` links.
        const seen = new Set<string>([bullet.id]);
        let cursor: ResumeBullet | undefined = prereq;
        while (cursor?.after) {
          if (seen.has(cursor.id)) {
            problems.push(`Bullet ${bullet.id} has a cycle in its "after" dependencies.`);
            break;
          }
          seen.add(cursor.id);
          cursor = byId.get(cursor.after);
        }
        if (cursor && seen.has(cursor.id)) {
          problems.push(`Bullet ${bullet.id} has a cycle in its "after" dependencies.`);
        }
      }
    }
    const text = normalizeWsText(bullet.text);
    for (const phrase of requiredPhrasesFor(bullet, rules)) {
      if (!text.includes(normalizeWsText(phrase))) {
        problems.push(
          `Bullet ${bullet.id} requires phrase "${phrase}", which isn't in its original text.`,
        );
      }
    }
  }
  const headers = new Set(parsed.bullets.map((b) => b.entry));
  const lines = new Set(parsed.text.split("\n").map((l) => entryLabel(l)));
  for (const header of rules.requiredHeaders) {
    if (!headers.has(header) && !lines.has(header)) {
      problems.push(`The resume needs the exact header "${header}".`);
    }
  }
  return problems;
}

/** The profile's rules sections (boundaries, approved framing), as binding instructions. */
export function profileRules(profile: string): string {
  const kept: string[] = [];
  let inRules = false;
  for (const line of profile.split("\n")) {
    if (line.startsWith("## ")) inRules = /boundar|rule/i.test(entryLabel(line));
    if (inRules) kept.push(line);
  }
  return kept.join("\n").trim();
}
