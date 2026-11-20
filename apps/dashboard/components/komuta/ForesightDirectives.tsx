"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import type { CockpitForesightSnapshot } from "@/lib/api";
import type { Locale } from "@/lib/i18n";
import {
  NO_REGION,
  buildDirectiveLines,
  buildPlainText,
  fmtQ,
  type Horizon,
  type RegionPlan,
  type RiskScale,
  type RiskView,
  type TFn,
} from "@/components/komuta/foresight-directive";
import { displayName } from "@/lib/display-case";

const COUNT_UP_MS = 1200;

/** 0 → target ease-out sayımı; prefers-reduced-motion'da anında. `restartKey` değişince yeniden oynar. */
function useCountUp(target: number, restartKey: string): number {
  const [value, setValue] = useState(target);
  useEffect(() => {
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || target <= 0) {
      setValue(target);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / COUNT_UP_MS);
      setValue(target * (1 - Math.pow(1 - p, 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    setValue(0);
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, restartKey]);
  return value;
}


type CommonProps = { T: TFn; unit: string; locale: Locale; horizon: Horizon };

/** Hero'daki bölünmüş özet (iki parça yan yana + tek ince oran barı) — detay seviyelerinde de kullanılır. */
export function SplitSummary({
  T, unit, scale, totalQ, silentQ, stockQ, silentCount, skuCount, heading, horizon,
}: {
  T: TFn; unit: string; scale: RiskScale;
  totalQ: number; silentQ: number; stockQ: number;
  silentCount: number; skuCount: number;
  heading: string; horizon: Horizon;
}) {
  const silentPct = totalQ > 0 ? Math.round((silentQ / totalQ) * 100) : 0;
  const stockPct = totalQ > 0 ? 100 - silentPct : 0;
  const pct = (n: number) => T("foresight.pct", "%{n}", { n });
  const part = (cls: "silent" | "stock", label: string, q: number, share: number, sub: string) => (
    <div className={`fs-part ${cls}`}>
      <span className="fs-part-label"><span className="fs-dot" aria-hidden="true" />{label}</span>
      <span className="fs-part-val">
        {fmtQ(q, scale)} {unit} <span className="fs-part-pct">· {pct(share)}</span>
      </span>
      <span className="fs-part-sub">{sub}</span>
    </div>
  );
  return (
    <div className="fs-summary">
      <p className="fs-summary-total">
        <span className="fs-summary-lead">
          {heading} · {T("foresight.tbl.risk", "Risk ({h} ay)", { h: horizon })}
        </span>
        <span className="fs-summary-num">{fmtQ(totalQ, scale)} {unit}</span>
      </p>
      <div className="fs-parts">
        {part("silent", T("foresight.silent.title", "Sessizleşen müşteriler"), silentQ, silentPct,
          T("foresight.part.customers", "{n} müşteri", { n: silentCount }))}
        {part("stock", T("foresight.part.stock", "Stok-out (30 gün)"), stockQ, stockPct,
          T("foresight.tbl.n_products", "{n} ürün", { n: skuCount }))}
      </div>
      <div className="fs-split" aria-hidden="true">
        <span className="fs-split-silent" style={{ width: `${silentPct}%` }} />
        <span className="fs-split-stock" style={{ width: `${stockPct}%` }} />
      </div>
    </div>
  );
}

export function ForesightHero({
  snap, view, T, unit, horizon,
}: Omit<CommonProps, "locale"> & { snap: CockpitForesightSnapshot; view: RiskView }) {
  const { scale, silentQ, stockQ, totalQ, silentPct, stockPct } = view;
  const shownQ = useCountUp(totalQ, String(horizon));
  const full = `${fmtQ(totalQ, scale)} ${unit}`;
  const pct = (n: number) => T("foresight.pct", "%{n}", { n });
  const part = (label: string, q: number, share: number, sub: string, cls: "silent" | "stock") => (
    <div className={`fs-part ${cls}`}>
      <span className="fs-part-label">
        <span className="fs-dot" aria-hidden="true" />
        {label}
      </span>
      <span className="fs-part-val">
        {fmtQ(q, scale)} {unit} <span className="fs-part-pct">· {pct(share)}</span>
      </span>
      <span className="fs-part-sub">{sub}</span>
    </div>
  );
  return (
    <div className="fs-hero">
      <p className="fs-hero-lead">{T("foresight.hero.lead", "Bu gidişle önümüzdeki {h} ayda", { h: horizon })}</p>
      <p className="fs-hero-line">
        <span className="fs-hero-num">
          <span className="fs-sr">{full}</span>
          <span aria-hidden="true">{fmtQ(shownQ, scale)} {unit}</span>
        </span>
        <span className="fs-hero-tail">{T("foresight.hero.tail", "hacim risk altında")}</span>
      </p>
      <div className="fs-parts">
        {part(
          T("foresight.silent.title", "Sessizleşen müşteriler"), silentQ, silentPct,
          T("foresight.part.customers", "{n} müşteri", { n: snap.silent.customerCount }), "silent",
        )}
        {part(
          T("foresight.part.stock", "Stok-out (30 gün)"), stockQ, stockPct,
          T("foresight.part.stock_sub", "{s} ürün · {d} distribütör", {
            s: snap.stockout.skuCount, d: snap.stockout.distCount,
          }), "stock",
        )}
      </div>
      <div className="fs-split" aria-hidden="true">
        <span className="fs-split-silent" style={{ width: `${silentPct}%` }} />
        <span className="fs-split-stock" style={{ width: `${stockPct}%` }} />
      </div>
      <p className="fs-hero-caption">
        {T("foresight.hero.caption", "sessizleşme {h} ay + stok-out 30 gün", { h: horizon })}
        {snap.stockout.lowConfidenceShare > 0.3 && (
          <span className="fs-note"> · {T("foresight.stock.low_conf", "Stok verisi tahmini — düşük güven")}</span>
        )}
      </p>
    </div>
  );
}

function Bold({ text }: { text: string }) {
  return (
    <>
      {text.split(/\*\*(.+?)\*\*/g).map((part, i) =>
        i % 2 === 1 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part}</Fragment>,
      )}
    </>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* aşağıdaki fallback'e düş */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/** Hazır direktif — sakin alıntı bloğu + kopyala. */
export function RegionDirective({
  plan, label, T, unit, locale, horizon,
}: CommonProps & { plan: RegionPlan; label: string }) {
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const lines = buildDirectiveLines(plan, T, unit);

  async function onCopy() {
    const ok = await copyText(buildPlainText(plan, label, horizon, lines, T, locale, unit));
    setState(ok ? "ok" : "fail");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  return (
    <div className="fs-quote">
      <ol className="fs-dir-list">
        {lines.map((l, i) => (
          <li key={i}><Bold text={l} /></li>
        ))}
      </ol>
      <div className="fs-dir-actions">
        <button type="button" className="fs-btn primary" onClick={onCopy}>
          {state === "ok"
            ? T("foresight.dir.copied", "Kopyalandı ✓")
            : state === "fail"
              ? T("foresight.dir.copy_fail", "Kopyalanamadı")
              : T("foresight.dir.copy", "Kopyala")}
        </button>
        <span className="fs-sr" role="status">
          {state === "ok" ? T("foresight.dir.copied", "Kopyalandı ✓") : ""}
        </span>
      </div>
    </div>
  );
}

export const regionLabelOf = (region: string | null, T: TFn) =>
  region ? displayName(region) : T("foresight.region_undefined", "Bölge tanımsız");

/** Türkiye seviyesi: tüm bölgeler tek yönetici tablosu; satır = detay aç/kapat. */
export function ForesightRegionTable({
  view, T, unit, horizon, selectedKey, onSelect,
}: Omit<CommonProps, "locale"> & {
  view: RiskView;
  selectedKey: string | null;
  onSelect: (key: string) => void;
}) {
  const { scale, rows } = view;
  if (rows.length === 0) return null;
  const v = (q: number) => `${fmtQ(q, scale)} ${unit}`;
  return (
    <div className="fs-tbl-wrap">
      <table className="fs-rt" aria-label={T("foresight.tbl.aria", "Bölge bazında risk")}>
        <thead>
          <tr>
            <th scope="col">{T("foresight.col.region", "Bölge")}</th>
            <th scope="col" className="num">{T("foresight.tbl.risk", "Risk ({h} ay)", { h: horizon })}</th>
            <th scope="col" className="num">{T("foresight.hero.chip.silent", "Sessizleşme")}</th>
            <th scope="col" className="num">{T("foresight.hero.chip.stock", "Stok-out")}</th>
            <th scope="col">{T("foresight.tbl.priority", "Öncelik")}</th>
            <th scope="col"><span className="fs-sr">{T("foresight.dir.detail", "Detay")}</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const open = selectedKey === r.plan.key;
            const label = regionLabelOf(r.plan.region, T);
            const w = view.maxRowQ > 0 ? Math.max(2, (r.totalQ / view.maxRowQ) * 100) : 0;
            return (
              <tr key={r.plan.key} className={open ? "open" : undefined} onClick={() => onSelect(r.plan.key)}>
                <th scope="row">
                  <button
                    type="button"
                    className="fs-rowbtn"
                    aria-expanded={open}
                    aria-controls="fs-detail"
                    onClick={(e) => { e.stopPropagation(); onSelect(r.plan.key); }}
                  >
                    {label}
                  </button>
                </th>
                <td className="num">
                  <span className="fs-riskcell">
                    <span className="fs-riskbar" aria-hidden="true"><span style={{ width: `${w}%` }} /></span>
                    <span className="fs-riskval">{v(r.totalQ)}</span>
                  </span>
                </td>
                <td className="num">
                  {r.plan.silent ? (
                    <>
                      {v(r.silentQ)}
                      <span className="fs-cellsub"> · {T("foresight.part.customers", "{n} müşteri", { n: r.plan.silent.customerCount })}</span>
                    </>
                  ) : "—"}
                </td>
                <td className="num">
                  {r.plan.stock ? (
                    <>
                      {v(r.stockQ)}
                      <span className="fs-cellsub"> · {T("foresight.tbl.n_products", "{n} ürün", { n: r.plan.stock.skuCount })}</span>
                    </>
                  ) : "—"}
                </td>
                <td className="fs-prio">
                  {r.plan.silent
                    ? T("foresight.tbl.priority_val", "{k} müşteri = %80", { k: r.plan.silent.k })
                    : "—"}
                </td>
                <td className="fs-chev" aria-hidden="true">›</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">{T("foresight.tbl.total", "Toplam")}</th>
            <td className="num"><span className="fs-riskcell"><span className="fs-riskval">{v(view.totalQ)}</span></span></td>
            <td className="num">{v(view.silentQ)}</td>
            <td className="num">{v(view.stockQ)}</td>
            <td />
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export { NO_REGION };
