import { describe, expect, it } from "vitest";
import type { FilterConfig } from "../core/config.ts";
import { UNKNOWN_TITLE } from "../core/job.ts";
import { isCoreTitle, isTechTitle, rejectReasons } from "./filters.ts";

const filters: FilterConfig = {
  titleKeywords: ["full stack", "frontend", "software engineer", "solutions engineer"],
  locations: ["new york", "nyc", "jersey city", "hoboken"],
  remoteOk: true,
  remoteUsOnly: true,
  remoteExcludedRegions: ["europe", "emea", "uk", "canada"],
  seniorityExclude: ["staff", "principal", "director"],
  titleExclude: [],
  coreTitles: [],
  techTitles: ["engineer", "data"],
  notTechTitles: ["civil", "data entry"],
  companyBlocklist: ["Globex Corporation"],
  employment: "any",
};

const base = {
  companyName: "Acme",
  title: "Full Stack Engineer",
  location: "New York, NY",
  workplaceType: "HYBRID" as const,
  employmentType: "UNKNOWN" as const,
};

describe("isCoreTitle", () => {
  const sorted = { ...filters, coreTitles: ["full stack", "frontend"] };

  it("matches across spelling variants", () => {
    expect(isCoreTitle("Front-End Engineer", sorted)).toBe(true);
    expect(isCoreTitle("Operations Coordinator", sorted)).toBe(false);
  });

  it("counts an unknown title, and everything when no list is set", () => {
    expect(isCoreTitle(UNKNOWN_TITLE, sorted)).toBe(true);
    expect(isCoreTitle("Operations Coordinator", filters)).toBe(true);
  });
});

describe("isTechTitle", () => {
  it.each([
    ["Golang Engineer", true],
    ["Senior Data Analyst", true],
    ["Civil Engineer", false],
    ["Data Entry Clerk", false],
    ["Executive Assistant", false],
  ])("%s -> %s", (title, expected) => {
    expect(isTechTitle(title, filters)).toBe(expected);
  });
});

