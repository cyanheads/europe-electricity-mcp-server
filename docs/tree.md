# europe-electricity-mcp-server - Directory Structure

Generated on: 2026-12-27 16:24:41

```text
europe-electricity-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── areas.curated.ts
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── generate-areas.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── europe-electricity-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── data/
│   │   ├── areas.generated.ts
│   │   ├── datasets.ts
│   │   ├── fuels.ts
│   │   └── terms.ts
│   ├── mcp-server/
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── dataframe-describe.tool.ts
│   │       │   ├── dataframe-drop.tool.ts
│   │       │   ├── dataframe-query.tool.ts
│   │       │   ├── get-contracted-reserves.tool.ts
│   │       │   ├── get-flows.tool.ts
│   │       │   ├── get-generation.tool.ts
│   │       │   ├── get-hydro-storage.tool.ts
│   │       │   ├── get-imbalance-prices.tool.ts
│   │       │   ├── get-installed-capacity.tool.ts
│   │       │   ├── get-load.tool.ts
│   │       │   ├── get-price-drivers.tool.ts
│   │       │   ├── get-prices.tool.ts
│   │       │   ├── get-unit-generation.tool.ts
│   │       │   ├── index.ts
│   │       │   ├── list-reference.tool.ts
│   │       │   └── search-outages.tool.ts
│   │       ├── count-limit.ts
│   │       ├── dataframes.ts
│   │       ├── envelope.ts
│   │       ├── errors.ts
│   │       ├── explain-gaps.ts
│   │       ├── inputs.ts
│   │       ├── output-schemas.ts
│   │       ├── page.ts
│   │       ├── render.ts
│   │       ├── staging.ts
│   │       ├── windows.ts
│   │       └── zero-notes.ts
│   ├── services/
│   │   ├── areas/
│   │   │   ├── normalize.ts
│   │   │   └── resolve.ts
│   │   ├── cache/
│   │   │   ├── cache-db.ts
│   │   │   ├── cache-dir.ts
│   │   │   ├── collect-notices.ts
│   │   │   ├── collect-series.ts
│   │   │   ├── collect-tables.ts
│   │   │   ├── evict.ts
│   │   │   ├── load-file.ts
│   │   │   ├── load-thread.ts
│   │   │   ├── load-worker.ts
│   │   │   ├── loader.ts
│   │   │   ├── reader.ts
│   │   │   ├── reserves.ts
│   │   │   ├── serve-call.ts
│   │   │   ├── tsv.ts
│   │   │   ├── warm-up.ts
│   │   │   └── zip.ts
│   │   ├── canvas/
│   │   │   ├── canvas-bridge.ts
│   │   │   ├── select.ts
│   │   │   └── turns.ts
│   │   ├── drivers/
│   │   │   ├── baseline.ts
│   │   │   ├── build-drivers.ts
│   │   │   └── neighbours.ts
│   │   ├── entsoe/
│   │   │   ├── auth.ts
│   │   │   ├── client.ts
│   │   │   ├── export-log.ts
│   │   │   └── known-issues.ts
│   │   ├── outages/
│   │   │   ├── by-day.ts
│   │   │   ├── ends.ts
│   │   │   ├── filters.ts
│   │   │   ├── fold.ts
│   │   │   ├── match.ts
│   │   │   ├── merge.ts
│   │   │   ├── months.ts
│   │   │   ├── search.ts
│   │   │   ├── text-filter.ts
│   │   │   └── totals.ts
│   │   ├── series/
│   │   │   ├── aggregate.ts
│   │   │   ├── coverage.ts
│   │   │   ├── imbalance-volume.ts
│   │   │   ├── price-series.ts
│   │   │   ├── side-by-side.ts
│   │   │   ├── slices.ts
│   │   │   ├── stats.ts
│   │   │   └── timeline.ts
│   │   ├── time/
│   │   │   ├── due.ts
│   │   │   ├── window.ts
│   │   │   └── zones.ts
│   │   ├── units/
│   │   │   ├── match.ts
│   │   │   └── registry.ts
│   │   ├── app-services.ts
│   │   ├── rounding.ts
│   │   ├── types.ts
│   │   └── until-aborted.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── data/
│   │   ├── areas.test.ts
│   │   ├── datasets.test.ts
│   │   ├── fuels.test.ts
│   │   └── terms.test.ts
│   ├── fixtures/
│   │   ├── published/
│   │   │   ├── flows-france-britain-2026-07.json
│   │   │   ├── forecasts-2026-07-07.json
│   │   │   ├── generation-spain-2026-07.json
│   │   │   ├── imbalance-belgium-2026-12.json
│   │   │   ├── net-positions-no1.json
│   │   │   ├── outages-filed-twice-2026-07.json
│   │   │   ├── outages-french-nuclear-2026-07.json
│   │   │   ├── outages-norway-germany-2026-07.json
│   │   │   ├── prices-2026-07.json
│   │   │   ├── prices-2026-12-19.json
│   │   │   ├── prices-clock-changes.json
│   │   │   ├── prices-dk1-2026-07-02.json
│   │   │   ├── read-published.ts
│   │   │   ├── reservoirs-norway.json
│   │   │   ├── unit-output-flamanville-2026-07.json
│   │   │   └── units.json
│   │   └── upstream/
│   │       ├── export-log.tsv
│   │       ├── known-issues.html.txt
│   │       ├── offered-capacity-2026-12.tsv
│   │       └── prices-2026-07.tsv
│   ├── fuzz/
│   │   ├── area-names.fuzz.test.ts
│   │   ├── tools.fuzz.test.ts
│   │   ├── tsv.fuzz.test.ts
│   │   └── window.fuzz.test.ts
│   ├── helpers/
│   │   ├── captured-log.ts
│   │   ├── child-load.ts
│   │   ├── child-platform.ts
│   │   ├── child-serve.ts
│   │   ├── clock.ts
│   │   ├── fake-platform.ts
│   │   ├── in-process-loader.ts
│   │   ├── load-text.ts
│   │   ├── published-files.ts
│   │   ├── real-canvas.ts
│   │   ├── seed-cache.ts
│   │   ├── server-process.ts
│   │   ├── stored-values.ts
│   │   ├── surfaces.ts
│   │   ├── temp-dir.ts
│   │   ├── use-fake-platform.ts
│   │   └── use-tools.ts
│   ├── integration/
│   │   ├── loading-secrets.int.test.ts
│   │   ├── loading-worker.int.test.ts
│   │   ├── server-http.int.test.ts
│   │   ├── server-stdio.int.test.ts
│   │   └── server-tenants.int.test.ts
│   ├── mcp-server/
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── dataframe-describe.tool.test.ts
│   │       │   ├── dataframe-drop.tool.test.ts
│   │       │   ├── dataframe-query.tool.test.ts
│   │       │   ├── get-contracted-reserves.tool.test.ts
│   │       │   ├── get-flows.tool.test.ts
│   │       │   ├── get-generation.tool.test.ts
│   │       │   ├── get-hydro-storage.tool.test.ts
│   │       │   ├── get-imbalance-prices.tool.test.ts
│   │       │   ├── get-installed-capacity.tool.test.ts
│   │       │   ├── get-load.tool.test.ts
│   │       │   ├── get-price-drivers.tool.test.ts
│   │       │   ├── get-prices.tool.test.ts
│   │       │   ├── get-unit-generation.tool.test.ts
│   │       │   ├── list-reference.tool.test.ts
│   │       │   └── search-outages.tool.test.ts
│   │       ├── count-limit.test.ts
│   │       ├── envelope.test.ts
│   │       ├── every-tool.test.ts
│   │       ├── explain-gaps.test.ts
│   │       ├── inputs.test.ts
│   │       ├── page.test.ts
│   │       ├── render.test.ts
│   │       ├── staging.test.ts
│   │       ├── upstream-errors.test.ts
│   │       ├── windows.test.ts
│   │       └── zero-notes.test.ts
│   ├── services/
│   │   ├── areas/
│   │   │   ├── normalize.test.ts
│   │   │   └── resolve.test.ts
│   │   ├── cache/
│   │   │   ├── cache-db.test.ts
│   │   │   ├── cache-dir.test.ts
│   │   │   ├── collect-notices.test.ts
│   │   │   ├── collect-series.test.ts
│   │   │   ├── collect-tables.test.ts
│   │   │   ├── evict.test.ts
│   │   │   ├── load-file.test.ts
│   │   │   ├── load-worker.test.ts
│   │   │   ├── loader.test.ts
│   │   │   ├── reader.test.ts
│   │   │   ├── serve-call.test.ts
│   │   │   ├── tsv.test.ts
│   │   │   ├── warm-up.test.ts
│   │   │   └── zip.test.ts
│   │   ├── canvas/
│   │   │   ├── canvas-bridge.test.ts
│   │   │   └── turns.test.ts
│   │   ├── drivers/
│   │   │   ├── baseline.test.ts
│   │   │   ├── build-drivers.test.ts
│   │   │   └── neighbours.test.ts
│   │   ├── entsoe/
│   │   │   ├── auth.test.ts
│   │   │   ├── client.test.ts
│   │   │   ├── export-log.test.ts
│   │   │   └── known-issues.test.ts
│   │   ├── outages/
│   │   │   ├── filters.test.ts
│   │   │   ├── fold.test.ts
│   │   │   ├── merge.test.ts
│   │   │   ├── notice-of.ts
│   │   │   ├── text-filter.test.ts
│   │   │   └── totals.test.ts
│   │   ├── series/
│   │   │   ├── aggregate.test.ts
│   │   │   ├── coverage.test.ts
│   │   │   ├── imbalance-volume.test.ts
│   │   │   ├── price-series.test.ts
│   │   │   ├── published-prices.test.ts
│   │   │   ├── series-of.ts
│   │   │   ├── side-by-side.test.ts
│   │   │   ├── slices.test.ts
│   │   │   ├── stats.test.ts
│   │   │   └── timeline.test.ts
│   │   ├── time/
│   │   │   ├── due.test.ts
│   │   │   ├── window.test.ts
│   │   │   └── zones.test.ts
│   │   ├── units/
│   │   │   ├── match.test.ts
│   │   │   └── registry.test.ts
│   │   ├── app-services.test.ts
│   │   ├── rounding.test.ts
│   │   └── until-aborted.test.ts
│   └── smoke/
│       └── definitions.smoke.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
