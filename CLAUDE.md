# Developer Protocol

**Server:** europe-electricity-mcp-server
**Version:** 0.1.3
**Framework:** [@cyanheads/mcp-ts-core](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) `^0.13.27`
**Engines:** Bun ≥1.4.4, Node ≥24.0.0
**MCP SDK:** `@modelcontextprotocol/server` ^2.5.0
**Zod:** ^4.6.7

> **Read the framework docs first:** `node_modules/@cyanheads/mcp-ts-core/CLAUDE.md` contains the full API reference — builders, Context, error codes, exports, patterns. This file covers server-specific conventions only.

---

## What's Next?

When the user asks what's next or needs direction, suggest what fits the state of the project:

1. **Field-test** — call the tools against live data with the `field-test` skill
2. **Add or change a tool** — the `add-tool` skill, after the rules in `docs/design.md`
3. **Add tests** — the `add-test` skill
4. **Run `devcheck` and `test`**
5. **Run `security-pass`** — after changes to inputs, the SQL tools, or what leaves for ENTSO-E
6. **Run `polish-docs-meta`** — after the tool surface or a variable changes
7. **Run `maintenance`** — after `bun update --latest`

---

## What a maintainer has to know

- **The rules are in `docs/design.md`.** What answers mean (R1 to R20), how the source behaves, the reference cases, and why it is built this way. Read the part that covers your change, and change it with the code. Tool schemas and error texts live in the source.
- **The area table is generated.** Never edit `src/data/areas.generated.ts`. Curated facts (names, aliases, clocks, parents, validity dates, opened borders) go in `scripts/areas.curated.ts`; then run `bun run scripts/generate-areas.ts <directory of unpacked File Library CSVs, at least one per dataset>`. The dataset, fuel and term tables in `src/data/` are written by hand.
- **One account, one request limit.** ENTSO-E allows an account 100 requests a minute, then bans it for 10 minutes. Every request to it goes through `services/entsoe/client.ts`, which paces to 80. Scripts and live runs on the same account count toward the same limit.
- **Tests never use the network.** `tests/helpers/use-fake-platform.ts` stands in behind `fetch`; `tests/helpers/use-tools.ts` calls tools on a cache seeded with literal rows.
- **The login is a secret.** Email, password and token never reach a log, error, note, fixture or file. A refused login is not sent again before a restart.
- **Cache schema.** A change to the schema in `services/cache/cache-db.ts` raises `SCHEMA_VERSION`, which makes a new file.
- **Runtime.** Shipped code runs on Node ≥24 and Bun: no `Bun.*`. The cache uses `node:sqlite` and a worker thread, so there is no Cloudflare Workers build. The only native module is DuckDB, behind `services/canvas/`.
- **The guide skill** `skills/europe-electricity-guide/SKILL.md` names tools, inputs and caps. Check it when any of those change.

## Core Rules

- **Logic throws, framework catches.** Tool/resource handlers are pure — throw on failure, no `try/catch`. Plain `Error` is fine; the framework catches, classifies, and formats. Use error factories (`notFound()`, `validationError()`, etc.) when the error code matters.
- **Use `ctx.log`** for request-scoped logging. No `console` calls.
- **Use `ctx.state`** for tenant-scoped storage. Never access persistence directly.
- **Need input the caller didn't supply?** `return ctx.requestInput(...)` and read `ctx.inputs` when the handler is re-entered. Never `await` for user input mid-handler.
- **Secrets in env vars only** — never hardcoded.
- **Cut noise.** Add only what earns its place: no speculative generality, no guards for states the framework already prevents (Zod-validated params, classified errors), no abstraction until a third caller proves it, no option nothing sets.
- **Close the loop on issues.** When implementing work tracked by a GitHub issue, comment on the issue with what landed and close it. Do both — a comment without a close leaves stale issues open; a close without a comment leaves no record of what shipped. The comment is for future readers — state the concrete changes, not the conversation that produced them.

---

## Patterns

### Tool