describe("rejectReasons", () => {
  it("passes a matching job", () => {
    expect(rejectReasons(base, filters)).toEqual([]);
  });

  it("keeps only jobs that say they're contract when contract-only", () => {
    const contractOnly = { ...filters, employment: "contract" as const };
    expect(rejectReasons({ ...base, employmentType: "CONTRACT" }, contractOnly)).toEqual([]);
    expect(rejectReasons({ ...base, employmentType: "PERMANENT" }, contractOnly)).toEqual([
      "employment:not-contract",
    ]);
    expect(rejectReasons(base, contractOnly)).toEqual(["employment:not-contract"]);
  });

  it("drops only known contract jobs when permanent-only", () => {
    const permanentOnly = { ...filters, employment: "permanent" as const };
    expect(rejectReasons({ ...base, employmentType: "CONTRACT" }, permanentOnly)).toEqual([
      "employment:contract",
    ]);
    expect(rejectReasons(base, permanentOnly)).toEqual([]);
  });

  it("matches title keywords across spelling variants", () => {
    expect(rejectReasons({ ...base, title: "Fullstack Developer" }, filters)).toEqual([]);
    expect(rejectReasons({ ...base, title: "Front-End Engineer" }, filters)).toEqual([]);
  });

  it("rejects titles without a keyword", () => {
    expect(rejectReasons({ ...base, title: "Account Executive" }, filters)).toEqual([
      "title:no-keyword-match",
    ]);
  });

  it("allows every title when there are no keywords", () => {
    const open = { ...filters, titleKeywords: [] };
    expect(rejectReasons({ ...base, title: "Operations Coordinator" }, open)).toEqual([]);
  });

  it("rejects excluded titles as whole phrases only", () => {
    const excluding = { ...filters, titleKeywords: [], titleExclude: ["cook", "sales rep"] };
    expect(rejectReasons({ ...base, title: "Line Cook" }, excluding)).toEqual([
      "title:excluded:cook",
    ]);
    expect(rejectReasons({ ...base, title: "Inside Sales Rep" }, excluding)).toEqual([
      "title:excluded:sales rep",
    ]);
    expect(rejectReasons({ ...base, title: "Cookbook Editor" }, excluding)).toEqual([]);
    expect(rejectReasons({ ...base, title: "Sales Operations Analyst" }, excluding)).toEqual([]);
  });

  it("rejects excluded seniority, including inside parentheses", () => {
    expect(rejectReasons({ ...base, title: "Staff Software Engineer" }, filters)).toEqual([
      "seniority:staff",
    ]);
    expect(rejectReasons({ ...base, title: "Software Engineer (Staff)" }, filters)).toEqual([
      "seniority:staff",
    ]);
  });

  it("does not treat 'Staffing' as 'Staff'", () => {
    expect(
      rejectReasons({ ...base, title: "Software Engineer, Staffing Platform" }, filters),
    ).toEqual([]);
  });

  it("matches the blocklist after normalizing company names", () => {
    expect(rejectReasons({ ...base, companyName: "Globex Corp." }, filters)).toEqual([
      "company:blocklisted",
    ]);
  });

  it("rejects on-site jobs elsewhere", () => {
    expect(
      rejectReasons({ ...base, location: "Austin, TX", workplaceType: "ONSITE" }, filters),
    ).toEqual(["location:not-allowed"]);
  });

  it("accepts NJ cities from the config", () => {
    expect(rejectReasons({ ...base, location: "Jersey City, NJ" }, filters)).toEqual([]);
  });

  it("accepts US remote jobs", () => {
    expect(
      rejectReasons({ ...base, location: "Remote (US)", workplaceType: "REMOTE" }, filters),
    ).toEqual([]);
  });

  it("accepts a remote job whose location field is a city", () => {
    expect(
      rejectReasons({ ...base, location: "San Francisco, CA", workplaceType: "REMOTE" }, filters),
    ).toEqual([]);
  });

  it("rejects remote jobs limited to excluded regions", () => {
    expect(
      rejectReasons({ ...base, location: "Remote - Europe", workplaceType: "REMOTE" }, filters),
    ).toEqual(["remote:region:europe"]);
    expect(
      rejectReasons(
        { ...base, title: "Frontend Engineer (EMEA)", location: "Remote", workplaceType: "REMOTE" },
        filters,
      ),
    ).toEqual(["remote:region:emea"]);
  });

  it.each([
    "Remote",
    "Remote (US)",
    "United States",
    "REMOTE (US Timezones)",
    "Remote (Global)",
    "Austin, TX",
  ])("treats remote in %s as US-eligible", (location) => {
    expect(rejectReasons({ ...base, location, workplaceType: "REMOTE" }, filters)).toEqual([]);
  });

  it.each([
    "Spain",
    "Singapore",
    "Mexico City",
    "Toronto, ON",
    "Paris, FR",
    "Sydney, AU",
    "REMOTE (Poland or Romania)",
    "Remote (EU time zone)",
  ])("rejects remote in %s as outside the US", (location) => {
    expect(rejectReasons({ ...base, location, workplaceType: "REMOTE" }, filters)).toEqual([
      "remote:outside-us",
    ]);
  });

  it("allows non-US remote when remoteUsOnly is off", () => {
    expect(
      rejectReasons(
        { ...base, location: "Spain", workplaceType: "REMOTE" },
        { ...filters, remoteUsOnly: false },
      ),
    ).toEqual([]);
  });

  it("rejects remote jobs when remote is off", () => {
    expect(
      rejectReasons(
        { ...base, location: "Remote", workplaceType: "REMOTE" },
        { ...filters, remoteOk: false },
      ),
    ).toEqual(["remote:not-allowed"]);
  });

  it("keeps jobs with an unknown location", () => {
    expect(rejectReasons({ ...base, location: null, workplaceType: "UNKNOWN" }, filters)).toEqual(
      [],
    );
  });

  it("keeps jobs with an unknown title", () => {
    expect(rejectReasons({ ...base, title: UNKNOWN_TITLE }, filters)).toEqual([]);
  });

  it("collects every reason", () => {
    expect(
      rejectReasons(
        {
          companyName: "Globex",
          title: "Principal Engineer",
          location: "Austin, TX",
          workplaceType: "ONSITE",
          employmentType: "UNKNOWN",
        },
        filters,
      ),
    ).toEqual([
      "company:blocklisted",
      "seniority:principal",
      "title:no-keyword-match",
      "location:not-allowed",
    ]);
  });
});
