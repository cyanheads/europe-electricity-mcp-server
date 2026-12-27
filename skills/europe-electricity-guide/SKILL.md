---
name: europe-electricity-guide
description: Answer questions about European power markets with the eurogrid_* tools without mixing areas, clocks or meanings. Covers which area "Germany" or "Norway" stands for in each tool, what a gap, an empty outage search or a provisional price proves, contracted reserves, traded versus physical flows, setting outages against plant output, and SQL over staged tables. Use when an answer takes more than one eurogrid_* call, before calling a value missing or a cause proven, or before writing SQL.
license: Apache-2.0
metadata:
  author: cyanheads
  version: "1.4"
---

## Scope

What Europe's grid operators and power exchanges publish on the ENTSO-E Transparency Platform, mostly from 2014 on: wholesale prices, load, generation, forecasts, border flows, outages, imbalance prices and volumes, contracted reserves, installed capacity, plant output and reservoir levels.

Not here: retail prices, futures, fuel and carbon prices, weather, capacity auctions, activated balancing energy, individual balancing bids, and Great Britain after the first half of 2021. For weather behind wind and solar output, or fuel prices behind a power price, use another source and say so.

## Identifiers

| Identifier | Comes from | Goes to |
|:---|:---|:---|
| Area code (`DE_LU`, `NO2`, `FR`) or name | `areas` in any answer; eurogrid_list_reference, topic areas | every area and counterpart input. For Denmark use `DK` for the country or `DK_CTA` for the control area |
| Unit code (`17W100P100P03639`) | eurogrid_get_installed_capacity by unit; `asset_code` on outage rows; `ambiguous` in unit output | eurogrid_get_unit_generation, and `asset` in eurogrid_search_outages |
| Table name (`df_XXXXX_XXXXX`) | `staged.table` on a call with staging, `registered_as` on a query | the eurogrid_dataframe_* tools. Keep every name you are given: a shared server doesn't list them |

For ambiguous plant names, compare `total_candidates` with the number listed. Ask for more with `candidates_limit` (up to 1,000), then choose by place or fuel and call again with the code. `offset` pages production only.

Each call to eurogrid_get_unit_generation serves the first 100 distinct names. If `remaining_units` is present, pass that list as `units` and reuse the returned window bounds. A staged table covers only the group just served. Check for a unit appearing under more than one plant name before combining groups.

## Gates

### Before comparing two answers

- **Check `areas` in both.** One name means different areas in different tools. "Germany" is the price zone DE_LU, Luxembourg included, for prices, price drivers, outages and plants, but the country DE for load, generation, flows, capacity by fuel and imbalance prices (from 22 June 2022; DE_LU before). To set generation beside a price, ask for "DE-LU" in both.
- **Norway, Sweden, Denmark and Italy have no national price.** Give the zones, or say how you averaged them. A plain mean over zones isn't what the country paid.
- **Match the clocks.** Price tools run on the market day, midnight Central European time in nearly every zone. The others use the area's own time, so a Portuguese, Finnish or Greek day covers other hours in each. Compare by the offset in `start`, or join on `start_utc`.
- **Match the resolution.** Coupled day-ahead prices went from 60 to 15 minutes on 1 October 2025. Counts of intervals before and after don't compare; hours do.

### Before calling something missing, zero or finished

- **Read `coverage`, not the empty space.** `not_yet_published` is early, `missing_upstream` is a hole in the platform's data, and `not_reported` means the area doesn't publish it. None of them is zero. `may_explain` names a problem the platform has announced for that gap. On multi-day calls, long gap lists are cut to share 100 gaps across gapped entries (at least 3 each) with the full count in `gaps_total`; pass `gaps_limit` from `notice` for every gap, or `gaps_limit: 0` when you only need counts.
- **A published `0` can still mean missing data.** Some operators publish `0` instead of leaving a cell blank. `eurogrid_get_load`, `eurogrid_get_price_drivers`, `eurogrid_get_installed_capacity` (by fuel), `eurogrid_get_hydro_storage` and `eurogrid_get_generation` (actuals) keep published values and `outcome` as filed and add a note naming the dataset, affected area(s), count, and first and last affected interval, week or year whenever those zeros appear; check `notes` before trusting means, totals, lows, changes or forecast errors that include them. Reservoir zeros in comparison weeks can fall outside the requested window. Single-fuel zeros, `by: "unit"`, `wind_solar_forecast`, prices, flows and unit output are routine and carry no zero-value note.
- **"Now" has a delay.** In a call without dates, `newest` says where the data ends (with dates, only where it ends in the months read): one to three hours behind for load, generation and flows, within hours for plant output in areas such as France and Poland but up to five days in most, weeks or months for imbalance prices in some areas.
- **Prices run ahead.** From early afternoon the default day of the price tools is tomorrow. For the price right now, pass `now` as both `from` and `to`.
- **An empty outage search proves little.** Changes are filed from 100 MW as a rule, some areas file almost nothing, and operators abbreviate names. Search once by area and fuel without `asset` before saying a plant was available. Its output is the better test.
- **Check price and volume separately.** In eurogrid_get_imbalance_prices, `status` describes the price and `volume_status` describes the system volume. A final price can accompany provisional volume. An unstated status gives no assurance of finality.

### Before stating a number

