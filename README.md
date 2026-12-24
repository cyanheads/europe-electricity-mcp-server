<div align="center">
  <h1>@cyanheads/europe-electricity-mcp-server</h1>
  <p><b>Query ENTSO-E data on European electricity prices, generation, load, flows, outages, imbalances, capacity, and hydro storage via MCP. STDIO or Streamable HTTP.</b>
  <div>13 Tools (+1 opt-in)</div>
  </p>
</div>

<div align="center">

[![npm](https://img.shields.io/npm/v/@cyanheads/europe-electricity-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/europe-electricity-mcp-server) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/europe-electricity-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/europe-electricity-mcp-server/releases/latest/download/europe-electricity-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22europe-electricity-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Feurope-electricity-mcp-server%22%5D%2C%22env%22%3A%7B%22ENTSOE_EMAIL%22%3A%22your-entsoe-email%22%2C%22ENTSOE_PASSWORD%22%3A%22your-entsoe-password%22%7D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

---

## Overview

Europe's electricity zones, from the [ENTSO-E Transparency Platform](https://transparency.entsoe.eu): prices, generation, load, cross-border flows, outages, imbalance prices, installed capacity, output per plant unit, and reservoir levels, mostly from 2014. Areas take plain names or codes, so no EIC codes are needed. Runs as a stdio process or a Streamable HTTP server, and needs a free Transparency Platform account.

Source: ENTSO-E Transparency Platform. ENTSO-E does not run or endorse this server.

### Tools

| Tool | Description |
|:---|:---|
| `eurogrid_get_price_drivers` | One price zone's market day beside the forecasts behind it, the usual level, and the neighbors' prices |
| `eurogrid_get_prices` | Day-ahead and intraday auction prices by zone |
| `eurogrid_get_generation` | Output by fuel with shares, or the wind and solar forecasts |
| `eurogrid_get_load` | Demand against its forecast, or longer-horizon forecast ranges |
| `eurogrid_get_flows` | Physical flows or trade schedules across an area's borders |
| `eurogrid_search_outages` | Outages of power plants, borders and offshore grid links |
| `eurogrid_get_imbalance_prices` | What being out of balance cost or paid, and the system's surplus or deficit |
| `eurogrid_get_installed_capacity` | Capacity by fuel and year, or by plant unit |
| `eurogrid_get_unit_generation` | What named plant units produced, against their capacity |
| `eurogrid_get_hydro_storage` | Energy in reservoirs by week, against earlier years |
| `eurogrid_list_reference` | Areas, fuels, datasets, known data problems and terms |
| `eurogrid_dataframe_query` | Run one SELECT over staged tables |
| `eurogrid_dataframe_describe` | List staged tables and their columns |
| `eurogrid_dataframe_drop` | Delete a staged table; opt-in via `EUROGRID_DATAFRAME_DROP_ENABLED=true` |

### Skills

| Skill | Description |
|:---|:---|
| `europe-electricity-guide` | Which area a country name stands for in each tool, what a gap or an empty outage search proves, traded against physical flows, and SQL over staged tables |

The skill ships in [`skills/europe-electricity-guide/SKILL.md`](./skills/europe-electricity-guide/SKILL.md). Plugin hosts load it from the package, and MCP clients that support the Skills extension read it from the server as `skill://europe-electricity-guide/SKILL.md`.

## Capability reference

### `eurogrid_get_price_drivers` <sub>tool</sub>

- `area` is one price zone, or a country with a single zone (a country with several fails as `several_zones`, listing them); `date` is one market day, by default the newest with published prices; `resolution` is `hour` (default) or `native`
- Returns the day's `price` (mean, min, max, negative intervals), `conditions` over the whole day, its negative intervals and its four cheapest and dearest hours (load, wind and solar forecasts, residual load, net position, each with the `usual` value of like days in the 28 before), and `neighbours` with their prices. It reports conditions and names no cause
- `include` adds `actuals` (measured load, wind and solar) and `outages` (plant capacity out that day, with the 10 largest units)

---

### `eurogrid_get_prices` <sub>tool</sub>

- Any number of `areas`, or every price zone when omitted; up to 366 days; `market` is `day_ahead` (default) or `intraday`; `auction` is `main` (default) or `second`, which only Germany-Luxembourg and Austria publish
- `summary` has mean, min, max and negative intervals and hours per zone and auction, in the published currency per MWh, never converted; rows default to hourly, 100 per page, up to 7,000
- Without dates, the newest published market day

---

### `eurogrid_get_generation` <sub>tool</sub>

- `areas` is required; `fuels` takes fuels or groups (`solar`, `wind`, `hydro`, `coal`, `renewable` and others); up to 366 days; 100 rows per page, up to 8,000
- `source: "actual"` (default) returns energy, share, mean, peak and low per fuel and the renewable share, with storage charging as `consumption`; shares are of the fuels the area reports. `source: "wind_solar_forecast"` returns the day-ahead, intraday and current forecasts
- Without dates, the last 24 published hours. Areas times days is at most 15,000 (`request_too_large`)

---

### `eurogrid_get_load` <sub>tool</sub>

- `areas`, or every country when omitted; up to 366 days; 100 rows per page, up to 8,000
- `horizon: "day_ahead"` (default) returns measured load beside its forecast, with mean, mean absolute and largest error; without dates, the last 24 published hours
- `week_ahead`, `month_ahead` and `year_ahead` return the published minimum and maximum per day or week; without dates, everything published from today on

---

### `eurogrid_get_flows` <sub>tool</sub>

- `area` (a country lists neighboring countries, a price zone neighboring zones); `counterpart` is one neighbor, or `total` for all borders together; up to 366 days; 100 rows per page, up to 8,000
- `basis` is `physical` (metered, default), `scheduled_day_ahead` or `scheduled_total` (with intraday trade). Positive net is export
- Returns `borders` (energy each way, peaks, newest interval), `latest`, and `net_position` with `method` `published` or `sum_of_borders`

---

### `eurogrid_search_outages` <sub>tool</sub>

- `kind` is `generation` (default), `transmission` or `offshore_grid`; without dates, what is out now; up to 92 days; equal `from` and `to` timestamps ask about one moment
- Filters: `areas`, `counterpart`, `type` (`planned` / `forced`), `fuels`, `asset` (name or EIC code), `text` (words in the operator's reason or comment), `min_unavailable_mw`; one the kind has no data for fails as `filter_not_supported`. `sort` is `largest` (default), `start`, `end` or `published`
- For plants, `totals` covers every match, not only the page: capacity and energy lost by fuel, unit and day, counting overlapping notices once. Rows default to 25, up to 1,000 (100 with `include_versions`); `include_segments` adds each capacity step and `include_inactive` cancelled and withdrawn notices

---

### `eurogrid_get_imbalance_prices` <sub>tool</sub>

- `areas`, or every imbalance area when omitted; up to 366 days, and areas times days at most 15,000; rows default to published intervals, 100 per page, up to 5,000
- Returns the surplus and deficit price with their parts where stated, the system volume (positive when long), `status` (`final`, `provisional`, `not_stated`) and a `payment` sentence saying who pays by the sign of each price
- Without dates, the last 24 published hours

---

### `eurogrid_get_installed_capacity` <sub>tool</sub>

- `by: "fuel"` (default) gives capacity on 1 January per country, fuel and year (`years`, from 2014; default this year), with the change between them
- `by: "unit"` lists plants and units of 100 MW or more with codes, capacity, location and status, the largest first; `unit` searches by name, EIC code or place, and `status` is `commissioned` (default), `decommissioned`, `cancelled` or `any`
- 100 rows per page, up to 3,500

---

### `eurogrid_get_unit_generation` <sub>tool</sub>

- `units` takes unit or plant names or EIC codes; a plant name covers all its units. Up to 92 days, and units times days at most 15,000; without dates, the newest 7 published days
- Returns energy, mean, peak, hours at zero, registered capacity and `share_of_registered`; published five days after delivery, for units of 100 MW or more
- A name that fits several plants comes back under `ambiguous` with their codes; a call in which no name matches fails as `unit_not_found`. 100 rows per page, up to 8,000

---

### `eurogrid_get_hydro_storage` <sub>tool</sub>

- `areas`, or every country that reports; `from_week` / `to_week` take an ISO week (`2026-W51`) or a date, from 2014; without them, each area's newest week
- Returns stored MWh, the change on the week, the same week last year, and the lowest, median and highest of that week in earlier years. The platform gives no total capacity, so there is no percentage full
- 60 rows per page, up to 4,000

---

### `eurogrid_list_reference` <sub>tool</sub>

- `topic` is `areas`, `fuels`, `datasets`, `known_issues` or `terms`; `filter` is words that must all appear; 100 entries per page, up to 1,000
- Needs no account. `known_issues` is read live from the platform's help center (`issues_unavailable` when it can't be read); the rest is built in

---

### `eurogrid_dataframe_query` <sub>tool</sub>

- `sql` is one read-only DuckDB SELECT over staged tables (joins, aggregates, window functions, CTEs); `register_as` keeps the result as a new table named `df_XXXXX_XXXXX`
- 1,000 rows by default, up to 10,000; a query runs at most 30 seconds (`query_timeout`) and returns at most 50 MB (`result_too_large`)
- Writes, file access and system catalogs are refused, each with a typed reason

---

### `eurogrid_dataframe_describe` <sub>tool</sub>

- Columns, types, row count, the call that staged the table, and when it expires; `table` picks one
- Over HTTP with `MCP_AUTH_MODE=none`, `table` is required (`listing_unavailable`)

---

### `eurogrid_dataframe_drop` <sub>tool</sub>

- Deletes a staged table before it expires; `dropped: false` when there was none
- Listed only with `EUROGRID_DATAFRAME_DROP_ENABLED=true`

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

ENTSO-E-specific:

- Reads the platform's File Library: monthly files, downloaded when a call needs them and kept in a [cache on disk](#the-cache)
- Areas take country names, zone codes or EIC codes. A country name stands for what each tool needs: "Germany" is the DE-LU price zone for prices and outages, and the country for load and generation
- Dates are whole days in each area's own time, or market days for prices
- At most 80 requests a minute and 4 at a time to ENTSO-E; after a 429, calls that need a download fail as `rate_limited` with `retryAfter` for 10 minutes
- Over HTTP with an account set, the current and previous month of the monthly datasets (except the long-term load forecasts) load at startup and every hour

Agent-friendly output:

- `outcome` and per-series `coverage` say why something is absent: `not_yet_published`, `missing_upstream`, `not_reported` or `loading`. A blank is never returned as 0
- Every answer from the data tools credits its source and lists the datasets read with their license, export time and, when an older copy answered, `stale_since`
- SQL over long windows: `stage: true` on the price, generation, load, flow, outage, imbalance and unit tools puts every row of the window in a table that lasts 24 hours from its last use (at most 2,000,000 rows)
- Shared inputs: lists take arrays or comma-separated text (up to 100 entries); `from` / `to` take a date, month, timestamp, `today`, `yesterday` or `tomorrow`; a `limit` above a tool's cap is lowered with a notice, `0` returns the answer without rows, and `next_offset` pages
- Typed errors with a recovery hint: `area_not_found`, `fuel_not_found`, `invalid_window`, `window_too_long`, `credential_missing`, `credential_rejected`, `upstream_unavailable`, `cache_error`, `upstream_format_changed`

## Getting started

### Get an account

Register at [transparency.entsoe.eu](https://transparency.entsoe.eu) and click the emailed link. The server logs in with that email and password. ENTSO-E asks for a new password every 183 days; after changing it, update `ENTSOE_PASSWORD` and restart.

Without an account, `eurogrid_list_reference` works. Data calls fail as `credential_missing` unless the cache already holds their files, in which case they answer from the stored copy and say so.

### Install

Add it to Claude Code:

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

The Claude Desktop bundle (`.mcpb`) has no SQL tables: the data tools have no `stage`, and the dataframe tools are absent. For SQL, use the npm package or the Docker image. For Docker or a source build, see [Running the server](#running-the-server).

## The cache

- One SQLite database (`cache-v1.db`) of downloaded and parsed files. It holds no credentials
- Location: `~/Library/Caches/europe-electricity-mcp-server` on macOS, `$XDG_CACHE_HOME/europe-electricity-mcp-server` or `~/.cache/europe-electricity-mcp-server` on Linux, `%LOCALAPPDATA%\europe-electricity-mcp-server\Cache` on Windows; `EUROGRID_CACHE_DIR` overrides it
- Size: a month of one dataset takes from about 1 MB to a few tens of MB. Above `EUROGRID_CACHE_MAX_MB` (default 2,048), data from before last month is deleted, longest unused first. This month, last month, the single-file datasets and files in use stay even above the limit
- A first call for a month has to download it. That usually takes a few seconds, and up to about 20 for the larger files. A call waits at most 30 seconds for downloads, then answers with `outcome: "loading"` while they continue: repeat the same call
- The server looks for newer exports at most every 10 minutes, and once a day for the unit list. A newer export replaces the stored file on the next call that needs it; if it can't be fetched, the stored copy answers, with `stale_since`

## Known limits

- Data is as fresh as the platform's export. Most load, generation and flow series run one to three hours behind, some areas far more
- Plant output is published five days after delivery. Plant output, the unit list and outages cover units and changes of 100 MW or more
- Lost import and export capacity on Nordic borders is not in the File Library
- Price drivers for the Irish zone (`IE_SEM`) have no load forecast. `IT-SACOAC` and `IT-SACODC` have no load or generation, and `NO2NSL` has prices only
- Great Britain's own data ends in 2021
- Some plants appear under the platform's codes instead of names
- A long window that isn't stored yet can answer `loading` more than once
- ENTSO-E allows an account 100 requests a minute. Each server process paces itself, so several processes on one account share that limit

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `ENTSOE_EMAIL` | **Required** for data. Email of a Transparency Platform account. Set both credentials or neither. | — |
| `ENTSOE_PASSWORD` | **Required** for data. Password of that account. | — |
| `EUROGRID_CACHE_DIR` | Absolute path of the directory for downloaded data; a leading `~/` is expanded. | OS cache directory |
| `EUROGRID_CACHE_MAX_MB` | Cache size in MB above which data from before last month is deleted, longest unused first. At least `512`. | `2048` |
| `EUROGRID_CLAMP_LIMITS` | `true` lowers a `limit` above a tool's cap to the cap and says so. `false` rejects the call. | `true` |
| `EUROGRID_DATAFRAME_DROP_ENABLED` | `true` adds `eurogrid_dataframe_drop`, which deletes a staged table before it expires. | `false` |
| `CANVAS_PROVIDER_TYPE` | Engine for SQL over staged tables: `duckdb`, or `none` to turn staging and the dataframe tools off. | `duckdb` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_HTTP_HOST` | HTTP server host. | `127.0.0.1` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log each failed tool call's arguments and result, redacted by key name and capped at `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` (default `16384`). A secret inside a free-form value is not redacted. | `false` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry) (spans, metrics, completion logs). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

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

To serve others over HTTP without a login (`MCP_AUTH_MODE=none`), set `CANVAS_PROVIDER_TYPE=none`, which removes the SQL tools.

### Docker

Put the two credentials in a file such as `eurogrid.env`, without quotes. `docker run --env-file` keeps quotation marks as part of a value.

```sh
ENTSOE_EMAIL=your-entsoe-email
ENTSOE_PASSWORD=your-entsoe-password
```

```sh
docker run --rm --env-file eurogrid.env -p 127.0.0.1:3010:3010 -v europe-electricity-cache:/usr/src/app/.cache ghcr.io/cyanheads/europe-electricity-mcp-server:latest
```

The image defaults to HTTP transport on port 3010, stateless session mode, and logs to `/var/log/europe-electricity-mcp-server`. The volume keeps the cache when the container is replaced. Memory was about 550 MB while two months of every dataset loaded, and about 225 MB afterwards.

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

The code is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details. The data comes from the ENTSO-E Transparency Platform: name it as the source when you pass data on. Answers from the data tools say which license covers each dataset.
