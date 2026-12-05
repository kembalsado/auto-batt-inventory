/**
 * Validated chart mark colors — not the raw brand hex (`--color-brand-green`,
 * `--color-brand-gold-dark` in app/globals.css), which fails `dataviz`'s
 * categorical palette checks (too dark / too low chroma to read as two
 * distinct colors). This pair passed lightness band, chroma floor, and CVD
 * separation (ΔE 9.3 protan / 20.4 normal) — see
 * docs/superpowers/specs/2026-12-05-reports-charts-design.md.
 *
 * Consistent meaning everywhere they're used, not just on the Reports page:
 * green is always the "in" direction (Purchases, stock-in quantity), gold
 * is always the "out" direction (Stock-out value, stock-out quantity,
 * Top Movers bars — which rank by stock-out value).
 *
 * Shared by the Reports page charts (report-trend-chart.tsx,
 * top-movers-chart.tsx) and the inventory assistant's chat charts
 * (components/chat/*.tsx) — one definition, one place to re-validate if
 * either side's design ever needs to change it.
 */
export const CHART_GREEN = "#1e8f52"; // in: Purchases, stock-in quantity
export const CHART_GOLD = "#c9960f"; // out: Stock-out value, stock-out quantity, Top Movers
