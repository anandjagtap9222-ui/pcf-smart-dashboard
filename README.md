# Smart Dashboard (PCF)

A Power Apps Component Framework (PCF) control for **canvas apps** that turns any table, SharePoint list or collection into a live dashboard — KPI cards, charts, filters, insights and a records table — with no chart wiring by the maker. Point it at a data source, add the fields, and it builds itself.

![Smart Dashboard](images/Screenshot.png)

## Features

- **Automatic layout** — KPI cards, bar / column / donut / line / stacked / pivot charts, a filter row and a records table, all chosen from your columns.
- **Insights** — plain-language findings worked out from the loaded rows (trends, an unusually high value for a group, overdue or old records, top contributors). Click one to apply its filter.
- **Calculated columns** — Age (days), Age group and Overdue, derived from your date columns.
- **KPI targets** — set "at least" / "at most" and the card shows progress with an On track / At risk / Off track status.
- **Drill-down** — click a bar to go from, say, Department into Vendor, with a breadcrumb back.
- **Rich filtering** — multi-select dropdowns with search and "exclude", number ranges, a date range, cross-filtering by clicking charts, and a removable chip per active filter.
- **Saved views** — save the current filters as named tabs.
- **Customize panel** — end users change charts, KPIs, filters and highlight rules without editing JSON; the layout is emitted as an output you can save per user.
- **Richer table** — coloured status pills, in-cell data bars, a column picker, a row-details panel and CSV export.
- **Branding and display** — accent colour, compact mode, dark mode, auto-refresh and a TV-style view rotation.
- Custom SVG charts, **no external chart library**.

## Properties

### Inputs
| Property | Type | Notes |
|---|---|---|
| `Items` | Dataset | The table, list or collection to visualize. Add fields with **Edit fields**. |
| `Title` | Text | Heading shown at the top. |
| `Config` | Multiline | Optional layout JSON. Leave empty for automatic, or feed `LayoutJson` back in to restore a saved layout. |
| `AllowCustomize` | Two options | Show the Customize button. |
| `ExportDownload` | Two options | When Export is clicked, also download a CSV in the browser. |
| `AccentColor` | Text | Brand colour for buttons and single-colour charts, e.g. `#0F6CBD`. |
| `Compact` | Two options | Tighter spacing for small screens. |
| `RefreshSeconds` | Whole number | Reload the data every N seconds (0 = off, minimum 30). |
| `RotateSeconds` | Whole number | TV mode: rotate saved views every N seconds (0 = off). |
| `DarkMode` | Two options | Use the dark theme. |
| `MaxRows` | Whole number | Stop loading after this many rows (default 2000). |
| `RowsPerPage` | Whole number | Rows per page in the table. |
| `ResetKey` | Text | Change this value to clear all filters. |

### Outputs
| Property | Type | Notes |
|---|---|---|
| `FilterJson` | Multiline | The current filters as JSON. |
| `FilteredCount` | Whole number | Rows matching the current filters. |
| `SelectedId` | Text | Record ID of the clicked table row. |
| `SelectedJson` | Multiline | Values of the clicked row as JSON. |
| `LayoutJson` | Multiline | The current layout; save it and pass it into `Config` to restore. |
| `ChartClickJson` | Multiline | Column and value of the last chart click. |
| `ViewName` | Text | Name of the active saved view. |
| `ExportJson` | Multiline | Filtered rows as JSON, filled when Export is clicked. |

### Events
`OnRowSelect`, `OnFilterChange`, `OnLayoutChange`, `OnChartClick`, `OnExport`.

## Config (optional)

Leave `Config` empty for an automatic dashboard, or pass JSON to choose charts, KPIs, filters, the currency symbol and more. Example:

```json
{
  "currency": "₹",
  "cards": [
    { "type": "bar", "col": "Vendor", "drill": "Owner" },
    { "type": "donut", "col": "Status" },
    { "type": "line", "col": "Created", "value": "Amount", "agg": "sum" },
    { "type": "stacked", "col": "Vendor", "split": "Status" }
  ],
  "kpis": [
    { "label": "Spend", "column": "Amount", "agg": "sum" },
    { "column": "Status", "agg": "rate", "match": "Approved", "target": 60, "goal": "above" }
  ],
  "filters": ["Status", "Vendor", "Department"],
  "dueColumn": "Due",
  "ageFrom": "Created"
}
```

## Build and use

```bash
npm install
npm run build
npm start watch          # test harness
pac pcf push --publisher-prefix asj
```

In the app: insert from **Get more components → Code**, set `Items` to your list, then **Edit fields** to add the columns you want. Set **Data row limit** to 2000 in Settings → General.

## Notes and limits

- It charts the rows the app loads (2000 by default), so it is not a Power BI replacement for very large lists.
- Insights are rule-based comparisons on the loaded rows, meant as pointers rather than statistical proof.
- Works on canvas apps.

## License

MIT © 2026 Anand S. Jagtap — Application Developer, COE, SKP Business Consulting.
