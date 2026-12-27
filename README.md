<div align="center">
  <h1>@cyanheads/europe-electricity-mcp-server</h1>
  <p><b>Look up European electricity prices, generation, demand, cross-border flows, and power plant outages from ENTSO-E via MCP. STDIO or Streamable HTTP.</b>
  <div>14 Tools (+1 opt-in)</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/europe-electricity-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/europe-electricity-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/europe-electricity-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/europe-electricity-mcp-server/releases/latest/download/europe-electricity-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22europe-electricity-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Feurope-electricity-mcp-server%22%5D%2C%22env%22%3A%7B%22ENTSOE_EMAIL%22%3A%22your-entsoe-email%22%2C%22ENTSOE_PASSWORD%22%3A%22your-entsoe-password%22%7D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://europe-electricity.caseyjhand.com/mcp](https://europe-electricity.caseyjhand.com/mcp)

</div>

---

## Overview

Power market data for more than 30 European countries, from ENTSO-E, mostly since 2014. See what wind, solar and demand were doing when German prices went negative, which French reactors are offline and until when, and how Norway's reservoirs compare with earlier years.

You need a free account on ENTSO-E's [Transparency Platform](https://transparency.entsoe.eu), where Europe's grid operators publish this data.

### Tools

| Tool | Description |
|:---|:---|
| `eurogrid_get_price_drivers` | One zone's prices for a day beside the demand, wind and solar forecasts, the usual levels, and the neighbors' prices |
| `eurogrid_get_prices` | Day-ahead and intraday prices for one, several or all price zones, with negative hours counted |
| `eurogrid_get_generation` | Output by fuel, countries ranked by renewable share, or the wind and solar forecasts |
| `eurogrid_get_load` | Demand beside its day-ahead forecast, or forecast ranges up to a year ahead |
| `eurogrid_get_flows` | Exports and imports across each border, as metered or as traded, with offered day-ahead transfer capacity beside day-ahead schedules |
| `eurogrid_search_outages` | Planned and forced outages of power plants, interconnectors and offshore grid links, with reason and expected end |
| `eurogrid_get_imbalance_prices` | What being out of balance cost or paid, and the system's surplus or deficit |
| `eurogrid_get_contracted_reserves` | Reserve capacity under contract and its price per MW for each settlement period |
| `eurogrid_get_installed_capacity` | Installed capacity by country, fuel and year, or plant by plant |
| `eurogrid_get_unit_generation` | What a named power plant or unit produced, against its registered capacity |
| `eurogrid_get_hydro_storage` | Energy stored in reservoirs by week, against the same week in earlier years |
| `eurogrid_list_reference` | Area names and codes, fuels, datasets, announced data problems, and market terms |
| `eurogrid_dataframe_query` | SQL over tables staged by the data tools |
| `eurogrid_dataframe_describe` | Staged tables with their columns, row counts and expiry |
| `eurogrid_dataframe_drop` | Delete a staged table; opt-in via `EUROGRID_DATAFRAME_DROP_ENABLED=true` |

Ships the [`europe-electricity-guide`](./skills/europe-electricity-guide/SKILL.md) agent skill, served at `skill://europe-electricity-guide/SKILL.md`.

## Capability reference

### `eurogrid_get_price_drivers` <sub>tool</sub>

- `area` is one price zone, or a country with a single zone; a country with several fails as `several_zones`, which lists them
- `date` is one market day, by default the newest with published prices, which is tomorrow from early afternoon Central European time
- `conditions` gives forecast load, wind, solar, residual load and net position over the whole day, its negative intervals, and its four cheapest and dearest hours, each beside the `usual` level on like days of the 28 before
- `neighbours` has the adjoining zones' prices. `include` adds `actuals` (measured load, wind and solar) and `outages` (plant capacity out that day, listing up to 10 units and naming a `eurogrid_search_outages` follow-up call with market-day offset timestamps when more were out)
- The answer shows what was different about the day; it names no cause

---

### `eurogrid_get_prices` <sub>tool</sub>

