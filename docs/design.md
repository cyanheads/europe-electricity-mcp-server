# europe-electricity-mcp-server — Design

What the code can't say for itself: what the server is for, the rules its answers follow, the facts about the source behind them, and why it is built this way. Tool schemas, error texts and types are in the source, which is where to read and change them.

## Purpose and scope

EU Regulation 543/2013 makes Europe's grid operators and power exchanges publish what each area generates, consumes, trades and pays, and what is out of service. ENTSO-E collects it on one Transparency Platform. This server reads the platform's File Library and answers questions about it, so a caller needs no EIC codes.

- **For** energy analysts and traders, battery and flexibility developers, researchers, industrial and data-centre power buyers, and energy journalists.
- **Covers** day-ahead and intraday prices, load, generation, wind and solar forecasts, border flows and schedules, outages, imbalance prices and volumes, contracted reserves, installed capacity, output per unit, and reservoir levels, mostly from 2014.
- **Leaves out** congestion management, capacity auctions, flow-based parameters, activated balancing energy, individual balancing bids, and retail prices.
- **Read-only**, over stdio (npm, `.mcpb`) and Streamable HTTP (Docker). It needs a file system and worker threads, so not Cloudflare Workers.
- **Credential:** one free, self-registered Transparency Platform account per deployment, set by the operator.
- **Terms:** platform data may be used, stored and passed on for any purpose when the platform is named as the source, without suggesting endorsement. Part of it is also CC BY 4.0. Every response carries the credit.

