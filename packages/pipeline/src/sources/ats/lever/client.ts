import type { Job, WorkplaceType } from "../../../core/job.ts";
import { htmlToText } from "../../../lib/html.ts";
import { HttpError, type HttpClient } from "../../../lib/http.ts";
import { inferEmploymentType, inferWorkplaceType } from "../../../lib/normalize.ts";
import type { AtsBoard, AtsClient } from "../types.ts";
import { leverPostingSchema, leverPostingsResponseSchema, type LeverPosting } from "./schema.ts";

// https://github.com/lever/postings-api

export const LEVER_API_HOST = "api.lever.co";

const WORKPLACE_TYPES: Record<string, WorkplaceType> = {
  onsite: "ONSITE",
  hybrid: "HYBRID",
  remote: "REMOTE",
};

/** Lever splits a posting into an intro, titled lists (HTML), and a closing section. */
function buildDescription(posting: LeverPosting): string {
  const lists = posting.lists.map((list) => `${list.text.trim()}\n${htmlToText(list.content)}`);
  return [posting.descriptionPlain, ...lists, posting.additionalPlain]
    .map((section) => section.trim())
    .filter(Boolean)
    .join("\n\n");
}

export function toJob(posting: LeverPosting, board: AtsBoard): Job {
  const location = posting.categories.location ?? null;
  const description = buildDescription(posting);

  // Skip hourly/monthly wages; Salary has no period and would mislead scoring's pay check.
  const annualSalary =
    posting.salaryRange &&
    (!posting.salaryRange.interval || /year/i.test(posting.salaryRange.interval)) &&
    (posting.salaryRange.min != null || posting.salaryRange.max != null)
      ? {
          min: posting.salaryRange.min != null ? Math.round(posting.salaryRange.min) : null,
          max: posting.salaryRange.max != null ? Math.round(posting.salaryRange.max) : null,
          currency: posting.salaryRange.currency ?? null,
        }
      : null;

  return {
    source: "LEVER",
    externalId: posting.id,
    url: posting.hostedUrl,
    applyUrl: posting.applyUrl,
    title: posting.text,
    // Lever doesn't return a company name.
    companyName: board.companyName,
    location,
    workplaceType:
      WORKPLACE_TYPES[posting.workplaceType ?? ""] ?? inferWorkplaceType(posting.text, location),
    employmentType: inferEmploymentType({
      label: posting.categories.commitment,
      title: posting.text,
      description,
    }),
    description: description || null,
    descriptionTruncated: false,
    salary: annualSalary,
    postedAt: new Date(posting.createdAt),
    raw: posting,
  };
}

function postingsUrl(board: AtsBoard, path = ""): URL {
  const url = new URL(
    `https://${LEVER_API_HOST}/v0/postings/${encodeURIComponent(board.slug)}${path}`,
  );
  url.searchParams.set("mode", "json");
  return url;
}

export async function listLeverJobs(http: HttpClient, board: AtsBoard): Promise<Job[]> {
  const postings = await http.getJson(postingsUrl(board), leverPostingsResponseSchema);
  return postings.map((posting) => toJob(posting, board));
}

export async function getLeverJob(
  http: HttpClient,
  board: AtsBoard,
  postingId: string,
): Promise<Job | null> {
  try {
    return toJob(
      await http.getJson(postingsUrl(board, `/${postingId}`), leverPostingSchema),
      board,
    );
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return null;
    throw error;
  }
}

export const leverClient: AtsClient = {
  listJobs: listLeverJobs,
  getJob: getLeverJob,
};
