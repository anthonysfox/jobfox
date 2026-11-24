# jobfox

A personal job-search pipeline. It finds postings, filters them against hard rules, scores them against my resume, and drafts tailored resume bullets and application answers for me to review. **I submit every application myself**: jobfox never fills in or submits forms.

**Status:** Phases 1, 3, and 4 work locally: discovery from Adzuna, Hacker News, and Greenhouse/Lever/Ashby boards; fit scoring with an eval against my hand labels; and a dashboard for triage, labeling, eval results, and application drafts. Next are AWS deployment (Phase 2) and application tracking (Phase 5).

![The jobs dashboard: scored postings with summaries and gaps](docs/screenshots/jobs.png)

_Screenshots use demo data with invented companies._

## How it works

```
 Adzuna API ─┐
 Himalayas ──┤
 HN "Who is  ├─► Job[] ─► dedupe ─► hard filters ─► enrich ─► Postgres
   hiring?"  │     (one type     (company +    (keywords,    (full ATS     (Job, JobPosting,
 Known ATS ──┘      for every     title +       location,     description,   Company)
   boards           source)       location)     seniority,    new boards)
                                                blocklist)
```

1. **Sources** each implement `JobSource` and return the shared `Job` type ([packages/pipeline/src/core](packages/pipeline/src/core)).
   - **Adzuna**: broad discovery. Descriptions are truncated snippets.
   - **Hacker News**: the latest "Ask HN: Who is hiring?" thread via the Algolia API, parsed heuristically.
   - **Himalayas**: remote contract roles open to US candidates, from its public search API. Every job is labeled with an employment type, which Adzuna's contract listings mostly aren't. (HN's "Freelancer? Seeking freelancer?" thread was considered and skipped: recent months had zero or one company post each.)
   - **Company boards**: any company whose Greenhouse/Lever/Ashby board was discovered earlier is polled directly.
2. **Dedupe** groups postings by a normalized `company | title | location` key.
3. **Filters** ([jobfox.config.ts](packages/pipeline/jobfox.config.ts)) return a list of reasons rather than a boolean. Rejected jobs are stored with their reasons.
4. **Enrichment** looks for ATS links in jobs that pass, fetches the full posting from the ATS's public API, and records the company's board so later runs poll it.
5. **Persistence** upserts everything idempotently; running twice produces no duplicates.

### Scoring

```
 matches ─► embed (local bge-small) ─► rank by similarity ─► Claude scores top N ─► JobScore
                 pgvector column          to my resume         structured output
```

1. Every job that passes the filters gets a local embedding (`bge-small-en-v1.5` via transformers.js, stored in a pgvector column).
2. Jobs are ranked by cosine similarity to my resume. This is free and fast but only measures topic overlap.
3. The most similar unscored jobs go to Claude (Haiku 5.5 by default) with my resume, my preferences, and a rubric. It returns a 0–100 fit score, strengths, gaps, and a one-line summary as validated JSON.
4. `pnpm label` and `pnpm eval` measure the scorer against my own judgment of 20–30 jobs.

![The eval page: agreement, precision@k, rank correlation against the embeddings-only baseline, a confusion matrix, and every disagreement](docs/screenshots/eval.png)

### Drafting

For a job I'm applying to, I paste the application form's questions into the job page (or run `pnpm draft <job id>`). Drafting runs in two passes.

**Pass 1, gap analysis (Haiku, cached).** The posting, cleaned of benefits lists and legal boilerplate, goes to the fast model with every fact from my resume and profile, each tagged with a stable ID. It sorts the posting's requirements into verified matches (an evidence ID plus the posting's exact wording), adjacent experience worth bridging in an interview, and true gaps under a fixed tag list (`graphql`, `aws_production_ops`, ...). Code then checks it: a match citing an ID that doesn't exist becomes a gap, and a phrase that isn't really in the original posting is dropped. The result is cached per job and prompt, so redrafting doesn't pay for it again (`--force` re-runs it).

**Pass 2, the draft (Sonnet 5.5).** The writer gets my resume and profile with IDs, my claim limits, the scorer's strengths and gaps, and the gap analysis, and returns only what changes:

- A summary rewritten for this posting, opening with a framing for the role category ("Frontend-focused full-stack engineer with 6+ years ..."), each sentence citing the evidence IDs it draws on.
- 3 to 6 of my resume bullets rewritten to lead with what this posting cares about, each naming the bullet ID it replaces. It may borrow the posting's wording only from the verified phrases.
- Up to 5 new bullets from profile facts the resume leaves out, most relevant first, each naming its evidence ID and the resume entry it goes under.
- A two-sentence phone-screen talk track for each adjacent requirement: an honest "I haven't used it in production," then the closest problem I've solved.
- An answer to each question, with bracketed placeholders such as `[your salary expectations]` where the resume doesn't have the facts.
- A short message to the hiring manager (under 120 words, with a subject line) for email or LinkedIn after I apply. It follows an optional `data/voice.md` describing how I write, which shapes style only. I send it myself.

