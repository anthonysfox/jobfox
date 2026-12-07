import type { Draft } from "../../drafting/drafter.ts";
import type { GapAnalysisResult } from "../../drafting/gaps.ts";

/**
 * Regression fixture from the v4 Forward Deployed Engineer run for Scalr.
 * Captures the four known-bad v4 defects so v5 fixes are verified against them:
 * 1. Flat rewrite ranking put PlaylistFox details & JobFox ahead of exp_pf_core.
 * 2. Compression stripped "job-market" and "compliance terms".
 * 3. Summary kept the baseline full-stack framing instead of forward_deployed.
 * 4. Skills pushed Data & Cloud down to #4 behind Frontend and AI & Practices.
 */

export const SCALR_JD = `Forward Deployed Engineer - Scalr (Remote US)

Scalr is an enterprise Terraform and OpenTofu automation platform for cloud infrastructure teams.
As a Forward Deployed Engineer, you will work directly with enterprise customers on cloud
infrastructure automation, REST APIs, backend integrations, Terraform workflows, RBAC, and
AI-assisted developer tooling in AWS and Linux environments.`;

export const SCALR_RESUME_SOURCE = `# Sam Doe

Emerson, NJ · github.com/samdoe

## Summary
Full-stack software engineer specializing in React and TypeScript, with 6+ years building enterprise web applications. Led the frontend modernization of two enterprise apps at EarthCam, cutting page load from 60+ seconds to under 2.

## Technical skills
- **Languages:** TypeScript, JavaScript (ES6+), SQL, HTML5, CSS3, PHP
- **Frontend:** React, Next.js, Redux, Zustand, Tailwind CSS
- **Backend & APIs:** Node.js, Express, RESTful API Design, Authentication & RBAC, OAuth, Rate Limiting & Retry Handling
- **Data & Cloud:** PostgreSQL, pgvector, Prisma, AWS (Certified Solutions Architect, Lambda, S3), Terraform, Docker, Linux
- **AI & Practices:** Model Context Protocol (MCP), LLM Tool Calling, Vercel AI SDK, Vector Search & Embeddings, GitHub Actions (CI/CD)

## Experience

### Independent Software Development - Emerson, NJ
**Full-Stack Engineer**, July 2025 - Present
- Built PlaylistFox (playlistfox.com), a Next.js 15, React 19, TypeScript, and Prisma/PostgreSQL music web app that syncs new tracks from selected source playlists into managed Spotify playlists via an hourly GitHub Actions cron pipeline. <!-- id:exp_pf_core project:playlistfox anchor priority:2 -->
- Built a human-in-the-loop AI assistant on the Vercel AI SDK with streamed responses and Zod-validated tool calls, where every proposed playlist change waits for the user to approve an interactive confirmation card. <!-- id:exp_pf_ai_sdk project:playlistfox priority:6 -->
- Shipped a Model Context Protocol (MCP) server exposing six typed tools behind hashed, expiring, revocable access tokens, letting external AI assistants search, subscribe, trigger syncs, and run semantic queries against the live app. <!-- id:exp_pf_mcp project:playlistfox priority:5 -->
- Built semantic track search on pgvector with Gemini embeddings, traced weak mood results to song titles and noisy metadata, and redesigned the indexing pipeline to embed verified, title-free track descriptions. <!-- id:exp_pf_semantic_search project:playlistfox priority:8 -->
- Wrote resilient Spotify, MusicBrainz, and Last.fm API clients with shared rate limiting, exponential backoff, and Retry-After handling, shaping the data model around each API's storage and AI-use compliance terms. <!-- id:exp_pf_api_clients project:playlistfox priority:9 retain:"compliance terms" -->
- Designed a job-market data pipeline (TypeScript, Node.js, PostgreSQL) that ingests and normalizes postings from multiple sources and scores role alignment against a structured profile using LLM evaluation. <!-- id:exp_jobfox_pipeline project:jobfox anchor priority:12 retain:"job-market" -->

### EarthCam - Upper Saddle River, NJ
**Software Engineer** (Promoted from Associate Software Engineer), January 2019 - July 2025
- Led the frontend modernization of two legacy AngularJS web applications used by hundreds of enterprise clients to manage thousands of site cameras, rebuilding them in React and TypeScript and cutting initial page load times from 60+ seconds to under 2 seconds. <!-- id:exp_ec_modernization project:earthcam-platform priority:1 immutable pairWith:exp_ec_feature_flag -->
- Built the feature flag that moved clients onto the rebuilt applications by organization and permissions, with the legacy and new versions running in tandem throughout the migration. <!-- id:exp_ec_feature_flag project:earthcam-platform priority:4 -->
- Engineered the client-facing alert configuration dashboard in Laravel and JavaScript, used across hundreds of construction projects, where customers configured notifications for AI-detected job site events, time windows, recipient routing, and product upgrade paths. <!-- id:exp_ec_alert_dashboard project:earthcam-platform priority:3 -->
- Delivered the customer admin portal for user and access management, modeling per-account RBAC permissions across projects so enterprise administrators could provision and manage their own users. <!-- id:exp_ec_admin_portal project:earthcam-platform priority:7 -->
- Built the client-facing web interface for a partner integration marketplace, surfacing third-party provider data alongside job site documentation and project records. <!-- id:exp_ec_marketplace project:earthcam-platform priority:10 -->
- Ramped the wider engineering team onto the migrated React and TypeScript codebase, onboarded incoming developers onto the team's Laravel services, and demoed shipped features to clients and other departments. <!-- id:exp_ec_onboarding project:earthcam-platform priority:11 after:exp_ec_modernization -->

## Certifications & education
AWS Certified Solutions Architect - Associate (SAA-C03), 2026
Rowan University, Glassboro, NJ - BA in Computing and Informatics, December 2018`;

