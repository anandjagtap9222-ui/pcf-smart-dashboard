import { IInputs, IOutputs } from "./generated/ManifestTypes";

type DataSet = ComponentFramework.PropertyTypes.DataSet;
type Kind = "text" | "number" | "date";
type Val = string | number | Date | null;
type ChartType = "bar" | "column" | "donut" | "line" | "stacked" | "pivot";
type Unit = "day" | "week" | "month";

interface Col { name: string; label: string; kind: Kind; virtual?: boolean; order?: string[]; }
interface Row { id: string; v: Record<string, Val>; }
interface Slice { key: string; value: number; count: number; }
interface DateWindow { from: Date; to: Date | null; }
interface Bucket { d: Date; rows: Row[]; }
interface FilterVal { vals: string[]; not?: boolean; }
interface NumRange { min?: number; max?: number; }
interface Insight { text: string; apply?: () => void; }

interface CardCfg {
    type: ChartType;
    col?: string;      // category column (or date column for line)
    split?: string;    // second category for stacked / pivot
    drill?: string;    // column to drill into when one value of col is picked
    value?: string;    // number column to measure (empty = count rows)
    agg?: string;      // sum | avg | min | max | count
    title?: string;
    hidden?: boolean;
}
interface KpiCfg { label?: string; column?: string; agg?: string; match?: string; target?: number; goal?: string; }
interface RuleCfg { column: string; op: string; value: string; }
interface ViewCfg {
    name: string;
    sel?: Record<string, FilterVal | string | string[]>;
    nums?: Record<string, NumRange>;
    range?: string;
    from?: string;
    to?: string;
    search?: string;
}
interface Layout {
    cards: CardCfg[];
    kpis: KpiCfg[];
    filters: string[];
    table: string[];
    highlights: RuleCfg[];
    views: ViewCfg[];
    insights: boolean;
}
interface Cfg extends Partial<Layout> {
    currency?: string;
    calc?: boolean;       // false = no Age / Overdue columns
    ageFrom?: string;     // date column used for Age
    dueColumn?: string;   // date column used for Overdue
    // v1 shortcuts, still supported
    bar?: string;
    donut?: string;
    line?: string;
    value?: string;
    agg?: string;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const BLANK = "(Blank)";
const OTHER = "Other";
const MAX_SLICES = 6;
const MAX_BARS = 8;
const MAX_SEGMENTS = 5;
const NONE = "\u0000";
const DAY = 86400000;
const AGE_COL = "__age";
const AGE_GROUP_COL = "__agegroup";
const OVERDUE_COL = "__overdue";
const AGE_GROUPS = ["0–7 days", "8–30 days", "31–90 days", "90+ days"];

// Categorical colours in fixed order (validated for colour-blind safety, light and dark)
const SERIES_LIGHT = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300"];
const SERIES_DARK = ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#008300"];
const OTHER_COLOR = "#898781";
// Status colours are reserved for targets and always come with an icon and a label
const STATUS = {
    good: { color: "#0ca30c", icon: "✓", label: "On track" },
    warning: { color: "#fab219", icon: "!", label: "At risk" },
    critical: { color: "#d03b3b", icon: "✕", label: "Off track" }
};

const RANGES: [string, string][] = [
    ["all", "All time"], ["7", "Last 7 days"], ["30", "Last 30 days"],
    ["90", "Last 90 days"], ["365", "Last 12 months"], ["ytd", "This year"]
];
const CHART_NAMES: [ChartType, string][] = [
    ["bar", "Bar"], ["column", "Column"], ["donut", "Donut"],
    ["line", "Line over time"], ["stacked", "Stacked bar"], ["pivot", "Pivot heatmap"]
];
const AGG_WORDS: Record<string, string> = { sum: "Total", avg: "Average", min: "Lowest", max: "Highest", count: "Count", distinct: "Distinct", top: "Top", rate: "Rate" };
const OPS: [string, string][] = [[">", ">"], [">=", "≥"], ["<", "<"], ["<=", "≤"], ["=", "="], ["!=", "≠"], ["contains", "contains"]];

export class SmartDashboard implements ComponentFramework.StandardControl<IInputs, IOutputs> {
    private context: ComponentFramework.Context<IInputs>;
    private notify: () => void;
    private root: HTMLDivElement;
    private titleEl: HTMLDivElement;
    private subEl: HTMLDivElement;
    private clearBtn: HTMLButtonElement;
    private customizeBtn: HTMLButtonElement;
    private viewsBar: HTMLDivElement;
    private selectsHost: HTMLDivElement;
    private rangeSel: HTMLSelectElement;
    private searchBox: HTMLInputElement;
    private chipsBar: HTMLDivElement;
    private panel: HTMLDivElement;
    private body: HTMLDivElement;
    private tip: HTMLDivElement;
    private onDocDown: (e: MouseEvent) => void;

    private ds: DataSet | null = null;
    private cols: Col[] = [];
    private rows: Row[] = [];
    private colSig = "";
    private cfg: Cfg = {};
    private layout: Layout = { cards: [], kpis: [], filters: [], table: [], highlights: [], views: [], insights: true };
    private layoutFromUser = false;
    private colorMaps: Record<string, Record<string, number>> = {};
    private dark = false;
    private accent = "";
    private loadedAt: Date | null = null;

    // user state
    private sel: Record<string, FilterVal> = {};
    private nums: Record<string, NumRange> = {};
    private range = "all";
    private customFrom: Date | null = null;
    private customTo: Date | null = null;
    private grain: "auto" | Unit = "auto";
    private search = "";
    private sortCol = "";
    private sortDir = 1;
    private page = 0;
    private panelOpen = false;
    private colMenuOpen = false;
    private openFilter = "";
    private savingView = false;
    private activeView = "";
    private detailsOpen = false;
    private selectedId = "";
    private selectedJson = "";
    private chartClickJson = "";
    private exportJson = "";
    private filtered: Row[] = [];
    private lastReset = "";
    private lastConfig = NONE;
    private timers: number[] = [];
    private refreshTimer = 0;
    private refreshSec = 0;
    private rotateTimer = 0;
    private rotateSec = 0;
    private rotateIndex = 0;

    public init(context: ComponentFramework.Context<IInputs>, notifyOutputChanged: () => void, state: ComponentFramework.Dictionary, container: HTMLDivElement): void {
        this.context = context;
        this.notify = notifyOutputChanged;
        context.mode.trackContainerResize(true);
        context.parameters.Items.paging.setPageSize(500);

        this.root = this.el("div", "sd-root", container);
        const head = this.el("div", "sd-head", this.root);
        const titles = this.el("div", "sd-titles", head);
        this.titleEl = this.el("div", "sd-title", titles);
        this.subEl = this.el("div", "sd-sub", titles);
        this.clearBtn = this.el("button", "sd-btn", head, "Clear filters");
        this.clearBtn.onclick = () => this.clearFilters();
        this.customizeBtn = this.el("button", "sd-btn", head, "Customize");
        this.customizeBtn.onclick = () => { this.panelOpen = !this.panelOpen; this.render(); };

        this.viewsBar = this.el("div", "sd-views", this.root);
        const bar = this.el("div", "sd-filters", this.root);
        this.selectsHost = this.el("div", "sd-selects", bar);
        this.rangeSel = this.el("select", "sd-select", bar);
        this.rangeSel.onchange = () => {
            if (this.rangeSel.value === "custom") return;
            this.range = this.rangeSel.value;
            this.customFrom = null; this.customTo = null;
            this.filtersChanged();
        };
        this.searchBox = this.el("input", "sd-search", bar);
        this.searchBox.type = "search";
        this.searchBox.placeholder = "Search all columns";
        this.searchBox.oninput = () => { this.search = this.searchBox.value.trim().toLowerCase(); this.filtersChanged(); };
        this.chipsBar = this.el("div", "sd-chips", this.root);

        this.panel = this.el("div", "sd-panel", this.root);
        this.body = this.el("div", "sd-body", this.root);
        this.tip = this.el("div", "sd-tip", this.root);

        // close an open filter dropdown when clicking anywhere else
        this.onDocDown = (e: MouseEvent) => {
            if (!this.openFilter) return;
            const open = this.selectsHost.querySelector(".sd-dd.sd-open");
            if (open && e.target instanceof Node && open.contains(e.target)) return;
            this.openFilter = "";
            this.render();
        };
        document.addEventListener("mousedown", this.onDocDown);
    }

    public updateView(context: ComponentFramework.Context<IInputs>): void {
        this.context = context;
        const p = context.parameters;
        const w = context.mode.allocatedWidth, h = context.mode.allocatedHeight;
        this.root.style.width = w > 0 ? w + "px" : "100%";
        this.root.style.height = h > 0 ? h + "px" : "100%";
        this.dark = p.DarkMode.raw === true;
        this.root.classList.toggle("sd-dark", this.dark);
        this.root.classList.toggle("sd-compact", p.Compact.raw === true);
        this.accent = /^#[0-9a-f]{3,8}$/i.test((p.AccentColor.raw ?? "").trim()) ? (p.AccentColor.raw ?? "").trim() : "";
        if (this.accent) this.root.style.setProperty("--sd-accent", this.accent); else this.root.style.removeProperty("--sd-accent");
        this.titleEl.textContent = p.Title.raw ?? "Dashboard";

        const reset = p.ResetKey.raw ?? "";
        if (reset !== this.lastReset) {
            this.lastReset = reset;
            this.resetState();
        }
        this.setupTimers();

        const ds = p.Items;
        this.ds = ds;
        if (ds.loading && ds.sortedRecordIds.length === 0) {
            this.message("Loading data…");
            return;
        }
        const maxRows = p.MaxRows.raw && p.MaxRows.raw > 0 ? p.MaxRows.raw : 2000;
        const moreToLoad = !ds.loading && ds.paging.hasNextPage && ds.sortedRecordIds.length < maxRows;

        const cfgText = p.Config.raw ?? "";
        if (cfgText !== this.lastConfig) {
            this.lastConfig = cfgText;
            this.cfg = this.parseConfig(cfgText);
            this.layoutFromUser = false;
            this.colSig = "";
        }
        this.readData(ds, maxRows);
        if (!ds.loading) this.loadedAt = new Date();

        const sig = this.cols.map(c => c.name + ":" + c.kind).join("|");
        if (sig !== this.colSig && !this.layoutFromUser) {
            this.colSig = sig;
            this.layout = this.buildLayout(this.cfg);
        }
        this.render();
        if (moreToLoad) {
            this.subEl.textContent += "  ·  loading more…";
            ds.paging.loadNextPage();
        }
    }

    public getOutputs(): IOutputs {
        return {
            FilterJson: JSON.stringify({
                filters: this.sel,
                numbers: this.nums,
                range: this.range,
                from: this.customFrom ? this.customFrom.toISOString() : "",
                to: this.customTo ? this.customTo.toISOString() : "",
                search: this.search,
                view: this.activeView
            }),
            FilteredCount: this.filtered.length,
            SelectedId: this.selectedId,
            SelectedJson: this.selectedJson,
            LayoutJson: this.layoutJson(),
            ChartClickJson: this.chartClickJson,
            ViewName: this.activeView,
            ExportJson: this.exportJson
        };
    }

    public destroy(): void {
        this.timers.forEach(t => window.clearTimeout(t));
        window.clearInterval(this.refreshTimer);
        window.clearInterval(this.rotateTimer);
        document.removeEventListener("mousedown", this.onDocDown);
        this.root.remove();
    }

    private resetState(): void {
        this.sel = {}; this.nums = {};
        this.range = "all"; this.customFrom = null; this.customTo = null;
        this.search = ""; this.searchBox.value = ""; this.page = 0; this.activeView = "";
    }

    // Auto refresh and TV-mode view rotation
    private setupTimers(): void {
        const p = this.context.parameters;
        const refresh = Math.max(0, p.RefreshSeconds.raw ?? 0);
        const r = refresh > 0 ? Math.max(30, refresh) : 0;
        if (r !== this.refreshSec) {
            window.clearInterval(this.refreshTimer);
            this.refreshSec = r;
            if (r) this.refreshTimer = window.setInterval(() => { try { this.ds?.refresh(); } catch { /* host may not support refresh */ } }, r * 1000);
        }
        const rot = Math.max(0, p.RotateSeconds.raw ?? 0);
        const rs = rot > 0 ? Math.max(5, rot) : 0;
        if (rs !== this.rotateSec) {
            window.clearInterval(this.rotateTimer);
            this.rotateSec = rs;
            if (rs) this.rotateTimer = window.setInterval(() => this.rotate(), rs * 1000);
        }
    }

    private rotate(): void {
        const views = this.layout.views;
        if (!views.length || this.panelOpen) return;
        this.rotateIndex = (this.rotateIndex + 1) % (views.length + 1);
        if (this.rotateIndex === 0) { this.resetState(); this.filtersChanged(); } else this.applyView(views[this.rotateIndex - 1]);
    }

    // ================================================================ data

    private readData(ds: DataSet, maxRows: number): void {
        const dsCols = ds.columns.filter(c => !c.isHidden && c.order !== -1 && c.name);
        const ids = ds.sortedRecordIds.slice(0, maxRows);
        const rows: Row[] = [];
        for (const id of ids) {
            const rec = ds.records[id];
            if (!rec) continue;
            const v: Record<string, Val> = {};
            for (const c of dsCols) v[c.name] = this.readValue(rec, c);
            rows.push({ id, v });
        }
        const cols: Col[] = dsCols.map(c => ({ name: c.name, label: c.displayName || c.name, kind: this.kindOf(c.dataType, rows.map(r => r.v[c.name])) }));
        for (const c of cols) {
            for (const r of rows) r.v[c.name] = this.coerce(r.v[c.name], c.kind);
        }
        this.cols = cols;
        this.rows = rows;
        this.addCalculated();
        this.colorMaps = {};
    }