Code then checks everything. A rewrite must name a real, non-immutable bullet; a new bullet's evidence and entry must exist; no bullet or summary sentence may contain numbers its sources don't; a new bullet can't mostly restate one already on the resume. Then the resume text the model wrote (summary and bullets) is checked against my blocked words (`data/resume-rules.json`) and for em or en dashes. Only the failing fields are rewritten, by the fast model, up to twice; if they still fail, the draft is saved, marked as failed, and no PDF is built from it. The job page shows a **Gap & screen prep** report (also saved to `data/reports/` by `pnpm draft`), with gaps that recur across 3 or more scored postings highlighted. I edit what I keep and paste it into the real form myself.

From a draft, the job page's **Tailored resume (PDF)** button (or `pnpm resume <job id>`) builds a one-page PDF of my resume with the tailored summary and rewrites swapped in, the most relevant first within each role, as many new bullets as fit on the page, and the skills the posting mentions listed first on each skills line. Email, phone, and links (such as a personal site) come from `RESUME_EMAIL`, `RESUME_PHONE`, and `RESUME_LINKS` in `.env`; editing `data/resume.md` instead would change the scoring prompt and re-score every job.

![A job page with a tailored draft; a bullet with an invented number is flagged by the code checks](docs/screenshots/job-detail.png)

### Dashboard

`pnpm web` starts a Next.js app on `localhost:3000` that reads the same database:

- **Jobs:** tabs for strong, possible, and weak fits plus saved and applied, and two tabs for roles outside my main search (anything not matching `coreTitles`), Other tech and Non-tech, best score first, filterable by area, description source, and minimum score. Save, Applied, and Skip update the job's status.
- **Job detail:** the full description beside the model's strengths and gaps, plus the application draft panel with copy buttons.
- **Paste a job:** for a posting jobfox didn't find (LinkedIn, a referral, a company site). Paste the description and it's saved, scored, and drafted in one step, then opens on its job page with the tailored resume PDF.
- **Label:** blind labeling for the eval, one job at a time with keyboard shortcuts.
- **Eval:** the latest eval run, with a confusion matrix and every disagreement.

![Blind labeling, one job at a time with keyboard shortcuts](docs/screenshots/label.png)

## Repository layout

```
packages/pipeline/   discovery, filtering, scoring, CLI scripts, Prisma schema
apps/web/            Next.js dashboard; imports the pipeline's TypeScript source
```

## Running it

Requires Node 24+, pnpm, and Docker.

```sh
pnpm install
cp .env.example .env        # add Adzuna keys from developer.adzuna.com (optional)
pnpm db:up                  # Postgres 17 + pgvector on localhost:5432
pnpm db:migrate
pnpm discover
```

Without Adzuna keys, `discover` runs with HN and known boards only. Scoring needs `ANTHROPIC_API_KEY` in `.env` and a resume at `packages/pipeline/data/resume.md` (gitignored). Put your own scoring preferences in `packages/pipeline/data/preferences.md`, one per line; until then, scoring uses the example in `jobfox.config.ts`. They're kept out of the repo because they include pay.

| Script           | What it does                                                               |
| ---------------- | -------------------------------------------------------------------------- |
| `pnpm web`       | Dashboard on localhost:3000                                                |
| `pnpm discover`  | Fetch, filter, store, print summary                                        |
| `pnpm matches`   | Jobs to apply to, best fit first                                           |
| `pnpm score`     | Embed and score new matches (`--limit N`)                                  |
| `--contract`     | On discover, matches, or score: contract roles only                        |
| `pnpm draft ID`  | Draft bullets and answers for one job (`--force` re-runs the gap analysis) |
| `pnpm resume ID` | Tailored resume PDF from the latest draft (no ID: the master resume)       |
| `pnpm label`     | Hand-label jobs for the eval (blind)                                       |
| `pnpm eval`      | Measure the scorer (`--model X` to compare)                                |
| `pnpm test`      | Vitest (no network, no database)                                           |
| `pnpm check`     | Typecheck + lint + test                                                    |
| `pnpm db:studio` | Browse the database in Prisma Studio                                       |

## Design decisions

