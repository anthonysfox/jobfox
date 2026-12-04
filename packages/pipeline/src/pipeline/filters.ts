import type { FilterConfig } from "../core/config.ts";
import { UNKNOWN_TITLE } from "../core/job.ts";
import {
  containsPhrase,
  normalizeCompany,
  normalizeTitleText,
  toPhraseText,
} from "../lib/normalize.ts";
import type { CanonicalJob } from "./dedupe.ts";

type FilterableJob = Pick<
  CanonicalJob,
  "companyName" | "title" | "location" | "workplaceType" | "employmentType"
>;

/** Title matching goes through the same aliases as dedupe, without stripping bracketed tags like "(Intern)". */
function titleHas(title: string, phrase: string): boolean {
  return containsPhrase(normalizeTitleText(title), normalizeTitleText(phrase));
}

const WORKPLACE_WORDS = /\b(remote|hybrid|onsite|on site|in office|first|only|fully|or|and)\b/g;
const US_ELIGIBLE =
  /\b(us|usa|united states|america|north america|global|worldwide|anywhere|est|et|eastern|pst|pt|pacific|cst|ct|central|mountain)\b/;
const US_STATE =
  /, ?(?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b/;

/**
 * A remote job counts as US-eligible when it names nowhere ("Remote"), names
 * the US or a US time zone, says global, or gives a "City, ST" location.
 */
function isUsEligible(location: string): boolean {
  const text = toPhraseText(location).replace(WORKPLACE_WORDS, "").trim();
  return !text || US_ELIGIBLE.test(text) || US_STATE.test(location);
}

function checkLocation(job: FilterableJob, filters: FilterConfig): string | null {
  const location = job.location ?? "";
  const isRemote = job.workplaceType === "REMOTE" || /\bremote\b/i.test(location);

  if (filters.locations.some((place) => containsPhrase(location, place))) return null;

  if (isRemote) {
    if (!filters.remoteOk) return "remote:not-allowed";
    const region = filters.remoteExcludedRegions.find(
      (r) => containsPhrase(location, r) || containsPhrase(job.title, r),
    );
    if (region) return `remote:region:${region}`;
    return filters.remoteUsOnly && !isUsEligible(location) ? "remote:outside-us" : null;
  }

  // Unknown location: keep it and let me decide in review rather than drop it silently.
  if (!location.trim()) return null;

  return "location:not-allowed";
}

/** Whether a title is the work I'm mainly after. An unknown title counts, so it still gets reviewed. */
export function isCoreTitle(title: string, filters: FilterConfig): boolean {
  return (
    title === UNKNOWN_TITLE ||
    filters.coreTitles.length === 0 ||
    filters.coreTitles.some((phrase) => titleHas(title, phrase))
  );
}

/** Whether a title is tech work. Anything that doesn't name it counts as non-tech. */
export function isTechTitle(title: string, filters: FilterConfig): boolean {
  return (
    filters.techTitles.some((phrase) => titleHas(title, phrase)) &&
    !filters.notTechTitles.some((phrase) => titleHas(title, phrase))
  );
}

/** Returns why a job fails the hard filters. An empty array means it passed. */
export function rejectReasons(job: FilterableJob, filters: FilterConfig): string[] {
  const reasons: string[] = [];

  const company = normalizeCompany(job.companyName);
  if (filters.companyBlocklist.some((blocked) => normalizeCompany(blocked) === company)) {
    reasons.push("company:blocklisted");
  }

  for (const phrase of filters.seniorityExclude) {
    if (titleHas(job.title, phrase)) reasons.push(`seniority:${phrase}`);
  }

  for (const phrase of filters.titleExclude) {
    if (titleHas(job.title, phrase)) reasons.push(`title:excluded:${phrase}`);
  }

  // Like unknown locations, an unknown title goes to review instead of being rejected.
  if (
    job.title !== UNKNOWN_TITLE &&
    filters.titleKeywords.length > 0 &&
    !filters.titleKeywords.some((keyword) => titleHas(job.title, keyword))
  ) {
    reasons.push("title:no-keyword-match");
  }

  const locationReason = checkLocation(job, filters);
  if (locationReason) reasons.push(locationReason);

  // Unlike location, an unknown type isn't kept for contract-only: most postings that
  // don't say are permanent, so keeping them would bury the contract roles.
  if (filters.employment === "contract" && job.employmentType !== "CONTRACT") {
    reasons.push("employment:not-contract");
  }
  if (filters.employment === "permanent" && job.employmentType === "CONTRACT") {
    reasons.push("employment:contract");
  }

  return reasons;
}