    // Age (days), Age group and Overdue, worked out from the date columns
    private addCalculated(): void {
        if (this.cfg.calc === false) return;
        const dates = this.cols.filter(c => c.kind === "date");
        if (!dates.length) return;
        const pick = (name: string | undefined) => { const c = this.findCol(name); return c && c.kind === "date" ? c : undefined; };
        const due = pick(this.cfg.dueColumn) ?? dates.find(c => /due|deadline|expir|target/i.test(c.name + " " + c.label));
        const ageFrom = pick(this.cfg.ageFrom) ?? dates.find(c => c !== due && /creat|submit|request|open|start|raised|received/i.test(c.name + " " + c.label)) ?? dates.find(c => c !== due);
        const today = new Date(); today.setHours(0, 0, 0, 0);
        if (ageFrom) {
            for (const r of this.rows) {
                const d = r.v[ageFrom.name];
                if (d instanceof Date) {
                    const age = Math.max(0, Math.floor((today.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / DAY));
                    r.v[AGE_COL] = age;
                    r.v[AGE_GROUP_COL] = age <= 7 ? AGE_GROUPS[0] : age <= 30 ? AGE_GROUPS[1] : age <= 90 ? AGE_GROUPS[2] : AGE_GROUPS[3];
                } else { r.v[AGE_COL] = null; r.v[AGE_GROUP_COL] = ""; }
            }
            this.cols.push({ name: AGE_COL, label: "Age (days)", kind: "number", virtual: true });
            this.cols.push({ name: AGE_GROUP_COL, label: "Age group", kind: "text", virtual: true, order: AGE_GROUPS });
        }
        if (due) {
            for (const r of this.rows) {
                const d = r.v[due.name];
                r.v[OVERDUE_COL] = d instanceof Date ? (d < today ? "Overdue" : "Not due") : "";
            }
            this.cols.push({ name: OVERDUE_COL, label: "Overdue", kind: "text", virtual: true, order: ["Overdue", "Not due"] });
        }
    }

    private readValue(rec: ComponentFramework.PropertyHelper.DataSetApi.EntityRecord, c: ComponentFramework.PropertyHelper.DataSetApi.Column): Val {
        const raw = rec.getValue(c.name) as unknown;
        const dt = c.dataType || "";
        if (/^(Decimal|Whole|Currency|FP)/.test(dt)) return typeof raw === "number" ? raw : this.toNumber(raw);
        if (/^DateAndTime/.test(dt)) return raw instanceof Date ? raw : this.toDate(raw);
        const fv = rec.getFormattedValue(c.name);
        if (fv !== null && fv !== undefined && fv !== "") return String(fv);
        if (raw === null || raw === undefined) return "";
        if (typeof raw === "object") {
            const o = raw as { name?: string; Value?: string; DisplayName?: string };
            return String(o.name ?? o.Value ?? o.DisplayName ?? "");
        }
        return String(raw);
    }

    private kindOf(dataType: string, vals: Val[]): Kind {
        const dt = dataType || "";
        if (/^(Decimal|Whole|Currency|FP)/.test(dt)) return "number";
        if (/^DateAndTime/.test(dt)) return "date";
        const sample = vals.filter(x => x !== null && x !== "").slice(0, 50);
        if (sample.length === 0) return "text";
        if (sample.every(x => typeof x === "number" || (typeof x === "string" && /^-?\d+(\.\d+)?$/.test(x) && !/^0\d/.test(x)))) return "number";
        if (sample.every(x => x instanceof Date || (typeof x === "string" && /^\d{4}-\d{2}-\d{2}/.test(x)))) return "date";
        return "text";
    }

    private coerce(x: Val, kind: Kind): Val {
        if (kind === "number") return typeof x === "number" ? x : this.toNumber(x);
        if (kind === "date") return x instanceof Date ? x : this.toDate(x);
        if (x === null || x === undefined) return "";
        return x instanceof Date ? x.toLocaleDateString() : String(x);
    }

    private toNumber(x: unknown): number | null {
        if (x === null || x === undefined || x === "") return null;
        const n = typeof x === "number" ? x : Number(String(x).replace(/[^0-9.-]/g, ""));
        return isFinite(n) ? n : null;
    }

    private toDate(x: unknown): Date | null {
        if (x === null || x === undefined || x === "") return null;
        const d = x instanceof Date ? x : new Date(String(x));
        return isNaN(d.getTime()) ? null : d;
    }

    private parseConfig(text: string): Cfg {
        if (!text.trim()) return {};
        try {
            const o = JSON.parse(text) as unknown;
            return o && typeof o === "object" ? o as Cfg : {};
        } catch {
            return {};
        }
    }

    private findCol(name: string | undefined): Col | undefined {
        if (!name) return undefined;
        const n = name.toLowerCase();
        return this.cols.find(c => c.name.toLowerCase() === n || c.label.toLowerCase() === n);
    }

    private textCols(): Col[] { return this.cols.filter(c => c.kind === "text"); }
    private numCols(): Col[] { return this.cols.filter(c => c.kind === "number"); }
    private dateCols(): Col[] { return this.cols.filter(c => c.kind === "date"); }
    private distinctCount(col: string): number { return new Set(this.rows.map(r => this.label(r.v[col]))).size; }

    // ============================================================== layout

    private buildLayout(cfg: Cfg): Layout {
        const fix = (n: string | undefined) => this.findCol(n)?.name ?? "";
        const real = this.textCols().filter(c => !c.virtual);
        const cats = real
            .map(c => ({ c, n: this.distinctCount(c.name) }))
            .filter(x => x.n >= 2 && x.n <= 25 && x.n < Math.max(3, this.rows.length * 0.8));
        const donutCol = fix(cfg.donut) || (cats.filter(x => x.n <= MAX_SLICES).sort((a, b) => a.n - b.n)[0]?.c.name ?? "");
        const barCol = fix(cfg.bar) || (cats.filter(x => x.c.name !== donutCol).sort((a, b) => b.n - a.n)[0]?.c.name ?? "") || (donutCol ? "" : cats[0]?.c.name ?? "");
        const lineCol = fix(cfg.line) || (this.dateCols()[0]?.name ?? "");
        const valueCol = this.findCol(cfg.value)?.kind === "number" ? fix(cfg.value) : "";
        const agg = valueCol ? (cfg.agg ?? "sum").toLowerCase() : "count";
        const midCol = cats.filter(x => x.c.name !== donutCol && x.c.name !== barCol && x.n >= 3 && x.n <= 8).sort((a, b) => a.n - b.n)[0]?.c.name ?? "";

        let cards: CardCfg[];
        if (cfg.cards?.length) {
            cards = cfg.cards
                .filter(c => CHART_NAMES.some(([t]) => t === c.type))
                .map(c => ({ ...c, col: fix(c.col), split: fix(c.split), drill: fix(c.drill), value: fix(c.value) }))
                .filter(c => !!c.col);
        } else {
            cards = [];
            const m = { value: valueCol, agg };
            if (barCol) cards.push({ type: "bar", col: barCol, ...m });
            if (donutCol) cards.push({ type: "donut", col: donutCol, ...m });
            if (lineCol) cards.push({ type: "line", col: lineCol, ...m });
            if (midCol) cards.push({ type: "column", col: midCol, drill: barCol, ...m });
            if (this.findCol(AGE_GROUP_COL)) cards.push({ type: "column", col: AGE_GROUP_COL, ...m });
            if (barCol && donutCol) cards.push({ type: "stacked", col: barCol, split: donutCol, ...m });
        }

        let kpis: KpiCfg[];
        if (cfg.kpis?.length) {
            kpis = cfg.kpis.map(k => ({ ...k, column: fix(k.column) }));
        } else {
            kpis = [{ label: "Records", agg: "count" }];
            this.numCols().filter(c => !c.virtual).slice(0, 1).forEach(c => kpis.push({ column: c.name, agg: "sum" }));
            if (donutCol) {
                const top = this.countBy(this.rows, donutCol)[0];
                if (top) kpis.push({ column: donutCol, agg: "rate", match: top.key });
            }
            if (this.findCol(OVERDUE_COL)) kpis.push({ column: OVERDUE_COL, agg: "rate", match: "Overdue", target: 10, goal: "below" });
            else if (this.findCol(AGE_COL)) kpis.push({ column: AGE_COL, agg: "avg" });
            else if (barCol) kpis.push({ column: barCol, agg: "distinct" });
            kpis = kpis.slice(0, 4);
        }

        const filters = cfg.filters?.length
            ? cfg.filters.map(fix).filter(Boolean)
            : Array.from(new Set([donutCol, barCol, midCol, ...cats.map(x => x.c.name)].filter(Boolean))).slice(0, 4);
        const table = cfg.table?.length ? cfg.table.map(fix).filter(Boolean) : this.cols.filter(c => !c.virtual).slice(0, 8).map(c => c.name);
        const highlights = (cfg.highlights ?? []).map(h => ({ ...h, column: fix(h.column) })).filter(h => !!h.column);
        const views = (cfg.views ?? []).filter(v => v && typeof v.name === "string");
        return { cards, kpis, filters, table, highlights, views, insights: cfg.insights !== false };
    }

    private layoutJson(): string {
        const extra: Record<string, unknown> = {};
        if (this.cfg.currency) extra.currency = this.cfg.currency;
        if (this.cfg.calc === false) extra.calc = false;
        if (this.cfg.ageFrom) extra.ageFrom = this.cfg.ageFrom;
        if (this.cfg.dueColumn) extra.dueColumn = this.cfg.dueColumn;
        return JSON.stringify({ ...extra, ...this.layout });
    }

    private layoutChanged(): void {
        this.layoutFromUser = true;
        this.render();
        this.notify();
        this.fireLater("OnLayoutChange");
    }

    // ============================================================= filters

    private currentWindow(): DateWindow | null {
        const now = new Date();
        if (this.range === "all") return null;
        if (this.range === "custom" && this.customFrom) return { from: this.customFrom, to: this.customTo };
        if (this.range === "ytd") return { from: new Date(now.getFullYear(), 0, 1), to: null };
        const n = Number(this.range);
        return isFinite(n) && n > 0 ? { from: new Date(now.getTime() - n * DAY), to: null } : null;
    }

    private previousWindow(): DateWindow | null {
        const w = this.currentWindow();
        if (!w) return null;
        const to = w.to ?? new Date();
        const len = to.getTime() - w.from.getTime();
        return { from: new Date(w.from.getTime() - len), to: w.from };
    }

    private dateCol(): string {
        return this.layout.cards.find(c => c.type === "line" && !c.hidden)?.col ?? this.dateCols()[0]?.name ?? "";
    }

    private passes(col: string, key: string): boolean {
        const f = this.sel[col];
        if (!f || !f.vals.length) return true;
        return f.not ? !f.vals.includes(key) : f.vals.includes(key);
    }

    private dimmed(col: string, key: string): boolean {
        return !!this.sel[col] && !this.passes(col, key);
    }

    private only(col: string): string {
        const f = this.sel[col];
        return f && !f.not && f.vals.length === 1 ? f.vals[0] : "";
    }

    // Rows matching all filters; skip = ignore the filter on this column; win = date window to use
    private filterRows(skip = "", win: DateWindow | null | undefined = undefined): Row[] {
        const w = win === undefined ? this.currentWindow() : win;
        const dc = this.dateCol();
        const selKeys = Object.keys(this.sel).filter(k => k !== skip);
        const numKeys = Object.keys(this.nums).filter(k => k !== skip);
        return this.rows.filter(r => {
            for (const k of selKeys) if (!this.passes(k, this.label(r.v[k]))) return false;
            for (const k of numKeys) {
                const v = r.v[k], n = this.nums[k];
                if (typeof v !== "number") return false;
                if (n.min !== undefined && v < n.min) return false;
                if (n.max !== undefined && v > n.max) return false;
            }
            if (w && dc) {
                const d = r.v[dc];
                if (!(d instanceof Date) || d < w.from || (w.to && d >= w.to)) return false;
            }
            if (this.search) {
                let hit = false;
                for (const c of this.cols) {
                    if (this.display(r.v[c.name], c).toLowerCase().includes(this.search)) { hit = true; break; }
                }
                if (!hit) return false;
            }
            return true;
        });
    }

    // A chart click: pick a value (click again to clear) and tell the app
    private chartPick(col: string, key: string, col2?: string, key2?: string): void {
        if (key === OTHER || key2 === OTHER) return;
        const same = this.only(col) === key && (!col2 || this.only(col2) === key2);
        if (same) {
            delete this.sel[col];
            if (col2) delete this.sel[col2];
        } else {
            this.sel[col] = { vals: [key] };
            if (col2 && key2 !== undefined) this.sel[col2] = { vals: [key2] };
        }
        const c1 = this.findCol(col), c2 = this.findCol(col2);
        this.chartClickJson = JSON.stringify({
            column: c1?.label ?? col, value: key,
            ...(col2 ? { column2: c2?.label ?? col2, value2: key2 } : {}),
            cleared: same
        });
        this.filtersChanged();
        this.fireLater("OnChartClick");
    }

    private clearFilters(): void {
        this.resetState();
        this.filtersChanged();
    }

    private filtersChanged(keepView = false): void {
        if (!keepView) this.activeView = "";
        this.page = 0;
        this.render();
        this.notify();
        this.fireLater("OnFilterChange");
    }

    // ----- saved views
    private currentView(name: string): ViewCfg {
        const v: ViewCfg = { name };
        if (Object.keys(this.sel).length) v.sel = JSON.parse(JSON.stringify(this.sel)) as Record<string, FilterVal>;
        if (Object.keys(this.nums).length) v.nums = JSON.parse(JSON.stringify(this.nums)) as Record<string, NumRange>;
        if (this.range !== "all") v.range = this.range;
        if (this.range === "custom" && this.customFrom) { v.from = this.customFrom.toISOString(); if (this.customTo) v.to = this.customTo.toISOString(); }
        if (this.search) v.search = this.search;
        return v;
    }

    private applyView(v: ViewCfg): void {
        this.sel = {};
        for (const k in v.sel ?? {}) {
            const raw = (v.sel ?? {})[k];
            const col = this.findCol(k)?.name ?? k;
            if (typeof raw === "string") this.sel[col] = { vals: [raw] };
            else if (Array.isArray(raw)) this.sel[col] = { vals: raw.map(String) };
            else if (raw && Array.isArray(raw.vals)) this.sel[col] = { vals: raw.vals.map(String), not: !!raw.not };
        }
        this.nums = {};
        for (const k in v.nums ?? {}) this.nums[this.findCol(k)?.name ?? k] = { ...(v.nums ?? {})[k] };
        this.range = v.range ?? "all";
        this.customFrom = v.from ? this.toDate(v.from) : null;
        this.customTo = v.to ? this.toDate(v.to) : null;
        if (this.range === "custom" && !this.customFrom) this.range = "all";
        this.search = v.search ?? "";
        this.searchBox.value = this.search;
        this.activeView = v.name;
        this.filtersChanged(true);
    }

    // Fire after Power Apps has picked up the new outputs
    private fireLater(name: string): void {
        this.timers.push(window.setTimeout(() => {
            const events = (this.context as unknown as { events?: Record<string, (() => void) | undefined> }).events;
            events?.[name]?.();
        }, 50));
    }

    // ============================================================= render

    private render(): void {
        this.hideTip();
        this.body.replaceChildren();
        const allow = this.context.parameters.AllowCustomize.raw !== false;
        this.customizeBtn.classList.toggle("sd-hidden", !allow || this.cols.length === 0);
        this.customizeBtn.classList.toggle("sd-on", this.panelOpen);
        if (!allow) this.panelOpen = false;
        if (this.cols.length === 0) {
            this.panel.replaceChildren();
            this.message("Set Items to a data source, then add fields with Edit fields.");
            return;
        }
        this.filtered = this.filterRows();
        const total = this.rows.length, shown = this.filtered.length;
        const active = this.hasFilters();
        let sub = active ? `${this.fmt(shown)} of ${this.fmt(total)} records` : `${this.fmt(total)} records`;
        if (this.loadedAt && this.refreshSec) sub += `  ·  updated ${this.loadedAt.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
        this.subEl.textContent = sub;
        this.clearBtn.classList.toggle("sd-hidden", !active);
        this.renderViews(allow);
        this.renderRange();
        this.renderFilterButtons();
        this.renderChips();
        this.renderPanel();

        if (this.layout.insights) this.renderInsights();
        this.renderKpis();
        const grid = this.el("div", this.body.clientWidth >= 760 ? "sd-cards sd-cards-2" : "sd-cards", this.body);
        this.layout.cards.forEach((card, i) => { if (!card.hidden) this.renderCard(grid, card, i); });
        if (!grid.childElementCount) grid.remove();
        this.renderTable(this.body);
    }

    private hasFilters(): boolean {
        return Object.keys(this.sel).length > 0 || Object.keys(this.nums).length > 0 || this.range !== "all" || this.search !== "";
    }

    private renderViews(allow: boolean): void {
        this.viewsBar.replaceChildren();
        const views = this.layout.views;
        this.viewsBar.classList.toggle("sd-hidden", !views.length && !allow);
        if (!views.length && !allow) return;
        const tab = (name: string, on: boolean, click: () => void) => {
            const b = this.el("button", on ? "sd-tab sd-on" : "sd-tab", this.viewsBar, name);
            b.onclick = click;
        };
        tab("All", !this.activeView && !this.hasFilters(), () => { this.resetState(); this.filtersChanged(); });
        views.forEach(v => tab(v.name, this.activeView === v.name, () => this.applyView(v)));
        if (!allow) return;
        if (this.savingView) {
            const input = this.el("input", "sd-pinput", this.viewsBar);
            input.placeholder = "View name";
            const save = this.el("button", "sd-btn sd-small sd-primary", this.viewsBar, "Save");
            const cancel = this.el("button", "sd-btn sd-small", this.viewsBar, "Cancel");
            const doSave = () => {
                const name = input.value.trim();
                if (!name) { input.focus(); return; }
                this.layout.views = this.layout.views.filter(v => v.name !== name);
                this.layout.views.push(this.currentView(name));
                this.activeView = name;
                this.savingView = false;
                this.layoutChanged();
            };
            save.onclick = doSave;
            input.onkeydown = e => { if (e.key === "Enter") doSave(); if (e.key === "Escape") { this.savingView = false; this.render(); } };
            cancel.onclick = () => { this.savingView = false; this.render(); };
            this.timers.push(window.setTimeout(() => input.focus(), 0));
        } else {
            const add = this.el("button", "sd-tab sd-tab-add", this.viewsBar, "+ Save view");
            add.title = "Save the current filters as a view";
            add.onclick = () => { this.savingView = true; this.render(); };
        }
    }

    private renderRange(): void {
        this.rangeSel.replaceChildren();
        RANGES.forEach(([v, t]) => { const o = this.el("option", "", this.rangeSel, t); o.value = v; });
        if (this.range === "custom" && this.customFrom) {
            const o = this.el("option", "", this.rangeSel, this.customLabel());
            o.value = "custom";
        }
        this.rangeSel.value = this.range;
        this.rangeSel.classList.toggle("sd-on", this.range !== "all");
        this.rangeSel.classList.toggle("sd-hidden", !this.dateCol());
    }

    private customLabel(): string {
        if (!this.customFrom) return "";
        const to = this.customTo ? new Date(this.customTo.getTime() - 1) : new Date();
        return `${this.shortDate(this.customFrom)} – ${this.shortDate(to)}`;
    }

    // Filter dropdowns: multi-select with search and "exclude", or a min/max range for numbers
    private renderFilterButtons(): void {
        this.selectsHost.replaceChildren();
        for (const name of this.layout.filters) {
            const col = this.findCol(name);
            if (!col || col.kind === "date") continue;
            const open = this.openFilter === col.name;
            const dd = this.el("div", open ? "sd-dd sd-open" : "sd-dd", this.selectsHost);
            const on = !!this.sel[col.name] || !!this.nums[col.name];
            const btn = this.el("button", on ? "sd-ddbtn sd-on" : "sd-ddbtn", dd, this.filterSummary(col));
            btn.title = col.label;
            btn.setAttribute("aria-expanded", String(open));
            btn.onclick = () => { this.openFilter = open ? "" : col.name; this.render(); };
            if (!open) continue;
            const pop = this.el("div", "sd-pop", dd);
            if (col.kind === "number") this.numberFilter(pop, col); else this.valueFilter(pop, col);
        }
    }

    private filterSummary(col: Col): string {
        const n = this.nums[col.name];
        if (n) return `${col.label}: ${this.rangeText(n)}`;
        const f = this.sel[col.name];
        if (!f) return `All ${col.label}`;
        const first = f.vals[0] ?? "";
        const more = f.vals.length > 1 ? ` +${f.vals.length - 1}` : "";
        return `${col.label}: ${f.not ? "not " : ""}${this.clip(first, 18)}${more}`;
    }

    private rangeText(n: NumRange): string {
        if (n.min !== undefined && n.max !== undefined) return `${this.fmtValue(n.min, false, true)}–${this.fmtValue(n.max, false, true)}`;
        if (n.min !== undefined) return `≥ ${this.fmtValue(n.min, false, true)}`;
        return `≤ ${this.fmtValue(n.max ?? 0, false, true)}`;
    }

    private valueFilter(pop: HTMLElement, col: Col): void {
        const counts = this.countBy(this.filterRows(col.name), col.name);
        const f = this.sel[col.name];
        (f?.vals ?? []).forEach(v => { if (!counts.some(c => c.key === v)) counts.push({ key: v, count: 0, value: 0 }); });
        if (col.order) counts.sort((a, b) => this.orderIndex(col, a.key) - this.orderIndex(col, b.key));
        else counts.sort((a, b) => a.key.localeCompare(b.key));
        let find: HTMLInputElement | null = null;
        if (counts.length > 8) {
            find = this.el("input", "sd-pinput sd-pop-find", pop);
            find.placeholder = `Find ${col.label}`;
        }
        const list = this.el("div", "sd-pop-list", pop);
        const items: [HTMLElement, string][] = [];
        counts.forEach(c => {
            const lab = this.el("label", "sd-check", list);
            const cb = this.el("input", "", lab);
            cb.type = "checkbox";
            cb.checked = !!f && f.vals.includes(c.key);
            this.el("span", "sd-check-text", lab, c.key);
            this.el("span", "sd-check-count", lab, this.fmt(c.count));
            cb.onchange = () => {
                const cur = this.sel[col.name] ?? { vals: [] };
                const vals = cb.checked ? [...cur.vals, c.key] : cur.vals.filter(v => v !== c.key);
                if (vals.length) this.sel[col.name] = { vals, not: cur.not }; else delete this.sel[col.name];
                this.filtersChanged();
            };
            items.push([lab, c.key.toLowerCase()]);
        });
        if (find) {
            const input = find;
            input.oninput = () => { const q = input.value.toLowerCase(); items.forEach(([e, k]) => e.classList.toggle("sd-hidden", !k.includes(q))); };
        }
        const foot = this.el("div", "sd-pop-foot", pop);
        const lab = this.el("label", "sd-check", foot);
        const ex = this.el("input", "", lab);
        ex.type = "checkbox";
        ex.checked = !!f?.not;
        lab.appendChild(document.createTextNode("Exclude selected"));
        ex.onchange = () => {
            const cur = this.sel[col.name];
            if (cur) { cur.not = ex.checked; this.filtersChanged(); }
        };
        const clear = this.el("button", "sd-btn sd-small", foot, "Clear");
        clear.onclick = () => { delete this.sel[col.name]; this.openFilter = ""; this.filtersChanged(); };
    }

    private numberFilter(pop: HTMLElement, col: Col): void {
        const vals = this.rows.map(r => r.v[col.name]).filter((x): x is number => typeof x === "number");
        const n = this.nums[col.name] ?? {};
        this.el("div", "sd-pop-note", pop, vals.length ? `Values from ${this.fmtValue(Math.min(...vals), false, false)} to ${this.fmtValue(Math.max(...vals), false, false)}` : "No numbers in this column");
        const row = this.el("div", "sd-pop-row", pop);
        const min = this.el("input", "sd-pinput", row); min.type = "number"; min.placeholder = "Min";
        this.el("span", "sd-pby", row, "to");
        const max = this.el("input", "sd-pinput", row); max.type = "number"; max.placeholder = "Max";
        if (n.min !== undefined) min.value = String(n.min);
        if (n.max !== undefined) max.value = String(n.max);
        const foot = this.el("div", "sd-pop-foot", pop);
        const apply = this.el("button", "sd-btn sd-small sd-primary", foot, "Apply");
        const clear = this.el("button", "sd-btn sd-small", foot, "Clear");
        const go = () => {
            const a = min.value.trim() === "" ? undefined : Number(min.value);
            const b = max.value.trim() === "" ? undefined : Number(max.value);
            if ((a === undefined || isFinite(a)) && (b === undefined || isFinite(b)) && (a !== undefined || b !== undefined)) this.nums[col.name] = { min: a, max: b };
            else delete this.nums[col.name];
            this.openFilter = "";
            this.filtersChanged();
        };
        apply.onclick = go;
        min.onkeydown = max.onkeydown = e => { if (e.key === "Enter") go(); };
        clear.onclick = () => { delete this.nums[col.name]; this.openFilter = ""; this.filtersChanged(); };
    }

    // One removable chip per active filter
    private renderChips(): void {
        this.chipsBar.replaceChildren();
        const chip = (text: string, remove: () => void) => {
            const c = this.el("span", "sd-chip", this.chipsBar, text);
            const x = this.el("button", "sd-chip-x", c, "✕");
            x.title = "Remove filter";
            x.setAttribute("aria-label", `Remove filter ${text}`);
            x.onclick = remove;
        };
        for (const k in this.sel) {
            const f = this.sel[k];
            const label = this.findCol(k)?.label ?? k;
            chip(`${label} ${f.not ? "≠" : "="} ${f.vals.join(", ")}`, () => { delete this.sel[k]; this.filtersChanged(); });
        }
        for (const k in this.nums) {
            chip(`${this.findCol(k)?.label ?? k} ${this.rangeText(this.nums[k])}`, () => { delete this.nums[k]; this.filtersChanged(); });
        }
        if (this.range !== "all") {
            const t = this.range === "custom" ? this.customLabel() : (RANGES.find(r => r[0] === this.range)?.[1] ?? this.range);
            chip(`Date: ${t}`, () => { this.range = "all"; this.customFrom = null; this.customTo = null; this.filtersChanged(); });
        }
        if (this.search) chip(`Search: “${this.search}”`, () => { this.search = ""; this.searchBox.value = ""; this.filtersChanged(); });
        this.chipsBar.classList.toggle("sd-hidden", !this.chipsBar.childElementCount);
    }

    // ------------------------------------------------------------ insights

    private renderInsights(): void {
        const list = this.computeInsights().slice(0, 3);
        if (!list.length) return;
        const box = this.el("div", "sd-insights", this.body);
        this.el("div", "sd-insights-title", box, "Insights");
        list.forEach(i => {
            const item = this.el(i.apply ? "button" : "div", i.apply ? "sd-insight sd-click" : "sd-insight", box);
            this.el("span", "sd-insight-dot", item);
            this.el("span", "", item, i.text);
            if (i.apply) {
                this.el("span", "sd-insight-go", item, "Show");
                const act = i.apply;
                item.addEventListener("click", () => act());
            }
        });
    }

    private computeInsights(): Insight[] {
        const out: Insight[] = [];
        const rows = this.filtered;
        if (rows.length < 5) return out;
        const dc = this.dateCol();

        // 1. Change over time
        if (dc) {
            const win = this.currentWindow();
            const now = Date.now();
            const curWin = win ?? { from: new Date(now - 30 * DAY), to: null };
            const prevWin = win ? this.previousWindow() : { from: new Date(now - 60 * DAY), to: new Date(now - 30 * DAY) };
            const cur = win ? rows : this.filterRows("", curWin);
            const prev = this.filterRows("", prevWin);
            if (prev.length >= 3) {
                const change = (cur.length - prev.length) / prev.length;
                if (Math.abs(change) >= 0.1) {
                    const when = win ? "vs the previous period" : "in the last 30 days vs the 30 days before";
                    out.push({ text: `Records ${change > 0 ? "up" : "down"} ${Math.abs(Math.round(change * 100))}% ${when} (${this.fmt(cur.length)} vs ${this.fmt(prev.length)}).` });
                }
            }
        }

        // 2. A value that stands out inside a group (e.g. "Rejected is high for HR")
        const statusCol = this.layout.cards.find(c => c.type === "donut" && !c.hidden)?.col
            ?? this.textCols().find(c => !c.virtual && this.distinctCount(c.name) >= 2 && this.distinctCount(c.name) <= 6)?.name;
        if (statusCol) {
            const groups = this.textCols().filter(c => !c.virtual && c.name !== statusCol && !this.sel[c.name] && this.distinctCount(c.name) >= 2 && this.distinctCount(c.name) <= 15);
            const minN = Math.max(5, Math.round(rows.length * 0.05));
            let best: { s: string; g: Col; gv: string; rate: number; p: number; lift: number } | null = null;
            for (const s of this.countBy(rows, statusCol)) {
                const p = s.count / rows.length;
                if (p > 0.6 || s.key === BLANK) continue;
                for (const g of groups) {
                    for (const gv of this.countBy(rows, g.name)) {
                        if (gv.count < minN || gv.key === BLANK) continue;
                        const hits = rows.filter(r => this.label(r.v[g.name]) === gv.key && this.label(r.v[statusCol]) === s.key).length;
                        const rate = hits / gv.count;
                        const lift = rate / p;
                        if (rate - p >= 0.08 && lift >= 1.5 && (!best || lift > best.lift)) best = { s: s.key, g, gv: gv.key, rate, p, lift };
                    }
                }
            }
            if (best) {
                const b = best;
                const sl = this.findCol(statusCol)?.label ?? statusCol;
                out.push({
                    text: `${sl} “${b.s}” is high for ${b.g.label} “${b.gv}”: ${Math.round(b.rate * 100)}% vs ${Math.round(b.p * 100)}% overall.`,
                    apply: () => { this.sel[b.g.name] = { vals: [b.gv] }; this.sel[statusCol] = { vals: [b.s] }; this.filtersChanged(); }
                });
            }
        }

        // 3. Overdue or old records
        if (this.findCol(OVERDUE_COL) && !this.sel[OVERDUE_COL]) {
            const n = rows.filter(r => r.v[OVERDUE_COL] === "Overdue").length;
            if (n > 0) out.push({ text: `${this.fmt(n)} ${n === 1 ? "record is" : "records are"} past the due date (${this.pct(n, rows.length)}).`, apply: () => { this.sel[OVERDUE_COL] = { vals: ["Overdue"] }; this.filtersChanged(); } });
        } else if (this.findCol(AGE_GROUP_COL) && !this.sel[AGE_GROUP_COL]) {
            const n = rows.filter(r => r.v[AGE_GROUP_COL] === AGE_GROUPS[3]).length;
            if (n > 0) out.push({ text: `${this.fmt(n)} ${n === 1 ? "record is" : "records are"} older than 90 days (${this.pct(n, rows.length)}).`, apply: () => { this.sel[AGE_GROUP_COL] = { vals: [AGE_GROUPS[3]] }; this.filtersChanged(); } });
        }

        // 4. Biggest contributor / concentration
        const mainCol = this.layout.cards.find(c => (c.type === "bar" || c.type === "column" || c.type === "stacked") && !c.hidden && c.col && !this.findCol(c.col)?.virtual)?.col;
        if (mainCol && !this.sel[mainCol]) {
            const label = this.findCol(mainCol)?.label ?? mainCol;
            const num = this.numCols().find(c => !c.virtual);
            const slices = num
                ? this.sliceBy(rows, mainCol, { type: "bar", value: num.name, agg: "sum" })
                : this.countBy(rows, mainCol);
            if (slices.length >= 4) {
                const total = slices.reduce((a, s) => a + s.value, 0);
                const top3 = slices.slice(0, 3).reduce((a, s) => a + s.value, 0);
                const top = slices[0];
                if (num && total > 0 && top3 / total >= 0.5) {
                    out.push({ text: `The top 3 ${label} values make up ${this.pct(top3, total)} of total ${num.label}; “${top.key}” leads with ${this.fmtValue(top.value, true, true)}.`, apply: () => { this.sel[mainCol] = { vals: [top.key] }; this.filtersChanged(); } });
                } else {
                    out.push({ text: `“${top.key}” has the most records in ${label} (${this.fmt(top.count)}, ${this.pct(top.count, rows.length)}).`, apply: () => { this.sel[mainCol] = { vals: [top.key] }; this.filtersChanged(); } });
                }
            }
        }
        return out;
    }

    // ---------------------------------------------------------------- KPIs

    private renderKpis(): void {
        const kpis = this.layout.kpis;
        if (!kpis.length) return;
        const rows = this.filtered, all = this.rows;
        const prevWin = this.previousWindow();
        const prevRows = prevWin ? this.filterRows("", prevWin) : null;
        const partial = rows.length !== all.length;
        const host = this.el("div", "sd-kpis", this.body);
        kpis.forEach(k => {
            const col = this.findCol(k.column);
            const agg = (k.agg ?? (col ? "sum" : "count")).toLowerCase();
            const card = this.el("div", "sd-card sd-kpi", host);
            this.el("div", "sd-kpi-label", card, k.label || this.kpiName(agg, col, k.match));
            if (agg === "top") {
                const top = col ? this.countBy(rows, col.name)[0] : undefined;
                this.el("div", "sd-kpi-value", card, top ? top.key : "–");
                this.el("div", "sd-kpi-note", card, top ? `${this.pct(top.count, rows.length)} of records` : " ");
                return;
            }
            const isRate = agg === "rate";
            const money = !!col && !isRate && agg !== "count" && agg !== "distinct" && !col.virtual;
            const v = this.kpiValue(rows, k, agg);
            this.el("div", "sd-kpi-value", card, isRate ? this.fmtPct(v) : this.fmtValue(v, money, true));
            const note = this.el("div", "sd-kpi-note", card);
            if (prevRows) {
                const before = this.kpiValue(prevRows, k, agg);
                if (isRate) {
                    const pts = Math.round((v - before) * 1000) / 10;
                    this.el("span", "sd-delta", note, `${pts > 0 ? "▲" : pts < 0 ? "▼" : "■"} ${Math.abs(pts)} pts`);
                    note.appendChild(document.createTextNode(" vs previous period"));
                } else if (before !== 0) {
                    const change = (v - before) / Math.abs(before);
                    const arrow = change > 0.0005 ? "▲" : change < -0.0005 ? "▼" : "■";
                    this.el("span", "sd-delta", note, `${arrow} ${Math.abs(Math.round(change * 100))}%`);
                    note.appendChild(document.createTextNode(" vs previous period"));
                } else {
                    note.textContent = v ? "new this period" : "no data either period";
                }
            } else if (isRate) {
                note.textContent = `${this.fmt(Math.round(v * rows.length))} of ${this.fmt(rows.length)} records`;
            } else {
                note.textContent = partial ? `of ${this.fmtValue(this.kpiValue(all, k, agg), money, true)} total` : (AGG_WORDS[agg] ?? "").toLowerCase();
            }
            if (typeof k.target === "number" && isFinite(k.target)) this.targetBar(card, v, k, isRate, money);
            else this.sparkline(card, rows, k, agg);
        });
    }

    private kpiValue(rows: Row[], k: KpiCfg, agg: string): number {
        if (agg === "rate") {
            if (!rows.length || !k.column) return 0;
            const col = k.column;
            return rows.filter(r => this.label(r.v[col]) === (k.match ?? "")).length / rows.length;
        }
        return this.agg(rows, k.column || undefined, agg);
    }

    private kpiName(agg: string, col: Col | undefined, match?: string): string {
        if (!col) return "Records";
        if (agg === "rate") return `% ${match ?? ""}`;
        if (agg === "distinct") return `${col.label} count`;
        return `${AGG_WORDS[agg] ?? "Total"} ${col.label}`;
    }

    // Progress towards a target, with an icon + label so status is never colour alone
    private targetBar(card: HTMLElement, v: number, k: KpiCfg, isRate: boolean, money: boolean): void {
        const below = (k.goal ?? "above") === "below";
        const t = isRate && (k.target ?? 0) > 1 ? (k.target ?? 0) / 100 : (k.target ?? 0);
        let state: keyof typeof STATUS;
        if (below) state = v <= t ? "good" : v <= t * 1.1 || (t === 0 && v === 0) ? "warning" : "critical";
        else state = v >= t ? "good" : v >= t * 0.9 ? "warning" : "critical";
        const s = STATUS[state];
        const wrap = this.el("div", "sd-target", card);
        const track = this.el("div", "sd-target-track", wrap);
        const fill = this.el("div", "sd-target-fill", track);
        const ratio = t > 0 ? Math.min(1, v / (below ? Math.max(t * 2, v) : t)) : (v > 0 ? 1 : 0);
        fill.style.width = `${Math.round(ratio * 100)}%`;
        fill.style.background = s.color;
        if (below && t > 0) { const mark = this.el("div", "sd-target-mark", track); mark.style.left = `${Math.round(Math.min(1, t / Math.max(t * 2, v)) * 100)}%`; }
        const line = this.el("div", "sd-target-text", wrap);
        const badge = this.el("span", "sd-status", line);
        const icon = this.el("span", "sd-status-icon", badge, s.icon);
        icon.style.background = s.color;
        icon.style.color = state === "warning" ? "#0b0b0b" : "#ffffff";
        badge.appendChild(document.createTextNode(s.label));
        line.appendChild(document.createTextNode(` · target ${below ? "≤" : "≥"} ${isRate ? this.fmtPct(t) : this.fmtValue(t, money, true)}`));
    }

    private sparkline(host: HTMLElement, rows: Row[], k: KpiCfg, agg: string): void {
        const dc = this.dateCol();
        if (!dc) return;
        const b = this.bucketize(rows, dc, "auto");
        if (b.buckets.length < 2) return;
        const vals = b.buckets.map(x => this.kpiValue(x.rows, k, agg));
        const w = 160, h = 32;
        const max = Math.max(...vals), min = Math.min(0, ...vals);
        const span = max - min || 1;
        const pts = vals.map((v, i) => `${((i / (vals.length - 1)) * (w - 4) + 2).toFixed(1)},${(h - 3 - ((v - min) / span) * (h - 6)).toFixed(1)}`);
        const svg = this.svg("svg", { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: "none", class: "sd-spark" }, host);
        this.svg("polyline", { points: pts.join(" "), fill: "none", stroke: this.single(), "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round", "vector-effect": "non-scaling-stroke" }, svg);
    }

    // --------------------------------------------------------------- cards

    private renderCard(grid: HTMLElement, card: CardCfg, index: number): void {
        const baseCol = this.findCol(card.col);
        if (!baseCol) return;
        // drill-down: when one value of the card's column is picked, show the drill column instead
        const drillCol = this.findCol(card.drill);
        const drilledKey = drillCol && card.type !== "line" && card.type !== "pivot" && card.type !== "stacked" ? this.only(baseCol.name) : "";
        const col = drilledKey && drillCol ? drillCol : baseCol;
        const view: CardCfg = drilledKey ? { ...card, col: col.name, title: undefined } : card;

        const wide = card.type === "line" || card.type === "stacked" || card.type === "pivot";
        const shell = this.el("div", wide ? "sd-card sd-wide" : "sd-card", grid);
        const head = this.el("div", "sd-card-head", shell);
        const titleBox = this.el("div", "sd-card-title", head, view.title || this.cardTitle(view));
        if (drillCol && card.type !== "line") {
            const crumbs = this.el("div", "sd-crumbs", titleBox);
            const all = this.el("button", drilledKey ? "sd-crumb sd-click" : "sd-crumb sd-on", crumbs, `All ${baseCol.label}`);
            if (drilledKey) {
                all.onclick = () => { delete this.sel[baseCol.name]; this.filtersChanged(); };
                this.el("span", "sd-crumb-sep", crumbs, "›");
                this.el("span", "sd-crumb sd-on", crumbs, drilledKey);
            } else {
                this.el("span", "sd-crumb-hint", crumbs, `click a value to see ${drillCol.label}`);
            }
        }
        const tools = this.el("div", "sd-card-tools", head);
        if (card.type === "line") {
            const seg = this.el("div", "sd-seg", tools);
            (["auto", "day", "week", "month"] as const).forEach(g => {
                const b = this.el("button", this.grain === g ? "sd-on" : "", seg, g[0].toUpperCase() + g.slice(1));
                b.onclick = () => { this.grain = g; this.render(); };
            });
        } else if (!drillCol) {
            this.el("div", "sd-card-hint", tools, card.type === "pivot" ? "Click a cell to filter" : "Click to filter");
        }
        if (this.panelOpen) {
            const hide = this.el("button", "sd-icon", tools, "✕");
            hide.title = "Hide this chart";
            hide.onclick = () => { this.layout.cards[index].hidden = true; this.layoutChanged(); };
        }
        switch (card.type) {
            case "bar": this.drawBar(shell, view, col); break;
            case "column": this.drawColumn(shell, view, col); break;
            case "donut": this.drawDonut(shell, view, col); break;
            case "line": this.drawLine(shell, view, col); break;
            case "stacked": this.drawStacked(shell, view, col); break;
            case "pivot": this.drawPivot(shell, view, col); break;
        }
    }

    private measureLabel(card: CardCfg): string {
        const vc = this.findCol(card.value);
        return vc ? `${AGG_WORDS[card.agg ?? "sum"] ?? "Total"} ${vc.label}` : "Records";
    }

    private cardTitle(card: CardCfg): string {
        const col = this.findCol(card.col);
        const m = this.measureLabel(card);
        if (card.type === "line") return `${m} over time`;
        if (card.type === "stacked" || card.type === "pivot") return `${m} by ${col?.label ?? ""} and ${this.findCol(card.split)?.label ?? "…"}`;
        return `${m} by ${col?.label ?? ""}`;
    }

    private measure(rows: Row[], card: CardCfg): number {
        return card.value ? this.agg(rows, card.value, card.agg ?? "sum") : rows.length;
    }

    private isMoney(card: CardCfg): boolean {
        const c = this.findCol(card.value);
        return !!c && !c.virtual;
    }

    private noData(host: HTMLElement): void { this.el("div", "sd-empty", host, "No data for these filters"); }

    private drawBar(card: HTMLElement, cfg: CardCfg, col: Col): void {
        const slices = this.fold(this.sliceBy(this.filterRows(col.name), col.name, cfg), col.order ? 99 : MAX_BARS);
        if (!slices.length) { this.noData(card); return; }
        const w = Math.max(240, card.clientWidth - 32);
        const labelW = Math.min(150, Math.round(w * 0.32)), valueW = 64, plotW = w - labelW - valueW;
        const rowH = 30, thick = 18;
        const svg = this.svg("svg", { width: w, height: slices.length * rowH, class: "sd-svg" }, card);
        const max = Math.max(...slices.map(s => s.value), 1);
        const total = slices.reduce((a, s) => a + s.value, 0);
        const money = this.isMoney(cfg);
        slices.forEach((s, i) => {
            const y = i * rowH;
            const g = this.markGroup(svg, col.name, s.key);
            this.svg("rect", { x: 0, y, width: w, height: rowH, fill: "transparent" }, g);
            this.svgText(g, labelW - 10, y + rowH / 2 + 4, this.clip(s.key, Math.floor(labelW / 7)), "sd-axis-label", "end");
            const len = Math.max(3, (Math.max(0, s.value) / max) * plotW);
            this.svg("path", { d: this.hBarPath(labelW, y + (rowH - thick) / 2, len, thick, true), fill: s.key === OTHER ? OTHER_COLOR : this.single() }, g);
            this.svgText(g, labelW + len + 6, y + rowH / 2 + 4, this.fmtValue(s.value, money, true), "sd-value-label");
            this.hover(g, s.key, [`${this.measureLabel(cfg)}: ${this.fmtValue(s.value, money, false)}`, `${this.pct(s.value, total)} of total`]);
            g.addEventListener("click", () => this.chartPick(col.name, s.key));
        });
    }

    private drawColumn(card: HTMLElement, cfg: CardCfg, col: Col): void {
        const slices = this.fold(this.sliceBy(this.filterRows(col.name), col.name, cfg), col.order ? 99 : 10);
        if (!slices.length) { this.noData(card); return; }
        const w = Math.max(240, card.clientWidth - 32), h = 240;
        const padL = 8, padT = 22, padB = 30;
        const ph = h - padT - padB, slot = (w - padL * 2) / slices.length;
        const bw = Math.min(44, slot * 0.62);
        const svg = this.svg("svg", { width: w, height: h, class: "sd-svg" }, card);
        const max = Math.max(...slices.map(s => s.value), 1);
        const total = slices.reduce((a, s) => a + s.value, 0);
        const money = this.isMoney(cfg);
        this.svg("line", { x1: padL, x2: w - padL, y1: padT + ph, y2: padT + ph, class: "sd-baseline" }, svg);
        slices.forEach((s, i) => {
            const x = padL + i * slot;
            const g = this.markGroup(svg, col.name, s.key);
            this.svg("rect", { x, y: 0, width: slot, height: h, fill: "transparent" }, g);
            const len = Math.max(3, (Math.max(0, s.value) / max) * ph);
            const bx = x + (slot - bw) / 2;
            this.svg("path", { d: this.vBarPath(bx, padT + ph, bw, len), fill: s.key === OTHER ? OTHER_COLOR : this.single() }, g);
            this.svgText(g, x + slot / 2, padT + ph - len - 6, this.fmtValue(s.value, money, true), "sd-value-label", "middle");
            this.svgText(g, x + slot / 2, h - 10, this.clip(s.key, Math.max(3, Math.floor(slot / 7))), "sd-axis-label", "middle");
            this.hover(g, s.key, [`${this.measureLabel(cfg)}: ${this.fmtValue(s.value, money, false)}`, `${this.pct(s.value, total)} of total`]);
            g.addEventListener("click", () => this.chartPick(col.name, s.key));
        });
    }

    private drawDonut(card: HTMLElement, cfg: CardCfg, col: Col): void {
        const slices = this.fold(this.sliceBy(this.filterRows(col.name), col.name, cfg), MAX_SLICES);
        if (!slices.length) { this.noData(card); return; }
        const wrap = this.el("div", "sd-donut", card);
        const R = 86, r = 56, cx = 90, cy = 90;
        const svg = this.svg("svg", { width: 180, height: 180, class: "sd-svg" }, wrap);
        const total = slices.reduce((a, s) => a + Math.max(0, s.value), 0) || 1;
        const money = this.isMoney(cfg);
        const legend = this.el("div", "sd-legend", wrap);
        let a0 = -Math.PI / 2;
        slices.forEach(s => {
            const a1 = a0 + (Math.max(0, s.value) / total) * Math.PI * 2;
            const color = this.catColor(col.name, s.key);
            const g = this.markGroup(svg, col.name, s.key);
            this.svg("path", { d: this.arcPath(cx, cy, R, r, a0, a1), fill: color, style: "stroke: var(--sd-surface); stroke-width: 2px" }, g);
            this.hover(g, s.key, [`${this.measureLabel(cfg)}: ${this.fmtValue(s.value, money, false)}`, `${this.pct(s.value, total)} of total`]);
            g.addEventListener("click", () => this.chartPick(col.name, s.key));
            this.legendItem(legend, col.name, s.key, color, `${this.fmtValue(s.value, money, true)} · ${this.pct(s.value, total)}`, () => this.chartPick(col.name, s.key));
            a0 = a1;
        });
        this.svgText(svg, cx, cy + 2, this.fmtValue(total, money, true), "sd-center-value", "middle");
        this.svgText(svg, cx, cy + 20, cfg.value ? "total" : "records", "sd-center-label", "middle");
    }

    private drawLine(card: HTMLElement, cfg: CardCfg, col: Col): void {
        const rows = this.filtered.filter(r => r.v[col.name] instanceof Date);
        if (!rows.length) { this.noData(card); return; }
        const { unit, buckets } = this.bucketize(rows, col.name, this.grain);
        const vals = buckets.map(b => this.measure(b.rows, cfg));
        const money = this.isMoney(cfg);

        // previous period, lined up bucket by bucket
        const prevWin = this.previousWindow();
        let prevVals: number[] | null = null;
        if (prevWin) {
            const shift = (this.currentWindow()?.from.getTime() ?? 0) - prevWin.from.getTime();
            const prevRows = this.filterRows("", prevWin).filter(r => r.v[col.name] instanceof Date);
            prevVals = buckets.map(b => {
                const from = b.d.getTime() - shift, to = this.nextBucket(b.d, unit).getTime() - shift;
                return this.measure(prevRows.filter(r => { const t = (r.v[col.name] as Date).getTime(); return t >= from && t < to; }), cfg);
            });
        }

        const w = Math.max(280, card.clientWidth - 32), h = 230;
        const padL = 56, padR = 16, padT = 12, padB = 28;
        const pw = w - padL - padR, ph = h - padT - padB;
        const hi = Math.max(...vals, ...(prevVals ?? []), 1);
        const step = this.niceStep(hi / 4, money);
        const count = Math.max(1, Math.ceil(hi / step));
        const top = step * count;
        if (prevVals) {
            const legend = this.el("div", "sd-legend sd-legend-row", card);
            this.legendLine(legend, "This period", this.single(), false);
            this.legendLine(legend, "Previous period", "var(--sd-muted)", true);
        }
        const svg = this.svg("svg", { width: w, height: h, class: "sd-svg" }, card);
        const last = vals.length - 1;
        const xAt = (i: number) => padL + (buckets.length === 1 ? pw / 2 : (i / last) * pw);
        const yAt = (v: number) => padT + ph - (Math.max(0, v) / top) * ph;
        for (let t = 0; t <= count; t++) {
            const y = yAt(step * t);
            this.svg("line", { x1: padL, x2: w - padR, y1: y, y2: y, class: t === 0 ? "sd-baseline" : "sd-grid" }, svg);
            this.svgText(svg, padL - 8, y + 4, this.fmtValue(step * t, money, true), "sd-tick", "end");
        }
        const every = Math.max(1, Math.ceil(buckets.length / Math.max(2, Math.floor(pw / 90))));
        buckets.forEach((b, i) => { if (i % every === 0) this.svgText(svg, xAt(i), h - 8, this.bucketLabel(b.d, unit, true), "sd-tick", "middle"); });

        const color = this.single();
        const pts = vals.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`);
        if (prevVals && buckets.length > 1) {
            const pp = prevVals.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`);
            this.svg("path", { d: `M${pp.join(" L")}`, fill: "none", class: "sd-prev-line" }, svg);
        }
        if (buckets.length > 1) {
            this.svg("path", { d: `M${xAt(0)},${yAt(0)} L${pts.join(" L")} L${xAt(last)},${yAt(0)} Z`, fill: color, opacity: 0.1 }, svg);
            this.svg("path", { d: `M${pts.join(" L")}`, fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }, svg);
        }
        this.svg("circle", { r: 4, cx: xAt(last), cy: yAt(vals[last]), fill: color, style: "stroke: var(--sd-surface); stroke-width: 2px" }, svg);
        const brush = this.svg("rect", { y: padT, height: ph, class: "sd-brush", visibility: "hidden" }, svg);
        const cross = this.svg("line", { y1: padT, y2: padT + ph, class: "sd-cross", visibility: "hidden" }, svg);
        const dot = this.svg("circle", { r: 5, fill: color, style: "stroke: var(--sd-surface); stroke-width: 2px", visibility: "hidden" }, svg);
        const hit = this.svg("rect", { x: padL, y: padT, width: pw, height: ph, fill: "transparent", class: "sd-hit" }, svg);

        const localX = (e: PointerEvent) => Math.max(padL, Math.min(padL + pw, e.clientX - svg.getBoundingClientRect().left));
        const indexAt = (x: number) => buckets.length === 1 ? 0 : Math.max(0, Math.min(last, Math.round(((x - padL) / pw) * last)));
        let dragX: number | null = null;
        hit.addEventListener("pointerdown", e => {
            dragX = localX(e);
            try { hit.setPointerCapture(e.pointerId); } catch { /* not supported */ }
        });
        hit.addEventListener("pointermove", e => {
            const x = localX(e);
            if (dragX !== null && Math.abs(x - dragX) > 4) {
                brush.setAttribute("x", String(Math.min(x, dragX)));
                brush.setAttribute("width", String(Math.abs(x - dragX)));
                brush.setAttribute("visibility", "visible");
                this.hideTip();
                return;
            }
            const i = indexAt(x);
            cross.setAttribute("x1", String(xAt(i))); cross.setAttribute("x2", String(xAt(i)));
            cross.setAttribute("visibility", "visible");
            dot.setAttribute("cx", String(xAt(i))); dot.setAttribute("cy", String(yAt(vals[i])));
            dot.setAttribute("visibility", "visible");
            const lines = [`${this.measureLabel(cfg)}: ${this.fmtValue(vals[i], money, false)}`];
            if (prevVals) lines.push(`Previous period: ${this.fmtValue(prevVals[i], money, false)}`);
            lines.push("Drag across the chart to zoom in");
            this.showTip(e, this.bucketLabel(buckets[i].d, unit, false), lines);
        });
        hit.addEventListener("pointerup", e => {
            if (dragX === null) return;
            const x = localX(e);
            const a = Math.min(x, dragX), b = Math.max(x, dragX);
            dragX = null;
            brush.setAttribute("visibility", "hidden");
            if (b - a < 6) return;
            const i0 = indexAt(a), i1 = indexAt(b);
            this.range = "custom";
            this.customFrom = buckets[i0].d;
            this.customTo = this.nextBucket(buckets[i1].d, unit);
            this.filtersChanged();
        });
        hit.addEventListener("pointerleave", () => {
            if (dragX !== null) return;
            cross.setAttribute("visibility", "hidden");
            dot.setAttribute("visibility", "hidden");
            this.hideTip();
        });
    }

    private drawStacked(card: HTMLElement, cfg: CardCfg, col: Col): void {
        const split = this.findCol(cfg.split);
        if (!split) { this.el("div", "sd-empty", card, "Choose a second column in Customize"); return; }
        const rows = this.filterRows(col.name);
        const cats = this.fold(this.sliceBy(rows, col.name, cfg), col.order ? 99 : MAX_BARS);
        if (!cats.length) { this.noData(card); return; }
        const segKeys = this.segmentKeys(split.name);
        const segOf = (r: Row) => { const k = this.label(r.v[split.name]); return segKeys.includes(k) ? k : OTHER; };
        const keys = [...segKeys, OTHER];
        const money = this.isMoney(cfg);

        const legend = this.el("div", "sd-legend sd-legend-row", card);
        keys.forEach(k => {
            if (!rows.some(r => segOf(r) === k)) return;
            this.legendItem(legend, split.name, k, this.catColor(split.name, k), "", () => this.chartPick(split.name, k));
        });

        const w = Math.max(260, card.clientWidth - 32);
        const labelW = Math.min(150, Math.round(w * 0.28)), valueW = 64, plotW = w - labelW - valueW;
        const rowH = 32, thick = 20;
        const svg = this.svg("svg", { width: w, height: cats.length * rowH, class: "sd-svg" }, card);
        const catKeys = cats.map(c => c.key).filter(k => k !== OTHER);
        const rowsFor = (key: string) => rows.filter(r => { const k = this.label(r.v[col.name]); return key === OTHER ? !catKeys.includes(k) : k === key; });
        const max = Math.max(...cats.map(c => c.value), 1);
        cats.forEach((c, i) => {
            const y = i * rowH;
            const inRow = rowsFor(c.key);
            this.svgText(svg, labelW - 10, y + rowH / 2 + 4, this.clip(c.key, Math.floor(labelW / 7)), "sd-axis-label", "end");
            let x = labelW;
            const parts = keys.map(k => ({ k, v: this.measure(inRow.filter(r => segOf(r) === k), cfg) })).filter(p => p.v > 0);
            parts.forEach((p, j) => {
                const len = (p.v / max) * plotW;
                const lastPart = j === parts.length - 1;
                const g = this.svg("g", { class: c.key === OTHER || p.k === OTHER ? "sd-mark" : "sd-mark sd-click" }, svg);
                if (this.dimmed(col.name, c.key) || this.dimmed(split.name, p.k)) g.setAttribute("opacity", "0.35");
                const gap = lastPart ? 0 : 2;
                this.svg("path", { d: this.hBarPath(x, y + (rowH - thick) / 2, Math.max(1, len - gap), thick, lastPart), fill: this.catColor(split.name, p.k) }, g);
                this.hover(g, `${c.key} · ${p.k}`, [`${this.measureLabel(cfg)}: ${this.fmtValue(p.v, money, false)}`, `${this.pct(p.v, c.value)} of ${c.key}`]);
                g.addEventListener("click", () => this.chartPick(col.name, c.key, split.name, p.k));
                x += len;
            });
            this.svgText(svg, x + 6, y + rowH / 2 + 4, this.fmtValue(c.value, money, true), "sd-value-label");
        });
    }

    private drawPivot(card: HTMLElement, cfg: CardCfg, col: Col): void {
        const split = this.findCol(cfg.split);
        if (!split) { this.el("div", "sd-empty", card, "Choose a second column in Customize"); return; }
        const rows = this.filterRows();
        const rowSlices = this.fold(this.sliceBy(rows, col.name, cfg), col.order ? 99 : 10);
        if (!rowSlices.length) { this.noData(card); return; }
        const colSlices = this.fold(this.sliceBy(rows, split.name, cfg), split.order ? 99 : MAX_SEGMENTS + 1);
        const rk = rowSlices.map(s => s.key).filter(k => k !== OTHER);
        const ck = colSlices.map(s => s.key).filter(k => k !== OTHER);
        const bucketRow = (r: Row) => { const k = this.label(r.v[col.name]); return rk.includes(k) ? k : OTHER; };
        const bucketCol = (r: Row) => { const k = this.label(r.v[split.name]); return ck.includes(k) ? k : OTHER; };
        const cells: Record<string, Row[]> = {};
        rows.forEach(r => { const key = bucketRow(r) + NONE + bucketCol(r); (cells[key] = cells[key] ?? []).push(r); });
        const values: number[][] = rowSlices.map(rs => colSlices.map(cs => this.measure(cells[rs.key + NONE + cs.key] ?? [], cfg)));
        const max = Math.max(1, ...values.map(r => Math.max(...r)));
        const money = this.isMoney(cfg);

        const wrap = this.el("div", "sd-table-wrap", card);
        const t = this.el("table", "sd-pivot", wrap);
        const hr = this.el("tr", "", this.el("thead", "", t));
        this.el("th", "", hr, `${col.label} \\ ${split.label}`);
        colSlices.forEach(cs => this.el("th", "sd-num", hr, cs.key));
        this.el("th", "sd-num", hr, "Total");
        const tb = this.el("tbody", "", t);
        rowSlices.forEach((rs, i) => {
            const tr = this.el("tr", "", tb);
            this.el("th", "", tr, rs.key);
            colSlices.forEach((cs, j) => {
                const v = values[i][j];
                const td = this.el("td", "sd-num sd-heat", tr, v ? this.fmtValue(v, money, true) : "–");
                const a = v > 0 ? 0.08 + 0.82 * (v / max) : 0;
                td.style.background = `color-mix(in srgb, ${this.single()} ${Math.round(a * 100)}%, transparent)`;
                if (a > 0.55) td.classList.add("sd-heat-strong");
                if (this.only(col.name) === rs.key && this.only(split.name) === cs.key) td.classList.add("sd-picked-cell");
                if (rs.key !== OTHER && cs.key !== OTHER) {
                    td.classList.add("sd-click");
                    td.onclick = () => this.chartPick(col.name, rs.key, split.name, cs.key);
                }
                td.onmousemove = e => this.showTip(e, `${rs.key} · ${cs.key}`, [`${this.measureLabel(cfg)}: ${this.fmtValue(v, money, false)}`]);
                td.onmouseleave = () => this.hideTip();
            });
            this.el("td", "sd-num sd-total", tr, this.fmtValue(rs.value, money, true));
        });
    }

    // ---------------------------------------------------------------- table

    private ruleHit(r: Row, rule: RuleCfg): boolean {
        const v = r.v[rule.column];
        if (v === null || v === undefined || v === "") return false;
        if (rule.op === "contains") return this.label(v).toLowerCase().includes(rule.value.toLowerCase());
        let a: number | string, b: number | string;
        if (typeof v === "number") { a = v; b = Number(rule.value); if (!isFinite(b)) return false; }
        else if (v instanceof Date) { a = v.getTime(); const d = this.toDate(rule.value); if (!d) return false; b = d.getTime(); }
        else { a = v.toLowerCase(); b = rule.value.toLowerCase(); }
        switch (rule.op) {
            case ">": return a > b;
            case ">=": return a >= b;
            case "<": return a < b;
            case "<=": return a <= b;
            case "=": return a === b;
            case "!=": return a !== b;
            default: return false;
        }
    }

    private ruleText(rule: RuleCfg): string {
        const op = OPS.find(o => o[0] === rule.op)?.[1] ?? rule.op;
        return `${this.findCol(rule.column)?.label ?? rule.column} ${op} ${rule.value}`;
    }

    private renderTable(host: HTMLElement): void {
        const cols = this.layout.table.map(n => this.findCol(n)).filter((c): c is Col => !!c);
        const rules = this.layout.highlights.filter(h => this.findCol(h.column));
        const flagged = (r: Row) => rules.filter(h => this.ruleHit(r, h));
        const card = this.el("div", "sd-card", host);
        const head = this.el("div", "sd-card-head", card);
        const title = this.el("div", "sd-card-title", head, "Records");
        if (rules.length) {
            const n = this.filtered.filter(r => flagged(r).length > 0).length;
            this.el("span", "sd-flag-count", title, `${this.fmt(n)} highlighted`);
        }
        const tools = this.el("div", "sd-card-tools", head);
        const colsBtn = this.el("button", this.colMenuOpen ? "sd-btn sd-small sd-on" : "sd-btn sd-small", tools, "Columns");
        colsBtn.onclick = () => { this.colMenuOpen = !this.colMenuOpen; this.render(); };
        const exportBtn = this.el("button", "sd-btn sd-small", tools, "Export");
        exportBtn.onclick = () => this.exportRows(cols);

        if (this.colMenuOpen) {
            const menu = this.el("div", "sd-colmenu", card);
            this.cols.forEach(c => {
                const lab = this.el("label", "sd-check", menu);
                const cb = this.el("input", "", lab);
                cb.type = "checkbox";
                cb.checked = this.layout.table.includes(c.name);
                lab.appendChild(document.createTextNode(c.label));
                cb.onchange = () => {
                    const set = new Set(this.layout.table);
                    if (cb.checked) set.add(c.name); else set.delete(c.name);
                    this.layout.table = this.cols.map(x => x.name).filter(n => set.has(n));
                    this.layoutChanged();
                };
            });
        }

        // details of the selected row
        const picked = this.detailsOpen ? this.rows.find(r => r.id === this.selectedId) : undefined;
        if (picked) {
            const box = this.el("div", "sd-details", card);
            const dh = this.el("div", "sd-details-head", box);
            this.el("div", "sd-card-title", dh, "Record details");
            const close = this.el("button", "sd-icon", dh, "✕");
            close.title = "Close details";
            close.onclick = () => { this.detailsOpen = false; this.render(); };
            const dl = this.el("dl", "sd-dl", box);
            this.cols.forEach(c => {
                const d = this.el("div", "", dl);
                this.el("dt", "", d, c.label);
                this.el("dd", "", d, this.display(picked.v[c.name], c) || "–");
            });
            const hits = flagged(picked);
            if (hits.length) this.el("div", "sd-details-flag", box, `Highlighted: ${hits.map(h => this.ruleText(h)).join("; ")}`);
        }
        if (!cols.length) { this.el("div", "sd-empty", card, "Pick columns to show with Columns"); return; }

        const rows = this.filtered.slice();
        const sc = this.findCol(this.sortCol);
        if (sc) rows.sort((a, b) => this.compare(a.v[sc.name], b.v[sc.name]) * this.sortDir);
        const per = Math.max(5, this.context.parameters.RowsPerPage.raw ?? 10);
        const pages = Math.max(1, Math.ceil(rows.length / per));
        this.page = Math.min(this.page, pages - 1);
        const slice = rows.slice(this.page * per, this.page * per + per);

        const pillCols = new Set<string>();
        this.layout.cards.forEach(c => {
            if (c.hidden) return;
            if (c.type === "donut" && c.col) pillCols.add(c.col);
            if (c.type === "stacked" && c.split) pillCols.add(c.split);
        });
        const maxOf: Record<string, number> = {};
        cols.filter(c => c.kind === "number").forEach(c => {
            maxOf[c.name] = Math.max(0, ...this.filtered.map(r => Math.abs(typeof r.v[c.name] === "number" ? r.v[c.name] as number : 0)));
        });

        const wrap = this.el("div", "sd-table-wrap", card);
        const table = this.el("table", "sd-table", wrap);
        const hr = this.el("tr", "", this.el("thead", "", table));
        cols.forEach(c => {
            const th = this.el("th", c.kind === "number" ? "sd-num" : "", hr, c.label);
            if (this.sortCol === c.name) this.el("span", "sd-sort", th, this.sortDir === 1 ? " ▲" : " ▼");
            th.onclick = () => {
                if (this.sortCol === c.name) this.sortDir = -this.sortDir; else { this.sortCol = c.name; this.sortDir = 1; }
                this.render();
            };
        });
        const tb = this.el("tbody", "", table);
        slice.forEach(r => {
            const hits = rules.length ? flagged(r) : [];
            const cls = [r.id === this.selectedId ? "sd-picked" : "", hits.length ? "sd-flag" : ""].filter(Boolean).join(" ");
            const tr = this.el("tr", cls, tb);
            if (hits.length) tr.title = `Highlighted: ${hits.map(h => this.ruleText(h)).join("; ")}`;
            cols.forEach((c, ci) => {
                const v = r.v[c.name];
                const text = this.display(v, c);
                let td: HTMLTableCellElement;
                if (pillCols.has(c.name) && text) {
                    td = this.el("td", "", tr);
                    const pill = this.el("span", "sd-pill", td);
                    const dot = this.el("i", "", pill);
                    dot.style.background = this.catColor(c.name, this.label(v));
                    pill.appendChild(document.createTextNode(text));
                } else if (c.kind === "number" && typeof v === "number" && maxOf[c.name] > 0) {
                    td = this.el("td", "sd-num sd-databar", tr, text);
                    td.style.setProperty("--sd-bar", `${Math.round((Math.abs(v) / maxOf[c.name]) * 100)}%`);
                } else {
                    td = this.el("td", c.kind === "number" ? "sd-num" : "", tr, text);
                }
                if (ci === 0 && hits.length) td.classList.add("sd-flag-cell");
            });
            tr.onclick = () => this.selectRow(r);
        });
        if (!slice.length) {
            const td = this.el("td", "sd-empty", this.el("tr", "", tb), "No records match these filters");
            td.colSpan = cols.length;
        }
        const foot = this.el("div", "sd-pager", card);
        const a = rows.length ? this.page * per + 1 : 0, b = Math.min(rows.length, this.page * per + per);
        this.el("span", "", foot, `${this.fmt(a)}–${this.fmt(b)} of ${this.fmt(rows.length)}`);
        const prev = this.el("button", "sd-btn sd-small", foot, "‹ Prev");
        const next = this.el("button", "sd-btn sd-small", foot, "Next ›");
        prev.disabled = this.page === 0;
        next.disabled = this.page >= pages - 1;
        prev.onclick = () => { this.page--; this.render(); };
        next.onclick = () => { this.page++; this.render(); };
    }

    private rowObject(r: Row, cols: Col[]): Record<string, unknown> {
        const o: Record<string, unknown> = {};
        cols.forEach(c => { const v = r.v[c.name]; o[c.label] = v instanceof Date ? v.toISOString() : v; });
        return o;
    }

    private selectRow(r: Row): void {
        if (this.selectedId === r.id && this.detailsOpen) { this.detailsOpen = false; this.render(); return; }
        this.selectedId = r.id;
        this.detailsOpen = true;
        this.selectedJson = JSON.stringify({ ...this.rowObject(r, this.cols), RecordId: r.id });
        try { this.ds?.setSelectedRecordIds([r.id]); } catch { /* not supported in every host */ }
        this.render();
        this.notify();
        this.fireLater("OnRowSelect");
    }

    private exportRows(cols: Col[]): void {
        const use = cols.length ? cols : this.cols;
        this.exportJson = JSON.stringify(this.filtered.map(r => this.rowObject(r, use)));
        this.notify();
        this.fireLater("OnExport");
        if (this.context.parameters.ExportDownload.raw === false) return;
        const esc = (s: string) => /[",\r\n]/.test(s) ? `"${s.replace(/"/g, "\"\"")}"` : s;
        const lines = [use.map(c => esc(c.label)).join(",")];
        this.filtered.forEach(r => lines.push(use.map(c => {
            const v = r.v[c.name];
            return esc(v instanceof Date ? v.toISOString().slice(0, 10) : v === null ? "" : String(v));
        }).join(",")));
        try {
            const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${(this.titleEl.textContent || "dashboard").replace(/[^\w-]+/g, "_")}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            this.timers.push(window.setTimeout(() => URL.revokeObjectURL(url), 2000));
        } catch { /* downloads blocked here; OnExport still has ExportJson */ }
    }