- **Negative or extreme prices come from `summary` or native rows.** An hourly mean can hide a negative quarter-hour.
- **Outage megawatts are for one moment or for none.** Over a window, `unavailable_mw` is each unit's worst point, and those needn't coincide. For capacity out at a certain time, pass that timestamp as both `from` and `to`. For a period, use `unavailable_mwh`. Take totals from `totals`: rows overlap. `totals.by_day` shows which days were worst. `totals.largest_units` defaults to 25 units (pass `units_limit` up to 5,000 for more; `eurogrid_get_price_drivers` lists up to 10 and includes a `eurogrid_search_outages` follow-up call with market-day offset timestamps when more units were out).
- **A filter changes what totals mean.** With `type`, `asset`, `text` or `min_unavailable_mw`, a unit's whole loss counts even when another notice covers the same hours. Say "attributed by the operator to", not "lost because of".
- **Shares are of the fuels an area reports,** which can leave out small rooftop solar and other output the operator doesn't see. Storage charging is `consumption`, never subtracted from output. For the renewable share now, give `renewable.latest`: at `newest` only some of an area's fuels may be in.
- **Physical flow is not trade.** Power crosses borders that nobody traded over. Use the physical basis for what the cables carried, a scheduled basis for what the market did, and never add the two. On `scheduled_day_ahead` by border (not `counterpart: "total"`), `offered_export_mw` / `offered_import_mw` and `hours_*` come from non-blocking side data matched by exact EIC pair only: absent borders are named in `notes` (never summed across sub-zones or cables), and an offer of `0` appears as `0` on rows while staying out of `hours_*_compared`.
- **The system volume belongs to the whole country.** Italian zones all show Italy's: count it once.
- **Reservoir levels have no percentage.** Compare with the same week of other years, which each row carries.

### Before naming a cause

No dataset states why a price was what it was. eurogrid_get_price_drivers shows what differed from comparable days. Write "with", "while" and "at the same time as", and look for what speaks against the obvious cause: did neighbouring zones move alike (then it isn't local), was the plant already out the week before, was the cable out in the hours that matter?

## Workflows

**Why was a price high or low on a day?**
1. eurogrid_get_price_drivers for the zone and day, with outages included. Compare `conditions` for the dearest or cheapest hours with `usual`.
2. `neighbours` with many intervals at the same price share the market's condition. Move to the zone where the price separates.
3. eurogrid_get_flows on the `scheduled_day_ahead` basis for that zone (not `counterpart: "total"`): were imports or exports hitting `offered_export_mw` / `offered_import_mw` (check `hours_export_at_offer` / `hours_import_at_offer`)? If a border lacks an offer, follow the specific alternative in `notes` when present. Changing levels changes the border you measure.
4. eurogrid_search_outages for the zone, and with kind transmission for its borders, at the hour in question.

**Did an outage matter?** Check each segment. The registered capacity can change during a notice. At a positive peak loss the reported capacities come from the first such peak. `include_segments` returns the steps overlapping the window (or, for one moment, the step in force and those after it), while `stage: true` with `include_segments: true` keeps all steps across the loaded UTC months; for `include_versions`, pair with a small `limit` because a notice can carry hundreds of versions. Then read prices in the zones at both ends, or the plant's own output, for the same hours and for the days before and after.

**A plant's notices against its output.** Output below the available capacity is a choice of the operator or the market; output above it means that the notice was late or replaced, so look at its versions. `registered` lists the capacities in force: use the one of that time.

**Capacity factor of a fuel.** `output_mwh` for the period, divided by installed megawatts times hours. Capacity by fuel is the state on 1 January, so a year of fast solar growth looks too good against its own January. With `outcome` `partial`, read `notes`: a fuel may not be filed yet for that year.

**What did it pay to hold capacity in reserve?** Use eurogrid_get_contracted_reserves. Set the delivery dates explicitly for historical comparisons. The default is today in each scheduling area. Group by `area`, `reserve_type`, `direction`, `product`, `horizon`, `price_type` and `currency`. Keep `instance` with the settlement start because several procurements can cover one period. Multiply `contracted_mw` by `price_per_mw_per_isp` for that period only. A symmetric award covers both directions for one payment. Keep blank prices out of the calculation and report how many were missing.

### SQL over staged tables

Set `stage` on the price, generation, load, flow, outage, imbalance, contracted reserve or unit output tool (price drivers, capacity and reservoir levels have none, and neither does a server without SQL), with `limit` 0 when only the table is needed, then call eurogrid_dataframe_describe with the returned table name for its columns, then eurogrid_dataframe_query. Rows are at published resolution. Tables last 24 hours from their last use and can be joined with each other. No table is made while files are still loading: repeat the call first.

- Join on `start_utc` and the relevant area, counterpart, unit code, fuel or auction. Match interval lengths first. Group finer intervals by `date_trunc('hour', start_utc)` for an hourly comparison. For full hourly or daily means use `sum(price * duration_minutes) / sum(duration_minutes) filter (where price is not null)`. Convert MW to MWh with `duration_minutes / 60`. `system_volume_mwh` already contains energy. Reserve rows carry an ISO 8601 `duration` and can cover different periods.
- `left(start_local, 10)` is the local date, `substr(start_local, 12, 2)` the local hour. On the days the clocks change a date has 23 or 25 hours.
- Flow tables have `counterpart` and no `area`: the area is the one you asked for.
- Outage tables hold one row a notice, from `start_utc` to `end_utc`, so summing them counts overlaps twice.

For a daily spread between the eight dearest and eight cheapest quarter-hours, stage one auction and full market days. Check coverage first. This query excludes other interval lengths and days with fewer than 16 prices.

```sql
with ranked as (
  select area, left(start_local, 10) as day, price,
    row_number() over (partition by area, left(start_local, 10) order by price desc) as dearest,
    row_number() over (partition by area, left(start_local, 10) order by price) as cheapest
  from df_XXXXX_XXXXX where price is not null and duration_minutes = 15)
select area, avg(spread) as mean_spread, count(*) as days
from (select area, day, avg(price) filter (where dearest <= 8) - avg(price) filter (where cheapest <= 8) as spread
  from ranked group by area, day having count(*) >= 16)
group by area
```
