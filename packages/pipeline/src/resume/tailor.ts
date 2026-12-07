import { comparable } from "../drafting/checks.ts";
import type { DraftBullet, DraftSummary } from "../drafting/drafter.ts";
import { LIST_ITEM, listEntries } from "./entries.ts";
import {
  SKILLS_ORDER,
  tokenPattern,
  type ResumeBullet,
  type RoleCategory,
} from "./rules.ts";

/*
 * Builds a tailored copy of my resume Markdown from a draft, with plain string
 * edits: no model call, and nothing changes except what's described here.
 *
 * - A tailored summary that passed the checks replaces the text under the
 *   "## Summary" heading.
 * - Each drafted bullet replaces the resume line it names as its source.
 *   Bullets the checks flagged are skipped, so that line stays as I wrote it.
 * - Within each list, replaced bullets move to the top in the draft's order
 *   (most relevant first), then any new bullets for that entry, then the
 *   untouched lines in their original order. New bullets are used in the
 *   draft's order up to maxAdditions, so the caller can fit the page.
 * - In the skills section, skills the posting mentions move to the front of
 *   their line, and the lines are ordered for the role category, so a
 *   frontend role leads with Frontend and Languages rarely comes first.
 * - Immutable bullets are never replaced, whatever the draft says, and bullets
 *   listed in `drop` are left out (the last resort for fitting one page).
 * - Contact details, which stay out of the resume file the model sees, join
 *   the line under my name, which is split in two: how to reach me
 *   (location, phone, email), then links.
 */

export interface TailorOptions {
  resume: string;
  bullets: DraftBullet[];
  /** The draft's tailored summary; ignored when missing or flagged. */
  summary?: DraftSummary | null | undefined;
  /** The posting text, for ordering skills. */
  posting: string;
  /** Extra contact details, e.g. email and phone. */
  contact?: string[];
  /** How many new bullets to use, most relevant first. Defaults to all. */
  maxAdditions?: number;
  /** From the gap analysis; orders the skills lines. */
  roleCategory?: RoleCategory | undefined;
  /** Parsed bullet metadata (IDs, project groups, anchors, pairWith, immutable). */
  resumeBullets?: ResumeBullet[] | undefined;
  /** Texts of immutable bullets, which no rewrite may replace. */
  immutable?: string[];
  /** Texts of resume bullets to leave out. */
  drop?: string[];
}

export interface TailoredResume {
  markdown: string;
  /** How many rewritten bullets were used. */
  replaced: number;
  /** How many new bullets were added. */
  added: number;
  /** Whether the tailored summary was used. */
  summarized: boolean;
  /** How many resume bullets were left out to fit the page. */
  dropped: number;
}

const SUMMARY_HEADING = /^## (summary|profile|about)\b/i;

const SKILL_LINE = /^(\s*[-*]\s+\*\*[^*]+\*\*\s*)(.+)$/;
const SKILL_CATEGORY = /^\s*[-*]\s+\*\*([^*]+?):?\*\*:?\s*/;

interface Line {
  text: string;
  /** Left out of the output (see TailorOptions.drop). */
  dropped?: boolean;
  /** The entry this list item belongs to, if any. */
  entry?: string | undefined;
  /** Position of the drafted bullet that replaced this line, if any. */
  rank?: number;
  /** Metadata from parseResume for project grouping, `after`, and `pairWith`. */
  id?: string | undefined;
  project?: string | undefined;
  anchor?: boolean;
  pairWith?: string | undefined;
  after?: string | undefined;
  order?: number;
}

function orderSkills(items: string, posting: string): string {
  const skills = items.split(/,\s*/);
  // Match on the name without parentheticals ("AWS (Certified …)" -> "AWS"), using
  // tokenPattern so "Next.js" catches "NextJS" and "C++" doesn't match bare "C".
  const mentioned = (skill: string) => {
    const name = skill.replace(/\([^)]*\)/g, " ").trim();
    return name.length > 0 && tokenPattern(name).test(posting);
  };
  return [...skills.filter(mentioned), ...skills.filter((s) => !mentioned(s))].join(", ");
}

function skillRank(line: string, role: RoleCategory): number {
  const category = SKILL_CATEGORY.exec(line)?.[1]?.replace(/:+$/, "").trim().toLowerCase() ?? "";
  const order = SKILLS_ORDER[role];
  const index = order.findIndex((name) => name.toLowerCase() === category);
  return index === -1 ? order.length : index;
}