    // ------------------------------------------------------------ customize

    private renderPanel(): void {
        this.panel.replaceChildren();
        this.panel.classList.toggle("sd-hidden", !this.panelOpen);
        if (!this.panelOpen) return;
        const L = this.layout;
        const textCols = this.textCols(), numCols = this.numCols(), dateCols = this.dateCols();
        const pairs = (cs: Col[]) => cs.map(c => [c.name, c.label] as [string, string]);

        // ---- charts
        const sec1 = this.section("Charts");
        L.cards.forEach((card, i) => {
            const row = this.el("div", card.hidden ? "sd-prow sd-off" : "sd-prow", sec1);
            const type = this.select(row, CHART_NAMES.map(([v, t]) => [v, t]), card.type, "Chart type");
            type.onchange = () => {
                const t = type.value as ChartType;
                card.type = t;
                if (t === "line") card.col = dateCols[0]?.name ?? card.col;
                else if (!textCols.some(c => c.name === card.col)) card.col = textCols[0]?.name ?? "";
                if ((t === "stacked" || t === "pivot") && !card.split) card.split = textCols.find(c => c.name !== card.col)?.name ?? "";
                delete card.title;
                this.layoutChanged();
            };
            const colSel = this.select(row, pairs(card.type === "line" ? dateCols : textCols), card.col ?? "", "Column");
            colSel.onchange = () => { card.col = colSel.value; delete card.title; this.layoutChanged(); };
            if (card.type === "stacked" || card.type === "pivot") {
                this.el("span", "sd-pby", row, "by");
                const sp = this.select(row, pairs(textCols.filter(c => c.name !== card.col)), card.split ?? "", "Split by");
                sp.onchange = () => { card.split = sp.value; delete card.title; this.layoutChanged(); };
            }
            const mChoices: [string, string][] = [["count|", "Count of records"]];
            numCols.forEach(c => { mChoices.push([`sum|${c.name}`, `Sum of ${c.label}`]); mChoices.push([`avg|${c.name}`, `Average of ${c.label}`]); });
            const ms = this.select(row, mChoices, card.value ? `${card.agg ?? "sum"}|${card.value}` : "count|", "Measure");
            ms.onchange = () => {
                const [agg, col] = ms.value.split("|");
                card.agg = col ? agg : "count"; card.value = col || "";
                delete card.title;
                this.layoutChanged();
            };
            if (card.type === "bar" || card.type === "column" || card.type === "donut") {
                const dr = this.select(row, [["", "No drill-down"], ...pairs(textCols.filter(c => c.name !== card.col)).map(([v, t]) => [v, `Drill into ${t}`] as [string, string])], card.drill ?? "", "Drill-down");
                dr.onchange = () => { card.drill = dr.value || undefined; this.layoutChanged(); };
            }
            const tools = this.el("span", "sd-ptools", row);
            this.iconBtn(tools, "↑", "Move up", i === 0, () => { L.cards.splice(i - 1, 0, L.cards.splice(i, 1)[0]); this.layoutChanged(); });
            this.iconBtn(tools, "↓", "Move down", i === L.cards.length - 1, () => { L.cards.splice(i + 1, 0, L.cards.splice(i, 1)[0]); this.layoutChanged(); });
            this.iconBtn(tools, card.hidden ? "Show" : "Hide", card.hidden ? "Show this chart" : "Hide this chart", false, () => { card.hidden = !card.hidden; this.layoutChanged(); });
            this.iconBtn(tools, "✕", "Remove", false, () => { L.cards.splice(i, 1); this.layoutChanged(); });
        });
        const add = this.el("button", "sd-btn sd-small", sec1, "+ Add chart");
        add.disabled = textCols.length === 0 && dateCols.length === 0;
        add.onclick = () => {
            L.cards.push(textCols.length ? { type: "bar", col: textCols[0].name, value: "", agg: "count" } : { type: "line", col: dateCols[0].name, value: "", agg: "count" });
            this.layoutChanged();
        };

        // ---- KPIs
        const sec2 = this.section("KPI cards");
        const kChoices: [string, string][] = [["count||", "Count of records"]];
        numCols.forEach(c => ["sum", "avg", "min", "max"].forEach(a => kChoices.push([`${a}|${c.name}|`, `${AGG_WORDS[a]} ${c.label}`])));
        textCols.forEach(c => {
            kChoices.push([`distinct|${c.name}|`, `Distinct ${c.label}`]);
            kChoices.push([`top|${c.name}|`, `Top ${c.label}`]);
            if (this.distinctCount(c.name) <= 8) this.countBy(this.rows, c.name).forEach(v => kChoices.push([`rate|${c.name}|${v.key}`, `% ${c.label} = ${v.key}`]));
        });
        L.kpis.forEach((k, i) => {
            const row = this.el("div", "sd-prow", sec2);
            const s = this.select(row, kChoices, `${k.agg ?? "count"}|${k.column ?? ""}|${k.agg === "rate" ? k.match ?? "" : ""}`, "KPI");
            s.onchange = () => {
                const [a, c, m] = s.value.split("|");
                k.agg = a; k.column = c; k.match = a === "rate" ? m : undefined; delete k.label;
                this.layoutChanged();
            };
            const name = this.el("input", "sd-pinput", row);
            name.placeholder = "Label (optional)";
            name.value = k.label ?? "";
            name.onchange = () => { k.label = name.value.trim() || undefined; this.layoutChanged(); };
            const goal = this.select(row, [["", "No target"], ["above", "Target at least"], ["below", "Target at most"]], typeof k.target === "number" ? k.goal ?? "above" : "", "Target");
            const target = this.el("input", "sd-pinput sd-pnum", row);
            target.type = "number";
            target.placeholder = k.agg === "rate" ? "e.g. 80 (%)" : "Target";
            if (typeof k.target === "number") target.value = String(k.target); else target.classList.add("sd-hidden");
            goal.onchange = () => {
                if (!goal.value) { delete k.target; delete k.goal; } else { k.goal = goal.value; if (typeof k.target !== "number") k.target = 0; }
                this.layoutChanged();
            };
            target.onchange = () => { const n = Number(target.value); if (isFinite(n)) { k.target = n; this.layoutChanged(); } };
            const tools = this.el("span", "sd-ptools", row);
            this.iconBtn(tools, "✕", "Remove", false, () => { L.kpis.splice(i, 1); this.layoutChanged(); });
        });
        const addK = this.el("button", "sd-btn sd-small", sec2, "+ Add KPI");
        addK.disabled = L.kpis.length >= 6;
        addK.onclick = () => { L.kpis.push({ agg: "count" }); this.layoutChanged(); };

        // ---- filters
        const sec3 = this.section("Filter dropdowns");
        const list = this.el("div", "sd-checks", sec3);
        [...textCols, ...numCols].forEach(c => {
            const lab = this.el("label", "sd-check", list);
            const cb = this.el("input", "", lab);
            cb.type = "checkbox";
            cb.checked = L.filters.includes(c.name);
            lab.appendChild(document.createTextNode(c.kind === "number" ? `${c.label} (range)` : c.label));
            cb.onchange = () => {
                const set = new Set(L.filters);
                if (cb.checked) set.add(c.name); else { set.delete(c.name); delete this.sel[c.name]; delete this.nums[c.name]; }
                L.filters = this.cols.map(x => x.name).filter(n => set.has(n));
                this.layoutChanged();
            };
        });

        // ---- highlight rules
        const sec4 = this.section("Highlight rows");
        L.highlights.forEach((h, i) => {
            const row = this.el("div", "sd-prow", sec4);
            const c = this.select(row, pairs(this.cols), h.column, "Column");
            c.onchange = () => { h.column = c.value; this.layoutChanged(); };
            const op = this.select(row, OPS, h.op, "Rule");
            op.onchange = () => { h.op = op.value; this.layoutChanged(); };
            const val = this.el("input", "sd-pinput", row);
            val.placeholder = "Value";
            val.value = h.value;
            val.onchange = () => { h.value = val.value.trim(); this.layoutChanged(); };
            const tools = this.el("span", "sd-ptools", row);
            this.iconBtn(tools, "✕", "Remove", false, () => { L.highlights.splice(i, 1); this.layoutChanged(); });
        });
        const addH = this.el("button", "sd-btn sd-small", sec4, "+ Add rule");
        addH.onclick = () => {
            const n = numCols.find(c => !c.virtual) ?? numCols[0];
            L.highlights.push(n ? { column: n.name, op: ">", value: String(Math.round(this.agg(this.rows, n.name, "avg"))) } : { column: this.cols[0].name, op: "=", value: "" });
            this.layoutChanged();
        };

        // ---- views + options
        const sec5 = this.section("Saved views and options");
        if (L.views.length) {
            L.views.forEach((v, i) => {
                const row = this.el("div", "sd-prow", sec5);
                this.el("span", "sd-pview", row, v.name);
                const tools = this.el("span", "sd-ptools", row);
                this.iconBtn(tools, "↑", "Move up", i === 0, () => { L.views.splice(i - 1, 0, L.views.splice(i, 1)[0]); this.layoutChanged(); });
                this.iconBtn(tools, "✕", "Delete view", false, () => { L.views.splice(i, 1); if (this.activeView === v.name) this.activeView = ""; this.layoutChanged(); });
            });
        } else {
            this.el("div", "sd-pop-note", sec5, "No saved views yet. Set some filters, then use + Save view above the filters.");
        }
        const opt = this.el("label", "sd-check", sec5);
        const ins = this.el("input", "", opt);
        ins.type = "checkbox";
        ins.checked = L.insights;
        opt.appendChild(document.createTextNode("Show insights"));
        ins.onchange = () => { L.insights = ins.checked; this.layoutChanged(); };

        const foot = this.el("div", "sd-pfoot", this.panel);
        const reset = this.el("button", "sd-btn sd-small", foot, "Reset to automatic");
        reset.onclick = () => { this.layout = this.buildLayout({ currency: this.cfg.currency, calc: this.cfg.calc, ageFrom: this.cfg.ageFrom, dueColumn: this.cfg.dueColumn }); this.layoutChanged(); };
        const done = this.el("button", "sd-btn sd-small sd-primary", foot, "Done");
        done.onclick = () => { this.panelOpen = false; this.render(); };
    }