- `areas` takes zones or countries; omit it for every price zone. Italy, Sweden, Norway and Denmark have several zones and no national price, so each zone comes back
- `market` is `day_ahead` (default) or `intraday`, which few zones publish. `auction: "second"` reads the separate day-ahead auction of Germany-Luxembourg and Austria
- `summary` gives the mean, lowest and highest price and the negative intervals and hours per zone, in the published currency per MWh, never converted
- Without dates, the newest published market day, which is tomorrow from early afternoon. For the price right now, pass `now` as both `from` and `to`. Up to 366 days; 100 rows per call by default, up to 7,000

---

### `eurogrid_get_generation` <sub>tool</sub>

- `areas` takes countries or zones; omit it to rank every country by renewable share, or by the share of the `fuels` you name
- `fuels` takes fuels or groups such as `nuclear`, `gas`, `wind`, `hydro`, `coal` or `renewable`. With neither `areas` nor `fuels`, the summary has totals only
- `source: "actual"` (default) gives energy, share, mean, peak and low per fuel, and the renewable share over the window and now. Shares are of the fuels the area reports; storage charging is kept apart
- `source: "wind_solar_forecast"` gives the day-ahead, intraday and current forecasts instead
- Without dates, the last 24 published hours. Up to 366 days, and areas times days up to 15,000; 100 rows per call by default, up to 8,000

---

### `eurogrid_get_load` <sub>tool</sub>

- `areas` takes countries or zones; omit it for every country
- `horizon: "day_ahead"` (default) sets measured load beside its forecast: energy, mean, peak and low, and the mean and largest forecast error
- `week_ahead`, `month_ahead` and `year_ahead` give the forecast minimum and maximum per day or week, by default everything published from today on
- Without dates, `day_ahead` covers the last 24 published hours. Up to 366 days; 100 rows per call by default, up to 8,000

---

### `eurogrid_get_flows` <sub>tool</sub>

- `area` is a country, read against neighboring countries, or a price zone, read against neighboring zones. `counterpart` is one neighbor, or `total` for all borders together
- `basis` is `physical` (metered, default), `scheduled_day_ahead` (with offered day-ahead transfer capacity per border where published, from December 2014) or `scheduled_total` (with intraday trade). What was traded often differs from what flowed
- `borders` has energy each way, hours exporting and importing, peaks, and for `scheduled_day_ahead` hours compared with, equal to, and above positive offered transfer capacity; `latest` and `net_position` cover all borders. Positive net is export
- When an offer is missing, `notes` names an alternative area or counterpart only where the loaded files show an offer for that border in the window
- Without dates, the last 24 published hours. Up to 366 days; 100 rows per call by default, up to 8,000

---

### `eurogrid_search_outages` <sub>tool</sub>