A data tool declares its inputs with the builders in `mcp-server/tools/inputs.ts`, loads files and reads them through `withFiles()`, and returns the shared envelope. From `get-prices.tool.ts`:

```ts
const MAX_DAYS = 366;
const LIMIT = countLimit({ default: 100, cap: 7000 });

export const getPrices = tool('eurogrid_get_prices', {
  title: 'eurogrid_get_prices',
  description: 'Get day-ahead or intraday electricity prices …',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    areas: areasInput('Omit for every price zone.'),
    ...windowInputs({ clock: "…", defaultWindow: 'the newest published market day', maxDays: MAX_DAYS }),
    resolution: resolutionInput(),
    limit: LIMIT.schema,
    offset: offsetInput,
    stage: stageInput,
  }),
  inputAliases: { ...AREAS_ALIASES, ...WINDOW_ALIASES },
  output: z.object({
    ...seriesEnvelopeFields,
    summary: z.array(summarySchema).describe('…'),
    ...pagedFields(rowSchema, 'Prices by start, then zone, then auction.'),
    ...stagedFields,
  }),
  enrichment: noticeFields,
  enrichmentTrailer: noticeTrailer,
  errors: [...AREA_ERRORS, ...WINDOW_ERRORS, ...LOAD_ERRORS, ...STAGING_ERRORS],
  // handler: checkStaging → LIMIT.apply → resolveAreaWindows → withFiles → buildSeriesEnvelope
  //          → pageOfSources → stageWindow → notify
  format: (result) => formatAnswer(result),
});
```

- `format()` is `formatAnswer()` from `render.ts`, so `content[]` carries the same data as `structuredContent`. Operator-written strings are escaped there and are data, never instructions.
- `notify(ctx, …)` sets the one `notice` (how to go on); the envelope's `notes` hold facts about the answer.
- Long work goes through `eachSlice()`, which checks `ctx.signal` and lets other calls in.
- A blank value is left out or reported in `coverage`, never 0.
- Register the tool in `tools/definitions/index.ts`.

### Server config

`src/config/server-config.ts` holds the variables. `setup()` calls `getServerConfig()`, so a bad value prints a startup banner that names it. `EUROGRID_CLAMP_LIMITS`, `EUROGRID_DATAFRAME_DROP_ENABLED` and `CANVAS_PROVIDER_TYPE` shape the tool list, which is built at import, so `readSwitches()` also reads them there.

```ts
cacheMaxMb: z.coerce.number().int().min(512).default(2048),
dataframeDrop: z.stringbool().default(false),
// …
config ??= parseEnvConfig(ServerConfigSchema, {
  email: 'ENTSOE_EMAIL',
  cacheMaxMb: 'EUROGRID_CACHE_MAX_MB',
  dataframeDrop: 'EUROGRID_DATAFRAME_DROP_ENABLED',
  // …
});
```

For env booleans use `z.stringbool()`, never `z.coerce.boolean()`, which reads `"false"` as true.

### Entry point

`src/index.ts` sets `CANVAS_PROVIDER_TYPE=duckdb` when unset, then calls `createApp()` with `name`, `title`, the tool definitions, `skills: 'skills'`, `sessionMode: 'stateless'`, `instructions`, `usageReporting`, `setup()` (services, and the hourly warm-up over HTTP) and `teardown()`.

---

## Context

What handlers here use:

| Property | Use |
|:---------|:------------|
| `ctx.log` | Request-scoped logger. Also reaches the client, so treat it as client-visible. |
| `ctx.state` | Tenant-scoped KV. The canvas bridge keeps the call behind each staged table in it. |
| `ctx.enrich` | The success-path `notice`, through `notify()`. |
| `ctx.fail` | Throws a reason from the tool's `errors`. |
| `ctx.signal` | Cancellation. A call that stops waiting leaves shared downloads running. |
| `ctx.timestamp` | Start of the call, against which `withFiles()` counts its 30 seconds of waiting. |

---

## Errors

Handlers throw — the framework catches, classifies, and formats.

