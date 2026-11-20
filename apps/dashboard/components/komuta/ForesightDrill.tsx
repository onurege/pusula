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
  buildRiskView,
  keyOf,
  paretoCount,
  type Horizon,
  type RegionPlan,
  type TFn,
} from "@/components/komuta/foresight-directive";
import {
  ForesightHero,
  ForesightRegionTable,
  RegionDirective,
  regionLabelOf,
} from "@/components/komuta/ForesightDirectives";
import { displayName } from "@/lib/display-case";

const HORIZONS: Horizon[] = [1, 3, 6];
type TabId = "silent" | "stock";

export { paretoCount };

// Üst tablo/hero ile aynı dil: kayıp işaretsiz gösterilir (sütun başlığı "kayıp" diyor).
const neg = (n: number) => formatCompact(Math.abs(n));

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
  // Detay yalnız talep üzerine: tek açık bölge → sekme → distribütör id.
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>("silent");
  const [distId, setDistId] = useState<number | null>(null);
  const panelRef = useRef<HTMLElement>(null);

  const view = useMemo(() => buildRiskView(snap, horizon), [snap, horizon]);
  const selected = view.rows.find((r) => r.plan.key === selectedKey) ?? null;

  function onSelect(key: string) {
    if (key === selectedKey) {
      setSelectedKey(null);
      return;
    }
    const plan = view.rows.find((r) => r.plan.key === key)?.plan;
    setSelectedKey(key);
    setTab(plan?.silent ? "silent" : "stock");
    setDistId(null);
  }

  useEffect(() => {
    if (selectedKey == null) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    panelRef.current?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "nearest" });
  }, [selectedKey]);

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

      <ForesightHero snap={snap} view={view} T={T} unit={unit} horizon={horizon} />
      <ForesightRegionTable
        view={view} T={T} unit={unit} horizon={horizon}
        selectedKey={selectedKey} onSelect={onSelect}
      />

      {selected && (
        <RegionDetail
          key={selected.plan.key}
          panelRef={panelRef}
          snap={snap}
          plan={selected.plan}
          T={T}
          unit={unit}
          locale={locale}
          horizon={horizon}
          tab={tab}
          setTab={(t) => { setTab(t); setDistId(null); }}
          distId={distId}
          setDistId={setDistId}
          onClose={() => setSelectedKey(null)}
        />
      )}
    </section>
  );
}