    private section(title: string): HTMLDivElement {
        const sec = this.el("div", "sd-psec", this.panel);
        this.el("div", "sd-ptitle", sec, title);
        return sec;
    }

    private select(host: HTMLElement, choices: [string, string][], value: string, title: string): HTMLSelectElement {
        const s = this.el("select", "sd-select sd-small", host);
        s.title = title;
        choices.forEach(([v, t]) => { const o = this.el("option", "", s, t); o.value = v; });
        if (!choices.some(([v]) => v === value) && value) { const o = this.el("option", "", s, value); o.value = value; }
        s.value = value;
        return s;
    }

    private iconBtn(host: HTMLElement, text: string, title: string, disabled: boolean, onClick: () => void): void {
        const b = this.el("button", "sd-icon", host, text);
        b.title = title;
        b.setAttribute("aria-label", title);
        b.disabled = disabled;
        b.onclick = onClick;
    }

    // =========================================================== helpers

    private markGroup(svg: SVGElement, col: string, key: string): SVGElement {
        const g = this.svg("g", { class: key === OTHER ? "sd-mark" : "sd-mark sd-click" }, svg);
        if (this.dimmed(col, key)) g.setAttribute("opacity", "0.35");
        return g;
    }

    private hover(target: Element, title: string, lines: string[]): void {
        target.addEventListener("mousemove", e => this.showTip(e as MouseEvent, title, lines));
        target.addEventListener("mouseleave", () => this.hideTip());
    }

