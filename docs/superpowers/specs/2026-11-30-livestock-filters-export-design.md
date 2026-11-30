# Livestock table: category filter, sorting, column filters, Excel export

Status: draft for approval, 30 Nov 2026. Part of Phase 3 Part 1 (shown to the owner together with the rest of Part 1).

## Why

The shop uses the coral list for two checks of its own, separate from any reports the admin offers later:

- **Counting the tanks:** listing the corals that should be in the shop and ticking them off.
- **Matching in-store sales against the till:** corals marked sold in store over a period, with the price paid.

For both, staff need to narrow the list the way they would in Excel (by category, species, status, price, dates), sort it, and take the result away as an Excel sheet.

## Goals

- Filter by coral category: SPS, LPS, Soft corals, or any sub-category (a top category includes its sub-categories).
- Sort by any column, ascending or descending.
- Excel-style filters on each column of the table.
- Export to Excel (`.xlsx`): exactly the rows the table shows with the current filters and sort.

## Non-goals

- No ready-made sheets (tank count, sales report): the developer decided the general export is enough.
- No totals or revenue reports (later phase, per the roadmap).
- No paging of long lists (separate, if the sold list grows large).

## Approaches

1. **Filters on the server, Excel file made on the server.** Filters and sort live in the page address; the server picks the rows and builds the `.xlsx` from the same address. **Chosen by the developer.**
2. Everything in the browser: the iPad loads every coral and filters, sorts and exports itself. Instant filtering, but it slows as sold history grows, and the usual browser Excel library has licence and update problems.
3. Server filters with CSV export: no new library, but Excel guesses column types (prices as text, day/month swapped) and species names need formula escaping.

## Design

### Where the filters live
- Filters, sort and view are in the page address, like today's tab and search. A filtered list can be bookmarked or shared, and the export reads the same address.
- The status tabs stay. A **Category** control sits beside the search box (SPS, LPS, Soft corals, each with its sub-categories) and works in both board and table views.
- **Table view:** each column header has a dropdown, like Excel's: sort A→Z / Z→A plus that column's filter. When a filter is set, the header shows a marker. Above the table, a line lists the filters in use, each removable, with **Clear all**.
- **Board view:** category, tabs and search as now, plus a **Sort** menu. Column filters set in the table still apply and are listed the same way.
- **Phone:** column headers are too small to tap, so a **Filters** button opens one panel holding every column's filter and the sort.
- *(My call)* One column sorted at a time, like Excel's header sort. Default: newest listed first (as now).

### Columns and their filters
| Column | Filter |
|---|---|
| ID | contains text |
| Category | the category tree (ticks; a top category includes its sub-categories) |
| Species | tick list of the species present, with a search box |
| Price | from / to (S$) |
| Status | ticks (more than one allowed; a tab is a single tick) |
| Listed | date from / to |
| Days listed | from / to |
| Sold | date from / to |
| Price paid | from / to (S$) |

*(My call)* The on-screen table adds Sold and Price paid to today's columns. On an iPad in portrait it scrolls sideways inside its card, as it does now.

### The Excel file
- **Export to Excel** button on both views, next to the view switch. It downloads `coral-fanatics-corals-YYYY-MM-DD.xlsx`.
- Rows: exactly what the table shows, in the same order, with no limit beyond the filters.
- *(My call)* Columns: ID, Category, Sub-category, Species, Scientific name, Size, Status, Reason (for unavailable), Listed price, Listed (date), Days listed, Sold (date and time), Sold where (in store / online), Price paid, Marked sold by, Order (for online sales), Notes. The sheet has no photo column.
- Prices are numbers formatted as S$. Dates and times are real Excel dates in Singapore time. Text is always stored as text, so nothing in a species name or note can run as a formula.
- The header row is frozen and Excel's own filter buttons are switched on, so the shop can keep filtering in Excel.
- *(My call)* A second sheet, "About this export", says who exported it, when, and which filters and sort were in use, so a saved file explains itself later.

### Access and safety
- Viewing and exporting need the same permission as the Livestock page (`livestock.status`). The export route uses `apiActor` (signed in, two-factor set up), like the other admin API routes.
- *(My call)* Every export writes an audit row with the filters and the number of rows, because data is leaving the system.
- Filter values in the address are checked on the server; anything unknown or malformed is ignored, never passed into a query.

### Built for reuse
- *(My call)* The filter, sort and export pieces are shared, so Part 2's counted products (fish, equipment, additives) get the same table: a column list per page; a shared parser that turns the address into checked filters; a shared header dropdown and filter panel; and a shared sheet writer.

### Cost
- One new library, **exceljs** (MIT licence, free, no service or running cost), used only on the server.

## Tests
- Unit: reading filters and sort from the address (valid, malformed, unknown values ignored); a top category including its sub-categories.
- Integration: each filter and each sort column against the database; the export's rows and order match the list; prices and dates arrive as numbers and dates; text beginning with "=" stays text; the export is refused signed out and for an Owner without two-factor; one audit row per export.
- Browser journeys (iPad, phone; Chromium and WebKit in CI): filter by SPS, then by a sub-category; sort by price both ways; set and clear a column filter; the phone Filters panel; the downloaded file opens and has the expected rows.
- Screenshots of the filtered table, a header dropdown and the phone Filters panel are added to the owner's set.

## Left to the builder
- Exact layout of the dropdowns and the filter chips, within the rev 4 admin look.
- The address format for filters.
