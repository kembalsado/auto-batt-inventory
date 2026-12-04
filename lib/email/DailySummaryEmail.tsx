import { Body, Container, Head, Heading, Hr, Html, Img, Preview, Section, Text } from "@react-email/components";
import type { DailySummaryItemActivity, DailySummaryLowStockItem } from "@/lib/email/dailySummary";

/** Props for `DailySummaryEmail` — the same shape `buildDailySummary` returns, minus `hasActivity` (the cron route decides whether to send at all; the template itself never needs that flag). */
export interface DailySummaryEmailProps {
  date: string;
  itemsWithActivity: DailySummaryItemActivity[];
  lowStockItems: DailySummaryLowStockItem[];
}

/**
 * Brand palette, lifted from `app/globals.css`'s "Refined Green" tokens.
 * `@react-email/render` can't read CSS custom properties (same reason the
 * PDF export hardcodes these hexes), so every color here is inlined.
 */
const BRAND = {
  green: "#15502f",
  greenTint: "#eaf2ec",
  ink: "#1a1a1a",
  gold: "#e8c765",
  goldDark: "#7a5313", // AA-safe darker gold for small text, per globals.css
  warnBg: "#fbf0d9",
  dangerBg: "#fcebea",
  dangerText: "#991b1b",
  muted: "#5b6b63",
  border: "#dce6e0",
} as const;

const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";

/**
 * One known production domain for this single-tenant app — email clients
 * need an absolute URL (they can't resolve `/logo.png`), and there's no
 * multi-environment/custom-domain concern here that would justify reading
 * this from `VERCEL_PROJECT_PRODUCTION_URL` instead.
 */
const LOGO_URL = "https://auto-batt-inventory.vercel.app/logo.png";

/**
 * Renders `isoDate` (a plain "YYYY-MM-DD" string) as e.g.
 * "Wednesday, December 2, 2026". Both parses and formats in UTC — a naive
 * `new Date(isoDate)` combined with a local-timezone formatter renders the
 * PREVIOUS day in any negative UTC-offset timezone (the server's local
 * time, not the recipient's), since `new Date("2026-01-01")` is midnight
 * UTC, which is still "2025-12-31 evening" west of Greenwich. Pinning the
 * parse and the format to UTC keeps the displayed date exactly the one
 * `buildDailySummary` computed, regardless of where this renders.
 */
export function formatFriendlyDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