    private legendItem(host: HTMLElement, col: string, key: string, color: string, value: string, onClick: () => void): void {
        const item = this.el("div", key === OTHER ? "sd-leg" : "sd-leg sd-click", host);
        if (this.dimmed(col, key)) item.classList.add("sd-dim");
        const sw = this.el("span", "sd-swatch", item); sw.style.background = color;
        this.el("span", "sd-leg-name", item, key);
        if (value) this.el("span", "sd-leg-val", item, value);
        if (key !== OTHER) item.onclick = onClick;
    }

    private legendLine(host: HTMLElement, name: string, color: string, dashed: boolean): void {
        const item = this.el("div", "sd-leg", host);
        const sw = this.el("span", dashed ? "sd-swatch-line sd-dashed" : "sd-swatch-line", item);
        sw.style.borderColor = color;
        this.el("span", "sd-leg-name", item, name);
    }

    private orderIndex(col: Col, key: string): number {
        const i = col.order ? col.order.indexOf(key) : -1;
        return i < 0 ? 999 : i;
    }

    private countBy(rows: Row[], col: string): Slice[] {
        const m = new Map<string, number>();
        rows.forEach(r => { const k = this.label(r.v[col]); m.set(k, (m.get(k) ?? 0) + 1); });
        const c = this.findCol(col);
        const out = Array.from(m, ([key, count]) => ({ key, count, value: count }));
        if (c?.order) return out.filter(s => s.key !== BLANK).sort((a, b) => this.orderIndex(c, a.key) - this.orderIndex(c, b.key));
        return out.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
    }