/**
 * Enforce the orphan-free invariant defensively: if a drop set removes all
 * anchor bullets for a project, drop that project's remaining mutable bullets too.
 */
function expandDropsForOrphans(resumeBullets: ResumeBullet[], dropping: Set<string>): Set<string> {
  if (resumeBullets.length === 0 || dropping.size === 0) return dropping;
  const expanded = new Set(dropping);
  const byProject = new Map<string, ResumeBullet[]>();
  for (const b of resumeBullets) {
    if (!b.project) continue;
    const key = `${comparable(b.entry)}::${b.project}`;
    const list = byProject.get(key) ?? [];
    list.push(b);
    byProject.set(key, list);
  }
  for (const group of byProject.values()) {
    const anchors = group.filter((b) => b.anchor);
    if (anchors.length === 0) continue;
    const anyAnchorDropped = anchors.some((a) => expanded.has(comparable(a.text)));
    const survivingAnchors = anchors.some((a) => !expanded.has(comparable(a.text)));
    if (anyAnchorDropped && !survivingAnchors) {
      for (const b of group) {
        if (!b.immutable) expanded.add(comparable(b.text));
      }
    }
  }
  return expanded;
}

/**
 * Enforce `after:<id>` ordering constraints so a bullet that references prior
 * work never appears before the bullet introducing it. Runs before `resolvePairs`
 * so paired bullets stay immediately adjacent while dependent bullets follow the pair.
 */
function resolveAfter(items: Line[]): Line[] {
  const result = [...items];
  for (let pass = 0; pass < result.length; pass++) {
    let moved = false;
    for (let i = 0; i < result.length; i++) {
      const item = result[i];
      if (!item?.after || item.after === item.id) continue;
      const prereqIndex = result.findIndex((l) => l.id === item.after);
      if (prereqIndex === -1 || i > prereqIndex) continue;
      // Splicing out `item` at i < prereqIndex shifts prereq to prereqIndex - 1,
      // so inserting at prereqIndex places `item` immediately after prereq.
      result.splice(i, 1);
      result.splice(prereqIndex, 0, item);
      moved = true;
      break;
    }
    if (!moved) break;
  }
  return result;
}

/** Move each bullet's `pairWith` target to immediately follow it, keeping all other order intact. */
function resolvePairs(items: Line[]): Line[] {
  const result = [...items];
  const owners = items.filter((l) => l.pairWith);
  for (const owner of owners) {
    const targetId = owner.pairWith;
    if (!targetId || targetId === owner.id) continue;
    const targetIndex = result.findIndex((l) => l.id === targetId);
    if (targetIndex === -1) continue;
    const [target] = result.splice(targetIndex, 1);
    const ownerIndex = result.indexOf(owner);
    if (ownerIndex === -1 || !target) continue;
    result.splice(ownerIndex + 1, 0, target);
  }
  return result;
}

/**
 * Rank bullets within one experience entry by project group:
 * 1. Score each bullet (rewritten bullets by draft rank, untouched below).
 * 2. Group bullets by project (ungrouped bullets form 1-item groups).
 * 3. Score each group as the max bullet score within it.
 * 4. Order groups by group score descending (ties keep original order).
 * 5. Within a group, place anchor bullet(s) first, then the rest by score.
 * 6. Insert entry additions after rewritten groups, before untouched groups.
 * 7. Resolve `pairWith` last so the named partner immediately follows its owner.
 */