export const SCALR_GAP_ANALYSIS: GapAnalysisResult = {
  roleCategory: "forward_deployed",
  verifiedMatches: [
    {
      jdRequirement: "REST APIs and backend integrations",
      exactJdPhrase: "REST APIs, backend integrations",
      profileEvidenceId: "exp_pf_api_clients",
    },
    {
      jdRequirement: "RBAC",
      exactJdPhrase: "RBAC",
      profileEvidenceId: "exp_ec_admin_portal",
    },
    {
      jdRequirement: "AI-assisted developer tooling",
      exactJdPhrase: "AI-assisted developer tooling",
      profileEvidenceId: "exp_pf_mcp",
    },
  ],
  adjacentBridges: [
    {
      jdRequirement: "Enterprise Terraform automation",
      closestProfileEquivalent: "AWS Solutions Architect certification and Terraform basics",
      evidenceId: "skills_data_cloud",
    },
  ],
  trueGaps: [
    {
      jdRequirement: "Production OpenTofu operations",
      normalizedTag: "kubernetes_terraform_prod",
      rawLabel: "OpenTofu production ops",
      category: "cloud_ops",
    },
  ],
  rejected: [],
};

/** The known-bad v4 draft output: shuffled ranking, stripped phrases, baseline summary. */
export const SCALR_V4_BAD_DRAFT: Draft = {
  summary: {
    // Defect 3: baseline full-stack opening instead of forward_deployed framing.
    text: "Full-stack software engineer specializing in React and TypeScript, with 6+ years building enterprise web applications. Led the frontend modernization of two enterprise apps at EarthCam, cutting page load from 60+ seconds to under 2.",
    sources: [
      "Full-stack software engineer specializing in React and TypeScript, with 6+ years building enterprise web applications. Led the frontend modernization of two enterprise apps at EarthCam, cutting page load from 60+ seconds to under 2.",
    ],
    issues: [],
  },
  bullets: [
    // Defect 1: these 4 Independent rewrites ranked ahead of untouched exp_pf_core,
    // and exp_jobfox_pipeline landed in the middle of PlaylistFox bullets.
    {
      id: "exp_pf_ai_sdk",
      text: "Built an AI-assisted developer tooling workflow on the Vercel AI SDK with streamed responses and Zod-validated tool calls waiting on user approval for playlist changes.",
      source:
        "Built a human-in-the-loop AI assistant on the Vercel AI SDK with streamed responses and Zod-validated tool calls, where every proposed playlist change waits for the user to approve an interactive confirmation card.",
      issues: [],
    },
    {
      id: "exp_pf_mcp",
      text: "Shipped an MCP server exposing six typed tools behind hashed, revocable tokens so external assistants can query and trigger syncs against the live app.",
      source:
        "Shipped a Model Context Protocol (MCP) server exposing six typed tools behind hashed, expiring, revocable access tokens, letting external AI assistants search, subscribe, trigger syncs, and run semantic queries against the live app.",
      issues: [],
    },
    {
      id: "exp_jobfox_pipeline",
      // Defect 2: "job-market" stripped during compression.
      text: "Designed a data pipeline (TypeScript, Node.js, PostgreSQL) that ingests and normalizes postings from multiple sources and scores role alignment using LLM evaluation.",
      source:
        "Designed a job-market data pipeline (TypeScript, Node.js, PostgreSQL) that ingests and normalizes postings from multiple sources and scores role alignment against a structured profile using LLM evaluation.",
      issues: [],
    },
    {
      id: "exp_pf_api_clients",
      // Defect 2: "compliance terms" stripped during compression.
      text: "Wrote resilient Spotify, MusicBrainz, and Last.fm API clients with shared rate limiting, exponential backoff, and Retry-After handling shaped around each API's terms.",
      source:
        "Wrote resilient Spotify, MusicBrainz, and Last.fm API clients with shared rate limiting, exponential backoff, and Retry-After handling, shaping the data model around each API's storage and AI-use compliance terms.",
      issues: [],
    },
    // Defect 1 (pairing): rewritten feature flag bullet jumped above immutable exp_ec_modernization.
    {
      id: "exp_ec_feature_flag",
      text: "Built organization- and RBAC-scoped feature flags to roll out rebuilt enterprise apps in tandem with legacy versions.",
      source:
        "Built the feature flag that moved clients onto the rebuilt applications by organization and permissions, with the legacy and new versions running in tandem throughout the migration.",
      issues: [],
    },
    {
      id: "exp_ec_admin_portal",
      text: "Delivered an enterprise RBAC admin portal for customer user and access management across projects.",
      source:
        "Delivered the customer admin portal for user and access management, modeling per-account RBAC permissions across projects so enterprise administrators could provision and manage their own users.",
      issues: [],
    },
  ],
  talkTracks: [],
  answers: [],
  message: null,
};
