import { renderResumePdf, type RenderedResume } from "./render.ts";
import type { ResumeBullet } from "./rules.ts";
import { tailorResume, type TailoredResume, type TailorOptions } from "./tailor.ts";

/** How far the gaps between sections, entries, and bullets may grow to fill the page. */
export const MAX_SPACING = 2;
/** How far they may shrink to keep the page to one, when the content is a little over. */
export const MIN_SPACING = 0.8;
const SPACING_STEP = 0.05;

type Built = RenderedResume & TailoredResume & { spacing: number };

/**
 * The tailored resume with as many new bullets as fit on one page, most
 * relevant first. The model ranks the bullets; code decides how many fit, by
 * rendering and counting pages. Rendering takes milliseconds, so trying each
 * count is cheaper than estimating text height.
 *
 * The tailored summary comes before new bullets: it's what a reader sees
 * first. If even the summary alone pushes the page over, the original stays.
 *
 * Once the content is settled, the gaps between sections and bullets grow
 * until the page is full, so a resume with room to spare doesn't end two
 * inches early. Spacing, not type size: larger type rewraps lines, and even
 * 4% left single words ("Linux") on their own lines.
 *
 * Only when nothing fits at normal spacing do the gaps shrink, down to
 * MIN_SPACING, so a resume slightly over a page stays on one.
 *
 * Last resort: if even that overflows, my own bullets come out one at a time,
 * highest priority number first (the markers in resume.md), never an
 * immutable one. Static priorities make the cut deterministic: the same draft
 * always loses the same bullets.
 */
/**
 * Progressive drop sets by priority (highest number first), enforcing the
 * orphan-free invariants:
 * - An anchor bullet is never dropped while non-anchor bullets in its project survive.
 * - If dropping an anchor would leave only non-anchor bullets in that project,
 *   the entire project is dropped instead (unless any surviving bullet is immutable).
 */
export function buildDropPlan(meta: ResumeBullet[]): string[][] {
  const projectKey = (b: ResumeBullet) => (b.project ? `${b.entry}::${b.project}` : null);
  const candidates = meta
    .filter((b) => !b.immutable)
    // Highest number first; on a tie, the later bullet goes first.
    .map((b, i) => ({ b, i }))
    .sort((x, y) => y.b.priority - x.b.priority || y.i - x.i)
    .map(({ b }) => b);

  const surviving = new Set(meta.map((b) => b.id));
  const dropped: string[] = [];
  const plan: string[][] = [];

  for (const candidate of candidates) {
    if (!surviving.has(candidate.id)) continue;
    const key = projectKey(candidate);
    if (key && candidate.anchor) {
      const siblings = meta.filter((b) => surviving.has(b.id) && projectKey(b) === key);
      const nonAnchors = siblings.filter((b) => !b.anchor);
      if (nonAnchors.length > 0) {
        // Never orphan non-anchor bullets: either drop the whole project or skip if immutable.
        if (siblings.some((b) => b.immutable)) continue;
        for (const sibling of siblings) {
          surviving.delete(sibling.id);
          dropped.push(sibling.text);
        }
        plan.push([...dropped]);
        continue;
      }
    }
    surviving.delete(candidate.id);
    dropped.push(candidate.text);
    plan.push([...dropped]);
  }
  return plan;
}

export async function buildTailoredResume(
  options: Omit<TailorOptions, "maxAdditions" | "immutable" | "drop"> & {
    /** The resume's bullets with IDs, priority, and metadata (parseResume). */
    resumeBullets?: ResumeBullet[];
  },
): Promise<Built> {
  const { resumeBullets: meta = [], ...rest } = options;
  const immutable = meta.filter((b) => b.immutable).map((b) => b.text);
  const tailorOptions = { ...rest, resumeBullets: meta, immutable };
  const built = await fitWithContent(tailorOptions);
  if (built) return built;

  for (const drop of buildDropPlan(meta)) {
    for (const summary of options.summary ? [options.summary, null] : [null]) {
      const tailored = tailorResume({ ...tailorOptions, summary, maxAdditions: 0, drop });
      const fitted = await fitPage(tailored, MIN_SPACING);
      if (fitted) return fitted;
    }
  }

  // Longer than a page even with every droppable bullet gone: leave it as it is.
  const tailored = tailorResume({ ...tailorOptions, summary: null, maxAdditions: 0 });
  return { ...tailored, ...(await renderResumePdf(tailored.markdown)), spacing: 1 };
}

/** The best fit with all of my bullets kept, or null if nothing fits one page. */
async function fitWithContent(options: Omit<TailorOptions, "maxAdditions">): Promise<Built | null> {
  const available = options.bullets.filter(
    (b) => b.entry !== undefined && b.issues.length === 0,
  ).length;
  // Prefer keeping the tailored summary (even if spacing tightens slightly) before falling back to baseline.
  const summaries = options.summary ? [options.summary, null] : [null];
  for (const summary of summaries) {
    for (const minSpacing of [1, MIN_SPACING]) {
      for (let count = available; count >= 0; count--) {
        const tailored = tailorResume({ ...options, summary, maxAdditions: count });
        const built = await fitPage(tailored, minSpacing);
        if (built) return built;
      }
    }
  }
  return null;
}

/** The largest spacing from MAX_SPACING down to minSpacing that keeps one page, or null. */
async function fitPage(tailored: TailoredResume, minSpacing: number): Promise<Built | null> {
  // Tighter spacing never adds pages, so if the smallest doesn't fit, nothing will.
  const tightest = await renderResumePdf(tailored.markdown, { spacing: minSpacing });
  if (tightest.pages !== 1) return null;

  const steps = Math.round((MAX_SPACING - minSpacing) / SPACING_STEP);
  if (steps <= 0) return { ...tailored, ...tightest, spacing: minSpacing };

  // Short resumes fit at MAX_SPACING immediately; otherwise binary search the largest step.
  const widestSpacing = minSpacing + steps * SPACING_STEP;
  const widest = await renderResumePdf(tailored.markdown, { spacing: widestSpacing });
  if (widest.pages === 1) return { ...tailored, ...widest, spacing: widestSpacing };

  let lo = 1;
  let hi = steps - 1;
  let best: Built = { ...tailored, ...tightest, spacing: minSpacing };
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const spacing = minSpacing + mid * SPACING_STEP;
    const rendered = await renderResumePdf(tailored.markdown, { spacing });
    if (rendered.pages === 1) {
      best = { ...tailored, ...rendered, spacing };
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}