- `kind` is `generation` (default), `transmission` (cross-border capacity) or `offshore_grid` (wind farm connections). Without dates, what is out now; up to 92 days
- Filter by `areas`, `fuels`, `type` (`planned` or `forced`), `asset` (name or EIC code), `counterpart`, `min_unavailable_mw`, or `text` (words in the operator's reason or comment). One that doesn't fit the `kind` fails as `filter_not_supported`
- For plants, `totals` adds up the capacity out by fuel and unit, and over a window the energy lost, also by day. Overlapping notices count once. Losses follow the registered capacity through each change. `installed_mw` and `available_mw` describe the first peak loss
- `include_segments` adds capacity steps overlapping the window (or, for one moment, the step in force and those after it; staged tables keep full-month steps), `include_versions` earlier versions, and `include_inactive` cancelled and withdrawn notices
- 25 rows per call by default, up to 1,000, or 100 with `include_versions`. `units_limit` sets how many units `totals.largest_units` lists (generation only; default 25, up to 5,000, `0` for none). `sort` is `largest` (default), `start`, `end` or `published`

---

### `eurogrid_get_imbalance_prices` <sub>tool</sub>

- `areas` takes countries or zones; omit it for every imbalance area
- Returns the surplus and deficit price, the system volume (positive when long), and `payment`, a sentence on who pays whom by the sign of each price
- `status` describes the prices and `volume_status` the system volume. Each can be `final`, `provisional` or `not_stated`. Check both before treating a settlement as final
- Without dates, the last 24 published hours. Up to 366 days, and areas times days up to 15,000; 100 published intervals per call by default, up to 5,000

---

### `eurogrid_get_contracted_reserves` <sub>tool</sub>

- Select settlement periods by start time in each scheduling area. The default is today. Request up to 31 days, 100 rows by default or up to 2,000
- Filter by `areas`, `reserve_type` (FCR, aFRR, mFRR or RR), `direction`, `product` and `horizon`
- Each row identifies a procurement, its contracted MW and the published price per MW for that period. Several awards can share a start. A symmetric award pays once for both directions

---

### `eurogrid_get_installed_capacity` <sub>tool</sub>

- `by: "fuel"` (default) gives each country's capacity by fuel on 1 January of this year, or of the `years` you list from 2014 on, with the change between them
- `by: "unit"` lists plants and their units, largest first, with EIC codes, capacity, location and status. `unit` finds a plant by name, code or place. Supply four-digit years in either mode. The unit registry can include records before 2014
- `status` is `commissioned` (default), `decommissioned`, `cancelled` or `any`
- 100 rows per call by default, up to 3,500

---

### `eurogrid_get_unit_generation` <sub>tool</sub>

- `units` takes up to 1,000 distinct unit or plant names or EIC codes. The first 100 are served in order. Pass `remaining_units` as `units` with the same `window` for the next group. Only the served names contribute to summaries and staged rows
- Returns energy, mean, peak, hours at zero, and `share_of_registered`, the output as a share of registered capacity
- Each `ambiguous` name includes `total_candidates` and up to `candidates_limit` plants with codes to use instead. The default is 25, the maximum is 1,000 and `0` returns counts only. Changing `offset` pages the production rows
- Without dates, the newest 7 published days. Up to 92 days, and units times days up to 15,000; 100 rows per call by default, up to 8,000

---

### `eurogrid_get_hydro_storage` <sub>tool</sub>

- `areas` takes countries or zones; omit it for every country that reports. `from_week` and `to_week` take an ISO week (`2026-W51`) or a date, from 2014 on; without them, the newest published week
- Returns stored MWh, the change on the week, the same week last year, and the lowest, median and highest of that week in earlier years
- The platform publishes no total capacity, so there is no percentage full
- 60 rows per call by default, up to 4,000

---

### `eurogrid_list_reference` <sub>tool</sub>

- `topic` is `areas`, `fuels`, `datasets`, `known_issues` or `terms`; `filter` takes words that must all appear. 100 entries per call by default, up to 1,000
- Works without an account. `known_issues` are the data problems ENTSO-E has announced, read live; the rest is built in

---

### `eurogrid_dataframe_query` <sub>tool</sub>

- `sql` is one read-only DuckDB SELECT over tables made by calling a data tool with `stage: true`. Joins, aggregates, window functions and CTEs work
- `register_as` keeps the result as a new table, under a name of the form `df_XXXXX_XXXXX`
- 1,000 rows by default, up to 10,000. A query can run for 30 seconds (`query_timeout`). `result_too_large` reports engine memory or stored-table limits. Nested cells appear as JSON in the text table

---

### `eurogrid_dataframe_describe` <sub>tool</sub>

- Each staged table's columns, types, row count, the call that made it, and when it expires; `table` picks one
- Over HTTP with `MCP_AUTH_MODE=none`, `table` is required (`listing_unavailable`), because all callers share one set of tables

---

### `eurogrid_dataframe_drop` <sub>tool</sub>

- Deletes a staged table before it expires; `dropped` is `false` when there was none
- Listed only with `EUROGRID_DATAFRAME_DROP_ENABLED=true`

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

ENTSO-E-specific:

- Areas take country names, zone codes or EIC codes, and country names work in more than 30 European languages ("Frankreich", "Česko"). Use `DK` for Denmark and `DK_CTA` or `CTA|DK` for the Danish control area
- A country name stands for what each tool needs: "Germany" is the DE-LU price zone for prices and outages, and the country for load and generation
- Dates are whole days in each area's own time, or market days for prices, 23- and 25-hour days included
- Load, generation and flows appear within about three hours in most areas, day-ahead prices the afternoon before, and plant output within hours in some areas and up to five days in most
- The unit list, plant output and plant outages cover larger plants, as a rule from 100 MW. Great Britain's own prices, demand and generation end by mid-2021
- Files are downloaded when a call needs them and kept in a [cache on disk](#cache), at no more than 80 requests a minute. ENTSO-E allows an account 100, which several servers on one account share

Agent-friendly output:

- `outcome` and per-series `coverage` say why a value is absent: `not_yet_published`, `missing_upstream`, `not_reported` or `loading`. A gap is never returned as 0, and `notes` counts possible placeholder zeros by area and distinguishes reservoir comparison weeks. On multi-day series tools, `gaps_limit` controls how many gaps each coverage entry lists (default shares 100 across gapped entries, at least 3 each, with `gaps_total` when cut)
- SQL over long windows: `stage: true` on the price, generation, load, flow, outage, imbalance, contracted reserve and unit output tools puts every row, up to 2,000,000, in a table. It lasts 24 hours from its last use, and 7 days at most
- `resolution` sets the row size of a series: `native`, `hour`, `day`, `week` or `month`. Rows of a day or longer also carry energy in MWh, or for prices the hours below zero. Native interval rows and their SQL tables carry `duration_minutes` for the part of each interval inside the window
- `from` and `to` take a date, a month, a timestamp, `today`, `yesterday`, `tomorrow` or `now`. Lists take arrays or comma-separated text. Exact repeats count once after trimming. `areas`, `fuels` and `years` take up to 100 distinct entries. A list of commas alone is invalid
- `limit: 0` returns the summary without rows, `next_offset` gives the next page, and a `limit` above the cap is lowered with a notice
- Every data answer has a credit line and names its datasets with their license and export time
- Typed errors with a recovery hint, such as `area_not_found`, `window_too_long`, `request_too_large`, `credential_rejected`, and `rate_limited` with `retryAfter`

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http europe-electricity-mcp-server https://europe-electricity.caseyjhand.com/mcp
```

Or run it locally. Add it to Claude Code:

```sh
claude mcp add europe-electricity-mcp-server -e ENTSOE_EMAIL=your-entsoe-email -e ENTSOE_PASSWORD=your-entsoe-password -- npx -y @cyanheads/europe-electricity-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "europe-electricity-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/europe-electricity-mcp-server"],
      "env": {
        "ENTSOE_EMAIL": "your-entsoe-email",
        "ENTSOE_PASSWORD": "your-entsoe-password"
      }
    }
  }
}
```

The two variables are your Transparency Platform login: register at [transparency.entsoe.eu](https://transparency.entsoe.eu) and click the emailed link. ENTSO-E requires a new password every 183 days; after changing it, update `ENTSOE_PASSWORD` and restart.

Then ask, for example:

- Which French reactors are offline now, and when are they expected back?
- What was different about the day German power prices last went negative?
- Which country has the highest renewable share right now?
- How much did Flamanville 3 produce last month, against its capacity?

The Claude Desktop bundle (`.mcpb`) leaves out SQL: no `stage` input and no dataframe tools. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `ENTSOE_EMAIL` | **Required.** Email of your Transparency Platform account. Without one the server starts but can't download data. | — |
| `ENTSOE_PASSWORD` | **Required.** Password of that account. | — |
| `EUROGRID_CACHE_DIR` | Absolute path of the directory for downloaded data; a leading `~/` is expanded. | [OS cache directory](#cache) |
| `EUROGRID_CACHE_MAX_MB` | Cache size in MB above which data from before last month is deleted, longest unused first. At least `512`. | `2048` |
| `EUROGRID_CLAMP_LIMITS` | `true` lowers a `limit`, `units_limit` or `candidates_limit` above a tool's cap to the cap and says so. `false` rejects the call. | `true` |
| `EUROGRID_DATAFRAME_DROP_ENABLED` | `true` adds `eurogrid_dataframe_drop`, which deletes a staged table before it expires. | `false` |
| `CANVAS_PROVIDER_TYPE` | `none` turns off staging and the dataframe tools. Set it when you serve others over HTTP with `MCP_AUTH_MODE=none`, where all callers share one set of tables. | `duckdb` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_HTTP_HOST` | HTTP server host. | `127.0.0.1` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log each failed tool call's arguments and result, redacted by key name and capped at `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` (default `16384`). A secret inside a free-form value is not redacted. | `false` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry) (spans, metrics, completion logs). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Cache