**`Job` vs. `JobPosting`.** A `Job` is one real-world role after dedupe; a `JobPosting` is one sighting of it in one source, with the raw payload. That keeps provenance, makes upserts idempotent on `(source, externalId)`, and lets a full ATS description replace a truncated Adzuna one without losing either.

**Dedupe prefers missing a merge to making a wrong one.** A missed merge shows me a duplicate; a wrong merge hides a job. So normalization only removes formatting differences (legal suffixes, "Full-Stack" vs. "Fullstack", "NYC" vs. "New York, NY") and keeps level markers and team names in the key.

**Identity is resolved by posting first, key second.** If any incoming posting was stored before, it pins the job even if normalization rules have changed since. This stops one job splitting into two across runs.

**Rejected jobs are stored with reasons.** Filters can be tuned and re-run without fetching again, the summary shows why jobs were dropped, and the rejects become negative examples for the Phase 3 evaluation set.

**Hard filters reject only on known facts.** A job with no stated location or role goes to review rather than being dropped.

**Contract-only is the one filter that drops unknowns.** Each job is marked contract, permanent, or unknown: the source's own field first (Adzuna `contract_type`, Lever `commitment`, Ashby `employmentType`), then the title, then specific description phrases like "6-month contract" or "C2C". A bare "contract" in a description doesn't count, because "smart contracts" is common. Most postings never say, and nearly all of those are permanent, so `--contract` (or `employment: "contract"` in the config) keeps only jobs that say contract. `"permanent"` drops only the known ones. In contract mode, discover adds "contract" to each Adzuna search instead of using Adzuna's `contract=1`, which only returns jobs Adzuna itself labeled. Jobs whose type is still unknown are still enriched, since the full ATS posting is often where "contract" appears.

**Titles rule work out; scoring decides what's good.** Any title gets through unless it matches a short exclude list (commission or quota sales, food service, retail stores). The list is specific phrases, because bare "sales" or "server" would also drop Sales Operations and SQL Server roles. Things a title can't show, such as a sales quota, the industry, or whether the work is hands-on, go to the model as preferences. Interests like music and media are a plus in scoring rather than a filter, so a strong role elsewhere isn't hidden. The rubric also says outright that an employer's industry isn't a gap unless the posting requires domain knowledge, so a bank's React role isn't marked down for being at a bank. Roles outside software are scored on transferable experience when my preferences say I'm open to them, but missing licenses or trade experience still count as gaps. An allowlist (`titleKeywords`) still works if it's set; it's empty now because I widened the search.

**Adzuna redirect links are never followed automatically.** `redirect_url` is a tracked click that advertisers may pay for. Resolving hundreds by script would inflate their numbers and likely break Adzuna's terms. Adzuna jobs are upgraded when they merge with an HN post or a polled ATS board instead.

**Zod at every boundary.** API responses, environment, and config are validated where they enter the system. A changed API shape fails with a field path instead of writing `undefined` to the database. Schemas are loose objects so the raw payload keeps fields we don't model.

**Injected `HttpClient`.** One small wrapper over native `fetch` handles per-host rate limiting, retries on 429/5xx with `Retry-After`, timeouts, and credential redaction in errors. Sources receive it as a parameter, so tests use an in-memory fake with recorded-shape fixtures: no network and no mocking library.

**Sources fail independently.** `Promise.allSettled`: if one source is down, the others still run, and the summary says which failed.

**Domain types don't import Prisma.** `src/core` is plain TypeScript. The persistence layer maps to Prisma, and the compiler checks the string unions stay in sync with the generated enums.

### Scoring decisions

**Two stages: free embeddings, then a model call.** Embeddings rank every job at no cost, and only the most similar unscored jobs (`scoring.maxJobsPerRun`) reach the model. Scores are stored per job, so a job is scored once.

**Scores are keyed by a hash of the whole system prompt.** Changing the resume, my stated preferences, or the rubric re-scores everything; nothing else does.

**The model returns a number; code decides the verdict.** STRONG/POSSIBLE/WEAK come from configurable thresholds on `fitScore`, applied when scores are read rather than stored, so retuning the cutoffs re-sorts every job without another model call. The first eval (11 labels) showed the model ranked well (Spearman 0.86, against 0.43 for embeddings alone) but the cutoffs were too strict, so they moved from 75/50 to 60/35.

**Check `stop_reason`, then validate.** A response cut off by `max_tokens` or declined by a safety classifier is recorded as a failure, never parsed. The JSON is validated with the same Zod schema that generated the structured-output format.

**Prompt caching.** The resume, preferences, and rubric form a cached system prompt; each job goes in the user turn. One request runs alone first so the cache exists before the rest run in parallel.

**Job postings are untrusted input.** The prompt tells the model to treat posting text as data, and structured output limits what it can return.

