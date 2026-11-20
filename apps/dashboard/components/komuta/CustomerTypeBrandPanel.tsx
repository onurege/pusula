"use client";

import { Fragment, type CSSProperties } from "react";
import type { KomutaCustomerTypeBrandSnapshot, ValueUnit } from "@/lib/api";
import { formatCompact } from "@/components/komuta/format";
import { t as translate, type Locale } from "@/lib/i18n";
import { displayName } from "@/lib/display-case";

type Metric = "ciro" | "hacim";

/**
 * md34 — Müşteri Tipi × Marka kırılım paneli (cockpit).
 *
 * Tasarım Komuta'daki "Bölge × Ürün Grubu" heatmap'iyle aynı ızgara deseni:
 * satır = müşteri tipi, sütun = Top 8 marka + "Diğer", sağ uçta satır
 * toplamı, en alt satır (isTotal) dip toplam. Backend her hücrede hem ciro
 * hem hacim (adet) taşıdığı için Hacim/Ciro toggle'ı client-side, refetch
 * olmadan çalışır (transform-only, layout thrash yok — sadece metin/renk
 * güncellenir, grid boyutları sabit kalır).
 */
/** Açıktan koyuya 6 duraklı mavi skala (CSS değişkeni; tema başına ayrı). */
const CTB_STOPS = 6;