function orderRun(
  run: Line[],
  additions: { text: string; entry: string }[],
  marker: string,
  totalRewrites: number,
): string[] {
  const scoreOf = (line: Line) => (line.rank !== undefined ? totalRewrites - line.rank : -1);

  interface Group {
    key: string;
    firstOrder: number;
    items: Line[];
  }
  const groups = new Map<string, Group>();
  run.forEach((line, idx) => {
    const key = line.project ? `project:${line.project}` : `line:${line.id ?? idx}`;
    const existing = groups.get(key);
    if (existing) existing.items.push(line);
    else groups.set(key, { key, firstOrder: line.order ?? idx, items: [line] });
  });

  const rankedGroups = [...groups.values()]
    .map((group) => ({
      ...group,
      maxScore: Math.max(...group.items.map(scoreOf)),
    }))
    .sort((a, b) => b.maxScore - a.maxScore || a.firstOrder - b.firstOrder);

  const sortWithin = (items: Line[]) =>
    [...items].sort(
      (a, b) =>
        Number(Boolean(b.anchor)) - Number(Boolean(a.anchor)) ||
        scoreOf(b) - scoreOf(a) ||
        (a.order ?? 0) - (b.order ?? 0),
    );

  const rewrittenLines: Line[] = [];
  const untouchedLines: Line[] = [];
  for (const group of rankedGroups) {
    const sorted = sortWithin(group.items);
    if (group.maxScore >= 0) rewrittenLines.push(...sorted);
    else untouchedLines.push(...sorted);
  }

  const extraLines: Line[] = additions.map((a) => ({ text: `${marker}${a.text}` }));
  return resolvePairs(resolveAfter([...rewrittenLines, ...extraLines, ...untouchedLines])).map(
    (l) => l.text,
  );
}

export function tailorResume({
  resume,
  bullets,
  summary,
  posting,
  contact = [],
  maxAdditions = Infinity,
  roleCategory,
  resumeBullets = [],
  immutable = [],
  drop = [],
}: TailorOptions): TailoredResume {
  const locked = new Set([
    ...immutable.map(comparable),
    ...resumeBullets.filter((b) => b.immutable).map((b) => comparable(b.text)),
  ]);
  const dropping = expandDropsForOrphans(resumeBullets, new Set(drop.map(comparable)));
  const metaByKey = new Map(resumeBullets.map((b) => [comparable(b.text), b]));
  let dropped = 0;
  const usable = bullets
    .map((bullet, rank) => ({ bullet, rank, source: comparable(bullet.source) }))
    .filter((b) => b.bullet.issues.length === 0 && b.source.length > 0);
  const rewrites = usable.filter((b) => b.bullet.entry === undefined);
  let additions = usable
    .filter((b) => b.bullet.entry !== undefined)
    .slice(0, maxAdditions)
    .map(({ bullet }) => ({ text: bullet.text, entry: comparable(bullet.entry ?? "") }));
  const used = new Set<number>();
  let section = "";
  let afterName = false;
  const newSummary = summary && summary.issues.length === 0 ? summary.text : undefined;
  let summarized = false;

  const resumeLines = resume.split("\n");
  const entryOf = listEntries(resumeLines);
  const lines: Line[] = resumeLines.map((text, index) => {
    if (text.startsWith("# ")) {
      afterName = true;
      return { text };
    }
    if (afterName && text.trim() !== "") {
      afterName = false;
      if (!text.startsWith("#")) return { text: contactLines(text, contact).join("\n") };
    }
    if (text.startsWith("## ")) section = text;

    // The summary's paragraphs become the one tailored paragraph.
    if (newSummary && SUMMARY_HEADING.test(section) && text.trim() && !text.startsWith("#")) {
      if (summarized) return { text: "" };
      summarized = true;
      return { text: newSummary };
    }

    const item = LIST_ITEM.exec(text);
    if (!item) return { text };
    const [, marker = "", content = ""] = item;
    const entry = entryOf[index];

    if (section.toLowerCase().includes("skill")) {
      const skill = SKILL_LINE.exec(text);
      return skill
        ? { text: `${skill[1] ?? ""}${orderSkills(skill[2] ?? "", posting)}` }
        : { text };
    }

    const key = comparable(content);
    const meta = metaByKey.get(key);
    const metaFields = {
      id: meta?.id,
      project: meta?.project,
      anchor: meta?.anchor ?? false,
      pairWith: meta?.pairWith,
      after: meta?.after,
      order: index,
    };
    if (dropping.has(key)) {
      dropped++;
      return { text, entry, ...metaFields, dropped: true };
    }
    if (locked.has(key)) return { text, entry, ...metaFields };
    // Match by bullet ID first when available, falling back to source text for older drafts.
    const match =
      (meta?.id ? rewrites.find((b) => !used.has(b.rank) && b.bullet.id === meta.id) : undefined) ??
      rewrites.find(
        (b) => !used.has(b.rank) && key.includes(b.source) && b.source.length >= key.length / 2,
      );
    if (!match) return { text, entry, ...metaFields };
    used.add(match.rank);
    return { text: `${marker}${match.bullet.text}`, rank: match.rank, entry, ...metaFields };
  });

  // Order the skills lines for the role (a stable sort keeps ties in place).
  if (roleCategory) {
    let inSkills = false;
    const skillIndexes: number[] = [];
    resumeLines.forEach((text, i) => {
      if (text.startsWith("## ")) inSkills = text.toLowerCase().includes("skill");
      if (inSkills && SKILL_LINE.test(text)) skillIndexes.push(i);
    });
    const ordered = skillIndexes
      .map((i) => lines[i] as Line)
      .sort((a, b) => skillRank(a.text, roleCategory) - skillRank(b.text, roleCategory));
    skillIndexes.forEach((lineIndex, k) => {
      lines[lineIndex] = ordered[k] as Line;
    });
  }

  // Reorder each run of consecutive list items by project group, anchors, and pairs.
  const out: string[] = [];
  let run: Line[] = [];
  let added = 0;
  const flush = () => {
    const first = run[0];
    if (!first) return;
    const marker = LIST_ITEM.exec(first.text)?.[1] ?? "- ";
    const entry = first.entry === undefined ? undefined : comparable(first.entry);
    const extra = additions.filter((a) => entry !== undefined && a.entry === entry);
    additions = additions.filter((a) => !extra.includes(a));
    added += extra.length;
    out.push(...orderRun(run, extra, marker, rewrites.length));
    run = [];
  };
  for (const line of lines) {
    if (line.dropped) continue;
    if (LIST_ITEM.test(line.text)) {
      run.push(line);
    } else {
      flush();
      out.push(line.text);
    }
  }
  flush();

  return { markdown: out.join("\n"), replaced: used.size, added, summarized, dropped };
}

