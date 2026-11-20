"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type {
  CockpitForesightSnapshot,
  ForesightSilentCustomer,
  ForesightStockSku,
} from "@/lib/api";
import { formatCompact } from "@/components/komuta/format";
import { t as translate, type Locale } from "@/lib/i18n";
import {
  NO_REGION,
  keyOf,
  paretoCount,
  type Horizon,
} from "@/components/komuta/foresight-directive";
import { ForesightHero, ForesightRegionCards } from "@/components/komuta/ForesightDirectives";
import { displayName } from "@/lib/display-case";

const HORIZONS: Horizon[] = [1, 3, 6];
type CardId = "silent" | "stock";

type Row = { key: string; label: string; sub?: string; count: number; loss: number };

export { paretoCount };

const neg = (n: number) => `−${formatCompact(Math.abs(n))}`;

export function ForesightDrill({
  snap,
  title,
  unit,
  locale,
}: {
  snap: CockpitForesightSnapshot;
  title: string;
  unit: string;
  locale: Locale;
}) {
  const T = (key: string, def: string, vars?: Record<string, string | number>) =>
    translate(locale, key, def, vars);
  const [horizon, setHorizon] = useState<Horizon>(3);
  const [card, setCard] = useState<CardId | null>(null);
  // Drill yolu: bölge anahtarı (NO_REGION = tanımsız) → distribütör id.
  const [regionKey, setRegionKey] = useState<string | null>(null);
  const [distId, setDistId] = useState<number | null>(null);
  const evidenceRef = useRef<HTMLDivElement>(null);
  const [scrollTick, setScrollTick] = useState(0);

  // "Detay": bölge kartından drill'i aç (sessizleşme kartı, o bölge seviyesi) ve kaydır.
  function openRegionDetail(key: string) {
    const hasSilent = snap.silent.dists.some((d) => keyOf(d.region) === key && d.customerCount > 0);
    setCard(hasSilent ? "silent" : "stock");
    setRegionKey(key);
    setDistId(null);
    setScrollTick((n) => n + 1);
  }
  useEffect(() => {
    if (scrollTick === 0) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    evidenceRef.current?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  }, [scrollTick]);

  const { silent, stockout } = snap;
  const silentEmpty = silent.customerCount === 0 || silent.monthlyVolumeLoss <= 0;
  const stockEmpty = stockout.skuCount === 0 || stockout.lostVolume <= 0;
  const regionLabel = (k: string) => (k === NO_REGION ? T("foresight.region_undefined", "Bölge tanımsız") : displayName(k));

  function selectCard(id: CardId) {
    setCard((cur) => (cur === id ? null : id));
    setRegionKey(null);
    setDistId(null);
  }

  return (
    <section className="fs-band" aria-label={title}>
      <div className="fs-head">
        <span className="fs-label">{title}</span>
        <div className="fs-horizon" role="group" aria-label={T("foresight.horizon", "Ufuk")}>
          {HORIZONS.map((h) => (
            <button key={h} type="button" aria-pressed={horizon === h} onClick={() => setHorizon(h)}>
              {T("foresight.horizon.opt", "{n} ay", { n: h })}
            </button>
          ))}
        </div>
      </div>

      <ForesightHero snap={snap} T={T} unit={unit} horizon={horizon} />
      <ForesightRegionCards
        snap={snap} T={T} unit={unit} locale={locale} horizon={horizon}
        onDetail={openRegionDetail}
      />

      <div className="fs-evidence" ref={evidenceRef}>
      <p className="fs-sublabel">{T("foresight.evidence", "Kanıt")}</p>
      <div className="fs-cards">
        <button
          type="button"
          className="fs-card"
          aria-pressed={card === "silent"}
          disabled={silentEmpty}
          onClick={() => selectCard("silent")}
        >
          <span className="fs-card-title">{T("foresight.silent.title", "Sessizleşen müşteriler")}</span>
          {silentEmpty ? (
            <span className="fs-card-empty">{T("foresight.empty", "Risk görünmüyor.")}</span>
          ) : (
            <>
              <span className="fs-card-big">
                {T("foresight.silent.big", "−{loss} {unit} / ay", { loss: formatCompact(silent.monthlyVolumeLoss), unit })}
              </span>
              <span className="fs-card-sub">
                {T("foresight.silent.sub", "{count} müşteri · böyle giderse {h} ayda −{proj} {unit}", {
                  count: silent.customerCount,
                  h: horizon,
                  proj: formatCompact(silent.monthlyVolumeLoss * horizon),
                  unit,
                })}
              </span>
              <span className="fs-card-accent">
                {T("foresight.silent.pareto", "{k} müşteriyi geri kazanmak kaybın %80'ini kapatır", { k: silent.paretoCount })}
              </span>
            </>
          )}
        </button>

        <button
          type="button"
          className="fs-card"
          aria-pressed={card === "stock"}
          disabled={stockEmpty}
          onClick={() => selectCard("stock")}
        >
          <span className="fs-card-title">{T("foresight.stock.title", "Stok-out riski · 30 gün")}</span>
          {stockEmpty ? (
            <span className="fs-card-empty">{T("foresight.empty", "Risk görünmüyor.")}</span>
          ) : (
            <>
              <span className="fs-card-big">−{formatCompact(stockout.lostVolume)} {unit}</span>
              <span className="fs-card-sub">
                {T("foresight.stock.sub", "{dists} distribütör · {skus} ürün tükenecek", {
                  dists: stockout.distCount,
                  skus: stockout.skuCount,
                })}
              </span>
              {stockout.lowConfidenceShare > 0.3 && (
                <span className="fs-badge">
                  {T("foresight.stock.low_conf", "Stok verisi tahmini — düşük güven")}
                </span>
              )}
            </>
          )}
        </button>
      </div>

      {card === "silent" && !silentEmpty && (
        <SilentDrill
          dists={silent.dists}
          horizon={horizon}
          unit={unit}
          T={T}
          regionKey={regionKey}
          distId={distId}
          setRegionKey={setRegionKey}
          setDistId={setDistId}
          regionLabel={regionLabel}
        />
      )}
      {card === "stock" && !stockEmpty && (
        <StockDrill
          dists={stockout.dists}
          unit={unit}
          T={T}
          regionKey={regionKey}
          distId={distId}
          setRegionKey={setRegionKey}
          setDistId={setDistId}
          regionLabel={regionLabel}
        />
      )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------

type TFn = (key: string, def: string, vars?: Record<string, string | number>) => string;
type NavProps = {
  T: TFn;
  unit: string;
  regionKey: string | null;
  distId: number | null;
  setRegionKey: (k: string | null) => void;
  setDistId: (id: number | null) => void;
  regionLabel: (k: string) => string;
};

function Breadcrumb({
  T,
  regionKey,
  distName,
  setRegionKey,
  setDistId,
  regionLabel,
}: Pick<NavProps, "T" | "regionKey" | "setRegionKey" | "setDistId" | "regionLabel"> & { distName: string | null }) {
  const root = T("foresight.crumb.root", "Türkiye");
  const crumbs: { label: string; onClick: () => void }[] = [
    { label: root, onClick: () => { setRegionKey(null); setDistId(null); } },
  ];
  if (regionKey != null) {
    crumbs.push({ label: regionLabel(regionKey), onClick: () => setDistId(null) });
  }
  if (distName != null) crumbs.push({ label: displayName(distName), onClick: () => {} });
  return (
    <nav className="fs-crumbs" aria-label={T("foresight.crumb.nav", "Detay yolu")}>
      {crumbs.map((c, i) => {
        const last = i === crumbs.length - 1;
        return (
          <span key={i} style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            {i > 0 && <span aria-hidden="true">›</span>}
            {last ? <span aria-current="page">{c.label}</span> : <button type="button" onClick={c.onClick}>{c.label}</button>}
          </span>
        );
      })}
    </nav>
  );
}

function LossBar({ value, max, unit }: { value: number; max: number; unit: string }) {
  const pct = max > 0 ? Math.max(2, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="fs-lossbar">
      <span className="fs-lossbar-track" aria-hidden="true">
        <span className="fs-lossbar-fill" style={{ width: `${pct}%` }} />
      </span>
      <span className="fs-lossbar-val">{neg(value)} {unit}</span>
    </div>
  );
}

/** Bölge → distribütör gruplama (region null → NO_REGION). */
function useRegionRows<D extends { region: string | null; distId: number; distName: string }>(
  dists: D[],
  count: (d: D) => number,
  loss: (d: D) => number,
) {
  return useMemo(() => {
    const byRegion = new Map<string, Row>();
    for (const d of dists) {
      const k = keyOf(d.region);
      const cur = byRegion.get(k) ?? { key: k, label: k, count: 0, loss: 0 };
      cur.count += count(d);
      cur.loss += loss(d);
      byRegion.set(k, cur);
    }
    return [...byRegion.values()].sort((a, b) => b.loss - a.loss);
  }, [dists, count, loss]);
}

// -- Sessizleşen müşteriler -------------------------------------------------

const silentCount = (d: { customerCount: number }) => d.customerCount;
const silentLoss = (d: { monthlyVolumeLoss: number }) => d.monthlyVolumeLoss;

function SilentDrill(props: NavProps & {
  dists: CockpitForesightSnapshot["silent"]["dists"];
  horizon: Horizon;
}) {
  const { dists, horizon, T, unit, regionKey, distId, setRegionKey, setDistId, regionLabel } = props;
  const regions = useRegionRows(dists, silentCount, silentLoss);
  const inRegion = useMemo(
    () => (regionKey == null ? [] : dists.filter((d) => keyOf(d.region) === regionKey)),
    [dists, regionKey],
  );
  const dist = distId != null ? dists.find((d) => d.distId === distId) ?? null : null;

  const k = useMemo(() => {
    if (dist) return dist.paretoCount; // backend tam hesap
    const scope = regionKey != null ? inRegion : dists;
    const levelTotal = scope.reduce((a, d) => a + d.monthlyVolumeLoss, 0);
    return paretoCount(scope.flatMap((d) => d.customers.map((c) => c.monthlyVolume)), 0.8, levelTotal);
  }, [dist, regionKey, inRegion, dists]);
  const foot = (
    <p className="fs-foot">
      {T("foresight.pareto_level", "Bu seviyede {k} müşteri kaybın %80'i", { k })}
    </p>
  );
  const proj = T("foresight.col.projection", "{h} ay projeksiyon", { h: horizon });
  const crumb = (
    <Breadcrumb
      T={T} regionKey={regionKey} distName={dist?.distName ?? null}
      setRegionKey={setRegionKey} setDistId={setDistId} regionLabel={regionLabel}
    />
  );

  if (dist) {
    const rows = [...dist.customers].sort((a, b) => b.monthlyVolume - a.monthlyVolume);
    const max = rows[0]?.monthlyVolume ?? 0;
    return (
      <div className="fs-drill">
        {crumb}
        <table className="fs-table">
          <thead>
            <tr>
              <th scope="col">{T("foresight.col.customer", "Müşteri")}</th>
              <th scope="col" className="num">{T("foresight.col.silent_days", "Sessiz gün")}</th>
              <th scope="col">{T("foresight.col.loss_month", "Kayıp / ay")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id}>
                <td><CustomerLink c={c} T={T} /></td>
                <td className="num">{c.sessizGun}</td>
                <td><LossBar value={c.monthlyVolume} max={max} unit={unit} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {foot}
      </div>
    );
  }

  const isRegionLevel = regionKey == null;
  const rows: Row[] = isRegionLevel
    ? regions.map((r) => ({ ...r, label: regionLabel(r.key) }))
    : inRegion
        .map((d) => ({ key: String(d.distId), label: displayName(d.distName), count: d.customerCount, loss: d.monthlyVolumeLoss }))
        .sort((a, b) => b.loss - a.loss);
  const max = rows[0]?.loss ?? 0;
  return (
    <div className="fs-drill">
      {crumb}
      <table className="fs-table">
        <thead>
          <tr>
            <th scope="col">{isRegionLevel ? T("foresight.col.region", "Bölge") : T("foresight.col.dist", "Distribütör")}</th>
            <th scope="col" className="num">{T("foresight.col.customers", "Müşteri")}</th>
            <th scope="col">{T("foresight.col.loss_month", "Kayıp / ay")}</th>
            <th scope="col" className="num">{proj}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>
                <button
                  type="button"
                  className="fs-rowbtn"
                  onClick={() => (isRegionLevel ? setRegionKey(r.key) : setDistId(Number(r.key)))}
                >
                  {r.label}
                </button>
              </td>
              <td className="num">{r.count}</td>
              <td><LossBar value={r.loss} max={max} unit={unit} /></td>
              <td className="num">{neg(r.loss * horizon)} {unit}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {foot}
    </div>
  );
}

/**
 * Müşteri satırı — customer-modal.tsx tam MapCustomer (lat/lng, risk alanları)
 * ister; öngörü verisi bunu taşımadığı için modal açılamaz. Harita ?sehir=
 * filtresini destekler (sales-map); müşteri-id odaklama paramı yok.
 */
function CustomerLink({ c, T }: { c: ForesightSilentCustomer; T: TFn }) {
  const href = c.sehir ? `/v3/harita?sehir=${encodeURIComponent(c.sehir)}` : "/v3/harita";
  return (
    <Link href={href} className="fs-rowbtn" title={T("foresight.leaf.map_hint", "Haritada aç")}>
      {displayName(c.unvan)}
      {c.sehir && <span className="fs-sub">{displayName(c.sehir)}</span>}
    </Link>
  );
}

// -- Stok-out ---------------------------------------------------------------

const stockCount = (d: { skuCount: number }) => d.skuCount;
const stockLoss = (d: { lostVolume: number }) => d.lostVolume;

function StockDrill(props: NavProps & { dists: CockpitForesightSnapshot["stockout"]["dists"] }) {
  const { dists, T, unit, regionKey, distId, setRegionKey, setDistId, regionLabel } = props;
  const regions = useRegionRows(dists, stockCount, stockLoss);
  const total = useMemo(() => dists.reduce((a, d) => a + d.lostVolume, 0), [dists]);
  const dist = distId != null ? dists.find((d) => d.distId === distId) ?? null : null;
  const crumb = (
    <Breadcrumb
      T={T} regionKey={regionKey} distName={dist?.distName ?? null}
      setRegionKey={setRegionKey} setDistId={setDistId} regionLabel={regionLabel}
    />
  );

  if (dist) {
    const rows = [...dist.skus].sort((a, b) => b.lostVolume - a.lostVolume);
    const max = rows[0]?.lostVolume ?? 0;
    const dayU = T("foresight.unit.day", "g");
    return (
      <div className="fs-drill">
        {crumb}
        <table className="fs-table">
          <thead>
            <tr>
              <th scope="col">{T("foresight.col.product", "Ürün")}</th>
              <th scope="col" className="num">{T("foresight.col.days_left", "Kalan gün")}</th>
              <th scope="col" className="num">{T("foresight.col.daily", "Normal günlük satış")}</th>
              <th scope="col" className="num">{T("foresight.col.turnover", "Devir")}</th>
              <th scope="col">{T("foresight.col.loss_30", "30 günde kayıp")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.skuId}>
                <td>
                  <Link
                    href={`/v3/stok-tukenme?distId=${dist.distId}`}
                    className="fs-rowbtn"
                    title={T("foresight.leaf.stock_hint", "Stok tükenmeyi aç")}
                  >
                    {displayName(s.skuName)}
                    {s.brand && <span className="fs-sub">{displayName(s.brand)}</span>}
                  </Link>
                </td>
                <td className="num"><DaysLeft s={s} unit={dayU} /></td>
                <td className="num">
                  {formatCompact(s.forecastDailyVolume)} {T("foresight.per_day", "{unit}/gün", { unit })}
                </td>
                <td className="num">{s.turnoverDays != null ? `${Math.round(s.turnoverDays)} ${dayU}` : "—"}</td>
                <td><LossBar value={s.lostVolume} max={max} unit={unit} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const isRegionLevel = regionKey == null;
  const rows: Row[] = isRegionLevel
    ? regions.map((r) => ({ ...r, label: regionLabel(r.key) }))
    : dists
        .filter((d) => keyOf(d.region) === regionKey)
        .map((d) => ({ key: String(d.distId), label: displayName(d.distName), count: d.skuCount, loss: d.lostVolume }))
        .sort((a, b) => b.loss - a.loss);
  const max = rows[0]?.loss ?? 0;
  return (
    <div className="fs-drill">
      {crumb}
      <table className="fs-table">
        <thead>
          <tr>
            <th scope="col">{isRegionLevel ? T("foresight.col.region", "Bölge") : T("foresight.col.dist", "Distribütör")}</th>
            <th scope="col" className="num">{T("foresight.col.products", "Ürün")}</th>
            <th scope="col">{T("foresight.col.loss_30", "30 günde kayıp")}</th>
            <th scope="col" className="num">{T("foresight.col.share", "Pay")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>
                <button
                  type="button"
                  className="fs-rowbtn"
                  onClick={() => (isRegionLevel ? setRegionKey(r.key) : setDistId(Number(r.key)))}
                >
                  {r.label}
                </button>
              </td>
              <td className="num">{r.count}</td>
              <td><LossBar value={r.loss} max={max} unit={unit} /></td>
              <td className="num">{total > 0 ? `%${Math.round((r.loss / total) * 100)}` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DaysLeft({ s, unit }: { s: ForesightStockSku; unit: string }) {
  if (s.daysLeft == null) return <>—</>;
  const danger = s.daysLeft <= 7;
  return <span className={`fs-pill ${danger ? "danger" : "warn"}`}>{Math.round(s.daysLeft)} {unit}</span>;
}