Downloaded data is kept in one SQLite database, without credentials. Unless `EUROGRID_CACHE_DIR` is set, it is in:

| System | Directory |
|:---|:---|
| macOS | `~/Library/Caches/europe-electricity-mcp-server` |
| Linux | `$XDG_CACHE_HOME/europe-electricity-mcp-server`, by default `~/.cache/europe-electricity-mcp-server` |
| Windows | `%LOCALAPPDATA%\europe-electricity-mcp-server\Cache` |

- The first call for a month downloads that month's files. A call waits up to 30 seconds, then answers `outcome: "loading"` while the downloads go on: repeat the same call, more than once for a long window
- The server looks for newer data at most every 10 minutes, and once a day for the unit list. When it can't be fetched, the stored copy answers, marked `stale_since`
- Over HTTP, this month's and last month's files load at startup and are checked every hour, except for contracted reserves and long-range load forecasts

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install:**

  ```sh
  git clone https://github.com/cyanheads/europe-electricity-mcp-server.git
  cd europe-electricity-mcp-server && bun install
  cp .env.example .env   # set ENTSOE_EMAIL and ENTSOE_PASSWORD
  ```

  In `.env`, quote a password that contains `#`.

- **Build and run:**

  ```sh
  bun run rebuild
  bun run start:http   # or start:stdio; HTTP listens at http://localhost:3010/mcp
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck     # Lint, format, typecheck, security
  bun run test         # Vitest test suite
  bun run lint:mcp     # Validate MCP definitions against spec
  ```