    private sliceBy(rows: Row[], col: string, card: CardCfg): Slice[] {
        const groups = new Map<string, Row[]>();
        rows.forEach(r => { const k = this.label(r.v[col]); const g = groups.get(k); if (g) g.push(r); else groups.set(k, [r]); });
        const c = this.findCol(col);
        const out = Array.from(groups, ([key, g]) => ({ key, count: g.length, value: this.measure(g, card) }));
        if (c?.order) return out.filter(s => s.key !== BLANK).sort((a, b) => this.orderIndex(c, a.key) - this.orderIndex(c, b.key));
        return out.sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
    }

    private fold(slices: Slice[], max: number): Slice[] {
        if (slices.length <= max) return slices;
        const keep = slices.slice(0, max - 1);
        const rest = slices.slice(max - 1);
        keep.push({ key: OTHER, count: rest.reduce((a, s) => a + s.count, 0), value: rest.reduce((a, s) => a + s.value, 0) });
        return keep;
    }

    // Colours follow the category (ranked by overall size), never its filtered rank
    private catColor(col: string, key: string): string {
        if (!this.colorMaps[col]) {
            const m: Record<string, number> = {};
            this.countBy(this.rows, col).slice(0, MAX_SLICES).forEach((s, i) => { m[s.key] = i; });
            this.colorMaps[col] = m;
        }
        const slot = this.colorMaps[col][key];
        return slot === undefined ? OTHER_COLOR : this.series(slot);
    }

