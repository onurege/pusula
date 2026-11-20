/**
 * Cockpit Öngörü (foresight) bandı stilleri. `app/komuta/page.tsx` bunu
 * KOMUTA_CSS ile birlikte enjekte eder (sayfa kendi inline KOMUTA_CSS
 * kopyasını kullandığı için bu modül-dışı kurallar ayrı tutulur).
 * Sakin yönetici görünümü: nötr yüzey, ince çerçeve, kırmızı yalnız acil pill.
 */
export const FORESIGHT_CSS = `
/* ÖNGÖRÜ BANDI (foresight) — yalnız tema token'ları; light + dark otomatik */
.komuta-root .fs-band { margin-bottom: 16px; }
.komuta-root .fs-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; padding: 0 2px; }
.komuta-root .fs-label { font-size: 12px; color: var(--color-muted); font-weight: 600; }
.komuta-root .fs-horizon { display: inline-flex; border: 1px solid var(--color-border); border-radius: 8px; overflow: hidden; }
.komuta-root .fs-horizon button { background: var(--color-surface); color: var(--color-fg-2); border: 0; padding: 4px 12px; font-size: 12px; font-weight: 600; cursor: pointer; }
.komuta-root .fs-horizon button + button { border-left: 1px solid var(--color-border); }
.komuta-root .fs-horizon button[aria-pressed="true"] { background: var(--color-accent-soft); color: var(--color-accent); }
.komuta-root .fs-horizon button:focus-visible, .komuta-root .fs-crumbs button:focus-visible, .komuta-root .fs-rowbtn:focus-visible, .komuta-root .fs-btn:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.komuta-root .fs-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

/* Hero */
.komuta-root .fs-hero { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 12px; padding: 20px 24px; margin-bottom: 16px; }
.komuta-root .fs-hero-lead { margin: 0 0 4px; font-size: 12px; color: var(--color-muted); }
.komuta-root .fs-hero-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 0; }
.komuta-root .fs-hero-num { font-size: 36px; font-weight: 600; letter-spacing: -0.5px; line-height: 1.15; color: var(--color-fg); font-variant-numeric: tabular-nums; }
.komuta-root .fs-hero-tail { font-size: 14px; color: var(--color-fg-2); }
.komuta-root .fs-parts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-top: 16px; }
.komuta-root .fs-part { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.komuta-root .fs-part-label { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: var(--color-muted); }
.komuta-root .fs-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--color-accent); flex: none; }
.komuta-root .fs-part.stock .fs-dot { background: var(--color-warn); }
.komuta-root .fs-part-val { font-size: 15px; font-weight: 600; color: var(--color-fg); font-variant-numeric: tabular-nums; }
.komuta-root .fs-part-pct { font-weight: 400; color: var(--color-fg-2); }
.komuta-root .fs-part-sub { font-size: 12px; color: var(--color-fg-2); }
.komuta-root .fs-split { display: flex; height: 6px; margin-top: 16px; border-radius: 3px; overflow: hidden; background: var(--color-surface-2); gap: 2px; }
.komuta-root .fs-split-silent { background: var(--color-accent); opacity: 0.85; }
.komuta-root .fs-split-stock { background: var(--color-warn); opacity: 0.6; }
.komuta-root .fs-hero-caption { margin: 8px 0 0; font-size: 12px; color: var(--color-muted); }
.komuta-root .fs-note { color: var(--color-muted); }

/* Bölge tablosu */
.komuta-root .fs-tbl-wrap { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 12px; overflow-x: auto; }
.komuta-root .fs-rt { width: 100%; min-width: 720px; border-collapse: collapse; font-size: 14px; }
.komuta-root .fs-rt th, .komuta-root .fs-rt td { padding: 12px 16px; text-align: left; vertical-align: middle; border-bottom: 1px solid var(--color-border); color: var(--color-fg); font-weight: 400; }
.komuta-root .fs-rt thead th { font-size: 12px; font-weight: 600; color: var(--color-muted); padding-top: 12px; padding-bottom: 8px; }
.komuta-root .fs-rt .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.komuta-root .fs-rt tbody tr { cursor: pointer; }
.komuta-root .fs-rt tbody tr:hover, .komuta-root .fs-rt tbody tr.open { background: var(--color-surface-2); }
.komuta-root .fs-rt tbody th { font-weight: 600; }
.komuta-root .fs-rt tbody .fs-rowbtn { font-size: 14px; }
.komuta-root .fs-rt tfoot th, .komuta-root .fs-rt tfoot td { font-weight: 600; border-bottom: 0; background: var(--color-surface-2); }
.komuta-root .fs-riskcell { display: inline-flex; align-items: center; justify-content: flex-end; gap: 12px; }
.komuta-root .fs-riskbar { width: 72px; height: 4px; border-radius: 2px; background: var(--color-surface-2); overflow: hidden; flex: none; }
.komuta-root .fs-rt tbody .fs-riskbar { background: var(--color-border); }
.komuta-root .fs-riskbar > span { display: block; height: 100%; border-radius: 2px; background: var(--color-accent); opacity: 0.6; }
.komuta-root .fs-riskval { min-width: 72px; text-align: right; font-weight: 600; }
.komuta-root .fs-cellsub { color: var(--color-muted); font-size: 12px; }
.komuta-root .fs-prio { color: var(--color-fg-2); white-space: nowrap; }
.komuta-root .fs-chev { width: 24px; text-align: right; color: var(--color-muted); font-size: 18px; line-height: 1; transition: transform 0.15s ease; }
.komuta-root .fs-rt tr.open .fs-chev { transform: rotate(90deg); color: var(--color-accent); }
@media (prefers-reduced-motion: reduce) { .komuta-root .fs-chev { transition: none; } }

/* Detay paneli (talep üzerine) */
.komuta-root .fs-detail { margin-top: 12px; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 12px; padding: 20px 24px; scroll-margin-top: 12px; display: flex; flex-direction: column; gap: 16px; }
.komuta-root .fs-detail-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.komuta-root .fs-detail-title { margin: 0; font-size: 15px; font-weight: 600; color: var(--color-fg); }
.komuta-root .fs-quote { background: var(--color-surface-2); border: 1px solid var(--color-border); border-left: 3px solid var(--color-accent); border-radius: 10px; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.komuta-root .fs-dir-list { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 8px; font-size: 14px; line-height: 1.55; color: var(--color-fg-2); }
.komuta-root .fs-dir-list li::marker { color: var(--color-muted); font-weight: 600; }
.komuta-root .fs-dir-list strong { color: var(--color-fg); font-weight: 600; }
.komuta-root .fs-dir-actions { display: flex; gap: 8px; align-items: center; }
.komuta-root .fs-btn { font: inherit; font-size: 12px; font-weight: 600; padding: 6px 12px; border-radius: 8px; cursor: pointer; background: var(--color-surface); color: var(--color-fg-2); border: 1px solid var(--color-border); }
.komuta-root .fs-btn:hover { border-color: var(--color-border-strong); color: var(--color-fg); }
.komuta-root .fs-btn.primary { background: var(--color-accent-soft); color: var(--color-accent); border-color: var(--color-accent); }
.komuta-root .fs-inner { border-radius: 10px; }
.komuta-root .fs-combo { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; margin-top: 16px; }
.komuta-root .fs-col { min-width: 0; overflow-x: auto; }
.komuta-root .fs-sub2 { display: block; font-size: 12px; font-weight: 400; color: var(--color-muted); margin-top: 2px; }
.komuta-root .fs-summary { background: var(--color-surface-2); border: 1px solid var(--color-border); border-radius: 10px; padding: 16px; }
.komuta-root .fs-summary-total { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 0; }
.komuta-root .fs-summary-lead { font-size: 12px; color: var(--color-muted); }
.komuta-root .fs-summary-num { font-size: 20px; font-weight: 600; color: var(--color-fg); font-variant-numeric: tabular-nums; }
.komuta-root .fs-summary .fs-parts { margin-top: 12px; }
.komuta-root .fs-summary .fs-split { margin-top: 12px; background: var(--color-surface); }
.komuta-root .fs-sec { margin: 0 0 8px; font-size: 13px; font-weight: 600; color: var(--color-fg); }
.komuta-root .fs-empty { margin: 0; font-size: 13px; color: var(--color-muted); }

/* Drill (bölge kapsamlı) */
.komuta-root .fs-drill { overflow-x: auto; }
.komuta-root .fs-crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 12px; margin-bottom: 8px; color: var(--color-muted); }
.komuta-root .fs-crumbs button { background: none; border: 0; padding: 0; font: inherit; color: var(--color-accent); cursor: pointer; text-decoration: underline; }
.komuta-root .fs-crumbs [aria-current="page"] { color: var(--color-fg); font-weight: 600; }
.komuta-root .fs-table { width: 100%; min-width: 0; border-collapse: collapse; font-size: 13px; }
.komuta-root .fs-table th { text-align: left; font-size: 12px; font-weight: 600; color: var(--color-muted); padding: 8px; border-bottom: 1px solid var(--color-border); }
.komuta-root .fs-table td { padding: 10px 8px; border-bottom: 1px solid var(--color-border); color: var(--color-fg); vertical-align: middle; }
.komuta-root .fs-table .num { text-align: right; font-variant-numeric: tabular-nums; }
.komuta-root .fs-table th.num { text-align: right; }
.komuta-root .fs-rowbtn { background: none; border: 0; padding: 0; font: inherit; color: var(--color-fg); font-weight: 600; text-align: left; cursor: pointer; text-decoration: none; display: inline-block; }
.komuta-root .fs-rowbtn:hover { color: var(--color-accent); }
.komuta-root .fs-sub { color: var(--color-muted); font-size: 12px; font-weight: 400; margin-left: 8px; }
.komuta-root .fs-lossbar { display: flex; align-items: center; gap: 8px; min-width: 150px; }
.komuta-root .fs-lossbar-track { flex: 1; height: 4px; border-radius: 2px; background: var(--color-surface-2); overflow: hidden; }
.komuta-root .fs-lossbar-fill { display: block; height: 100%; background: var(--color-accent); opacity: 0.6; border-radius: 2px; }
.komuta-root .fs-lossbar-val { color: var(--color-fg); font-weight: 600; font-variant-numeric: tabular-nums; min-width: 64px; text-align: right; }
.komuta-root .fs-pill { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; }
.komuta-root .fs-pill.danger { background: var(--color-bad-soft); color: var(--color-bad); }
.komuta-root .fs-pill.neutral { background: var(--color-surface-2); color: var(--color-fg-2); }
.komuta-root .fs-foot { margin-top: 8px; font-size: 12px; color: var(--color-muted); }

/* Skeleton (ForesightBand) */
.komuta-root .fs-cards { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
.komuta-root .fs-card { display: block; width: 100%; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 12px; padding: 16px; }
.komuta-root .fs-skel { background: var(--color-surface-2); border-radius: 6px; animation: fs-pulse 1.4s ease-in-out infinite; }
@keyframes fs-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.5; } }
@media (prefers-reduced-motion: reduce) { .komuta-root .fs-skel { animation: none; } }
@media (max-width: 900px) { .komuta-root .fs-combo, .komuta-root .fs-summary .fs-parts { grid-template-columns: 1fr; } }
@media (max-width: 760px) {
  .komuta-root .fs-cards, .komuta-root .fs-parts { grid-template-columns: 1fr; }
  .komuta-root .fs-hero, .komuta-root .fs-detail { padding: 16px; }
  .komuta-root .fs-hero-num { font-size: 30px; }
}
`;