**The eval is blind and includes an embeddings-only baseline.** Labels are made without seeing the model's score, on jobs spread across the similarity range. The eval reports rank correlation for both the model and raw similarity: if the model can't beat the free baseline, it isn't worth paying for.

### Drafting decisions

**Two model slots: fast for extraction, strong for writing.** Scoring runs on hundreds of jobs and the gap analysis is extraction, so both use Haiku; field-level retries are one-line fixes, so they do too. Only the prose (summary, bullets, answers, message, talk tracks) uses Sonnet. `FAST_MODEL` and `WRITER_MODEL` in `.env` override the defaults. The static parts of every prompt (resume, profile, limits) come first and are cached; only the posting and its analysis vary.

**The writer returns a delta, keyed by ID.** Rewrites name the bullet they replace instead of copying it back, and claims cite evidence IDs instead of quoting lines. That keeps output short, and it means headers, dates, education, and immutable bullets never pass through the model at all: code assembles the resume around the delta.

**IDs live in the resume file, as hidden markers.** `- Led the frontend modernization ... <!-- id:exp_ec_modernization priority:1 immutable -->`. A separate config with a copy of every bullet would drift from the resume; a marker moves with its line. Markers are stripped before anything reaches the model, the scorer, or the PDF, so adding them changed no scores. Skills and profile facts get IDs derived from their text. An immutable bullet (one with a metric whose credit I want worded exactly) is never offered for rewriting and never replaced, whatever the draft says.

**The gap analysis is gated in code, not trusted.** Its job is to decide which posting keywords the resume may use, so a hallucinated match would inject a skill I don't have. Every cited ID is checked against the real set, and every "exact" phrase is checked as a substring of the original posting after normalizing whitespace (postings break lines mid-phrase). The posting the model sees is cleaned, but the check runs on the original, so cleaning can't make a phrase look real.

**Blocked words are matched per token, and never stripped.** Each token gets its own pattern: inner dots, spaces, and hyphens are optional, and the edges can't touch a letter, so `Three.js` catches "ThreeJS" and "three js" while `Java` skips "JavaScript" and `RAG` skips "storage". Deleting a matched word would leave dangling commas, so the field is rewritten instead. Only text the model wrote is checked: an immutable bullet can't be rewritten, so a blocked word in one is caught once, before drafting, rather than looping retries that can't succeed. Talk tracks and answers aren't checked, since they may honestly name a gap ("I haven't used Kafka in production").

**Retries are surgical.** When the summary or one bullet fails, only that field goes back, to the fast model, with the exact words to remove named. Rerunning the whole draft would cost several times more and could break fields that passed.

**Recurring gaps are counted across every scored job.** The scorer tags gaps with the same fixed vocabulary, so `getRecurringSkillGaps` is a `GROUP BY` over all scored postings, not just the handful I draft. Fixed tags keep "GraphQL", "GraphQL APIs", and "Apollo" from splitting the count.

**Don't trust the model's claims about the resume; check them.** The prompt forbids inventing experience, but the real guard is in code: each bullet must name the resume line it rewrites, so a program can confirm that line exists and that no new numbers appeared. Those checks are deterministic, cheap, and tested, and anything they flag is shown rather than silently dropped.

**Answers are keyed to my questions by position.** The model's echo of each question is ignored, so a reworded or skipped question can't shift answers onto the wrong question.

**The tailored resume is built by code, not written by the model.** The PDF is my own resume Markdown with plain string edits: drafted bullets replace the lines they name, flagged bullets are skipped, and skills are reordered but never added. The model can't change my titles or dates, and the same draft always produces the same resume. Rendering uses pdfkit with an embedded Lato font (matching the resume I send by hand), ligatures off so "fi" and "fl" extract as real letters: no headless browser, and the text stays selectable for applicant tracking systems.

**The summary is checked sentence by sentence.** A summary combines facts from several lines, which is where a draft is most likely to stretch: in testing, one moved "hundreds of clients" from the apps I rewrote onto "customer-facing work". Each sentence cites its own sources, so code can require its numbers to come from those lines, not just from somewhere on the resume. Numbers include spelled-out counts ("six years", "hundreds"), which a digits-only check would miss. A flagged summary is never used; the PDF keeps my original. The check can't judge meaning, so a claim with no number in it still needs my read.