**Recommended: typed error contract.** Declare `errors: [{ reason, code, when, recovery, retryable?, severity?, thrownBy? }]` on `tool()` / `resource()` to receive `ctx.fail(reason, …)` typed against the reason union. TypeScript catches typos at compile time, `data.reason` is auto-populated for observability, linter enforces conformance against the handler body. `recovery` is required (≥ 5 words, lint-validated) — the single source of truth for the agent's next move. The framework puts it on the wire whenever a failure carrying that `reason` arrives without a hint — a bare `ctx.fail('reason')` or a service throw with `data: { reason }` — as `data.recovery.hint`, mirrored into `content[]` text unless the message already contains it verbatim; override with an explicit `{ recovery: { hint: '...' } }` when dynamic runtime context matters. A declared `retryable` reaches the same failures the same way, as `data.retryable`, unless the throw sets its own. Every error envelope also carries `data.requestId`, the id the server's log records for that call carry, and `content[]` closes with `(reason … · request <id>)`. Mark an entry the service layer throws with `thrownBy: 'service'` so `error-contract-unthrown` skips it — lint-only metadata, nothing at runtime reads it. Baseline codes (`InternalError`, `ServiceUnavailable`, `Timeout`, `ValidationError`, `SerializationError`, `RequestCancelled`) bubble freely and don't need declaring.

```ts
errors: [
  { reason: 'several_zones', code: JsonRpcErrorCode.ValidationError,
    when: 'The country has more than one price zone.',
    recovery: 'Call again with one of the zone codes listed in the message.' },
],
// in the handler
throw ctx.fail('several_zones', `"${input.area}" has ${zones.length} price zones and no price of its own: ${list}.`);
```

**Where contracts live.** A reason of one tool is declared in that tool. Reasons that several tools share, mostly thrown by services, are in `mcp-server/tools/errors.ts` (`AREA_ERRORS`, `WINDOW_ERRORS`, `LOAD_ERRORS`, `STAGING_ERRORS`, …) and spread into `errors`. A call fails only when there is nothing to answer with; data that is late, missing or still loading is an `outcome`.

**Fallback (no contract entry fits):** throw via factories or plain `Error`.

```ts
// Error factories — explicit code
import { configurationError, notFound } from '@cyanheads/mcp-ts-core/errors';
throw notFound(`No area matches ${nameMisses(unresolved)}.`, { reason: 'area_not_found', unresolved });
throw configurationError(message, { variable: 'EUROGRID_CACHE_DIR' }, { cause });

// Plain Error — framework auto-classifies from message patterns
throw new Error('Item not found');           // → NotFound
throw new Error('Invalid query format');     // → ValidationError

// McpError — when no factory exists for the code
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
throw new McpError(JsonRpcErrorCode.InitializationFailed, 'Connection failed', { pool: 'primary' });
```

See framework CLAUDE.md and the `api-errors` skill for the full auto-classification table, all available factories, and the contract reference.

---

## Structure

```text
src/
  index.ts                  # createApp() entry point
  config/server-config.ts   # ENTSOE_* and EUROGRID_* variables
  data/                     # area (generated), dataset, fuel and term tables
  mcp-server/tools/
    definitions/            # one *.tool.ts per tool, and index.ts, which registers them
    *.ts                    # shared: inputs, errors, envelope, output schemas, windows, page, render, staging
  services/
    entsoe/                 # login, paced client, export log, known issues
    cache/                  # SQLite cache: loader, worker, parser, reader, eviction, warm-up
    areas/  units/  time/   # name resolution, unit registry, clocks and windows
    series/  drivers/  outages/   # calculations behind the tools
    canvas/                 # staged tables and SQL
scripts/                    # build and checks; generate-areas.ts and areas.curated.ts
skills/                     # the published guide skill
docs/design.md              # rules, source facts, reference cases
tests/                      # mirrors src/, with helpers/, fixtures/, integration/, fuzz/, smoke/
```

---

## Naming