**R1** to **R20** are [Domain rules](#domain-rules); **T1** to **T19** are [Reference cases](#reference-cases).

## Tools

Fifteen tools, all prefixed `eurogrid_`, one file each in `src/mcp-server/tools/definitions/`. The caller guide is available at `skill://europe-electricity-guide/SKILL.md`.

| Tool | Answers | Rows: default / cap | Longest window |
|:---|:---|:---|:---|
| `get_price_drivers` | Why was power cheap, dear or negative on a day? | one day, at most 100 | one market day |
| `get_prices` | What did power cost, by zone? | 100 / 7,000 | 366 days |
| `get_generation` | What generated the power, and what was forecast? | 100 / 8,000 | 366 days |
| `get_load` | How much was used, against the forecast? | 100 / 8,000 | 366 days |
| `get_flows` | Who exported to whom? | 100 / 8,000 | 366 days |
| `search_outages` | What is out of service, and until when? | 25 / 1,000 | 92 days |
| `get_imbalance_prices` | What did being out of balance cost? | 100 / 5,000 | 366 days |
| `get_contracted_reserves` | How much reserve capacity was contracted and what did it pay per MW per settlement period? | 100 / 2,000 | 31 days |
| `get_installed_capacity` | What is built? | 100 / 3,500 | none |
| `get_unit_generation` | What did a named plant produce? | 100 / 8,000 | 92 days |
| `get_hydro_storage` | How full are the reservoirs against other years? | 60 / 4,000 | none |
| `list_reference` | Which names, codes and terms do the others take? | 100 / 1,000 | none |
| `dataframe_query` | SQL over staged tables | 1,000 / 10,000 | none |
| `dataframe_describe` | Columns of staged tables | all | none |
| `dataframe_drop` | Delete a staged table (off by default) | none | none |

Domain row caps target about 1 MB of JSON on representative data. SQL pages follow the requested row count up to 10,000.

**Annotations.** The first twelve are read-only, idempotent and open-world. `dataframe_query` and `dataframe_describe` are the same but closed-world. `dataframe_drop` is destructive, idempotent and closed-world.

### User goals

| Goal | Call |
|:---|:---|
| Why were German prices negative last Tuesday, and were they? | `get_price_drivers {area: "Germany", date: "2026-12-22"}`: `price.negative.intervals` is 0 when they weren't, beside `last_negative_day` |
| Cheapest and dearest zones yesterday | `get_prices {from: "yesterday", to: "yesterday", limit: 0}`: `summary` is sorted by mean |
| Spain's solar share last month, hour by hour | `get_generation {areas: ["Spain"], fuels: ["solar"], from: "2026-11", to: "2026-11", limit: 720}`: `share` on each row |
| Which country's power is greenest now? | `get_generation {limit: 0}`: `summary` is sorted by renewable share over the last 24 published hours, and `renewable.latest` has the share to give for now |
| Is France exporting now, and to whom? | `get_flows {area: "France"}`: `latest`, then `borders[].newest` |
| French reactors offline, how much, until when | `search_outages {areas: ["France"], fuels: ["nuclear"]}`: `totals`, then `expected_end`. For the energy lost to one cause, add `text: "environmental"` and dates: `unavailable_mwh`, and `totals.by_day` for the worst days |
| Did a Norway–Germany cable outage move prices in southern Norway? | `search_outages {kind: "transmission", areas: ["NO2"], counterpart: "Germany", from: "2026-07", to: "2026-07"}`: a dead cable sorts first (T16). Then `get_prices {areas: ["NO2", "DE-LU"], from: "2026-07-18", to: "2026-07-20"}` |
| Norway's reservoirs against the same week in other years | `get_hydro_storage {areas: ["Norway"]}` |
| A named plant's month against its capacity | `get_unit_generation {units: ["Flamanville 3"], from: "2026-11", to: "2026-11"}` |
| Belgian imbalance prices this week, and are they final? | `get_imbalance_prices {areas: ["Belgium"], from: "2026-12-21"}`: `summary[].status` |
| Battery revenue: the daily spread between the 8 dearest and 8 cheapest quarter-hours, day-ahead against imbalance | `get_prices` and `get_imbalance_prices`, each `{areas: ["NL", "BE"], from: "2026-12-01", to: "2026-12-23", stage: true, limit: 0}`, then `dataframe_query` grouped by `area` and `left(start_local, 10)` |
| French exports by day, all borders together | `get_flows {area: "France", counterpart: "total", from: "2026-07", to: "2026-07", resolution: "day"}` |

## Shared tool behaviour

### Inputs

- **Forgiving where the reading is clear.** A blank string counts as left out. Lists accept comma-separated text. Trim entries and keep the first occurrence of each exact value before counting. Reject separator-only text and word filters with no letters or digits. Choices match in any case, with or without spaces, hyphens and underscores, and a number or boolean can come as text. Each tool also takes the names its arguments have elsewhere, such as `country`, `zone`, `start`, `end`, `fuel` and `plant`. A `date` alone is that one day.
- **Dates** are whole days in the tool's clock (R4), read once per area, so areas in different time zones each start at their own midnight. `from` and `to` take a date, a month, "today", "yesterday", "tomorrow", "now", or a timestamp. A date or month as `to` is included whole. "now" is the current minute, which is inside the window whichever bound it is.
- **`window`** returns the bounds as read: a date, month or timestamp as given, "today" as its date, "now" as a timestamp, and a bound that was left out as its date or as a timestamp with offset. Passing it back unchanged pages a defaulted window.
- **`resolution`** sets the row size only. Summaries always use published intervals. Rows of a day, week or month also carry energy (`output_mwh`, `energy_mwh`, `net_mwh`, `export_mwh`, `import_mwh`), and price rows `negative_hours`, over the intervals with a value. Hours compare between zones and years; counts of intervals don't, since their length differs.
- **`limit`** (also `units_limit` on `search_outages` and `candidates_limit` on `get_unit_generation`) has no `maximum` in the schema. A larger value gets the cap, and `notice` gives both numbers. With `EUROGRID_CLAMP_LIMITS=false` the schema states the cap and a larger value fails.
- **`gaps_limit`** (on the seven multi-day series tools; not `get_price_drivers`) sets how many stretches each `coverage` entry lists in `gaps`. It is a non-negative integer with no `maximum`, unaffected by `EUROGRID_CLAMP_LIMITS`. Omitted, the server shares a budget of 100 gaps across the entries that have gaps (`Math.max(3, Math.floor(100 / entriesWithGaps))`), leaving shorter lists whole; `0` lists none.

### Answers

- **`outcome` and `coverage`** say how complete an answer is and why something is absent: see [Outcome and coverage](#outcome-and-coverage).
- **`notes`** hold facts about this answer: how a name was read, what an area doesn't publish, a stale copy. **`notice`** says how to go on: more rows, a lowered limit, cut gap lists, cut unit lists or segments, files still loading, nothing matched.
- **Rows** come by `start`, then area in request order, then fuel, counterpart or unit, so new data lands at the end. `total_rows` counts the whole window. A field without a value is left out. A coarser row over an incomplete period adds `unreported_intervals`.
- **`format()`** renders the same values as Markdown. Strings that operators wrote are escaped and returned unchanged otherwise.
- **`stage: true`** also puts every row of the window, at published resolution, in a table for SQL: `start` as `start_utc` (TIMESTAMP) and `start_local` (text with offset), an `end` as `end_local`, for outages the expected end also as `end_utc` (TIMESTAMP), nested fields joined with underscores, lists as JSON text. The table records the call that made it, without the arguments that only shape the page (`limit`, `offset`, `resolution`, `units_limit`, `candidates_limit`, `gaps_limit`).

### Limits on one call

| What | Limit | Past it |
|:---|:---|:---|
| Window | The tool's longest window | `window_too_long`, with the first two windows to send |
| Areas × days in `get_generation` and `get_imbalance_prices`, units × days in `get_unit_generation` | 15,000, which is 40 areas for a year. Whole days, without the hours that a clock change or different time zones add, counted before the files of the window are loaded. Without `to`, the newest month is read first to find the end | `request_too_large`, with the number of days, and of areas or units, that fit. Where one name stands for several, the hint counts names |
| Rows in one staged table, from `stage` or `register_as` | 2,000,000, which is every price zone for a year | With `stage` the answer comes back without `staged`, and `notice` gives the row count and the days that fit; a query fails as `result_too_large` |
| Values and columns of one table from `register_as` | 1 GB, 1,000 columns. A value counts as its text and 16 bytes | `result_too_large` |
| All tables on one canvas | 100 tables, 6,000,000 rows, 3 GB | The tables used longest ago are dropped until the new one fits |
| Rows that one SQL query returns | 1,000 by default, up to 10,000 | `truncated` signals more rows. The engine can still refuse a query that needs too much memory |
| One SQL query | 30 seconds, the wait for its turn included. Two run at a time on one canvas; staging doesn't wait for them | `query_timeout` |
| `sql` | 20,000 characters | `invalid_arguments` |
| Any other name or text | 200 characters; the longest published one has 191 | `invalid_arguments` |
| Distinct list entries | 100 areas, fuels or years. Up to 1,000 unit names, processed 100 at a time | `invalid_arguments` above the input limit. `remaining_units` holds the next inputs |

Long work is cut into slices, so that one call doesn't hold up the others: `eachSlice` reads one area, border, unit or part of a month file at a time, each in its own read transaction, and `pauser` breaks up loops over rows. Both check the call's signal. Rows are built for the page only, and `total_rows` comes from counting.

### Errors

The declarations that tools share are in `mcp-server/tools/errors.ts`. A call fails only when there is nothing to answer with: a name, date or limit that can't be used, no account, a refused login, or no file loaded and none stored. Data that is late, missing or still loading is an outcome, not an error.

## Rules by tool

What a tool does beyond its schema. "Reads" names the [datasets](#datasets).

**`get_price_drivers`** reads `prices`, `load_forecast`, `wind_solar_forecast` and `net_positions` for the day and the 28 before it; for the day only, `load` and `generation` with actuals, `generation_outages` and `units` with outages.

- Every series is the zone's own (R2). One that is missing leaves its field out, sets `partial` and adds a note that says why.
- `conditions` gives means over the whole day, the negative intervals, and the four clock hours with the lowest and highest mean price, not always consecutive; ties go to the earlier hour. `usual` is the mean over the same clock times on like days of the 28 before: working days with working days, weekends with weekends, since load differs by about 15 %.
- Residual load needs the load forecast and every wind and solar forecast the zone publishes. Without one of them it is left out.
- `neighbours` holds the zones that shared a border on that day and had a price (R12), those with the most intervals at the same price first. Prices are compared to the cent, and only within one currency.
- A note says that the wind and solar forecast is the 18:00 value of the day before, some hours after the auction.
- A country with several price zones fails as `several_zones`, with its zones.
- `outages.largest_units` lists at most 10 units; when `outages.units > 10`, a note gives both counts and a `eurogrid_search_outages` call with the market day's offset timestamps, `units_limit`, and `limit: 0` (emitted even while unrelated forecast files are loading).
- A note warns when `load_forecast` has a published 0 on the market day or on a like day actually averaged into `usual`, or when measured `load` (with `actuals`) has a published 0 on the market day. Zeros in wind, solar, prices and net positions never trigger it.

**`get_prices`** reads `prices`.

- R9 picks the auctions. "coupled" and "SDAC" are read as `main`, "EXAA" as `second`. With `second`, omitted areas mean DE-LU and AT, and other zones come back `not_reported`.
- `summary` puts EUR zones first, then each other currency, cheapest first within a currency. Zones are never ranked across currencies.

**`get_generation`** reads `generation` or `wind_solar_forecast`.

- Shares divide by the summed output of every fuel the area reports, whatever `fuels` asks for. A note says that this can differ from the area's true net generation, and another names a fuel that lacks intervals the others have, since every share of that time leaves it out.
- With the forecast source, summary and coverage use the day-ahead value and there are no shares.
- Without `areas`, every country comes back, the highest renewable share first, or with `fuels` the highest share of those. With neither, `summary` has each country's totals without its fuels, and `notice` says how to get them.
- `renewable.latest` is the share in the newest interval that has every fuel reported in the 24 hours before it. An area's fuels don't arrive together, so a share at `newest` itself can count some of them only. Batteries and pumped storage don't hold it up: many areas leave them blank while they are idle.
- With `source: "actual"`, a note warns when an area that reports at least two fuels has total output 0 in an interval where at least two fuels reported a value (checked across all fuels the area reports, whatever `fuels` asks for). `wind_solar_forecast`, single-fuel areas and intervals with only one fuel reported stay silent.

**`get_load`** reads `load` and `load_forecast`, or `load_forecast_long`.

- `error_mw` is load minus forecast. Forecast errors are over the intervals that have both.
- The longer horizons return the published range per day or week, whichever the area files. Without dates they start today and run to the last day any area has a range for.
- Notes warn separately for `load` and `load_forecast` when any published interval in the window is 0 (checked before aggregation or paging), and for longer horizons when any returned range has `min_mw` or `max_mw` equal to 0.

**`get_flows`** reads `flows`, or `schedules` and `net_positions` (and `offered_capacity` as optional side data for `scheduled_day_ahead` by border).

- Partners follow R12. `coverage` has one entry per border, with the counterpart's code as `area`.
- `net_position` is the published one for a scheduled basis, where there is one, and the sum of the borders otherwise; `method` says which.
- An interval with one direction unpublished has no net flow, and a border that publishes one direction only has none at all: the other direction isn't zero. A note names it.
- Figures over all borders leave out an interval that any border hasn't reported, and a note counts them. Intervals that no border has published yet aren't counted; when that is the whole window, a note says so instead. A border that starts publishing inside the window counts from its first day with values.
- With `basis: "scheduled_day_ahead"` and `counterpart !== "total"`, once required schedule files are settled and borders exist, `offered_capacity` loads in a separate optional pass behind required downloads and worker jobs (at most 1 concurrent slot). Ready files are credited in `source.datasets`; pending, failed, or absent files leave offered fields out with a note and never alter `coverage`, `pending_files`, `outcome`, `may_explain`, `total_rows`, or `stage: true`.
- Offered capacity matches exact `(OutAreaCode, InAreaCode)` EIC pairs only (never summed or substituted across zones, cables, or virtual areas), regridded onto each border's schedule grid. Border rows and staged tables add `offered_export_mw` and `offered_import_mw` (unrounded at `native`, time-weighted mean rounded with `roundPower` at coarser resolutions; `0` shown as `0`). `borders[]` adds duration-weighted `hours_export_compared`, `hours_export_at_offer`, `hours_export_above_offer` and the matching `hours_import_*` fields over intervals with a schedule and offer > 0 (unrounded comparisons; direction omitted when compared is 0). For a missing offer, suggest a different level only when the loaded files contain a schedule and a nonblank offer for that alternative border in the window. A published zero counts. Check each missing counterpart independently.

**`search_outages`** reads `generation_outages` and `units`; both transmission files; or `offshore_grid_outages`. R14 to R17 decide what counts.

- "Now" is an instant inside a segment, and so are "now" as both bounds and equal `from` and `to` timestamps, which is what the next page of "now" passes.
- `asset` finds units and plants as R19 does, then notices whose asset name or code matches.
- With a filter, a note says that totals cover the matching notices only: a unit also out for another reason at the time counts in full.
- For borders with a transfer capacity, a note says that a row is one direction, from `area` to `counterpart`.
- A filter that the kind has no data for fails as `filter_not_supported`. The hint names every such filter, and the kinds that take all the filters sent.
- When nothing matches, `notice` names the filter to relax, and lists the five commonest comments when `text` excluded everything. For an `asset` that the registry doesn't know, it points to the kinds with lines and cables.
- Some areas file a notice once in years, so `outcome` never says `not_reported` for areas without one. When nothing is found and the server knows of no notice from these areas, a note says that an empty answer doesn't show that nothing was out.
- `include_segments` narrows reply `segments` to steps overlapping each notice's area window (`seg.start < window.to && seg.end > window.from`), uncut at window edges, or for one moment the step in force and those after it (`seg.end > window.from`). `segment_count` and all MW/MWh figures stay unchanged; when any returned row has `segments.length < segment_count`, `notice` says steps outside the window were left out and a wider window returns them. Staged tables (`stage: true, include_segments: true`) keep all steps across the loaded UTC months. `include_versions` keeps full history (a notice can carry hundreds of versions, so pair with a small `limit`; lowers `limit` cap to 100).
- `units_limit` (generation only; default 25, cap 5,000, `0` returns `[]` with no notice; ignored on `transmission` and `offshore_grid`) sets how many units `totals.largest_units` lists. When `units_limit > 0` and more units exist, `notice` gives both counts and names `units_limit`.

**`get_imbalance_prices`** reads `imbalance_prices` and `imbalance_volumes` by R18, and states the payment rule of R13.

- In a coarser row, `status` and `volume_status` each give the least final contributing status. Notes name the areas whose prices are final while the volume isn't, those that file zeros for a price that wasn't set, and those whose deficit price lies below the surplus price most of the time, where the payment rule can't be relied on.

**`get_contracted_reserves`** reads [17.1.B&C](https://transparencyplatform.zendesk.com/hc/en-us/articles/12826309684756-Amount-and-Prices-Paid-of-Balancing-Reserves-Under-Contract-17-1-B-C). Select by settlement period start in the scheduling area's clock. Default to today because annual contracts can already extend to December. Read up to 31 local days, enough for a whole month. A row is one procurement instance in one imbalance settlement period (ISP). Keep the delivery bounds and procurement time separate from the ISP. For example, at 16:00 UTC on 7 December 2026 Dutch standard downward aFRR has both a daily 309 MW at 2.04 EUR/MW/ISP and an hourly 265 MW at 0.25. A symmetric award covers both directions for one price and counts once, even outside FCR. Average (pay-as-bid) and marginal prices stay separate.

Coverage counts matching rows and those with a price or MW in the files read. No fixed number of procurements is expected. A blank can be updated separately. Prices are due within an hour of procurement ending, volumes two hours before the next procurement or by its start for faster cycles. Neither deadline can be inferred from the ISP. Don't turn a period without a procurement into a missing price or zero MW.

**`get_installed_capacity`** reads `installed_capacity` or `units`. Years must be four-digit numbers (1000–9999). Fuel reports begin in 2014. Unit records follow registry validity dates. `unit` or `status` without `by` is answered by unit, and a note says so. With `fuels`, a note names the years and areas that have other fuels but none of those. A year in which an area lacks a fuel that had capacity the year before is `partial`, and a note names the fuel and its MW: some areas file a year in parts, and the platform doesn't tell a closed fuel from one not filed yet. By fuel, a note warns for a year where every fuel the area filed is 0 (across all filed fuels, not only the `fuels` filter) while another published year for that area has positive total capacity and at least one of those zero rows is returned; single-fuel zeros and `by: "unit"` stay silent.

**`get_unit_generation`** reads `unit_generation` and `units`.

- `coverage` has one entry per unit, with its code as `unit` in place of `area`. A name that fits several plants (R19) returns the candidates, with their places, and no rows; the month files aren't loaded for it.
- Each ambiguous name has `total_candidates`. `candidates_limit` controls the list per name (25 by default, 0 for counts only, up to 1,000). `offset` pages production only. Serve the first 100 distinct inputs, then expand to unit codes for the unit-day check. Staging records only those inputs. With an unserved remainder even a group of misses returns its unresolved names and a continuation.
- `share_of_registered` is energy over registered capacity times reported hours, with the capacity in force at the time.

**`get_hydro_storage`** reads every yearly `hydro_storage` file. Windows are ISO weeks. `earlier` compares the same ISO week of each earlier year with a value; week 53 is compared only with years that have one. A note warns when `stored_mwh` is 0 in any returned week of the window or in a comparison week actually used for `change_mwh`, `last_year_mwh` or `earlier` on returned rows, counting distinct weeks and separating comparisons outside the window.

**`list_reference`** is built in, except `known_issues`, which is read from the platform's help centre.

**The dataframe tools** run on one canvas per tenant, through `services/canvas/canvas-bridge.ts`. Tables are named `df_XXXXX_XXXXX` and live for 24 hours from their last use, but never longer than their canvas, which the framework drops 7 days after it was made. The saved SQL keeps the caller’s spelling. A comment on the execution wrapper gives the canvas the canonical table names for renewal without changing quoted values. Nested SQL cells render as JSON under their own column names. Queries go through the framework's gate for read-only SQL, without system catalogs and `json_serialize_plan`. The name of a table is what gives access to it, so an error names only tables that the caller's own SQL names, and over HTTP without authentication all callers share one canvas, so `dataframe_describe` there needs a table name. With `CANVAS_PROVIDER_TYPE=none` clients see none of the three; the server's landing page shows them as disabled, with the setting that turns them on.

## Domain rules

Each rule lives in one module; tools call it and don't restate it.

**R1. Area by use** (`areas/resolve.ts`). A country name becomes an area by what the tool needs. A named zone or code means itself, and so does the platform's label `France (FR)`.

| Use | "Norway" becomes | "Germany" becomes |
|:---|:---|:---|
| Prices, price drivers | its price zones | DE-LU |
| Load, generation, hydro, capacity by fuel, flows | the country | country `DE` |
| Outages, units, capacity by unit | its price zones | DE-LU |
| Imbalance | its imbalance areas | price area `DE` |
| Contracted reserves | its scheduling areas | the four operators' scheduling areas and historical `DE_LU` filings |

Matching ignores case, accents, hyphens, underscores, slashes, quotes and extra spaces, over codes, names, aliases, ISO codes and EIC codes. A name that isn't among them is looked up as a country in more than 30 European languages, through the runtime's `Intl.DisplayNames`: "Frankreich", "Česko". A name that matches nothing comes back in `unresolved` with up to three near ones. ENTSO-E uses `DK` for both the country (`10Y1001A1001A65H`) and its control area (`10Y1001A1001A796`). `DK` means the country. `CTA|DK` and `DK_CTA` select the control area, whose rows use `DK_CTA` so the two can be joined without cross-matching.

**R2. Germany.** Price zone `DE_LU`, country `DE` and four control areas hold the same megawatts, so one answer reads one of them. Price drivers use `DE_LU` for every series. Outage, unit and plant files have no country row, so there "Germany" is DE-LU, and a note says that includes Luxembourg.

**R3. Old zones.** Until 1 October 2018 the price zone was `DE_AT_LU` (`10Y1001A1001A63L`). A price window across that date returns both zones as separate series. The resolver clips each area's span to its validity dates, or to the dates between which it publishes the dataset where the area table has them (`published`): Great Britain's prices end with 2020, Austria's own begin on 1 October 2018. An area named by the caller that never published in the window comes back as `not_reported`, with a note giving the dates; an omitted one is left out. Where a zone covers none or only part of the window and its country goes on, a note says so: "For other dates ask for "Germany"."

**R4. Clocks** (`time/zones.ts`). Prices and price drivers use the market day, midnight to midnight in `Europe/Brussels`; Cyprus, Great Britain, Moldova and Ukraine use their own clock. Every other tool uses the area's own zone. A zone's offset changes are read from `Intl` once per year and kept in a sorted table, so placing or formatting a value is a lookup, never an `Intl` call.

**R5. Files are UTC months.** A window reads every UTC month it touches, so a local day on the 1st also needs the month before.

**R6. Interval length.** Resolution belongs to a series and can change inside a window (coupled auctions went from 60 to 15 minutes on 1 October 2025). Means are weighted by duration and energy is MW × hours. A local day has 92, 96 or 100 quarter-hours, so nothing indexes a day by position. Native rows and their staged tables give `duration_minutes` after clipping at the window bounds. Divide by 60 to convert MW to MWh. Already integrated values such as `system_volume_mwh` need no duration factor.

**R7. One series per value column and resolution.** Some areas publish day-ahead net positions and schedules in 15-minute rows and totals in 60-minute rows for the same start, each leaving the other blank. Within a file the newest `UpdateTime` wins per series and interval, and overwritten values are counted in `duplicates_dropped`. Where a column has two resolutions at one time, the finest wins and the coarser fills the rest. An imbalance row last updated before its interval began is a placeholder, and so are the rows filed with it; both are left out. Cyprus files a month of zeros marked final on its first day, and the real figures months later.

**R8. Zero, blank and absent differ.** A blank value or missing row is "not reported": never 0, never averaged. Published values are returned as published. Where an area publishes 0 in a series where zero can stand for a missing value (`get_load`, `get_price_drivers`, `get_installed_capacity` by fuel, `get_hydro_storage`, and `get_generation` actuals), values, totals, means, lows, changes, forecast errors and `outcome` stay as published, and `notes` adds one grouped warning per dataset naming each affected area with its count and first and last affected interval, ISO week or year (`mcp-server/tools/zero-notes.ts`). Negative means below 0 before rounding, so -0.01 counts. One exception: where a unit's output is blank beside a reported consumption, the unit was drawing power, so means and hours at zero count its output as 0; the row itself leaves it out. Computed prices are rounded to 2 decimals, MW and MWh to 1, shares to 4.

**R9. Auctions.** Day-ahead: `Sequence` `1` where present, otherwise blank, is `main`. `2` is `second`, for DE-LU, AT and DE-AT-LU only; in Denmark it repeats the main price with more decimals and is ignored. The second auction never fills a gap in the main one and never decides the newest price. Before 1 October 2018 it is filed under `AT` while the main price is under `DE_AT_LU`. Intraday sequences 1 to 3 are separate series, and the third covers only part of the day.

**R10. Fuels** (`data/fuels.ts`), each mapped from a published `ProductionType`: `biomass, energy_storage, lignite, coal_gas, gas, hard_coal, oil, oil_shale, peat, geothermal, pumped_storage, run_of_river, reservoir_hydro, marine, nuclear, other, other_renewable, solar, waste, wind_offshore, wind_onshore`. Groups: `wind`; `hydro` (run_of_river, reservoir_hydro, pumped_storage); `coal` (hard_coal, lignite); `fossil` (coal, coal_gas, gas, oil, oil_shale, peat); `renewable` (wind, solar, run_of_river, reservoir_hydro, biomass, geothermal, marine, other_renewable). `coal` and `gas` together leave out `coal_gas`, which every `fuels` input says. Shares divide by the output of every fuel reported. `ActualConsumption` is storage charging and is never subtracted from output.

**R11. Units filed twice.** A unit can appear under its zone and its control area, and one copy can lack values the other has. Output is one series per `GenerationUnitCode`, merged value by value. The registry keeps one entry per unit code and validity period, under the price zone. Where a unit is listed under two plants, the commissioned entry counts. A plant that lists no units, about a fifth of the registry, is kept as its own unit, with the plant's code, name and MW as the unit's, because notices are filed under it.

**R12. Border partners.** Flow files list partners at overlapping levels. For a country take partners typed `CTY`, for a price zone partners typed `BZN`, then drop a partner whose parent is also listed (`GB_IFA`, `GB_IFA2`, `GB_ElecLink` under `GB`; `UA_IPS`, `UA_BEI`, `UA_DobTPP` under `UA`). An area typed both, such as France, counts as a country. Great Britain is `UK` (`10Y1001A1001A92E`) as a country and `GB` (`10YGB----------A`) as a zone, with the same border flows. The area table's `neighbours`, which price drivers use, keeps the level that has prices: `UA_IPS`, not `UA`. Borders that opened after 2014 carry the day (`neighbourSince`), so NordLink's two ends are neighbours from 20 November 2020 on. An explicit `counterpart` is read at its own level. Great Britain's own data ends in June 2021, but its neighbours still report their borders with it. What is still published as the United Kingdom's generation covers Northern Ireland alone, which the area's `note` says.

**R13. Signs.** Net flow and net position are positive for export. Imbalance volume is positive for `Surplus`, negative for `Deficit`, 0 for `Symmetric`. The payment sentence, from Regulation (EU) 2017/2195, Article 55, Table 2: "Surplus price: paid to a party with a surplus when positive, paid by it when negative. Deficit price: paid by a party with a deficit when positive, paid to it when negative."

**R14. Which notices count.** Current means `OldVersion` is `false`. A notice with only old versions in the window's files has moved outside those months: leave it out, or with `include_versions` return it as `superseded`. `Active` counts; `Cancelled` and `Withdrawn` need `include_inactive`. In force means a segment overlaps the window.

**R15. Month cuts** (`outages/merge.ts`). A notice sits in the file of every month it touches, its series clipped there. Merge by `InstanceCode`: header fields from the highest version, segments joined in time, equal neighbours at a month boundary merged. Earlier versions merge the same way, by version number. `start` and `expected_end` are `StartOutage` and `EndOutage`.

**R16. Folding copies** (`outages/fold.ts`). Operators file an outage under the price zone and again under the control area, with different `InstanceCode`s. Fold the control-area notice into the zone notice, one to one, when asset codes, type, status, start, end and every segment's MW match and each end's zone lies in the control area. Each direction of a border is its own notice. A control-area notice without a match stays, and matches `areas` when any zone inside that control area is asked for.

**R17. Unavailable capacity and energy** (`outages/totals.ts`). Split each generation step at registration starts and ends. Use the installed MW in force at each instant, or the next usable registration. Report the capacity and availability at the earliest peak loss. For zero or unknown loss use the first step’s capacity and lowest published availability. Unavailable is installed minus available, never below 0, and applies only inside a segment. About 100 Italian units are registered in kW (288,000 for 288 MW): a capacity above 7,000 MW, or 4,000 for an Italian code, counts as unknown, or the unit's next record is used. Real capacities end at 6,002 and 3,446 MW. By unit, such a value is returned as published, marked `doubtful`, and left out of totals.

- A notice's `unavailable_mw` is its highest value in the window, and its `unavailable_mwh` the sum of MW × hours over its segments, clipped to the window.
- For totals, a unit's available capacity at each instant is the lowest among its live notices, so overlapping notices count once.
- A plant with a live notice of its own is one entry that takes in its units: at each instant it counts the larger of the plant's unavailable MW and its units' sum.
- `by_fuel` adds up the entries. An asset without a registry match, or whose notices leave the available capacity blank, has no known loss and counts in `units_without_installed`. A plant whose rating is missing at peak loss also counts there. Its units can still establish losses, which count in both `by_fuel` and `by_day`.
- `by_day` (`outages/by-day.ts`) cuts the same losses at local midnight, each unit's in the clock of its area, so the days add up to `by_fuel`. It is there for a window of more than one date, and only when every file of the window was read, so that a 0 says that no notice takes anything away on that day.

**R18. Imbalance areas** (`series/imbalance-volume.ts`). German prices are under `DE`, and before 22 June 2022 under `DE_LU`; volumes under the four control areas, which are summed. Italian prices are per zone and the volume is national (`volume_area: "IT"`). `Status` blank is `not_stated`, `Intermediate` is `provisional`. `status` describes price finality and `volume_status` describes system volume independently. Use the least final contributing status across time and control areas. Count native volume intervals once and omit the status where no volume is present.

**R19. Unit names** (`units/match.ts`). Normalised as in R1, tried in order: unit code, plant code, exact unit name, exact plant name, every word of the input starting a word of the name, then the same for the registered location, since Czech plants are filed under abbreviations (`ETEM_______` is at Temelín). The first that finds anything decides. When an exact unit name matches a unit whose `plantCode` also matches by exact plant name, sibling units of that `plantCode` matching the plant name are included too (cross-plant unit-before-plant precedence stays intact). `ä`, `ö`, `ü`, `ø` and `å` also match as two letters, and "Saint" as "St". Numbers, single letters and Roman numerals have to stand alone: "1" doesn't match "12", nor "Block B" `Block A`, nor "II" `III`. "unit", "block", "blok" and "reactor" may be missing from the name when another word is left: "Flamanville unit 3" finds `FLAMANVILLE 3`, while "unit 3" alone finds nothing. A name that finds nothing is tried again with its Roman numerals as figures and its figures as Roman numerals, up to ten: "Almaraz I" finds `ALMARAZ 1`. Where only the other way is a whole name in the registry, that way is tried first. Matches are grouped by country and base name: the plant's name without trailing numbers, single letters, Roman numerals and those four words. One group means all its units; more are ambiguous. A plant that was once registered without units stands for its units, and one that never had any gives way to one with units: "Fessenheim" finds a hydro plant registered without units under exactly that name and goes on to `FESSENHEIM 1` and `2`. The exact name counts when no unit is found that way, or units of several plants. Closed units without output are left out, with a note.

**R20. Known issues** (`entsoe/known-issues.ts`, `mcp-server/tools/explain-gaps.ts`). The help-centre article is read only when `coverage` has a `missing` gap or for the `known_issues` topic, and kept for an hour. An issue goes in `may_explain` when it names the dataset's number and no country, or the country of the area with the gap. For 12.1.D, exclude reports specific to the other market. Price drivers use day-ahead prices. Keep generic reports and ones that name both markets. A two-letter code names a country only where it is marked as one, as in `BZN|IE(SEM)` or `[DK]`, since "IT" and "AM" are also words. The days in its title — or, if the title has none, on a labelled `Impacted time period:` line in its text (other dates in prose are ignored) — decide whether it fits: one day, a range, or "since"/"from" with no end. Without any, a gap that has ended (`newest` at or after the gap's end) fits when it ended at most seven days before the report; an unended gap fits when its last day is on or after the first day of the calendar month before the report. Issues that name a day of the gap come first, then the newest report. A complete series never carries one. If the article can't be read, a note says so. Its body is HTML with one `<div id="issue-N">` per issue.

## Outcome and coverage

`series/coverage.ts` takes one area and dataset at a time:

1. **Expected intervals** are the window divided by the resolution in force: a UTC day takes the finest resolution with a value that day, else that of the nearest earlier day with one, else the nearest later day.
2. **Present** counts expected intervals with a value (for generation, for any fuel). Consecutive absent intervals make one gap.
3. A gap is **missing** when it lies before the series' newest value or its data is due (column "Due" below), otherwise **not_yet_published**. The newest value, `newest`, is looked for in the files the answer is made from: those of the window, and those searched for the end of a window without `to`. Other files in the cache never count, so the same call gives the same answer whatever else is stored.
4. **Outcome**, first that applies: `loading` (a file is pending); `complete` (nothing absent); `partial` (some values present); then `not_reported` (the area doesn't publish the dataset, or not in this window), `not_yet_published` (every gap is), `missing_upstream`.

Where the area table doesn't list the dataset for an area, the envelope of every tool adds one note that says so and how to list the areas that have it. The table knows datasets, not columns: Great Britain's net positions only come as totals. An area without a single value of a column, in a file that has covered a week or more, counts as `not_reported` for it.

The response's outcome is `loading` if any entry is, else the shared one when all agree, else `partial`. A past month absent from the export log is `missing_upstream`; a period before the dataset's first is `not_reported`, with a note naming the first. While `loading`, summaries and rows cover the loaded files only, and `notice` says so. When `gaps_limit` (or default sharing) cuts an entry's `gaps`, the earliest gaps stay in chronological order, the entry carries `gaps_total` (omitted on uncut and 0-gap entries), and `notice` gives the listed and total counts with the `gaps_limit` that lists them all. `outcome`, `intervals_expected`, `intervals_present`, `newest`, and `may_explain` always cover every gap.

**Default windows** (`mcp-server/tools/windows.ts`) load the current UTC month, and the previous one when it is needed or the current holds nothing for the areas. "The last 24 published hours" ends at the newest interval that at least half of the requested areas have published: a few zones publish hours before the rest. When an area's newest value is older than its newest due interval, a note gives its age, so a default answer never passes old data off as current. When both months hold nothing for an area, a note says to pass an earlier window. While one of the searched files is loading or has failed, it is in `pending_files` and neither note is given, since newer values may be in it; when this month's file can't be had, the previous month answers. The longer load forecasts end at the last published range instead, at most 366 days after `from`.

## Upstream access

### Endpoints

All `POST` with JSON except the token call (form) and the last. File API calls send the bearer token.

| Endpoint | Body | Use |
|:---|:---|:---|
| `https://keycloak.tp.entsoe.eu/realms/tp/protocol/openid-connect/token` | `client_id=tp-fms-public`, `grant_type=password`, `username`, `password` | `access_token`, `expires_in` (900 s seen) |
| `https://fms.tp.entsoe.eu/downloadFileContent` | `{folder: "/TP_export/<folder>/", filename, topLevelFolder: "TP_export", downloadAsZip: true}` | a zip with one CSV |
| `https://fms.tp.entsoe.eu/listFolder` | `{path: "/TP_export/<folder>/", sorterList: [{key: "periodCovered.from", ascending: true}], pageInfo: {pageIndex: 0, pageSize: 5000}}` | the unit registry's update time |
| `GET https://transparencyplatform.zendesk.com/api/v2/help_center/en-us/articles/52667143477777.json` | none, no login | known issues |

A missing file and a future file both answer 400 with the key `…/file/download/fileNotFound`, and an unknown folder 400 with `…/folder/list/emptyFolder`. Existence is therefore read from the export log, never from a failed download.

### Export log

`Export_log_r3.csv` in `/TP_export/` (about 11,000 rows: `file_name, year, month, max_update_time(UTC), export_time(UTC)`, dates `DD-MM-YYYY hh:mm:ss`) lists every file but the unit registry. It is read at most every 10 minutes.

- A name is `[YYYY_[MM_]]<Title>_<number>_r<revision>`. The folder is the name without its period; the file is the name plus `.csv`.
- Match on title and number together with any revision, the highest winning. Skip `_ValueHistory_` names and names ending in `.csv`.
- A stored file is out of date when the log's `export_time` is newer than its `source_updated`.
- The registry's folder is listed at most once a day, and its stored copy counts as current for a day. When the platform doesn't know the folder, list `/TP_export/` once and match by title.

### Datasets

"Due" is when an absent interval counts as missing: the deadline in Regulation (EU) 543/2013 (Articles 6, 12, 14 and 16) plus about two hours for the export. D is the delivery day in the area's market clock, and the hour is Brussels time; "+3 h" counts from the interval's end. The regulation sets no hour for intraday prices, whose last auction is at 10:00 on D, nor for schedules, which it ties to each border's nomination deadline; those two are this design's allowance. Reservoir levels are due on the third working day after the week; Friday leaves room for one holiday. A column without a due time of its own (`intraday`, `current`) is never missing. "CC BY" excludes Moldova, Turkey and some interconnectors; everything else is under the platform's terms.

| Id | Title, number | File, first | Columns read besides time, area and update time | Due | CC BY |
|:---|:---|:---|:---|:---|:---|
| `prices` | EnergyPrices 12.1.D | month, 2014-01, then 2014-12 on | `ContractType`, `Sequence`, `Price[Currency/MWh]`, `Currency` | D−1 15:00; intraday D 13:00 | |
| `load` | ActualTotalLoad 6.1.A | month, 2014-03 | `TotalLoad[MW]` | +3 h | |
| `load_forecast` | DayAheadTotalLoadForecast 6.1.B | month, 2014-01 | `TotalLoad[MW]` | D−1 12:00 | yes |
| `load_forecast_long` | TotalLoadForecast 6.1.C_D_E | month, 2013-12 | `ContractType`, `MinimumLoadForecast[MW]`, `MaximumLoadForecast[MW]` | none | yes |
| `wind_solar_forecast` | GenerationForecastsForWindAndSolar 14.1.D | month, 2014-12 | `ProductionType`, `DayAheadGenerationForecast[MW]`, `Intraday…`, `Current…` | D−1 20:00 | |
| `generation` | AggregatedGenerationPerType 16.1.B_C | month, 2014-03 | `ProductionType`, `ActualGenerationOutput[MW]`, `ActualConsumption[MW]` | +3 h | |
| `installed_capacity` | InstalledGenerationCapacityAggregated 14.1.A | one file, from 2014 | `Year`, `ProductionType`, `AggregatedInstalledCapacity[MW]` | none | |
| `units` | ProductionAndGenerationUnits | one file | validity; plant and unit code, name, status, type, location, capacity; voltage | none | |
| `unit_generation` | ActualGenerationOutputPerGenerationUnit 16.1.A | month, 2014-12 | `GenerationUnitCode`, `…Name`, `…Type`, output and consumption as in `generation` | +5 days 2 h | |
| `flows` | PhysicalFlows 12.1.G | month, 2014-04 | `OutArea…`, `InArea…`, `Flow[MW]` | +3 h | yes |
| `schedules` | CommercialSchedules 12.1.F | month, 2014-09 | `OutArea…`, `InArea…`, `DayAheadCapacity[MW]`, `TotalCapacity[MW]` | D−1 20:00; total +3 h | |
| `net_positions` | CommercialSchedulesNetPositions 12.1.F | month, 2014-12 | the same capacities, `DayAheadSchedulesDirection`, `TotalSchedulesDirection` | as schedules | |
| `offered_capacity` | OfferedTransferCapacitiesImplicit 11.1 | month, 2014-12 | `ContractType` (`Day-ahead` only), `OutArea…`, `InArea…`, `Capacity[MW]` | none | |
| `generation_outages` | UnavailabilityOfProductionAndGenerationUnits 15.1.A_B_C_D | month, 2011-10 | notice columns, `Type`, `ProductionType`, `AvailableCapacity[MW]` | none | |
| `transmission_outages` | UnavailabilityInTheTransmissionGrid 10.1.A_B | month, 2014-03 | notice columns with `AssetsCodes`, `AssetsNames`, `AssetsTypes`; `Type`, `OutArea…`, `InArea…`, `NewNTC[MW]` | none | yes |
| `transmission_asset_outages` | UnavailabilityInTheTransmissionGridAffectedAssets 10.1.A_B | month, 2025-01 | notice columns, `Type`, `AreaCodes` (one, or two joined by `/`), `InstalledCapacity[MW]`, `AvailableCapacity[MW]` | none | yes |
| `offshore_grid_outages` | UnavailabilityOfOffshoreGrid 10.1.C | month, 2015-01 | notice columns, `WindPowerFedIn[MW]`, `InstalledWindPowerGenerationCapacity[MW]` | none | |
| `imbalance_prices` | ImbalancePrices 17.1.G | month, 2013-12 | `Positive…` (surplus) and `Negative…` (deficit) price with three components each, `Currency`, `Status` | +180 days | yes |
| `imbalance_volumes` | TotalImbalanceVolumes 17.1.H | month, 2014-01 | `TotalImbalanceVolume[MWh]`, `Situation`, `Status` | +180 days | yes |
| `contracted_reserves` | AmountAndPricesPaidOfBalancingReservesUnderContract 17.1.B_C | month, 2014-03 | See header below | by procurement | [yes](https://transparencyplatform.zendesk.com/hc/article_attachments/40921869379729) |
| `hydro_storage` | AggregatedFillingRateOfWaterReservoirsAndHydroStoragePlants 16.1.D | year, 2014 | `Year`, `Week`, `StoredEnergy[MWh]` | start of the second Friday after the week begins | |

- Reserve header (r3.1) in order, `InstanceCode, ContractedTimePeriodStart(UTC), ContractedTimePeriodEnd(UTC), ProcurementDateAndTime(UTC), AreaCode, AreaDisplayName, AreaTypeCode, AreaMapCode, TimeHorizon, ReserveType, TypeOfProduct, ReserveSource, Direction, ResolutionCode, ISP(UTC), Volume[MW], Price[Currency/MW/ISP], Currency, PriceType, UpdateTime(UTC)`.
- November and December 2026 held 523,739 and 506,749 rows (122 and 118 MB unpacked). Every pair of instance and ISP was distinct. December had 22,746 instances. Codes observed across these months include SCA, Daily, Monthly, Hourly, Not Specified, Long term, Yearly, Weekly, aFRR, FCR, mFRR, RR, Local, Specific, Standard, Mixed, Load, Generation, Up, Down, Symmetric, PT15M, PT30M, PT60M, Average and Marginal. Prices in EUR, RON, ISK, UAH, BAM, CHF and PLN stay in their currency. 5,856 rows had MW and no price. Earlier files also leave procurement time blank.
- Historical reserves also use P1D, P7D and P1M, so duration stays an ISO 8601 code. The July 2016 file includes DE_LU before the price zone opened. Older files also contain national Swedish, British, Northern Irish, Serbian and Montenegrin awards. On 3 December 2023 Belgium gave `0001-01-01 00:00:00` for the procurement time of 48 aFRR periods. Keep the periods and omit that timestamp.
- Notice columns: `InstanceCode, Version, OldVersion, StartOutage(UTC), EndOutage(UTC), StartTimeSeries(UTC), EndTimeSeries(UTC), Status, AssetCode, AssetName, AssetType, Reason, Comment, VersionPublicationTimestamp(UTC)`.
- The two transmission files share no notices. The assets file gives an asset's own `available_mw`, the other a border's `remaining_transfer_mw`.
- Files are UTF-8, tab-separated, CRLF, unquoted, so quote marks are literal. Columns are found by trimmed header name and extra ones ignored. Zips use deflate with sizes only in the trailing descriptor, so read them from the central directory.

### Login

`entsoe/auth.ts` keeps one token in memory. It logs in at the first request that needs it, once for all concurrent callers, and again when under 60 seconds of `expires_in` remain. A request has its token before it enters the pacer, so a login never waits for a slot that a waiting request holds. A 401 from the file API drops the token and logs in once more.

A 400 or 401 from the token endpoint is a **rejected login**: it is remembered for the life of the process and no further login is sent. Calls the cache can answer still work, with a note; the rest fail as `credential_rejected`. Any other status is `upstream_unavailable`. The email, password and token never reach a log, error, note or file.

### Pacing, retries and 429

- One `createPacer` carries every request to both ENTSO-E hosts: `name: 'entsoe'`, `limits: [{ requests: 80, perMs: 60_000 }]`, `maxConcurrent: 4`, `cooldown: { baseMs: 600_000, maxMs: 600_000 }`, and `maxWaitMs: 60_000` on each `run`. The account's limit is 100 requests a minute.
- A 429 closes the gate for 10 minutes. Because of `maxWaitMs`, waiting requests are shed at once with `reason: 'pacer_shed'`; calls answer from stored files or fail as `rate_limited` with the shed's `retryAfter`.
- `withRetry` sits outside the pacer: one retry on a network error, timeout, 500, 502, 503 or 504, none on other statuses. Timeouts: token 15 s, log and listing 30 s, download 60 s including the body.
- A body goes to `<cache dir>/tmp/<uuid>.zip` and is deleted after loading. Any failure while reading a zip is a bad download: fetch it once more, then report `upstream_unavailable`. Temporary files over an hour old are removed when the cache opens.

## Cache

One SQLite file, `cache-v2.db`, through `node:sqlite` in WAL mode. One worker thread parses and writes; the main thread reads. The number is the schema version: a schema change makes a new file, and lower versions untouched for 7 days are deleted at open. The schema is in `services/cache/cache-db.ts`.

- **Series** (prices, load, generation, flows, imbalance) are one row per series and UTC day, holding the day's values as a Float64 array with NaN where nothing was published. A month of the largest file is 30 MB this way.
- **`Status` and `Situation`** are stored as number series: 0 for blank, then the order listed in `data/datasets.ts`.
- **Notices** hold their newest version and its segments. Earlier versions that changed something are kept beside it, with a count of the identical ones that followed.
- **Contracted reserves** group periods by procurement and shared header fields. The instance and settlement start distinguish concurrent awards.
- **Units, capacities, reservoir levels and long-term load ranges** are plain tables.

**Opening.** The connection sets `busy_timeout`, then `auto_vacuum=incremental` before `journal_mode=wal`. It repeats the WAL switch while SQLite answers `SQLITE_BUSY`, because on a new file that switch ignores `busy_timeout`. The schema is made inside `begin immediate`, after another look at `user_version`. The reader opens read-write and sets `query_only=1`, because Bun on macOS can't open a cold WAL file read-only. Each use of it compares the file at the path with the one it has open, so when someone empties the directory while the server runs, the next call starts a new cache. A file that SQLite can't read as a database is replaced by a new one, with a warning in the log: everything in it can be downloaded again.

**Loading a file.** `loadFile()` streams the zip, checking length and CRC-32, and parses everything. Only then does it run `begin immediate`, delete the old copy, insert, commit. The write lock is held for under a second, and a failed load leaves the old copy in place.

**Worker.** Started on the first job, one job at a time, terminated when the queue empties. If it dies, the running job fails as an internal error naming `EUROGRID_CACHE_DIR`, and the next job starts a new one. A job also carries which files were read since the last one, and which ones calls in progress need: those are never evicted.

**Serving a call.** `Loader.ensure(files)`:

1. Reads the export log if the last read is over 10 minutes old, and sorts the files into current, to load, and absent.
2. Queues the ones to load. Concurrent calls share one load per file; four files are downloaded or stored at once, and one worker stores them one by one. Optional side-data loads (`offered_capacity`) use at most one slot and yield to required loads in both the download queue and the worker queue.
3. Returns when all are in, or **30 seconds** after the call began: many clients give a call 60, and reading a long window for many areas needs a good part of them. Loads go on after that, so the same call picks up from there. A cancelled call stops waiting; shutdown aborts the loads.

- **Stale copy:** when a newer file can't be fetched, or isn't in by then, the stored copy answers, with `stale_since` (its export time) and a note giving the reason, a refused login included. When it wasn't known in time whether there is a newer one, the note says that instead.
- **A failed look at the log or the registry's folder** is remembered for 60 seconds, so that calls answer from the cache meanwhile. A file in a shape this version can't read isn't downloaded again until the platform rebuilds it.
- **Failed file with no copy:** it goes in `pending_files`, a note gives the cause, and the outcome is `loading`. When nothing the call needs is usable, the call fails with the cause.
- **Reads** of one slice share one read transaction, since a reload gives a file new series ids. A slice looks its series up by file, column and area again, so a reload between slices is harmless. If another process has evicted a file, the slice throws and the call runs `ensure` once more.

**Eviction.** After each load the worker compares the used size with `EUROGRID_CACHE_MAX_MB`. While over, it deletes the least recently used file whose period is before the previous month and that no call needs, then gives the space back. Files in use can hold it above the limit.

**Location** when `EUROGRID_CACHE_DIR` is unset: `~/Library/Caches/europe-electricity-mcp-server` on macOS; `$XDG_CACHE_HOME`, else `~/.cache`, plus `/europe-electricity-mcp-server` on Linux; `%LOCALAPPDATA%\europe-electricity-mcp-server\Cache` on Windows. The Docker image sets the variable to `/usr/src/app/.cache`, owned by its user; mount a volume to keep it. The directory is created at the first data call; if it can't be written, the call fails as a `ConfigurationError` naming the variable. Several processes can share one.

**HTTP warm-up.** With the HTTP transport and an account set, a loop ensures at startup and every 60 minutes the current and previous month of every monthly dataset except `load_forecast_long` and `contracted_reserves` (loading `offered_capacity` in the optional lane), the registry, installed capacity, and this year's reservoir file. It takes one file at a time, so a caller waits behind at most one, and stops until the next hour on a 429 or a rejected login.

## Configuration

`config/server-config.ts` parses the variables in `setup()`; the README lists them. `EUROGRID_CLAMP_LIMITS`, `EUROGRID_DATAFRAME_DROP_ENABLED` and `CANVAS_PROVIDER_TYPE` shape the tool list, which is built before `setup()` runs, so they are also read earlier. An invalid value of the first two counts as the default there, and `setup()` then reports it. One of `ENTSOE_EMAIL` and `ENTSOE_PASSWORD` without the other fails the start. Without both, the server starts, `eurogrid_list_reference` works, and data calls answer from files already in the cache, as stale, or fail as `credential_missing`.

`CANVAS_PROVIDER_TYPE` defaults to `duckdb`, and to `none` in the `.mcpb`, which ships no native module. With `none` the SQL tools aren't listed, and the data tools have no `stage`.

## Area table

`scripts/generate-areas.ts <dir>` reads a directory of unpacked CSV files and collects every distinct area (code, display name, types, map code), the datasets it appears in, and the zone borders in the flow and schedule files. It merges them with the hand-written `areas.curated.ts` (country, English names, aliases such as "Southern Norway", time zones, parents, zones per country and control area, validity dates, the days on which borders opened) and writes `src/data/areas.generated.ts`. It fails when a price zone has no curated entry. The fuel, dataset and term tables are written by hand.

## Reference cases

From published files. Prices in EUR/MWh, times local unless marked Z.

| # | Case | Expect |
|:---|:---|:---|
| T1 | DE-LU, market day 2026-07-07 | 96 intervals; mean 72.80; min -3.65 at 13:00+02:00; max 129.03 at 00:00; 21 negative intervals (5.25 h) in one span, 11:45 to 17:00 |
| T2 | Same day, price drivers | Net position mean +7,963.4 MW; residual load 8,046.9 MW over the day, -10,465.4 in negative intervals; `last_negative_day` 2026-07-05. Getting 7,710.6 and -10,639.7 means the country series was read |
| T3 | Same day, neighbours: negative intervals; mean in DE-LU's negative intervals | FR 11; 0.00. NL 10; 1.68. BE 8; 9.09. DK1 6; 1.24. AT 0; 37.74. CH 0; 36.16 (hourly prices, weighted by time). PL 0; 108.25 |
| T4 | Same day, the hour from 11:00 | Price 4.92, `min` -0.01, `negative_intervals` 1 |
| T5 | UTC month boundary: DE-LU, 2026-07-01 | 8 intervals from the June file and 88 from July; mean 151.43; min 90.39 at 17:00; max 288.28 at 20:45 |
| T6 | 25-hour day: DE-LU, 2024-10-27 | Main 25 hourly intervals, mean 90.33; `second` 100 quarter-hours, mean 74.94. Rows 02:00+02:00 (82.23) and 02:00+01:00 (80.43) both present |
| T7 | 23-hour day: DE-LU, 2019-03-31 | Main 23 hourly intervals, mean 28.63; `second` 92 quarter-hours, mean 27.80 |
| T8 | Missing auction, files checked 2026-12-27 | On 2026-11-20 DE-LU main is `missing_upstream`. The note points to `second`, which has 96 intervals and fills none of the main gaps. On 2026-12-19 MD alone is missing among DE-LU, NL, GR, HR, SK, RO, HU, MD, AT and FR |
| T9 | Danish price: DK1, 2026-07-02T00:00+02:00 | 167.37 as published. Sequence 2's 167.369995 appears nowhere, and `second` is `not_reported` |
| T10 | Net position in two resolutions: NO1, 2026-07-07T10:00Z | Day-ahead -1,308.175 (15-minute row) and total -1,306.5 (60-minute row), both kept |
| T11 | France to Great Britain, July 2026, Z | One border: 2,286.33 GWh out, 5.44 in. IFA 1,184.45, IFA2 560.45 and ElecLink 541.43 sum to it and aren't listed |
| T12 | Spain, July 2026, generation | Solar 32.04 % of 25,784.6 GWh over 2,976 intervals; highest hourly share 66.5 % at 2026-07-19T13:00 |
| T13 | Outage filed twice: BERGKAMEN_A, 2026-07-13 to 16 | `DjVXMyowhtqqWbwNHdr8dw` (DE_LU) and `xZEw1zozhVgfj3A3_osy-A` (DE_Amprion), 220 MW available: one row, the second id in `also_filed_as` |
| T14 | Border outage filed twice: GROHNDE-WUERGASSEN 2 | `YNk8bNgO8zMHyxIR3at-UA` (DE_LU to DK1) and `9NMqTZnx8SFmFJV1KQDNRg` (DE_TenneT_GER to DK_CTA), 2,500 MW: one row |
| T15 | Control-area notice without a zone copy | `-RHjxF4igpWrD6hPNXMi4Q` (DE_TenneT_GER to NL, 553 MW, 2026-07-31) is kept, and `areas: ["DE-LU"]` finds it |
| T16 | NordLink, July 2026, NO2 and Germany | Of 324 zone notices only the two NordLink ones reach 0 MW, one per direction, and they sort first: forced, 07-19 09:56Z to 16:30Z, 685 MW until 15:30Z, then 0. Mean price 12:00 to 18:30: NO2 57.15, DE-LU -1.34 |
| T17 | French nuclear at 2026-07-07T10:00Z | 21 units with live notices, 12 at zero, 15,550 MW unavailable. Over July (Z), `text: "environ"` finds 64 notices on 13 units and 2,790,112.6 MWh unavailable, led by Chooz 2 with 759,375.0; adding the notices one by one gives 2,817,307.2, since those on St Alban 2 and Blayais 2 and 3 overlap. "river temperature" finds none, and the notice lists the "Environmental issues" comment |
| T18 | Flamanville 3, July 2026, Z | 778,931 MWh, mean 1,047.0 MW, 64.6 % of the 1,620 MW registered then, not the later 1,600. "Flamanville" returns three units |
| T19 | Norway's reservoirs, 2026-W51 | 50,872,845 MWh; -1,387,383 on the week; 64,931,039 in 2025-W51 |

Also test: Belgian imbalance prices, 2026-12-21 to 23 (288 intervals, mean 155.61, all `provisional`); rows with blank values; a border with one direction absent; a truncated, damaged and empty zip, each leaving the old copy in place; two processes loading one file.

## Known limits

- Data is as fresh as the hourly export. Most load, generation and flow series run one to three hours behind, some areas far more.
- The unit registry, plant output and plant outages cover larger units, as a rule from 100 MW, so capacity by unit doesn't add up to a country's total. Lost import and export capacity on Nordic borders isn't in the File Library.
- Irish price drivers have no load forecast: load is published for Ireland, not for the all-island price zone. IT-SACOAC and IT-SACODC have no load or generation, and NO2NSL has prices only.
- The platform's own codes stand in for names it doesn't give: some Norwegian plants are filed as `50WP…`, British units under their balancing-unit codes.
- The PL–UA_IPS and IT-Sicily–MT borders have no opening day in the area table, so they count as neighbours for all dates.
- The unit registry is read and indexed in one piece, about 0.3 seconds, once a day.
- A notice's publication time can be later than its first announcement: a platform migration in late 2025 republished older notices.
- Each process paces itself, so several on one account share its 100 requests a minute.
- A long window that isn't stored yet can return `loading` on the first call.
- The engine reads one extra row to detect continuation and masks its values before conversion. The 1 GB table check applies to registration. For a moment, a new table can take a canvas past its limits, before others are dropped for it.

**Not verified:** what the token endpoint answers for an expired password; loading speed on Linux; file locking and worker shutdown on Windows; why a few schedule borders publish one direction only.

## Decisions log

1. **Named for its coverage, not its source.** ENTSO-E allows its name only as a source credit.
2. **The File Library is the only source.** The REST API and push service need a request by email; the library needs self-registration and holds the same data.
3. **A JavaScript parser in one worker thread, with the runtime's own SQLite.** Only the dataframe tools need a native module.
4. **Freshness comes from the export log.** One request covers nearly every file, and `export_time` also moves when a file is rebuilt without new rows.
5. **Price drivers reports conditions, not a cause.** The source states none. Forecasts lead because the auction clears before delivery.
6. **Statistics use published intervals; rows default to hours.** An hourly mean can hide a negative quarter-hour (T4).
7. **Outages sort by the greatest loss, for every kind.** On a busy border a dead cable is otherwise far down the list (T16).
8. **Outages filter on operator text.** The structured reason has four values, so causes such as cooling-water limits are only in the comment.
9. **Lost energy is worked out in the server.** Overlapping notices on one unit can't be untangled from the rows (T17).
10. **Generation without `areas` ranks countries and leaves out their fuels.** With up to 21 entries for each country the ranking would be hard to find; naming `areas` or `fuels` brings them back.
11. **A failed download reads as `loading`, not as a gap.** Only data known to be absent is reported missing.
12. **Imbalance figures are due after 180 days.** Areas settle on their own schedules, Cyprus about five months later, so a trailing gap isn't called missing before that.
