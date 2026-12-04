/**
 * Validated chart mark colors — not the raw brand hex (`--color-brand-green`,
 * `--color-brand-gold-dark` in app/globals.css), which fails `dataviz`'s
 * categorical palette checks (too dark / too low chroma to read as two
 * distinct colors). This pair passed lightness band, chroma floor, and CVD
 * separation (ΔE 9.3 protan / 20.4 normal) — see
 * docs/superpowers/specs/2026-12-05-reports-charts-design.md.
 *
 * CHART_GOLD is used for both the Stock-out value series (report-trend-chart)
 * and Top Movers bars (top-movers-chart), since Top Movers ranks by
 * stock-out value and must carry that series' color, not Purchases'.
 */
export const CHART_GREEN = "#1e8f52"; // Purchases
export const CHART_GOLD = "#c9960f"; // Stock-out value / Top Movers