function RegionDetail({
  panelRef, snap, plan, T, unit, locale, horizon, tab, setTab, distId, setDistId, onClose,
}: {
  panelRef: React.RefObject<HTMLElement | null>;
  snap: CockpitForesightSnapshot;
  plan: RegionPlan;
  T: TFn;
  unit: string;
  locale: Locale;
  horizon: Horizon;
  tab: TabId;
  setTab: (t: TabId) => void;
  distId: number | null;
  setDistId: (id: number | null) => void;
  onClose: () => void;
}) {
  const label = regionLabelOf(plan.region, T);
  const sDists = useMemo(() => snap.silent.dists.filter((d) => keyOf(d.region) === plan.key), [snap, plan.key]);
  const oDists = useMemo(() => snap.stockout.dists.filter((d) => keyOf(d.region) === plan.key), [snap, plan.key]);
  const nSilent = plan.silent?.customerCount ?? 0;
  const nStock = plan.stock?.skuCount ?? 0;
  const tabs: { id: TabId; text: string; n: number }[] = [
    { id: "silent", n: nSilent, text: T("foresight.detail.tab_silent", "Sessizleşen müşteriler ({n})", { n: nSilent }) },
    { id: "stock", n: nStock, text: T("foresight.detail.tab_stock", "Stok-out ({s} ürün)", { s: nStock }) },
  ];
  return (
    <section id="fs-detail" className="fs-detail" ref={panelRef} aria-label={T("foresight.detail.title", "{region} — detay", { region: label })}>
      <header className="fs-detail-head">
        <h3 className="fs-detail-title">{T("foresight.detail.title", "{region} — detay", { region: label })}</h3>
        <button type="button" className="fs-btn" onClick={onClose}>
          {T("foresight.detail.close", "Kapat")}
        </button>
      </header>
      <RegionDirective plan={plan} label={label} T={T} unit={unit} locale={locale} horizon={horizon} />
      <div className="fs-seg" role="group" aria-label={T("foresight.detail.switch", "Detay türü")}>
        {tabs.map((x) => (
          <button key={x.id} type="button" aria-pressed={tab === x.id} disabled={x.n === 0} onClick={() => setTab(x.id)}>
            {x.text}
          </button>
        ))}
      </div>
      {tab === "silent" ? (
        <SilentDrill
          dists={sDists} horizon={horizon} unit={unit} T={T}
          regionLabel={label} distId={distId} setDistId={setDistId}
        />
      ) : (
        <StockDrill
          dists={oDists} unit={unit} T={T}
          regionLabel={label} distId={distId} setDistId={setDistId}
        />
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------

type Row = { key: string; label: string; count: number; loss: number };
type NavProps = {
  T: TFn;
  unit: string;
  regionLabel: string;
  distId: number | null;
  setDistId: (id: number | null) => void;
};

/** "{Bölge} › {Dist}" — bölge parçası distribütör listesine geri döner. */
function Breadcrumb({
  T, regionLabel, distName, setDistId,
}: Pick<NavProps, "T" | "regionLabel" | "setDistId"> & { distName: string | null }) {
  return (
    <nav className="fs-crumbs" aria-label={T("foresight.crumb.nav", "Detay yolu")}>
      {distName == null ? (
        <span aria-current="page">{regionLabel}</span>
      ) : (
        <>
          <button type="button" onClick={() => setDistId(null)}>{regionLabel}</button>
          <span aria-hidden="true">›</span>
          <span aria-current="page">{displayName(distName)}</span>
        </>
      )}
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

// -- Sessizleşen müşteriler -------------------------------------------------


function SilentDrill(props: NavProps & {
  dists: CockpitForesightSnapshot["silent"]["dists"];
  horizon: Horizon;
}) {
  const { dists, horizon, T, unit, distId, setDistId, regionLabel } = props;
  const dist = distId != null ? dists.find((d) => d.distId === distId) ?? null : null;

  const k = useMemo(() => {
    if (dist) return dist.paretoCount; // backend tam hesap
    const levelTotal = dists.reduce((a, d) => a + d.monthlyVolumeLoss, 0);
    return paretoCount(dists.flatMap((d) => d.customers.map((c) => c.monthlyVolume)), 0.8, levelTotal);
  }, [dist, dists]);
  const foot = (
    <p className="fs-foot">
      {T("foresight.pareto_level", "Bu seviyede {k} müşteri kaybın %80'i", { k })}
    </p>
  );
  const proj = T("foresight.col.projection", "{h} ay projeksiyon", { h: horizon });
  const crumb = (
    <Breadcrumb T={T} regionLabel={regionLabel} distName={dist?.distName ?? null} setDistId={setDistId} />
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

  const rows: Row[] = dists
    .filter((d) => d.customerCount > 0)
    .map((d) => ({ key: String(d.distId), label: displayName(d.distName), count: d.customerCount, loss: d.monthlyVolumeLoss }))
    .sort((a, b) => b.loss - a.loss);
  const max = rows[0]?.loss ?? 0;
  return (
    <div className="fs-drill">
      {crumb}
      <table className="fs-table">
        <thead>
          <tr>
            <th scope="col">{T("foresight.col.dist", "Distribütör")}</th>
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
                  onClick={() => setDistId(Number(r.key))}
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


function StockDrill(props: NavProps & { dists: CockpitForesightSnapshot["stockout"]["dists"] }) {
  const { dists, T, unit, distId, setDistId, regionLabel } = props;
  const total = useMemo(() => dists.reduce((a, d) => a + d.lostVolume, 0), [dists]);
  const dist = distId != null ? dists.find((d) => d.distId === distId) ?? null : null;
  const crumb = (
    <Breadcrumb T={T} regionLabel={regionLabel} distName={dist?.distName ?? null} setDistId={setDistId} />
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

  const rows: Row[] = dists
    .filter((d) => d.skuCount > 0)
    .map((d) => ({ key: String(d.distId), label: displayName(d.distName), count: d.skuCount, loss: d.lostVolume }))
    .sort((a, b) => b.loss - a.loss);
  const max = rows[0]?.loss ?? 0;
  return (
    <div className="fs-drill">
      {crumb}
      <table className="fs-table">
        <thead>
          <tr>
            <th scope="col">{T("foresight.col.dist", "Distribütör")}</th>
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
                  onClick={() => setDistId(Number(r.key))}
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
  return <span className={`fs-pill ${danger ? "danger" : "neutral"}`}>{Math.round(s.daysLeft)} {unit}</span>;
}