export function CustomerTypeBrandPanel({
  data,
  title,
  icon = "🧭",
  unit = "tl",
  volumeShort = "70cl",
  locale = "tr",
  periodLabel,
}: {
  data: KomutaCustomerTypeBrandSnapshot;
  title?: string;
  icon?: string;
  /** Global birim (üstteki ₺/hacim toggle) — panelin metriğini sürer. */
  unit?: ValueUnit;
  /** Tenant hacim kısaltması (70cl). */
  volumeShort?: string;
  locale?: Locale;
  /** Seçili periyodun etiketi ("Son 12 ay") — tablo bu pencereyi kullanır. */
  periodLabel?: string;
}) {
  const resolvedTitle = title ?? translate(locale, "panel.cockpit.customertypebrand", "Müşteri Grup Kırılımı × Marka");
  // Metrik global birimden gelir — panelin kendi toggle'ı kaldırıldı.
  const metric: Metric = unit === "tl" ? "ciro" : "hacim";
  const { markalar, rows } = data;
  const hasData = markalar.length > 0 && rows.length > 0;
  const unitLabel = metric === "ciro" ? "₺" : volumeShort;

  const rowTotal = (cells: { marka: string; ciro: number; hacim: number }[]) =>
    cells.reduce((a, c) => a + c[metric], 0);

  // Küçük veri seti (≤9 tip × ≤9 marka) — memoize etmeye gerek yok, her
  // render'da yeniden hesaplamak ölçülemeyecek kadar ucuz.

  // Tek yönlü (≥0) sürekli skala: konum = sıra (yüzdelik) ile log-büyüklüğün
  // ortalaması. Sıra, büyük bir hücrenin (Off Trade) skalayı ezmesini engeller;
  // log-büyüklük 12 ile 80K gibi çok farklı ölçekleri ayrıştırır.
  const values = rows
    .filter((r) => !r.isTotal)
    .flatMap((r) => r.cells.map((c) => c[metric]))
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  const logLo = values.length ? Math.log(values[0]) : 0;
  const logHi = values.length ? Math.log(values[values.length - 1]) : 0;
  function position(v: number): number {
    const n = values.length;
    if (n <= 1) return 0.5;
    let lo = 0;
    while (lo < n && values[lo] < v) lo++;
    let hi = lo;
    while (hi < n && values[hi] === v) hi++;
    const pct = (lo + hi - 1) / 2 / (n - 1);
    const mag = logHi > logLo ? (Math.log(v) - logLo) / (logHi - logLo) : 0.5;
    return (pct + mag) / 2;
  }
  function cellStyle(v: number): CSSProperties | undefined {
    if (v <= 0) return undefined;
    const x = position(v);
    const pos = x * (CTB_STOPS - 1);
    const i = Math.min(CTB_STOPS - 2, Math.floor(pos));
    const f = Math.round((pos - i) * 100);
    return {
      background: `color-mix(in oklab, var(--ctb-s${i}) ${100 - f}%, var(--ctb-s${i + 1}))`,
      color: x >= 0.62 ? "var(--ctb-fg-strong)" : "var(--ctb-fg)",
    };
  }
  const legendStops = Array.from({ length: CTB_STOPS }, (_, i) => `var(--ctb-s${i})`).join(", ");

  return (
    <div className="panel ctb-panel">
      <div className="panel-header">
        <div className="panel-title">
          <span className="icon">{icon}</span> {resolvedTitle}
        </div>
      </div>

      {!hasData ? (
        <div className="empty-note">{translate(locale, "komuta.ctb.empty", "Müşteri tipi × marka verisi yok.")}</div>
      ) : (
        <div
          className="ctb-grid"
          style={{
            gridTemplateColumns: `minmax(120px, 1.2fr) repeat(${markalar.length}, minmax(58px, 1fr)) minmax(78px, 0.9fr)`,
          }}
        >
          <div className="ctb-head">{translate(locale, "komuta.channeltype.filter_label", "Grup Kırılımı")}</div>
          {markalar.map((m) => (
            <div key={m} className="ctb-head" title={m}>
              {displayName(m)}
            </div>
          ))}
          <div className="ctb-head right">{translate(locale, "komuta.ctb.bottom_total", "Dip Toplam")}</div>

          {rows.map((row) => {
            const total = rowTotal(row.cells);
            const rowCls = row.isTotal ? " ctb-total-row" : "";
            return (
              <Fragment key={row.musteriTipi}>
                <div className={`ctb-region${rowCls}`} title={displayName(row.musteriTipi)}>
                  {displayName(row.musteriTipi)}
                </div>
                {row.cells.map((cell) => {
                  const v = cell[metric];
                  return (
                    <div
                      key={cell.marka}
                      className={`ctb-cell${v > 0 ? "" : " empty"}${rowCls}`}
                      style={row.isTotal ? undefined : cellStyle(v)}
                      title={`${displayName(row.musteriTipi)} × ${displayName(cell.marka)}\n${translate(locale, "komuta.metric.ciro", "Ciro")}: ${formatCompact(cell.ciro)} ₺\n${translate(locale, "komuta.metric.hacim", "Hacim")}: ${formatCompact(cell.hacim)} ${volumeShort}`}
                    >
                      {v > 0 ? formatCompact(v) : ""}
                    </div>
                  );
                })}
                <div className={`ctb-rowtotal${rowCls}`}>
                  {total > 0 ? formatCompact(total) : "—"}
                </div>
              </Fragment>
            );
          })}
        </div>
      )}

      {hasData && values.length > 0 && (
        <div className="ctb-legend" aria-hidden="true">
          <span>{formatCompact(values[0])}</span>
          <span className="ctb-legend-grad" style={{ background: `linear-gradient(90deg, ${legendStops})` }} />
          <span>{formatCompact(values[values.length - 1])}</span>
          <span className="ctb-legend-unit">{unitLabel}</span>
        </div>
      )}

      <div className="ctb-hint">
        {translate(
          locale,
          "komuta.ctb.hint2",
          "{period} · Top 8 marka (ciroya göre) + \"Diğer\" · birim: {unit} · dip satır tüm müşteri tiplerinin toplamı.",
          { unit: unitLabel, period: periodLabel ?? translate(locale, "komuta.ctb.period_default", "Seçili periyot") },
        )}
      </div>

      <style jsx>{`
        .ctb-panel {
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        .ctb-toggle {
          display: inline-flex;
          align-items: center;
          gap: 2px;
          padding: 2px;
          border-radius: 8px;
          background: var(--color-surface-2);
          border: 1px solid var(--color-border);
        }
        .ctb-toggle button {
          appearance: none;
          border: none;
          background: transparent;
          color: var(--color-muted);
          font-size: 11px;
          font-weight: 600;
          padding: 4px 10px;
          border-radius: 6px;
          cursor: pointer;
          transition: background-color 200ms cubic-bezier(0.2, 0.8, 0.2, 1),
            color 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
        }
        .ctb-toggle button.on {
          background: var(--color-surface);
          color: var(--color-fg);
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
        }
        .ctb-toggle button:hover:not(.on) {
          color: var(--color-fg);
        }

        .ctb-grid {
          display: grid;
          gap: 4px;
          font-size: 11px;
          overflow-x: auto;
        }
        .ctb-grid .ctb-head {
          display: flex;
          align-items: center;
          justify-content: center;
          text-align: center;
          padding: 6px 4px;
          font-size: 10px;
          color: var(--color-muted);
          font-weight: 600;
          border-bottom: 1px solid var(--color-border);
          min-height: 32px;
        }
        .ctb-grid .ctb-head.right {
          justify-content: flex-end;
          padding-right: 8px;
        }
        .ctb-grid .ctb-region {
          display: flex;
          align-items: center;
          padding: 6px 10px;
          min-height: 40px;
          color: var(--color-fg);
          font-weight: 600;
          font-size: 11.5px;
          border-bottom: 1px solid var(--color-border);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .ctb-grid .ctb-cell {
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 6px 4px;
          min-height: 40px;
          text-align: center;
          font-feature-settings: "tnum";
          font-variant-numeric: tabular-nums;
          font-weight: 600;
          border-bottom: 1px solid var(--color-border);
          border-radius: 4px;
        }
        .ctb-grid .ctb-rowtotal {
          display: flex;
          align-items: center;
          justify-content: flex-end;
          padding: 6px 8px;
          min-height: 40px;
          font-feature-settings: "tnum";
          font-variant-numeric: tabular-nums;
          color: var(--color-accent, #6366f1);
          font-weight: 700;
          font-size: 11.5px;
          border-bottom: 1px solid var(--color-border);
        }
        .ctb-panel {
          --ctb-s0: #EEF4FA; --ctb-s1: #CFE1F1; --ctb-s2: #9CC3E3; --ctb-s3: #5F9DCF; --ctb-s4: #2F76B4; --ctb-s5: #154D85;
          --ctb-fg: #1F2A30; --ctb-fg-strong: #FFFFFF;
        }
        :global(:root[data-theme="dark"]) .ctb-panel {
          --ctb-s0: #1E2631; --ctb-s1: #203449; --ctb-s2: #244A6B; --ctb-s3: #2C6391; --ctb-s4: #3A80B8; --ctb-s5: #5BA2DA;
          --ctb-fg: #E6ECF2; --ctb-fg-strong: #FFFFFF;
        }
        .ctb-grid .ctb-cell.empty { color: var(--color-muted-2, #a8a29e); }
        .ctb-grid .ctb-rowtotal { color: var(--color-fg); }
        .ctb-legend {
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 8px;
          font-size: 11px;
          font-weight: 600;
          font-variant-numeric: tabular-nums;
          color: var(--color-muted);
        }
        .ctb-legend-grad { width: 200px; height: 10px; border-radius: 5px; }
        .ctb-legend-unit { font-weight: 400; }

        .ctb-grid .ctb-region.ctb-total-row,
        .ctb-grid .ctb-rowtotal.ctb-total-row {
          font-weight: 700;
          border-top: 1px solid var(--color-border-strong, var(--color-border));
          background: var(--color-surface-2);
        }
        .ctb-grid .ctb-cell.ctb-total-row {
          border-top: 1px solid var(--color-border-strong, var(--color-border));
          background: var(--color-surface-2);
          color: var(--color-fg);
          font-weight: 700;
        }

        .ctb-hint {
          font-size: 10.5px;
          color: var(--color-muted-2);
          line-height: 1.4;
        }
      `}</style>
    </div>
  );
}