function QtyBadge({ children, bg, color }: { children: React.ReactNode; bg: string; color: string }) {
  return (
    <span
      style={{
        display: "inline-block",
        backgroundColor: bg,
        color,
        fontWeight: 700,
        fontSize: "15px",
        padding: "4px 10px",
        borderRadius: "999px",
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </span>
  );
}

const thStyle: React.CSSProperties = {
  fontSize: "13px",
  fontWeight: 700,
  color: BRAND.muted,
  textTransform: "uppercase",
  letterSpacing: "0.4px",
  padding: "0 0 8px",
  borderBottom: `2px solid ${BRAND.border}`,
};

/**
 * The daily email body sent by the cron route (app/api/cron/daily-email/
 * route.ts) when `buildDailySummary` reports `hasActivity: true`.
 *
 * Two sections only, per the design doc: today's IN/OUT activity by item,
 * and items currently at or below their low-stock threshold. No cost, no
 * price, no profit/margin figure anywhere on this page — that's an
 * explicit project non-goal (the accountant computes P&L separately from
 * receipts), and this template has no `unitCost`/`inventoryValue` prop to
 * even accidentally render one.
 *
 * Either section can be empty (e.g. low stock with no activity today, or
 * activity with nothing currently low) — each renders its own "nothing to
 * report" line rather than an empty table, since the cron route only
 * decides whether to send at all, not whether each section has content.
 *
 * Qty-in/qty-out and qty-on-hand are shown as colored badges (green for
 * in, gold for out, red for below-threshold) rather than bare numbers in
 * plain table cells — the direction/severity reads at a glance without
 * re-checking a column header, which matters most for a reader skimming
 * on a phone or glancing at an inbox preview.
 */
export function DailySummaryEmail({ date, itemsWithActivity, lowStockItems }: DailySummaryEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>Auto Batt daily summary for {date}</Preview>
      <Body style={{ backgroundColor: BRAND.greenTint, fontFamily: FONT_STACK, margin: 0, padding: "24px 0" }}>
        <Container
          style={{
            backgroundColor: "#ffffff",
            margin: "0 auto",
            maxWidth: "560px",
            borderRadius: "12px",
            overflow: "hidden",
            border: `1px solid ${BRAND.border}`,
          }}
        >
          <Section style={{ backgroundColor: BRAND.green, padding: "20px 28px" }}>
            <table role="presentation" cellPadding={0} cellSpacing={0}>
              <tr>
                <td style={{ verticalAlign: "middle" }}>
                  <table
                    role="presentation"
                    cellPadding={0}
                    cellSpacing={0}
                    style={{ backgroundColor: "#ffffff", borderRadius: "10px", padding: "4px" }}
                  >
                    <tr>
                      <td>
                        <Img src={LOGO_URL} width={40} height={40} alt="Auto Batt" style={{ borderRadius: "6px", display: "block" }} />
                      </td>
                    </tr>
                  </table>
                </td>
                <td style={{ verticalAlign: "middle", paddingLeft: "12px" }}>
                  <Text style={{ color: "#ffffff", fontSize: "20px", fontWeight: 800, margin: 0, letterSpacing: "0.2px" }}>
                    Auto Batt
                  </Text>
                  <Text
                    style={{
                      color: BRAND.gold,
                      fontSize: "13px",
                      fontWeight: 600,
                      margin: 0,
                      textTransform: "uppercase",
                      letterSpacing: "0.6px",
                    }}
                  >
                    Daily Summary
                  </Text>
                </td>
              </tr>
            </table>
          </Section>

          <Section style={{ padding: "24px 28px 8px" }}>
            <Heading as="h1" style={{ fontSize: "22px", color: BRAND.ink, margin: "0 0 4px" }}>
              {formatFriendlyDate(date)}
            </Heading>
            <Text style={{ color: BRAND.muted, fontSize: "15px", margin: 0 }}>
              Here&apos;s what happened in your inventory today.
            </Text>
          </Section>

          <Section style={{ padding: "16px 28px 8px" }}>
            <Heading as="h2" style={{ fontSize: "17px", color: BRAND.ink, margin: "0 0 10px" }}>
              Today&apos;s activity
            </Heading>
            {itemsWithActivity.length === 0 ? (
              <Text style={{ color: BRAND.muted, fontSize: "15px" }}>No stock movements recorded today.</Text>
            ) : (
              <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ borderCollapse: "collapse" }}>
                <tr>
                  <td style={thStyle}>Item</td>
                  <td align="right" style={thStyle}>
                    In
                  </td>
                  <td align="right" style={thStyle}>
                    Out
                  </td>
                </tr>
                {itemsWithActivity.map((item) => (
                  <tr key={item.itemId}>
                    <td style={{ padding: "12px 12px 12px 0", borderBottom: `1px solid ${BRAND.border}`, fontSize: "16px", color: BRAND.ink }}>
                      <div style={{ fontWeight: 600 }}>{item.name}</div>
                      <div style={{ fontSize: "13px", color: BRAND.muted }}>{item.sku}</div>
                    </td>
                    <td align="right" style={{ padding: "12px 0", borderBottom: `1px solid ${BRAND.border}` }}>
                      {item.qtyIn > 0 ? (
                        <QtyBadge bg={BRAND.greenTint} color={BRAND.green}>
                          +{item.qtyIn} {item.unit}
                        </QtyBadge>
                      ) : (
                        <Text style={{ color: BRAND.muted, fontSize: "15px", margin: 0 }}>—</Text>
                      )}
                    </td>
                    <td align="right" style={{ padding: "12px 0 12px 12px", borderBottom: `1px solid ${BRAND.border}` }}>
                      {item.qtyOut > 0 ? (
                        <QtyBadge bg={BRAND.warnBg} color={BRAND.goldDark}>
                          −{item.qtyOut} {item.unit}
                        </QtyBadge>
                      ) : (
                        <Text style={{ color: BRAND.muted, fontSize: "15px", margin: 0 }}>—</Text>
                      )}
                    </td>
                  </tr>
                ))}
              </table>
            )}
          </Section>

          <Section style={{ padding: "20px 28px 28px" }}>
            <Heading as="h2" style={{ fontSize: "17px", color: BRAND.ink, margin: "0 0 10px" }}>
              Low stock
            </Heading>
            {lowStockItems.length === 0 ? (
              <Text style={{ color: BRAND.muted, fontSize: "15px" }}>No items are currently low on stock.</Text>
            ) : (
              <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ borderCollapse: "separate", borderSpacing: "0 8px" }}>
                {lowStockItems.map((item) => (
                  <tr key={item.itemId} style={{ backgroundColor: BRAND.dangerBg }}>
                    <td
                      style={{
                        padding: "12px 0 12px 14px",
                        borderTopLeftRadius: "8px",
                        borderBottomLeftRadius: "8px",
                        fontSize: "16px",
                        color: BRAND.ink,
                      }}
                    >
                      <div style={{ fontWeight: 600 }}>{item.name}</div>
                      <div style={{ fontSize: "13px", color: BRAND.muted }}>{item.sku}</div>
                    </td>
                    <td
                      align="right"
                      style={{
                        padding: "12px 14px 12px 0",
                        borderTopRightRadius: "8px",
                        borderBottomRightRadius: "8px",
                        whiteSpace: "nowrap",
                      }}
                    >
                      <span style={{ fontWeight: 800, fontSize: "17px", color: BRAND.dangerText, fontVariantNumeric: "tabular-nums" }}>
                        {item.qtyOnHand}
                      </span>
                      <span style={{ fontSize: "14px", color: BRAND.muted }}>
                        {" "}
                        / {item.threshold} {item.unit}
                      </span>
                    </td>
                  </tr>
                ))}
              </table>
            )}
          </Section>

          <Hr style={{ borderColor: BRAND.border, margin: 0 }} />
          <Section style={{ padding: "16px 28px" }}>
            <Text style={{ color: BRAND.muted, fontSize: "13px", margin: 0, textAlign: "center" }}>
              Auto Batt Inventory · automated daily summary
            </Text>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}

export default DailySummaryEmail;