const LINK = /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/;

/**
 * "Emerson, NJ · github.com/me" plus extras becomes
 * ["Emerson, NJ | 555-555-5555 | me@example.com", "linkedin.com/in/me | github.com/me"].
 * Extra links come first, in the order given.
 */
export function contactLines(line: string, extra: string[]): string[] {
  const own = line.split(/\s+[·|]\s+/).map((part) => part.trim());
  const isLink = (part: string) => LINK.test(part) && !part.includes("@");
  const reach = [...own, ...extra].filter((part) => part && !isLink(part));
  const rank = (part: string) => (part.includes("@") ? 2 : /\d{3}.*\d{4}/.test(part) ? 1 : 0);
  const links = [...extra.filter(isLink), ...own.filter(isLink)];
  return [
    [...reach].sort((a, b) => rank(a) - rank(b)).join(" | "),
    [...new Set(links)].join(" | "),
  ].filter(Boolean);
}

export function contactFromEnv(env: {
  RESUME_EMAIL?: string | undefined;
  RESUME_PHONE?: string | undefined;
  RESUME_LINKS?: string | undefined;
}): string[] {
  const links = (env.RESUME_LINKS ?? "")
    .split(",")
    .map((link) => link.trim())
    .filter(Boolean);
  return [...links, env.RESUME_EMAIL, env.RESUME_PHONE].filter((v): v is string => !!v);
}

/**
 * The role from a posting title, without the noise postings add:
 * "Full Stack Developer (React/Node) | Newark" -> "Full Stack Developer", and
 * "Full-Stack Engineer / Senior Full-Stack Engineer" -> "Full-Stack Engineer".
 */
export function roleFromTitle(title: string): string {
  const role = title
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .split(/\s+[|/–—-]\s+|,/)[0]
    ?.trim();
  return (role ?? "").split(/\s+/).slice(0, 6).join(" ");
}

/**
 * "Anthony_Fox_Forward_Deployed_Engineer_Resume_Acme.pdf", from the resume's
 * heading, the job title, and the company. The role is left out when the
 * posting doesn't name one.
 */
export function resumeFileName(resume: string, title: string, company: string): string {
  const name = /^# (.+)$/m.exec(resume)?.[1] ?? "Resume";
  const part = (text: string) =>
    text
      .normalize("NFKD")
      .replace(/[^A-Za-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
  return [part(name), part(roleFromTitle(title)), "Resume", part(company)]
    .filter(Boolean)
    .join("_")
    .concat(".pdf");
}
