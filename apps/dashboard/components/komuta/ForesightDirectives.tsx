"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { CockpitForesightSnapshot } from "@/lib/api";
import type { Locale } from "@/lib/i18n";
import {
  NO_REGION,
  buildDirectiveLines,
  regionStack,
  type StackData,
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

/** Birim etiketi (9L/70cl) — sayının rakamlarıyla karışmasın diye küçük ve ayrık. */
export function U({ unit }: { unit: string }) {
  return <span className="fs-u">{unit}</span>;
}

const MAX_ROWS = 10;

/** Satır içi pay: sessizleşme / stockout yüzdeleri, toplamı her zaman 100. */
function splitShares(silentQ: number, stockQ: number): [number, number] {
  const total = silentQ + stockQ;
  if (total <= 0) return [0, 0];
  const s = Math.round((silentQ / total) * 100);
  return [s, 100 - s];
}

/** Distribütör detayı: üç çubuklu karşılaştırma (dist / bölge ort. / Türkiye ort.). */
export type DensityData = { title: string; sub: string; items: DensityItem[] };

function DensityPanel({ T, data }: { T: TFn; data: DensityData }) {
  const { items } = data;
  const max = Math.max(0, ...items.map((i) => i.pct));
  const pctT = (n: number) => T("foresight.pct", "%{n}", { n: n.toFixed(1) });
  return (
    <div className="fs-dens">
      <p className="fs-kpi-lead">{data.title}</p>
      <p className="fs-dens-sub">{data.sub}</p>
      {items.length === 0 ? (
        <p className="fs-dens-sub">—</p>
      ) : (
        <ul className="fs-dens-list">
          {items.map((i) => (
            <li key={i.key} className="fs-dens-item">
              <div className="fs-dens-row">
                <span className="fs-dens-name">{i.label}</span>
                <span className="fs-dens-track" aria-hidden="true">
                  <span className={`fs-dens-fill ${i.tone}`} style={{ width: `${max > 0 ? Math.max(2, (i.pct / max) * 100) : 0}%` }} />
                </span>
                <span className="fs-dens-val">{pctT(i.pct)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export type StackPanelData = {
  title: string;
  /** "Türkiye ort." / "Bölge ort." etiketi (yoğunluk ortalaması satırı). */
  avgLabel: string;
  /** "+N bölge" / "+N distribütör". */
  moreLabel: (n: number) => string;
  stack: StackData;
  footerQ: number;
  selectedKey?: string | null;
  onSelect: (key: string) => void;
};

/** Tek grafik: iki renkli yığılmış çubuk (sessizleşme + stockout) + toplam + yoğunluk. */
function StackPanel({ T, unit, scale, data }: { T: TFn; unit: string; scale: RiskScale; data: StackPanelData }) {
  const [sort, setSort] = useState<"vol" | "dens">("vol");
  const { rows, avgPct } = data.stack;
  const v = (q: number) => `${fmtQ(q, scale)} ${unit}`;
  const pctT = (n: number) => T("foresight.pct", "%{n}", { n: n.toFixed(1) });
  const sharePct = (n: number) => T("foresight.pct", "%{n}", { n });
  const sorted = useMemo(() => {
    const r = [...rows];
    if (sort === "vol") return r.sort((a, b) => b.totalQ - a.totalQ);
    return r.sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1) || b.totalQ - a.totalQ);
  }, [rows, sort]);
  const shown = sorted.slice(0, MAX_ROWS);
  const hidden = sorted.length - shown.length;
  const max = Math.max(0, ...rows.map((r) => r.totalQ));
  const refAt = sort === "dens" && avgPct != null
    ? (() => { const i = shown.findIndex((r) => (r.pct ?? -1) <= avgPct); return i < 0 ? shown.length : i; })()
    : -1;
  const sToggle = (id: "vol" | "dens", text: string) => (
    <button type="button" aria-pressed={sort === id} onClick={() => setSort(id)}>{text}</button>
  );
  const refRow = (
    <li key="__avg__" className="fs-stk-ref">
      <span>{data.avgLabel} {avgPct != null ? pctT(avgPct) : ""}</span>
      <span className="fs-dens-refline" aria-hidden="true" />
    </li>
  );
  const items: React.ReactNode[] = [];
  shown.forEach((r, i) => {
    if (i === refAt) items.push(refRow);
    const w = max > 0 ? Math.max(2, (r.totalQ / max) * 100) : 0;
    const above = avgPct != null && r.pct != null && r.pct > avgPct;
    const [sShare, oShare] = splitShares(r.silentQ, r.stockQ);
    const tip = T("foresight.stk.tip", "Sessizleşme {a} ({sp}) · Stockout {b} ({op}) · satışa oranı {d}", {
      a: v(r.silentQ), b: v(r.stockQ), d: r.pct != null ? pctT(r.pct) : "—",
      sp: sharePct(sShare), op: sharePct(oShare),
    });
    items.push(
      <li key={r.key}>
        <button
          type="button" className={`fs-stk-row${data.selectedKey === r.key ? " open" : ""}`}
          title={tip} aria-label={`${r.label}: ${tip}`} aria-expanded={data.selectedKey === r.key}
          aria-controls="fs-detail" onClick={() => data.onSelect(r.key)}
        >
          <span className="fs-stk-name">{r.label}</span>
          <span className="fs-stk-track" aria-hidden="true">
            <span className="fs-stk-bar" style={{ width: `${w}%` }}>
              <span className="s" style={{ flexGrow: r.silentQ }} />
              <span className="o" style={{ flexGrow: r.stockQ }} />
            </span>
          </span>
          <span className="fs-stk-split" aria-hidden="true">
            <span className="s">{sharePct(sShare)}</span>
            <span className="o">{sharePct(oShare)}</span>
          </span>
          <span className="fs-stk-total">{fmtQ(r.totalQ, scale)}<U unit={unit} /></span>
          <span className={`fs-stk-dens${above ? " above" : ""}`}>
            {r.pct != null ? <>{above && <span aria-hidden="true">▲ </span>}{pctT(r.pct)}</> : "—"}
          </span>
          <span className="fs-chev" aria-hidden="true">›</span>
        </button>
      </li>,
    );
  });
  if (refAt === shown.length && refAt >= 0) items.push(refRow);
  return (
    <div className="fs-dens fs-stk">
      <div className="fs-stk-head">
        <p className="fs-kpi-lead">{data.title}</p>
        <div className="fs-horizon" role="group" aria-label={T("foresight.stk.sort", "Sıralama")}>
          {sToggle("vol", T("foresight.stk.sort_vol", "Kayıp hacmi"))}
          {sToggle("dens", T("foresight.stk.sort_dens", "Satışa oranı"))}
        </div>
      </div>
      <p className="fs-stk-legend">
        <span className="fs-lg silent"><i aria-hidden="true" />{T("foresight.hero.chip.silent", "Sessizleşme")}</span>
        <span className="fs-lg stock"><i aria-hidden="true" />{T("foresight.hero.chip.stock", "Stockout")}</span>
        {avgPct != null && (
          <span className="fs-lg-note">{T("foresight.stk.avg", "% = kaybın kendi satışına oranı · {label} {p}", { label: data.avgLabel, p: pctT(avgPct) })}</span>
        )}
      </p>
      <ul className="fs-dens-list">{items}</ul>
      {hidden > 0 && <p className="fs-dens-more">{data.moreLabel(hidden)}</p>}
      <p className="fs-stk-foot">
        <span>{T("foresight.tbl.total", "Toplam")}</span>
        <span>{fmtQ(data.footerQ, scale)}<U unit={unit} /></span>
      </p>
    </div>
  );
}

/**
 * KPI kartı + donut — hero, bölge ve distribütör özetlerinin ortak bloğu.
 * Tüm sayılar çağıranın verdiği GÖRÜNEN (yuvarlanmış) değerlerdir.
 */
export function SplitSummary({
  T, unit, scale, totalQ, silentQ, stockQ, silentSub, stockSub, lead, tail, shownQ, boxed = true,
  panel,
}: {
  T: TFn; unit: string; scale: RiskScale;
  totalQ: number; silentQ: number; stockQ: number;
  silentSub: string; stockSub: string;
  lead: string; tail?: string;
  /** Hero sayım animasyonu için gösterilen değer (erişilebilir metin her zaman tam değer). */
  shownQ?: number;
  boxed?: boolean;
  panel: React.ReactNode;
}) {
  const silentPct = totalQ > 0 ? Math.round((silentQ / totalQ) * 100) : 0;
  const stockPct = totalQ > 0 ? 100 - silentPct : 0;
  const pct = (n: number) => T("foresight.pct", "%{n}", { n });
  const full = `${fmtQ(totalQ, scale)} ${unit}`;
  const silentTitle = T("foresight.silent.title", "Sessizleşen müşteriler");
  const stockTitle = T("foresight.part.stock", "Stockout (30 gün)");
  const row = (cls: "silent" | "stock", label: string, q: number, share: number, sub: string) => (
    <div className={`fs-krow ${cls}`}>
      <span className="fs-sw" aria-hidden="true" />
      <div>
        <span className="fs-krow-label">{label}</span>
        <div className="fs-krow-val">
          {fmtQ(q, scale)}<U unit={unit} /> <span className="fs-krow-pct">· {pct(share)} · {sub}</span>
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
              {shownQ == null ? <>{fmtQ(totalQ, scale)}<U unit={unit} /></> : (
                <>
                  <span className="fs-sr">{full}</span>
                  <span aria-hidden="true">{fmtQ(shownQ, scale)}<U unit={unit} /></span>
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
      {panel}
      </div>
    </div>
  );
}

export function DistStackPanel({
  T, unit, scale, data,
}: { T: TFn; unit: string; scale: RiskScale; data: StackPanelData }) {
  return <StackPanel T={T} unit={unit} scale={scale} data={data} />;
}
export { DensityPanel };

export function ForesightHero({
  snap, view, T, unit, horizon, onSelectRegion, selectedKey,
}: Omit<CommonProps, "locale"> & {
  snap: CockpitForesightSnapshot; view: RiskView;
  onSelectRegion: (key: string) => void; selectedKey: string | null;
}) {
  const shownQ = useCountUp(view.totalQ, String(horizon));
  return (
    <div className="fs-hero">
      <SplitSummary
        T={T} unit={unit} scale={view.scale} boxed={false}
        totalQ={view.totalQ} silentQ={view.silentQ} stockQ={view.stockQ} shownQ={shownQ}
        lead={T("foresight.hero.lead", "Bu gidişle önümüzdeki {h} ayda", { h: horizon })}
        tail={T("foresight.hero.tail", "hacim risk altında")}
        panel={
          <StackPanel
            T={T} unit={unit} scale={view.scale}
            data={{
              title: T("foresight.stk.regions", "Bölgeler"),
              avgLabel: T("foresight.stk.avg_country", "Türkiye ort."),
              moreLabel: (n) => T("foresight.stk.more_regions", "+{n} bölge", { n }),
              stack: regionStack(snap, view, horizon, (r) => regionLabelOf(r, T)),
              footerQ: view.totalQ, selectedKey, onSelect: onSelectRegion,
            }}
          />
        }
        silentSub={T("foresight.part.customers", "{n} müşteri", { n: snap.silent.customerCount })}
        stockSub={T("foresight.part.stock_sub", "{s} ürün · {d} distribütör", {
          s: snap.stockout.skuCount, d: snap.stockout.distCount,
        })}
      />
      <p className="fs-hero-caption">
        {T("foresight.hero.caption", "sessizleşme {h} ay + stockout 30 gün", { h: horizon })}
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

export { NO_REGION };