### Docker

Put the two credentials in a file such as `eurogrid.env`, without quotes, which `--env-file` would keep as part of the value:

```sh
ENTSOE_EMAIL=your-entsoe-email
ENTSOE_PASSWORD=your-entsoe-password
```

Then start the server:

```sh
docker run --rm --env-file eurogrid.env -p 127.0.0.1:3010:3010 -v europe-electricity-cache:/usr/src/app/.cache ghcr.io/cyanheads/europe-electricity-mcp-server:latest
```

The image defaults to HTTP transport on port 3010, stateless session mode, and logs to `/var/log/europe-electricity-mcp-server`. The volume keeps the cache when the container is replaced. Allow about 550 MB of memory.

To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "--env-file", "/path/to/eurogrid.env", "-e", "MCP_TRANSPORT_TYPE=stdio", "-v", "europe-electricity-cache:/usr/src/app/.cache", "ghcr.io/cyanheads/europe-electricity-mcp-server:latest"]`. To build locally, `docker build -t europe-electricity-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point: server instructions, services, and the HTTP warm-up. |
| `src/config` | Server environment variable parsing and validation with Zod. |
| `src/data` | Area, dataset, fuel and term tables. |
| `src/mcp-server/tools/definitions` | Tool definitions (`*.tool.ts`) and their registration list. |
| `src/mcp-server/tools` | What tools share: inputs, envelope, paging, rendering, staging. |
| `src/services` | ENTSO-E client, the cache and its loader, area and unit lookup, series and outage calculations, the SQL canvas. |
| `scripts` | Build and check tooling, and the area table generator. |
| `skills` | The guide skill published to installing agents. |
| `tests` | Unit and integration tests. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) and [`AGENTS.md`](./AGENTS.md) for development guidelines and architectural rules, and [`docs/design.md`](./docs/design.md) for the rules answers follow. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools in `src/mcp-server/tools/definitions/index.ts`
- A value the platform didn't publish stays absent; never 0

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

The code is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.

The data comes from the ENTSO-E Transparency Platform: name it as the source when you pass data on. ENTSO-E does not run or endorse this server.
