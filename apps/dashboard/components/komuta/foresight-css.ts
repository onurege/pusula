/**
 * Cockpit Öngörü (foresight) bandı stilleri. `app/komuta/page.tsx` bunu
 * KOMUTA_CSS ile birlikte enjekte eder (sayfa kendi inline KOMUTA_CSS
 * kopyasını kullandığı için bu modül-dışı kurallar ayrı tutulur).
 */
export const FORESIGHT_CSS = `
/* ÖNGÖRÜ BANDI (foresight) — yalnız tema token'ları; light + dark otomatik */
.komuta-root .fs-band { margin-bottom: 14px; }
.komuta-root .fs-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; padding: 0 2px; }
.komuta-root .fs-label { font-size: 10.5px; color: var(--color-muted); text-transform: uppercase; letter-spacing: 0.6px; font-weight: 700; }
.komuta-root .fs-horizon { display: inline-flex; border: 1px solid var(--color-border); border-radius: 8px; overflow: hidden; }
.komuta-root .fs-horizon button { background: var(--color-surface); color: var(--color-fg-2); border: 0; padding: 4px 10px; font-size: 11px; font-weight: 600; cursor: pointer; }
.komuta-root .fs-horizon button + button { border-left: 1px solid var(--color-border); }
.komuta-root .fs-horizon button[aria-pressed="true"] { background: var(--color-accent-soft); color: var(--color-accent); }
.komuta-root .fs-cards { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
.komuta-root .fs-card { display: block; width: 100%; text-align: left; font: inherit; color: var(--color-fg); background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 10px; padding: 14px 16px; cursor: pointer; border-top: 2px solid var(--color-bad); }
.komuta-root .fs-card:hover:not(:disabled) { border-color: var(--color-border-strong); }
.komuta-root .fs-card[aria-pressed="true"] { border-color: var(--color-bad); box-shadow: 0 0 0 1px var(--color-bad); }
.komuta-root .fs-card:disabled { cursor: default; border-top-color: var(--color-border-strong); }
.komuta-root .fs-card:focus-visible, .komuta-root .fs-horizon button:focus-visible, .komuta-root .fs-crumbs button:focus-visible, .komuta-root .fs-rowbtn:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.komuta-root .fs-card-title { display: block; font-size: 10.5px; color: var(--color-muted); text-transform: uppercase; letter-spacing: 0.6px; font-weight: 600; margin-bottom: 8px; }
.komuta-root .fs-card-big { display: block; font-size: 24px; font-weight: 700; letter-spacing: -0.5px; color: var(--color-bad); line-height: 1.1; }
.komuta-root .fs-card-sub { display: block; margin-top: 6px; font-size: 11.5px; color: var(--color-fg-2); }
.komuta-root .fs-card-accent { display: block; margin-top: 4px; font-size: 11.5px; font-weight: 600; color: var(--color-accent); }
.komuta-root .fs-card-empty { display: block; font-size: 12px; color: var(--color-muted); padding: 6px 0; }
.komuta-root .fs-badge { display: inline-block; margin-top: 6px; font-size: 10.5px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: var(--color-warn-soft); color: var(--color-warn); border: 1px solid var(--color-warn); }
.komuta-root .fs-drill { margin-top: 12px; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 10px; padding: 12px 16px; }
.komuta-root .fs-crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; margin-bottom: 10px; color: var(--color-muted); }
.komuta-root .fs-crumbs button { background: none; border: 0; padding: 0; font: inherit; color: var(--color-accent); cursor: pointer; text-decoration: underline; }
.komuta-root .fs-crumbs [aria-current="page"] { color: var(--color-fg); font-weight: 600; }
.komuta-root .fs-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.komuta-root .fs-table th { text-align: left; font-size: 10.5px; font-weight: 600; color: var(--color-muted); text-transform: uppercase; letter-spacing: 0.4px; padding: 4px 8px; border-bottom: 1px solid var(--color-border); }
.komuta-root .fs-table td { padding: 7px 8px; border-bottom: 1px solid var(--color-border); color: var(--color-fg); vertical-align: middle; }
.komuta-root .fs-table .num { text-align: right; font-variant-numeric: tabular-nums; }
.komuta-root .fs-table th.num { text-align: right; }
.komuta-root .fs-rowbtn { background: none; border: 0; padding: 0; font: inherit; color: var(--color-fg); font-weight: 600; text-align: left; cursor: pointer; text-decoration: none; display: inline-block; }
.komuta-root .fs-rowbtn:hover { color: var(--color-accent); }
.komuta-root .fs-sub { color: var(--color-muted); font-size: 11px; font-weight: 400; margin-left: 6px; }
.komuta-root .fs-lossbar { display: flex; align-items: center; gap: 8px; min-width: 150px; }
.komuta-root .fs-lossbar-track { flex: 1; height: 6px; border-radius: 3px; background: var(--color-surface-2); overflow: hidden; }
.komuta-root .fs-lossbar-fill { display: block; height: 100%; background: var(--color-bad); border-radius: 3px; }
.komuta-root .fs-lossbar-val { color: var(--color-bad); font-weight: 600; font-variant-numeric: tabular-nums; min-width: 64px; text-align: right; }
.komuta-root .fs-pill { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }
.komuta-root .fs-pill.danger { background: var(--color-bad-soft); color: var(--color-bad); }
.komuta-root .fs-pill.warn { background: var(--color-warn-soft); color: var(--color-warn); }
.komuta-root .fs-foot { margin-top: 8px; font-size: 11.5px; font-weight: 600; color: var(--color-accent); }
.komuta-root .fs-skel { background: var(--color-surface-2); border-radius: 6px; animation: fs-pulse 1.4s ease-in-out infinite; }
@keyframes fs-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.5; } }
@media (prefers-reduced-motion: reduce) { .komuta-root .fs-skel { animation: none; } }
@media (max-width: 760px) { .komuta-root .fs-cards { grid-template-columns: 1fr; } .komuta-root .fs-drill { overflow-x: auto; } }
/* Bölge direktifleri (komuta masası) */
.komuta-root .fs-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.komuta-root .fs-hero { background: var(--color-surface); border: 1px solid var(--color-border); border-top: 2px solid var(--color-bad); border-radius: 10px; padding: 16px 18px; margin-bottom: 12px; }
.komuta-root .fs-hero-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 0; color: var(--color-fg-2); font-size: 14px; }
.komuta-root .fs-hero-num { font-size: 38px; font-weight: 800; letter-spacing: -1px; line-height: 1.1; color: var(--color-bad); font-variant-numeric: tabular-nums; }
.komuta-root .fs-hero-tail { font-size: 16px; font-weight: 600; color: var(--color-fg); }
.komuta-root .fs-hero-caption { margin: 6px 0 0; font-size: 11.5px; color: var(--color-muted); }
.komuta-root .fs-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.komuta-root .fs-chip { font-size: 12px; color: var(--color-fg-2); background: var(--color-surface-2); border: 1px solid var(--color-border); border-radius: 999px; padding: 3px 11px; font-variant-numeric: tabular-nums; }
.komuta-root .fs-chip strong { color: var(--color-bad); font-weight: 700; }
.komuta-root .fs-dirs { margin-bottom: 14px; }
.komuta-root .fs-dir-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 12px; }
.komuta-root .fs-dir { display: flex; flex-direction: column; gap: 10px; background: var(--color-surface); border: 1px solid var(--color-border); border-left: 3px solid var(--color-bad); border-radius: 10px; padding: 14px 16px; }
.komuta-root .fs-dir-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.komuta-root .fs-dir-region { margin: 0; font-size: 14px; font-weight: 700; color: var(--color-fg); }
.komuta-root .fs-dir-risk { text-align: right; display: flex; flex-direction: column; gap: 2px; }
.komuta-root .fs-dir-big { font-size: 18px; font-weight: 800; letter-spacing: -0.3px; color: var(--color-bad); line-height: 1.15; font-variant-numeric: tabular-nums; }
.komuta-root .fs-dir-small { font-size: 11px; color: var(--color-muted); font-variant-numeric: tabular-nums; }
.komuta-root .fs-dir-list { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 8px; flex: 1; font-size: 13.5px; line-height: 1.55; color: var(--color-fg-2); }
.komuta-root .fs-dir-list li::marker { color: var(--color-muted); font-weight: 700; }
.komuta-root .fs-dir-list strong { color: var(--color-fg); font-weight: 700; }
.komuta-root .fs-dir-actions { display: flex; gap: 8px; align-items: center; }
.komuta-root .fs-btn { font: inherit; font-size: 12px; font-weight: 600; padding: 5px 12px; border-radius: 8px; cursor: pointer; background: var(--color-surface); color: var(--color-fg-2); border: 1px solid var(--color-border); }
.komuta-root .fs-btn:hover { border-color: var(--color-border-strong); color: var(--color-fg); }
.komuta-root .fs-btn.primary { background: var(--color-accent-soft); color: var(--color-accent); border-color: var(--color-accent); }
.komuta-root .fs-btn:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.komuta-root .fs-dir-more { margin-top: 10px; }
.komuta-root .fs-sublabel { margin: 4px 2px 8px; font-size: 10.5px; color: var(--color-muted); text-transform: uppercase; letter-spacing: 0.6px; font-weight: 700; }
.komuta-root .fs-evidence { scroll-margin-top: 12px; }
@media (max-width: 760px) { .komuta-root .fs-dir-grid { grid-template-columns: 1fr; } .komuta-root .fs-hero-num { font-size: 30px; } }
`;
