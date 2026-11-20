"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import type { CockpitForesightSnapshot } from "@/lib/api";
import type { Locale } from "@/lib/i18n";
import {
  NO_REGION,
  buildDirectiveLines,
  regionDensity,
  buildPlainText,
  fmtQ,
  type Horizon,
  type DensityItem,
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

/** İki parçalı donut — toplam ortada; yaylar arasında küçük boşluk. */
function Donut({
  silentQ, stockQ, totalQ, silentPct, scale, unit, label,
}: {
  silentQ: number; stockQ: number; totalQ: number; silentPct: number;
  scale: RiskScale; unit: string; label: string;
}) {
  const R = 50;
  const C = 2 * Math.PI * R;
  const GAP = 3;
  const both = silentQ > 0 && stockQ > 0;
  const sLen = (silentPct / 100) * C;
  const arc = (cls: string, len: number, offset: number) => (
    <circle
      className={cls} cx="66" cy="66" r={R} fill="none" strokeWidth="16"
      strokeDasharray={`${Math.max(0, len - (both ? GAP : 0))} ${C}`} strokeDashoffset={-offset}
      transform="rotate(-90 66 66)"
    />
  );
  return (
    <svg className="fs-donut" viewBox="0 0 132 132" role="img" aria-label={label}>
      <title>{label}</title>
      <circle className="track" cx="66" cy="66" r={R} fill="none" strokeWidth="16" />
      {silentQ > 0 && arc("arc-silent", both ? sLen : C, 0)}
      {stockQ > 0 && arc("arc-stock", both ? C - sLen : C, both ? sLen : 0)}
      <text className="fs-donut-num" x="66" y="66" textAnchor="middle">{fmtQ(totalQ, scale)}</text>
      <text className="fs-donut-unit" x="66" y="82" textAnchor="middle">{unit}</text>
    </svg>
  );
}

const MAX_DENSITY_ROWS = 8;

export type DensityData = {
  title: string;
  sub: string;
  items: DensityItem[];
  /** Satır tıklanınca (ortalama satırı hariç). */
  onSelect?: (key: string) => void;
};

/** "Risk yoğunluğu": risk ÷ kendi hacmi — karşılaştırmalı yatay çubuklar. */
function DensityPanel({ T, data }: { T: TFn; data: DensityData }) {
  const { items, onSelect } = data;
  const bars = items.filter((i) => !i.ref);
  const hidden = Math.max(0, bars.length - MAX_DENSITY_ROWS);
  const keep = new Set(bars.slice(0, MAX_DENSITY_ROWS).map((i) => i.key));
  const shown = items.filter((i) => i.ref || keep.has(i.key));
  const max = Math.max(0, ...items.map((i) => i.pct));
  const pctT = (n: number) => T("foresight.pct", "%{n}", { n: n.toFixed(1) });
  return (
    <div className="fs-dens">
      <p className="fs-kpi-lead">{data.title}</p>
      <p className="fs-dens-sub">{data.sub}</p>
      {shown.length === 0 ? (
        <p className="fs-dens-sub">—</p>
      ) : (
        <ul className="fs-dens-list">
          {shown.map((i) => {
            const w = max > 0 ? Math.max(2, (i.pct / max) * 100) : 0;
            const inner = (
              <>
                <span className="fs-dens-name">
                  {i.ref ? `${i.label} ${pctT(i.pct)}` : i.label}
                </span>
                {i.ref ? (
                  <span className="fs-dens-refline" aria-hidden="true" />
                ) : (
                  <span className="fs-dens-track" aria-hidden="true">
                    <span className={`fs-dens-fill ${i.tone}`} style={{ width: `${w}%` }} />
                  </span>
                )}
                <span className="fs-dens-val">{i.ref ? "" : pctT(i.pct)}</span>
              </>
            );
            return (
              <li key={i.key} className={i.ref ? "fs-dens-item ref" : "fs-dens-item"}>
                {onSelect && !i.ref ? (
                  <button type="button" className="fs-dens-row" onClick={() => onSelect(i.key)}>{inner}</button>
                ) : (
                  <div className="fs-dens-row">{inner}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {hidden > 0 && (
        <p className="fs-dens-more">{T("foresight.dens.more", "+{n} daha", { n: hidden })}</p>
      )}
    </div>
  );
}

/**
 * KPI kartı + donut — hero, bölge ve distribütör özetlerinin ortak bloğu.
 * Tüm sayılar çağıranın verdiği GÖRÜNEN (yuvarlanmış) değerlerdir.
 */
export function SplitSummary({
  T, unit, scale, totalQ, silentQ, stockQ, silentSub, stockSub, lead, tail, shownQ, boxed = true,
  density,
}: {
  T: TFn; unit: string; scale: RiskScale;
  totalQ: number; silentQ: number; stockQ: number;
  silentSub: string; stockSub: string;
  lead: string; tail?: string;
  /** Hero sayım animasyonu için gösterilen değer (erişilebilir metin her zaman tam değer). */
  shownQ?: number;
  boxed?: boolean;
  density: DensityData;
}) {
  const silentPct = totalQ > 0 ? Math.round((silentQ / totalQ) * 100) : 0;
  const stockPct = totalQ > 0 ? 100 - silentPct : 0;
  const pct = (n: number) => T("foresight.pct", "%{n}", { n });
  const full = `${fmtQ(totalQ, scale)} ${unit}`;
  const silentTitle = T("foresight.silent.title", "Sessizleşen müşteriler");
  const stockTitle = T("foresight.part.stock", "Stok-out (30 gün)");
  const row = (cls: "silent" | "stock", label: string, q: number, share: number, sub: string) => (
    <div className={`fs-krow ${cls}`}>
      <span className="fs-sw" aria-hidden="true" />
      <div>
        <span className="fs-krow-label">{label}</span>
        <div className="fs-krow-val">
          {fmtQ(q, scale)} {unit} <span className="fs-krow-pct">· {pct(share)} · {sub}</span>
        </div>
      </div>
    </div>
  );
  const donutLabel = `${silentTitle}: ${fmtQ(silentQ, scale)} ${unit} (${pct(silentPct)}); ${stockTitle}: ${fmtQ(stockQ, scale)} ${unit} (${pct(stockPct)})`;
  return (
    <div className={boxed ? "fs-summary" : undefined}>
      <div className="fs-split">
      <div className="fs-kpi">
        <div className="fs-kpi-card">
          <p className="fs-kpi-lead">{lead}</p>
          <p className="fs-kpi-big">
            <span className="fs-kpi-num">
              {shownQ == null ? full : (
                <>
                  <span className="fs-sr">{full}</span>
                  <span aria-hidden="true">{fmtQ(shownQ, scale)} {unit}</span>
                </>
              )}
            </span>
            {tail && <span className="fs-kpi-tail">{tail}</span>}
          </p>
          <div className="fs-kpi-rows">
            {row("silent", silentTitle, silentQ, silentPct, silentSub)}
            {row("stock", stockTitle, stockQ, stockPct, stockSub)}
          </div>
        </div>
        <Donut
          silentQ={silentQ} stockQ={stockQ} totalQ={totalQ} silentPct={silentPct}
          scale={scale} unit={unit} label={donutLabel}
        />
      </div>
      <DensityPanel T={T} data={density} />
      </div>
    </div>
  );
}

export function ForesightHero({
  snap, view, T, unit, horizon, onSelectRegion,
}: Omit<CommonProps, "locale"> & { snap: CockpitForesightSnapshot; view: RiskView; onSelectRegion: (key: string) => void }) {
  const shownQ = useCountUp(view.totalQ, String(horizon));
  return (
    <div className="fs-hero">
      <SplitSummary
        T={T} unit={unit} scale={view.scale} boxed={false}
        totalQ={view.totalQ} silentQ={view.silentQ} stockQ={view.stockQ} shownQ={shownQ}
        lead={T("foresight.hero.lead", "Bu gidişle önümüzdeki {h} ayda", { h: horizon })}
        tail={T("foresight.hero.tail", "hacim risk altında")}
        density={{
          title: T("foresight.dens.title", "Risk yoğunluğu"),
          sub: T("foresight.dens.sub_hero", "hacim kaybı riskinin bölgenin kendi hacmine oranı ({h} ay)", { h: horizon }),
          items: regionDensity(snap, view, horizon, (r) => regionLabelOf(r, T), T("foresight.dens.avg_country", "Türkiye ortalaması")),
          onSelect: onSelectRegion,
        }}
        silentSub={T("foresight.part.customers", "{n} müşteri", { n: snap.silent.customerCount })}
        stockSub={T("foresight.part.stock_sub", "{s} ürün · {d} distribütör", {
          s: snap.stockout.skuCount, d: snap.stockout.distCount,
        })}
      />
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
            <th scope="col" className="num">{T("foresight.tbl.risk", "Hacim kaybı riski ({h} ay)", { h: horizon })}</th>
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