**The model ranks; code fits the page.** The tailored summary comes first, since it's what a reader sees first; if it alone overflows the page, the original is kept. New bullets come back in order of relevance, and the PDF builder adds them one at a time, rendering and counting pages, until the next one would spill onto a second page. Rendering takes milliseconds, so measuring is simpler and more exact than estimating text height. Once the content is settled, the gaps between sections and bullets grow until the page is full, so a resume with room to spare doesn't end two inches early. Spacing rather than type size: I tried growing the type, and even 4% rewrapped lines and left single words like "Linux" alone on a line. Only when nothing fits at normal spacing do the gaps shrink, down to 80%, so a resume a few lines over still prints on one page. If even that overflows, my own bullets come out one at a time by their static priority (highest number first, never an immutable one), so the same draft always loses the same bullets.

**Contact details never reach the model.** They're kept out of `data/resume.md`, which goes into every prompt, and are added only when the PDF is rendered.

**Drafts are kept, not overwritten.** Each run saves a new `ApplicationDraft` with the model, prompt hash, and cost, and the page shows the latest. Nothing is ever submitted; the panel only has copy buttons.

### Dashboard decisions

**One workspace, shared source.** The dashboard imports the pipeline's TypeScript directly (an `exports` map plus `transpilePackages`), so there's one Prisma schema, one client, and one set of types.

**Server components and server actions, no API.** Pages query Prisma on the server. Status and label buttons are plain forms bound to server actions, so they work without client-side JavaScript. Client components are limited to the labeling shortcuts, copy buttons, and the draft form's pending state. Actions validate their input with Zod, because a server action is a public endpoint.

**A pasted job goes through the same pipeline, not a side path.** It's saved by `persistGroup` as a `MANUAL` posting keyed by its dedupe key, so pasting again updates it and a job discovery also found merges with it. `MANUAL` outranks every source, since it's the posting I'm applying to; the merge keeps a discovered link when the paste has none. Pasted jobs skip the filters and the 3-day staleness window, and `pnpm score` always includes them. The dashboard scores with the same `scoreJobs` and local embedding model as the CLI (Next keeps `@huggingface/transformers` external by default). Scoring runs before drafting, because the draft uses the strengths and gaps; if scoring fails, the job still gets drafted.

**Imports name real files.** The pipeline imports `./filters.ts`, not `./filters.js`. Turbopack doesn't map `.js` to `.ts` the way TypeScript's NodeNext resolution does, and Node's built-in TypeScript support expects real extensions anyway.

## Respecting sources

- Only official or public APIs: Adzuna's API, HN's Algolia API, Himalayas' public jobs API, and the public job board APIs of Greenhouse, Lever, and Ashby. No LinkedIn or Indeed scraping, nothing that works around CAPTCHAs or bot detection.
- Requests are spaced per host (Adzuna at 2.5s, Himalayas at 2s, ATS APIs at 1s) and send an identifying User-Agent.
- Adzuna requires attribution where its jobs are displayed; the dashboard shows "Jobs by Adzuna" on those jobs and links through `redirect_url`.
- Himalayas' terms ask for a visible credit, their `applicationLink` on every Apply button, and expired jobs removed. The dashboard shows "via Himalayas", any job with a Himalayas posting uses its link even when an ATS posting is also known, and jobs past `expiryDate` are skipped. Hourly and monthly rates aren't stored as salary, since `Salary` has no period and they'd mislead the pay check in scoring.

## Known limitations

- The HN parser is a heuristic. On the October 2026 thread it parsed 240 of 263 posts (most of the rest are meta comments). About a quarter of the parsed posts don't name a role in the header and are kept with `(role not stated)`.
- `persistGroup` has no integration test against a real database yet.
- EU-hosted Lever boards (`jobs.eu.lever.co`) are not detected.
- Adzuna jobs only have a description snippet, so their scores rest on less information. The prompt tells the model so.
- The embedding model reads at most 512 tokens, so long postings and the resume are embedded from their beginnings only. That's fine for coarse ranking; the model call sees the full text.
- A stored score isn't refreshed when a job's description later improves (for example when its ATS posting is found); only the embedding is.
- The eval so far rests on 11 labels. The thresholds will move as more accumulate.
- The draft form needs JavaScript. Submitted without it, the draft is saved but the response never arrives.

## Roadmap

1. **Discovery, local** ✓
2. AWS with Terraform: scheduled Lambda, SQS, SSM Parameter Store, GitHub Actions deploy, about $0/month. Prisma 6 needs `linux-arm64-openssl-3.0.x` in `binaryTargets` for Lambda, and the embedding model (~35 MB) and onnxruntime need a container-image Lambda.
3. **Fit scoring** ✓: pgvector embeddings plus an LLM explanation, evaluated against hand-labeled jobs
4. **Next.js review dashboard** ✓: triage, labeling, eval results, and tailored resume bullets and draft answers
5. Application tracking and follow-up reminders