| What | Convention | Example |
|:-----|:-----------|:--------|
| Tool files | kebab-case with `.tool.ts`, the name without the prefix | `get-prices.tool.ts` |
| Tool names | snake_case with the `eurogrid_` prefix | `eurogrid_get_unit_generation` |
| Error reasons, output fields | snake_case; a measured value carries its unit | `window_too_long`, `unavailable_mwh` |
| Variables | `ENTSOE_` for the account, `EUROGRID_` for server settings | `EUROGRID_CACHE_DIR` |
| Staged tables | `df_` and twice five letters or digits | `df_7K2QX_M04TB` |
| Server name | `europe-electricity-mcp-server` everywhere, never Title Case | `createApp({ name, title })` |
| Descriptions | Single string or template literal, no `+` concatenation | |

---

## Skills

Two skill trees live at the project root, written for different readers:

| Tree | For | Written by |
|:-----|:----|:-----------|
| `framework-skills/` | The agent developing this server — framework skills (`metadata.audience: external`) plus any development-time skills of the server's own | `init` and the `maintenance` sync (framework skills); you (your own) |
| `skills/` | The agents that install the server and call its tools — tool chains, identifier sources, gates | You, deliberately, with the `add-skill` skill. Here: `europe-electricity-guide` |

Development skills are modular instructions. Read them directly when a task matches — e.g., `framework-skills/add-tool/SKILL.md` when adding a tool. `bun run list-skills` prints the full registry. Their directory is deliberately not `skills/`: Claude Code and Codex auto-load a plugin's root `skills/`, so a server that ships `.claude-plugin/` or `.codex-plugin/` would hand them to every agent that installs it.

A published skill in root `skills/` reaches plugin installs and the `.mcpb` bundle as-is, ships in the npm package and the Docker image, and reaches MCP clients when the server opts in with `createApp({ skills: 'skills' })`. `lint:packaging` validates the tree.

**Agent skill directory:** Copy `framework-skills/` into the directory your agent discovers (Claude Code: `.claude/skills/`, others: equivalent). Skills then load as context without referencing `framework-skills/` paths. After framework updates, run the `maintenance` skill — Phase B re-syncs the agent directory.

Available skills:

| Skill | Purpose |
|:------|:--------|
| `setup` | Post-init project orientation |
| `design-mcp-server` | Design tool surface, resources, and services for a new server |
| `add-tool` | Scaffold a new tool definition |
| `add-app-tool` | Scaffold an MCP App tool + paired UI resource |
| `add-resource` | Scaffold a new resource definition |
| `add-prompt` | Scaffold a new prompt definition |
| `add-skill` | Author a skill the server publishes in root `skills/` for the agents that use it — when one earns its place, structure, validation, delivery |
| `add-service` | Scaffold a new service integration |
| `add-test` | Scaffold test file for a tool, resource, or service |
| `field-test` | Exercise tools/resources/prompts with real inputs, verify behavior, report issues |
| `tool-defs-analysis` | Read-only audit of MCP definition language across the surface — voice, leaks, defaults, recovery hints, output descriptions |
| `security-pass` | Audit server for MCP-flavored security gaps: output injection, scope blast radius, input sinks, tenant isolation |
| `code-simplifier` | Post-session cleanup against `git diff` — modernize syntax, consolidate duplication, align with the codebase |
| `polish-docs-meta` | Finalize docs, README, metadata, and agent protocol for shipping |
| `git-wrapup` | Land working-tree changes as a commit stack — version bump, changelog, verify, commit by concern, release commit on top. No tag, no push to main; opens the release PR when the project declares release PR mode |
| `release-pr-review` | Review pass on an open release PR — simplifier + correctness review, fixes as ordinary commits on top of the stack, PR body kept in sync. Release PR mode only |
| `release-and-publish` | Fast-forward merge (release PR mode) + tag + push + npm + MCP Registry + GH Release + Docker. Picks up from `git-wrapup` |
| `maintenance` | Investigate changelogs, adopt upstream changes, sync skills to agent dirs |
| `orchestrations` | Chain task skills into a gated multi-phase pipeline — build-out, QA-fix, update-ship — when you can spawn sub-agents |
| `report-issue-framework` | File a bug or feature request against `@cyanheads/mcp-ts-core` via `gh` CLI |
| `report-issue-local` | File a bug or feature request against this server's own repo via `gh` CLI |
| `techniques` | Catalog of response/data-shaping techniques — overflow handling, payload shaping, retrieval patterns |
| `api-auth` | Auth modes, scopes, JWT/OAuth |
| `api-canvas` | DataCanvas: register tabular data, run SQL, export, plus the `spillover()` helper for big result sets — Tier 3 opt-in |
| `api-config` | AppConfig, parseConfig, env vars |
| `api-context` | Context interface, RequestContext, logger, state, multi-round-trip input |
| `api-errors` | McpError, JsonRpcErrorCode, error patterns |
| `api-linter` | Definition linter rule catalog — invoked by `bun run lint:mcp` and `devcheck` |
| `api-mirror` | MirrorService: persistent self-refreshing local mirror (embedded SQLite + FTS5) of a bulk upstream dataset — Tier 3 opt-in |
| `api-services` | LLM, Speech, Graph services |
| `api-testing` | createMockContext, test patterns |
| `api-utils` | Formatting, parsing, security, pagination, scheduling, telemetry helpers |
| `api-telemetry` | OTel catalog: spans, metrics, completion logs, env config, cardinality rules |
| `api-workers` | Cloudflare Workers runtime |