    private segmentKeys(col: string): string[] {
        return this.countBy(this.rows, col).slice(0, MAX_SEGMENTS).map(s => s.key);
    }

    private agg(rows: Row[], col: string | undefined, agg: string): number {
        if (!col || agg === "count") return rows.length;
        if (agg === "distinct") return new Set(rows.map(r => this.label(r.v[col]))).size;
        const nums = rows.map(r => r.v[col]).filter((x): x is number => typeof x === "number" && isFinite(x));
        if (!nums.length) return 0;
        if (agg === "avg") return nums.reduce((a, b) => a + b, 0) / nums.length;
        if (agg === "min") return Math.min(...nums);
        if (agg === "max") return Math.max(...nums);
        return nums.reduce((a, b) => a + b, 0);
    }

    private bucketize(rows: Row[], col: string, grain: "auto" | Unit): { unit: Unit; buckets: Bucket[] } {
        const dated = rows.filter(r => r.v[col] instanceof Date);
        if (!dated.length) return { unit: "month", buckets: [] };
        const times = dated.map(r => (r.v[col] as Date).getTime());
        const min = new Date(Math.min(...times)), max = new Date(Math.max(...times));
        const spanDays = (max.getTime() - min.getTime()) / DAY;
        let unit: Unit = grain === "auto" ? (spanDays <= 45 ? "day" : spanDays <= 200 ? "week" : "month") : grain;
        if (unit === "day" && spanDays > 730) unit = "week";
        if (unit === "week" && spanDays > 3650) unit = "month";
        const buckets: Bucket[] = [];
        const index: Record<string, number> = {};
        for (let d = this.bucketStart(min, unit); d <= max; d = this.nextBucket(d, unit)) {
            index[d.toDateString()] = buckets.length;
            buckets.push({ d, rows: [] });
        }
        dated.forEach(r => {
            const i = index[this.bucketStart(r.v[col] as Date, unit).toDateString()];
            if (i !== undefined) buckets[i].rows.push(r);
        });
        return { unit, buckets };
    }

