/**
 * Cockpit Öngörü (foresight) bandı stilleri. `app/komuta/page.tsx` bunu
 * KOMUTA_CSS ile birlikte enjekte eder (sayfa kendi inline KOMUTA_CSS
 * kopyasını kullandığı için bu modül-dışı kurallar ayrı tutulur).
 * Sakin yönetici görünümü: nötr yüzey, ince çerçeve, kırmızı yalnız acil pill.
 */
export const FORESIGHT_CSS = `
/* ÖNGÖRÜ BANDI (foresight) — bant-yerel kurumsal palet (tenant accent'inden bağımsız) */
.komuta-root { --fs-silent: #2F4B7C; --fs-stock: #3E8E8C; --fs-slate: #5B6B82; --fs-slate-soft: #E6EAF0; --fs-urgent: #A4504A; --fs-urgent-soft: #F5E7E6; }
:root[data-theme="dark"] .komuta-root { --fs-silent: #7EA3D9; --fs-stock: #6CC1BC; --fs-slate: #A9B6C9; --fs-slate-soft: #2A3342; --fs-urgent: #E0928C; --fs-urgent-soft: #3A2726; }
.komuta-root .fs-band { margin-bottom: 16px; }
.komuta-root .fs-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; padding: 0 2px; }
.komuta-root .fs-label { font-size: 12px; color: var(--color-muted); font-weight: 600; }
.komuta-root .fs-horizon { display: inline-flex; border: 1px solid var(--color-border); border-radius: 8px; overflow: hidden; }
.komuta-root .fs-horizon button { background: var(--color-surface); color: var(--color-fg-2); border: 0; padding: 4px 12px; font-size: 12px; font-weight: 600; cursor: pointer; }
.komuta-root .fs-horizon button + button { border-left: 1px solid var(--color-border); }
.komuta-root .fs-horizon button[aria-pressed="true"] { background: var(--fs-slate-soft); color: var(--fs-silent); }
.komuta-root .fs-horizon button:focus-visible, .komuta-root .fs-crumbs button:focus-visible, .komuta-root .fs-rowbtn:focus-visible, .komuta-root .fs-btn:focus-visible { outline: 2px solid var(--fs-silent); outline-offset: 2px; }
.komuta-root .fs-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

/* Hero */
.komuta-root .fs-hero { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 12px; padding: 20px 24px; margin-bottom: 16px; }
.komuta-root .fs-dens { flex: 1 1 280px; min-width: 260px; display: flex; flex-direction: column; justify-content: center; gap: 4px; padding-left: 32px; border-left: 1px solid var(--color-border); }
.komuta-root .fs-dens-sub { margin: 0 0 8px; font-size: 12px; color: var(--color-fg-2); }
.komuta-root .fs-dens-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.komuta-root .fs-dens-row { display: grid; grid-template-columns: minmax(80px, 150px) minmax(0, 1fr) 56px; align-items: center; gap: 12px; width: 100%; padding: 4px 6px; border: 0; border-radius: 6px; background: none; font: inherit; font-size: 12px; color: var(--color-fg); text-align: left; }
.komuta-root button.fs-dens-row { cursor: pointer; }
.komuta-root button.fs-dens-row:hover { background: var(--color-surface-2); }
.komuta-root button.fs-dens-row:focus-visible { outline: 2px solid var(--fs-silent); outline-offset: 1px; }
.komuta-root .fs-dens-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.komuta-root .fs-dens-track { height: 6px; border-radius: 3px; background: var(--color-surface-2); overflow: hidden; }
.komuta-root .fs-dens-fill { display: block; height: 100%; border-radius: 3px; }
.komuta-root .fs-dens-fill.silent { background: var(--fs-silent); }
.komuta-root .fs-dens-fill.slate { background: var(--fs-slate); opacity: 0.55; }
.komuta-root .fs-dens-val { text-align: right; font-weight: 600; font-variant-numeric: tabular-nums; }
.komuta-root .fs-chev { color: var(--color-muted); font-size: 18px; line-height: 1; text-align: right; }
.komuta-root .fs-stk-row.open .fs-chev { color: var(--fs-silent); }
.komuta-root .fs-stk { flex-basis: 380px; min-width: 320px; }
.komuta-root .fs-stk-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.komuta-root .fs-stk-head .fs-kpi-lead { font-weight: 600; }
.komuta-root .fs-stk-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; margin: 4px 0 8px; font-size: 12px; color: var(--color-fg-2); }
.komuta-root .fs-lg { display: inline-flex; align-items: center; gap: 6px; }
.komuta-root .fs-lg i { width: 10px; height: 10px; border-radius: 3px; background: var(--fs-silent); }
.komuta-root .fs-lg.stock i { background: var(--fs-stock); }
.komuta-root .fs-lg-note { color: var(--color-muted); }
.komuta-root .fs-u { margin-left: 0.3em; font-size: 0.68em; font-weight: 500; letter-spacing: 0.02em; opacity: 0.7; }
.komuta-root .fs-stk-split { display: flex; justify-content: flex-end; gap: 6px; font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
.komuta-root .fs-stk-split .s { color: var(--fs-silent); }
.komuta-root .fs-stk-split .o { color: var(--fs-stock); }
.komuta-root .fs-stk-row { display: grid; grid-template-columns: minmax(70px, 120px) minmax(60px, 1fr) 70px 76px 64px 14px; align-items: center; gap: 12px; width: 100%; padding: 8px 8px; border: 0; border-radius: 8px; background: none; font: inherit; font-size: 13px; color: var(--color-fg); text-align: left; cursor: pointer; }
.komuta-root .fs-stk-row:hover, .komuta-root .fs-stk-row.open { background: var(--color-surface-2); }
.komuta-root .fs-stk-row:focus-visible { outline: 2px solid var(--fs-silent); outline-offset: 1px; }
.komuta-root .fs-stk-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.komuta-root .fs-stk-track { height: 8px; border-radius: 4px; background: var(--color-surface-2); overflow: hidden; }
.komuta-root .fs-stk-bar { display: flex; height: 100%; gap: 1px; border-radius: 4px; overflow: hidden; }
.komuta-root .fs-stk-bar .s { background: var(--fs-silent); flex-basis: 0; }
.komuta-root .fs-stk-bar .o { background: var(--fs-stock); flex-basis: 0; }
.komuta-root .fs-stk-total { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.komuta-root .fs-stk-dens { text-align: right; font-variant-numeric: tabular-nums; color: var(--color-muted); white-space: nowrap; }
.komuta-root .fs-stk-dens.above { color: var(--fs-silent); font-weight: 700; }
.komuta-root .fs-stk-ref { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 12px; padding: 2px 8px; font-size: 12px; font-style: italic; color: var(--color-muted); }
.komuta-root .fs-stk-foot { display: flex; justify-content: space-between; margin: 8px 0 0; padding: 8px 8px 0; border-top: 1px solid var(--color-border); font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
@media (max-width: 760px) { .komuta-root .fs-stk-row { grid-template-columns: minmax(60px, 90px) minmax(40px, 1fr) 64px 70px 14px; } .komuta-root .fs-stk-dens { display: none; } }
.komuta-root .fs-dens-refline { border-top: 1px dashed var(--color-border-strong); height: 0; }
.komuta-root .fs-dens-more { margin: 4px 0 0; font-size: 12px; color: var(--color-muted); }
.komuta-root .fs-split { display: flex; flex-wrap: wrap; align-items: stretch; gap: 24px 0; }
.komuta-root .fs-kpi { display: flex; flex-wrap: wrap; align-items: center; gap: 16px 32px; flex: 0 1 620px; min-width: 0; padding-right: 32px; }
.komuta-root .fs-kpi-card { flex: 1 1 320px; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.komuta-root .fs-kpi-lead { margin: 0; font-size: 12px; color: var(--color-muted); }
.komuta-root .fs-kpi-big { margin: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; }
.komuta-root .fs-kpi-num { font-size: 32px; font-weight: 600; letter-spacing: -0.5px; line-height: 1.15; color: var(--color-fg); font-variant-numeric: tabular-nums; }
.komuta-root .fs-kpi-tail { font-size: 14px; color: var(--color-fg-2); }
.komuta-root .fs-kpi-rows { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
.komuta-root .fs-krow { display: grid; grid-template-columns: 10px minmax(0, 1fr); column-gap: 8px; align-items: start; }
.komuta-root .fs-sw { width: 10px; height: 10px; border-radius: 3px; margin-top: 4px; background: var(--fs-silent); }
.komuta-root .fs-krow.stock .fs-sw { background: var(--fs-stock); }
.komuta-root .fs-krow-label { font-size: 12px; color: var(--color-muted); }
.komuta-root .fs-krow-val { font-size: 14px; font-weight: 600; color: var(--color-fg); font-variant-numeric: tabular-nums; }
.komuta-root .fs-krow-pct, .komuta-root .fs-krow-sub { font-weight: 400; color: var(--color-fg-2); font-size: 12px; }
.komuta-root .fs-donut { flex: none; width: clamp(148px, 13vw, 196px); height: auto; aspect-ratio: 1; }
.komuta-root .fs-donut .arc-silent { stroke: var(--fs-silent); }
.komuta-root .fs-donut .arc-stock { stroke: var(--fs-stock); }
.komuta-root .fs-donut .track { stroke: var(--color-surface-2); }
.komuta-root .fs-donut-num { font-size: 15px; font-weight: 600; fill: var(--color-fg); font-variant-numeric: tabular-nums; }
.komuta-root .fs-donut-unit { font-size: 11px; fill: var(--color-muted); }
.komuta-root .fs-summary { background: var(--color-surface-2); border: 1px solid var(--color-border); border-radius: 10px; padding: 16px; }
.komuta-root .fs-hero-caption { margin: 16px 0 0; font-size: 12px; color: var(--color-muted); }
.komuta-root .fs-note { color: var(--color-muted); }

/* Bölge tablosu */

/* Detay paneli (talep üzerine) */
.komuta-root .fs-detail { margin-top: 12px; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 12px; padding: 20px 24px; scroll-margin-top: 12px; display: flex; flex-direction: column; gap: 16px; }
.komuta-root .fs-detail-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.komuta-root .fs-detail-title { margin: 0; font-size: 15px; font-weight: 600; color: var(--color-fg); }
.komuta-root .fs-quote { background: var(--color-surface-2); border: 1px solid var(--color-border); border-left: 3px solid var(--fs-silent); border-radius: 10px; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.komuta-root .fs-dir-list { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 8px; font-size: 14px; line-height: 1.55; color: var(--color-fg-2); }
.komuta-root .fs-dir-list li::marker { color: var(--color-muted); font-weight: 600; }
.komuta-root .fs-dir-list strong { color: var(--color-fg); font-weight: 600; }
.komuta-root .fs-dir-actions { display: flex; gap: 8px; align-items: center; }
.komuta-root .fs-btn { font: inherit; font-size: 12px; font-weight: 600; padding: 6px 12px; border-radius: 8px; cursor: pointer; background: var(--color-surface); color: var(--color-fg-2); border: 1px solid var(--color-border); }
.komuta-root .fs-btn:hover { border-color: var(--color-border-strong); color: var(--color-fg); }
.komuta-root .fs-btn.primary { background: transparent; color: var(--fs-silent); border-color: var(--fs-silent); }
.komuta-root .fs-btn.primary:hover { background: var(--fs-slate-soft); }
.komuta-root .fs-combo { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; margin-top: 16px; }
.komuta-root .fs-col { min-width: 0; overflow-x: auto; }
.komuta-root .fs-sub2 { display: block; font-size: 12px; font-weight: 400; color: var(--color-muted); margin-top: 2px; }
.komuta-root .fs-summary { background: var(--color-surface-2); border: 1px solid var(--color-border); border-radius: 10px; padding: 16px; }
.komuta-root .fs-sec { margin: 0 0 8px; font-size: 13px; font-weight: 600; color: var(--color-fg); }
.komuta-root .fs-empty { margin: 0; font-size: 13px; color: var(--color-muted); }

/* Drill (bölge kapsamlı) */
.komuta-root .fs-drill { overflow-x: auto; }
.komuta-root .fs-crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 12px; margin-bottom: 8px; color: var(--color-muted); }
.komuta-root .fs-crumbs button { background: none; border: 0; padding: 0; font: inherit; color: var(--fs-silent); cursor: pointer; text-decoration: underline; }
.komuta-root .fs-crumbs [aria-current="page"] { color: var(--color-fg); font-weight: 600; }
.komuta-root .fs-table { width: 100%; min-width: 0; border-collapse: collapse; font-size: 13px; }
.komuta-root .fs-table th { text-align: left; font-size: 12px; font-weight: 600; color: var(--color-muted); padding: 8px; border-bottom: 1px solid var(--color-border); }
.komuta-root .fs-table td { padding: 10px 8px; border-bottom: 1px solid var(--color-border); color: var(--color-fg); vertical-align: middle; }
.komuta-root .fs-table .num { text-align: right; font-variant-numeric: tabular-nums; }
.komuta-root .fs-table th.num { text-align: right; }
.komuta-root .fs-rowbtn { background: none; border: 0; padding: 0; font: inherit; color: var(--color-fg); font-weight: 600; text-align: left; cursor: pointer; text-decoration: none; display: inline-block; }
.komuta-root .fs-rowbtn:hover { color: var(--fs-silent); }
.komuta-root .fs-sub { color: var(--color-muted); font-size: 12px; font-weight: 400; margin-left: 8px; }
.komuta-root .fs-lossbar { display: flex; align-items: center; gap: 8px; min-width: 150px; }
.komuta-root .fs-lossbar-track { flex: 1; height: 4px; border-radius: 2px; background: var(--color-surface-2); overflow: hidden; }
.komuta-root .fs-lossbar-fill { display: block; height: 100%; background: var(--fs-silent); opacity: 0.75; border-radius: 2px; }
.komuta-root .fs-lossbar-val { color: var(--color-fg); font-weight: 600; font-variant-numeric: tabular-nums; min-width: 64px; text-align: right; }
.komuta-root .fs-pill { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; }
.komuta-root .fs-pill.danger { background: var(--fs-urgent-soft); color: var(--fs-urgent); }
.komuta-root .fs-pill.slate { background: var(--fs-slate-soft); color: var(--fs-slate); font-weight: 700; }
.komuta-root .fs-pill.neutral { background: transparent; color: var(--color-fg-2); font-weight: 500; padding-left: 0; }
.komuta-root .fs-foot { margin-top: 8px; font-size: 12px; color: var(--color-muted); }

/* Skeleton (ForesightBand) */
.komuta-root .fs-cards { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
.komuta-root .fs-card { display: block; width: 100%; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 12px; padding: 16px; }
.komuta-root .fs-skel { background: var(--color-surface-2); border-radius: 6px; animation: fs-pulse 1.4s ease-in-out infinite; }
@keyframes fs-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.5; } }
@media (prefers-reduced-motion: reduce) { .komuta-root .fs-skel { animation: none; } }
@media (max-width: 900px) { .komuta-root .fs-combo }
@media (max-width: 1100px) {
  .komuta-root .fs-kpi { padding-right: 0; flex-basis: 100%; }
  .komuta-root .fs-dens { padding-left: 0; border-left: 0; border-top: 1px solid var(--color-border); padding-top: 16px; flex-basis: 100%; }
}
@media (max-width: 760px) {
  .komuta-root .fs-cards { grid-template-columns: 1fr; }
  .komuta-root .fs-hero, .komuta-root .fs-detail { padding: 16px; }
  .komuta-root .fs-kpi-num { font-size: 28px; }
}
`;