**Chaining skills into pipelines.** When the user wants a multi-phase effort — build this server out, QA-and-fix the surface, update-and-ship — *and you can spawn sub-agents*, `framework-skills/orchestrations/SKILL.md` sequences the task skills above into a gated pipeline with verification at each step. Read it to drive the run. Optional: skip it if you can't orchestrate sub-agents, and ignore it entirely if you were *spawned* as one — you've already been scoped to a single phase.

When you complete a skill's checklist, check the boxes and add a completion timestamp at the end (e.g., `Completed: 2026-03-11`).

---

## Commands

**Runtime:** Scripts use Bun's native TypeScript execution — `bun run <cmd>` is the standard invocation. `npm run <cmd>` also works (npm delegates to bun).

| Command | Purpose |
|:--------|:--------|
| `bun run build` | Compile TypeScript |
| `bun run rebuild` | Clean + build |
| `bun run clean` | Remove build artifacts |
| `bun run devcheck` | Lint + format + typecheck + security + changelog sync |
| `bun run audit:fix` | `bun audit fix` — upgrade vulnerable packages to the lowest safe version within existing ranges (`--dry-run` previews, `--latest` rewrites ranges). First response when `devcheck` flags a transitive advisory; then `bun update <name>`, then `bun dedupe` |
| `bun run audit:refresh` | Delete `bun.lock` and reinstall. Last resort after `audit:fix`, `bun update <name>`, and `bun dedupe` — re-resolves every ranged dep (the framework pin included) and rewrites the lockfile as `lockfileVersion: 2` |
| `bun run lint:mcp` | Run the MCP definition linter standalone (rule catalog: `api-linter` skill) |
| `bun run lint:packaging` | Packaging surface checks — `package.json` `author`, `server.json`/`manifest.json` env-var parity, `.mcpbignore` coverage, plugin manifests, the published `skills/` tree (run by devcheck) |
| `bun run list-skills` | Print the skill registry |
| `bun run tree` | Generate directory structure doc |
| `bun run format` | Auto-fix formatting (safe fixes only) |
| `bun run format:unsafe` | Also apply Biome's unsafe autofixes — review the diff; they can change behavior |
| `bun run test` | Run tests (Vitest — use `bun run test`, not `bun test`) |
| `bun run test:coverage` | Tests with coverage |
| `bun run start:stdio` | Production mode (stdio) |
| `bun run start:http` | Production mode (HTTP) |
| `bun run changelog:build` | Regenerate `CHANGELOG.md` from `changelog/*.md` |
| `bun run changelog:check` | Verify `CHANGELOG.md` is in sync (used by devcheck) |
| `bun run release:github` | Create the GitHub Release (used by `release-and-publish`) |
| `bun run publish-mcp` | Publish `server.json` to the MCP Registry |
| `bun run bundle` | Build, pack, and clean a `.mcpb` for one-click Claude Desktop install |