    private label(v: Val): string {
        if (v === null || v === undefined || v === "") return BLANK;
        return v instanceof Date ? v.toLocaleDateString() : String(v);
    }

    private display(v: Val, c: Col): string {
        if (v === null || v === undefined) return "";
        if (v instanceof Date) return v.toLocaleDateString();
        if (typeof v === "number") return c.kind === "number" ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : String(v);
        return v;
    }

    private compare(a: Val, b: Val): number {
        if (a === b) return 0;
        if (a === null || a === "") return 1;
        if (b === null || b === "") return -1;
        if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
        if (typeof a === "number" && typeof b === "number") return a - b;
        return String(a).localeCompare(String(b), undefined, { numeric: true });
    }

    private fmt(n: number): string {
        return n.toLocaleString(undefined, { maximumFractionDigits: 0 });
    }

    private fmtPct(v: number): string {
        const p = v * 100;
        return `${p < 10 && p % 1 !== 0 ? p.toFixed(1) : Math.round(p)}%`;
    }

    private fmtValue(n: number, money: boolean, compact: boolean): string {
        const cur = money ? (this.cfg.currency ?? "") : "";
        const abs = Math.abs(n);
        const text = compact && abs >= 10000
            ? new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n)
            : n.toLocaleString(undefined, { maximumFractionDigits: abs < 10 && n % 1 !== 0 ? 2 : 0 });
        return cur + text;
    }

    private pct(part: number, whole: number): string {
        return whole ? `${Math.round((part / whole) * 100)}%` : "0%";
    }

    private clip(s: string, n: number): string {
        return s.length > n ? s.slice(0, Math.max(1, n - 1)) + "…" : s;
    }

    private shortDate(d: Date): string {
        return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "2-digit" });
    }

    private series(i: number): string {
        return (this.dark ? SERIES_DARK : SERIES_LIGHT)[i % SERIES_LIGHT.length];
    }

    // Colour for one-colour charts: the maker's accent colour if set
    private single(): string {
        return this.accent || this.series(0);
    }

    // Round gridline step: 1, 2 or 5 x 10^n (whole numbers when counting)
    private niceStep(raw: number, allowFraction: boolean): number {
        const r = allowFraction ? raw : Math.max(1, raw);
        const p = Math.pow(10, Math.floor(Math.log10(r)));
        for (const m of [1, 2, 5, 10]) if (m * p >= r) return m * p;
        return 10 * p;
    }

    private bucketStart(d: Date, unit: Unit): Date {
        const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
        if (unit === "week") x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
        if (unit === "month") x.setDate(1);
        return x;
    }

    private nextBucket(d: Date, unit: Unit): Date {
        const x = new Date(d);
        if (unit === "day") x.setDate(x.getDate() + 1);
        else if (unit === "week") x.setDate(x.getDate() + 7);
        else x.setMonth(x.getMonth() + 1);
        return x;
    }

    private bucketLabel(d: Date, unit: Unit, short: boolean): string {
        if (unit === "month") return d.toLocaleDateString(undefined, { month: "short", year: short ? "2-digit" : "numeric" });
        const t = d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
        return unit === "week" && !short ? `Week of ${t}` : t;
    }

    // Horizontal bar; 4px rounded data end when round is true
    private hBarPath(x: number, y: number, len: number, t: number, round: boolean): string {
        const r = round ? Math.min(4, len / 2, t / 2) : 0;
        return `M${x},${y} h${len - r} a${r},${r} 0 0 1 ${r},${r} v${t - 2 * r} a${r},${r} 0 0 1 ${-r},${r} h${-(len - r)} Z`;
    }

    // Vertical bar standing on the baseline, 4px rounded top
    private vBarPath(x: number, base: number, w: number, len: number): string {
        const r = Math.min(4, len / 2, w / 2);
        return `M${x},${base} v${-(len - r)} a${r},${r} 0 0 1 ${r},${-r} h${w - 2 * r} a${r},${r} 0 0 1 ${r},${r} v${len - r} Z`;
    }

    private arcPath(cx: number, cy: number, R: number, r: number, a0: number, a1: number): string {
        if (a1 - a0 >= Math.PI * 2 - 0.0001) {
            return `M${cx + R},${cy} A${R},${R} 0 1 1 ${cx - R},${cy} A${R},${R} 0 1 1 ${cx + R},${cy} Z ` +
                `M${cx + r},${cy} A${r},${r} 0 1 0 ${cx - r},${cy} A${r},${r} 0 1 0 ${cx + r},${cy} Z`;
        }
        const large = a1 - a0 > Math.PI ? 1 : 0;
        const p = (rad: number, a: number) => `${(cx + rad * Math.cos(a)).toFixed(2)},${(cy + rad * Math.sin(a)).toFixed(2)}`;
        return `M${p(R, a0)} A${R},${R} 0 ${large} 1 ${p(R, a1)} L${p(r, a1)} A${r},${r} 0 ${large} 0 ${p(r, a0)} Z`;
    }

    private showTip(e: MouseEvent, title: string, lines: string[]): void {
        this.tip.replaceChildren();
        this.el("b", "", this.tip, title);
        lines.forEach(l => this.el("div", "", this.tip, l));
        const box = this.root.getBoundingClientRect();
        this.tip.style.display = "block";
        let x = e.clientX - box.left + 14;
        if (x + this.tip.offsetWidth > box.width - 8) x = e.clientX - box.left - this.tip.offsetWidth - 14;
        this.tip.style.left = Math.max(4, x) + "px";
        this.tip.style.top = e.clientY - box.top + 14 + this.root.scrollTop + "px";
    }

    private hideTip(): void {
        if (this.tip) this.tip.style.display = "none";
    }

    private message(text: string): void {
        this.body.replaceChildren();
        this.el("div", "sd-message", this.body, text);
    }

    private el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, host: HTMLElement, text?: string): HTMLElementTagNameMap[K] {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        host.appendChild(e);
        return e;
    }

    private svg(tag: string, attrs: Record<string, string | number>, host: Element): SVGElement {
        const n = document.createElementNS(SVG_NS, tag) as SVGElement;
        for (const k in attrs) n.setAttribute(k, String(attrs[k]));
        host.appendChild(n);
        return n;
    }

    private svgText(host: Element, x: number, y: number, text: string, cls: string, anchor = "start"): SVGElement {
        const t = this.svg("text", { x, y, class: cls, "text-anchor": anchor }, host);
        t.textContent = text;
        return t;
    }
}