**CI is one file.** `.github/workflows/codeql.yml` (scaffolded) is the only GitHub Actions workflow: CodeQL is GitHub-owned end to end, and the file runs only while the repo's CodeQL *default setup* is turned off. Verification — `devcheck`, tests, the release gates — runs locally; don't add a workflow that re-runs it.

---

## Bundling

`npm run bundle` produces a `.mcpb` extension bundle for one-click install in Claude Desktop. `mcpb pack` reads `.mcpbignore`, not `.gitignore`, so every root path the bundle must not ship — source, tests, docs, caches, logs, agent docs, plugin manifests, gitignored local files — needs a root-anchored line there (`/docs/`, never `docs/`, which also strips `node_modules/*/docs/`); `lint:packaging` names each missing or unanchored line. Root `skills/` ships on purpose. The pack step is followed by `scripts/clean-mcpb.ts`, which prunes dev dependencies (`mcpb clean`) and strips five classes of `node_modules/**` content that root-anchored `.mcpbignore` patterns cannot reach: dependency-shipped agent docs — `framework-skills/`, `skills/`, `.claude/`, `.agents/`, `AGENTS.md`, and `CLAUDE.md` at a package's root, and `SKILL.md` anywhere (a `skills/` deeper in a package is runtime code and stays); platform-specific native bindings, which would otherwise lock the bundle to the platform it was packed on; node-gyp build output beside a `binding.gyp` (`config.gypi`, Makefiles, `obj.target/`, `.deps/`, object files and debug symbols), which records the packing machine's paths — compiled `*.node` addons stay; build-only package files — the framework's `changelog/`, `scripts/`, `templates/`, and config bases (`biome.json`, `vitest.config.base.mjs`, `config/tsconfig.base.json`), and `better-sqlite3`'s `deps/` and `src/` C sources; and dependency test suites — a `test/`, `tests/`, or `__tests__/` directory at a package's root, and `*.test.*` and `*.spec.*` scripts anywhere (a `tests/` deeper in a package can be runtime code and stays). This server's bundle therefore has no DuckDB native, and `manifest.json` sets `CANVAS_PROVIDER_TYPE=none`: no `stage`, no dataframe tools. MCPB is stdio-only; HTTP deployments are unaffected.

**Adding an env var requires both files:** `server.json` (registry discovery, `environmentVariables[]`) and `manifest.json` (bundle install UX, `mcp_config.env` + `user_config`). `lint:packaging` (run by `devcheck`) verifies the env var names match, that every `user_config` option is wired into `mcp_config.env` as `"X": "${user_config.X}"` (the host substitutes nothing else — `"${X}"` reaches the server as that literal string), and that an optional string option carries `"default": ""`.

**README install badges** (Claude Desktop `.mcpb`, Codex, GitHub Copilot) and the `encodeURIComponent` config-generation command are ship-time concerns — run the `polish-docs-meta` skill, which carries the badge format, layout, and generation snippets in `framework-skills/polish-docs-meta/references/readme.md`.

---

## Changelog

Directory-based, grouped by minor series via the `.x` semver-wildcard convention. Source of truth: `changelog/<major.minor>.x/<version>.md` (e.g. `changelog/0.1.x/0.1.0.md`) — one file per release, shipped in the npm package. At release, author the per-version file with a concrete version and date, then run `npm run changelog:build` to regenerate the rollup. `changelog/template.md` is a **pristine format reference** — never edited or moved; read it for the frontmatter + section layout when scaffolding. `CHANGELOG.md` is a **navigation index** (header + link + summary per version), regenerated by `npm run changelog:build` — devcheck hard-fails on drift; never hand-edit it.

Each per-version file opens with YAML frontmatter:

```markdown
---
summary: "One-line headline, ≤350 chars"  # required — powers the rollup index
breaking: false                            # optional — true flags breaking changes
security: false                            # optional — true ONLY for a source-code security fix, never a dependency CVE bump
---

# 0.1.0 — YYYY-MM-DD
...
```

`breaking: true` renders a `· ⚠️ Breaking` badge — use it when consumers must update code on upgrade (signature changes, removed APIs, config renames). `security: true` renders a `· 🛡️ Security` badge and pairs with a `## Security` body section — set it only for a security fix in this server's *own source code*, never for a routine dependency or transitive CVE bump (record those under `## Dependencies`). When both are set, badges render `· ⚠️ Breaking · 🛡️ Security`.

`agent-notes` is an optional free-form field for maintenance agents processing the release downstream. Content here won't appear in the rendered CHANGELOG — it's consumed by agents running the `maintenance` skill. Use it for adoption instructions that don't fit the human-facing sections: new files to create, fields to populate, one-time migration steps. Omit entirely when there's nothing to say.

**Section order:** the Keep a Changelog sequence — Added, Changed, Deprecated, Removed, Fixed, Security — then `Dependencies` last. Include only sections with entries — don't ship empty headers.

**Tag annotations** render as GitHub Release bodies via `--notes-from-tag`. They must be structured markdown — never a flat comma-separated string. Subject omits the version number (GitHub prepends it). See `changelog/template.md` for the full format reference.

---

## Publishing

**Every release goes through a release PR, straight-through** — `git-wrapup`'s "Release PR mode", mode `straight-through`. One run: `git-wrapup` lands the commit stack on `release/<version>`, pushes it, and opens the PR (title = the release commit subject, body = the release digest: theme line, `## Changes`, `## Gates`, changelog link last); `release-and-publish` then fast-forwards `main` locally with `git merge --ff-only`, creates the tag on `main`'s tip, pushes `main` and the tag, deletes the branch, and publishes. A caller's brief may run a given release as `gated` instead — a `release-pr-review` pass on the open PR before `release-and-publish`. **Never merge through the GitHub UI or `gh pr merge`**: squash and rebase-merge are disabled in the repo settings because both rewrite the stack (rebase-merge also strips the SSH signatures), and a merge commit breaks the linear history.

---

## Imports

```ts
// Framework — z is re-exported, no separate zod import needed
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';

// Server's own code — via path alias
import { getServices } from '@/services/app-services.js';
```

---

## Checklist

- [ ] Zod schemas: all fields have `.describe()`, only JSON-Schema-serializable types (no `z.custom()`, `z.date()`, `z.bigint()`, `z.symbol()`, `z.void()`, `z.map()`, `z.set()`, `z.function()`, `z.nan()`; no `.transform()` in `output`, though one in `input` lists as its input type)
- [ ] JSDoc `@fileoverview` + `@module` on every file
- [ ] Handlers throw on failure, with a declared reason; no try/catch in tool logic
- [ ] `structuredContent` and `content[]` carry the same data
- [ ] A value the platform didn't publish stays absent, never 0; `coverage` says why
- [ ] Tool registered in `tools/definitions/index.ts`; a new row cap measured so that the rows stay near 1 MB of JSON
- [ ] A shared input built with `inputs.ts`, with its aliases in `inputAliases`
- [ ] `docs/design.md`, the guide skill, the README and the `instructions` in `src/index.ts` still match
- [ ] Tests cover a sparse payload, and use no network
- [ ] A new variable is in `server-config.ts`, `.env.example`, `server.json` (both packages), `manifest.json`, `.claude-plugin/plugin.json`, `.codex-plugin/mcp.json` `env_vars` and the README
- [ ] Plugin manifests keep `package.json`'s `version`, `description` and `keywords`; `plugin.json` and `mcp.json` carry no user-supplied variable
- [ ] A new root dev path has a root-anchored line in `.mcpbignore`; `bun run bundle` and `lint:packaging` pass
- [ ] `bun run devcheck` and `bun run test` pass
