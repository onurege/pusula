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
  buildDistRows,
  distDensity,
  distTriple,
  buildRiskView,
  fmtQ,
  paretoCount,
  type Horizon,
  type DistRiskRow,
  type RiskRow,
  type RiskScale,
  type RiskView,
  type TFn,
} from "@/components/komuta/foresight-directive";
import {
  ForesightHero,
  ForesightRegionTable,
  RegionDirective,
  SplitSummary,
  regionLabelOf,
} from "@/components/komuta/ForesightDirectives";
import { displayName } from "@/lib/display-case";

const HORIZONS: Horizon[] = [1, 3, 6];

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
  const [distId, setDistId] = useState<number | null>(null);
  const panelRef = useRef<HTMLElement>(null);

  const view = useMemo(() => buildRiskView(snap, horizon), [snap, horizon]);
  const selected = view.rows.find((r) => r.plan.key === selectedKey) ?? null;

  function onSelect(key: string) {
    if (key === selectedKey) {
      setSelectedKey(null);
      return;
    }
    setSelectedKey(key);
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

      <ForesightHero snap={snap} view={view} T={T} unit={unit} horizon={horizon} onSelectRegion={onSelect} />
      <ForesightRegionTable
        view={view} T={T} unit={unit} horizon={horizon}
        selectedKey={selectedKey} onSelect={onSelect}
      />

      {selected && (
        <RegionDetail
          key={selected.plan.key}
          panelRef={panelRef}
          snap={snap}
          row={selected}
          view={view}
          T={T}
          unit={unit}
          locale={locale}
          horizon={horizon}
          distId={distId}
          setDistId={setDistId}
          onClose={() => setSelectedKey(null)}
        />
      )}
    </section>
  );
}

function RegionDetail({
  panelRef, snap, row, view, T, unit, locale, horizon, distId, setDistId, onClose,
}: {
  panelRef: React.RefObject<HTMLElement | null>;
  snap: CockpitForesightSnapshot;
  row: RiskRow;
  view: RiskView;
  T: TFn;
  unit: string;
  locale: Locale;
  horizon: Horizon;
  distId: number | null;
  setDistId: (id: number | null) => void;
  onClose: () => void;
}) {
  const plan = row.plan;
  const label = regionLabelOf(plan.region, T);
  const dists = useMemo(
    () => buildDistRows(snap, plan.key, row.silentQ, row.stockQ, horizon),
    [snap, plan.key, row.silentQ, row.stockQ, horizon],
  );
  const dist = distId != null ? dists.find((d) => d.distId === distId) ?? null : null;
  const title = T("foresight.detail.title", "{region} — detay", { region: label });
  return (
    <section id="fs-detail" className="fs-detail" ref={panelRef} aria-label={title}>
      <header className="fs-detail-head">
        <h3 className="fs-detail-title">{title}</h3>
        <button type="button" className="fs-btn" onClick={onClose}>
          {T("foresight.detail.close", "Kapat")}
        </button>
      </header>
      <SplitSummary
        T={T} unit={unit} scale={view.scale}
        lead={T("foresight.summary.lead", "{name} · hacim kaybı riski ({h} ay)", { name: label, h: horizon })}
        tail={T("foresight.hero.tail", "hacim risk altında")}
        totalQ={row.totalQ} silentQ={row.silentQ} stockQ={row.stockQ}
        density={{
          title: T("foresight.dens.title_region", "Risk yoğunluğu — {name}", { name: label }),
          sub: T("foresight.dens.sub_region", "hacim kaybı riskinin distribütörün kendi hacmine oranı ({h} ay)", { h: horizon }),
          items: distDensity(
            snap, view.scale, horizon, plan.key, row.totalQ, dists,
            (n) => displayName(n), T("foresight.dens.avg_region", "Bölge ortalaması"),
          ),
          onSelect: (k) => setDistId(Number(k)),
        }}
        silentSub={T("foresight.part.customers", "{n} müşteri", { n: plan.silent?.customerCount ?? 0 })}
        stockSub={T("foresight.tbl.n_products", "{n} ürün", { n: plan.stock?.skuCount ?? 0 })}
      />
      <RegionDirective plan={plan} label={label} T={T} unit={unit} locale={locale} horizon={horizon} />
      <div className="fs-drill">
        <Breadcrumb T={T} regionLabel={label} distName={dist?.name ?? null} setDistId={setDistId} />
        {dist ? (
          <DistDetail snap={snap} dist={dist} view={view} regionRow={row} regionLabel={label} T={T} unit={unit} horizon={horizon} />
        ) : (
          <DistTable dists={dists} row={row} scale={view.scale} T={T} unit={unit} horizon={horizon} setDistId={setDistId} />
        )}
      </div>
    </section>
  );
}

/** Bölge → distribütör: bölge tablosuyla aynı dil; Toplam = bölge satırı. */
function DistTable({
  dists, row, scale, T, unit, horizon, setDistId,
}: {
  dists: DistRiskRow[];
  row: RiskRow;
  scale: RiskScale;
  T: TFn;
  unit: string;
  horizon: Horizon;
  setDistId: (id: number) => void;
}) {
  const v = (q: number) => `${fmtQ(q, scale)} ${unit}`;
  const max = dists[0]?.totalQ ?? 0;
  return (
    <div className="fs-tbl-wrap fs-inner">
      <table className="fs-rt" aria-label={T("foresight.dist.aria", "Distribütör bazında risk")}>
        <thead>
          <tr>
            <th scope="col">{T("foresight.col.dist", "Distribütör")}</th>
            <th scope="col" className="num">{T("foresight.tbl.risk", "Hacim kaybı riski ({h} ay)", { h: horizon })}</th>
            <th scope="col" className="num">{T("foresight.hero.chip.silent", "Sessizleşme")}</th>
            <th scope="col" className="num">{T("foresight.hero.chip.stock", "Stok-out")}</th>
            <th scope="col">{T("foresight.tbl.priority", "Öncelik")}</th>
            <th scope="col"><span className="fs-sr">{T("foresight.dir.detail", "Detay")}</span></th>
          </tr>
        </thead>
        <tbody>
          {dists.map((d) => (
            <tr key={d.distId} onClick={() => setDistId(d.distId)}>
              <th scope="row">
                <button
                  type="button"
                  className="fs-rowbtn"
                  onClick={(e) => { e.stopPropagation(); setDistId(d.distId); }}
                >
                  {displayName(d.name)}
                </button>
              </th>
              <td className="num">
                <span className="fs-riskcell">
                  <span className="fs-riskbar" aria-hidden="true">
                    <span style={{ width: `${max > 0 ? Math.max(2, (d.totalQ / max) * 100) : 0}%` }} />
                  </span>
                  <span className="fs-riskval">{v(d.totalQ)}</span>
                </span>
              </td>
              <td className="num">
                {d.customerCount > 0 ? (
                  <>
                    {v(d.silentQ)}
                    <span className="fs-cellsub"> · {T("foresight.part.customers", "{n} müşteri", { n: d.customerCount })}</span>
                  </>
                ) : "—"}
              </td>
              <td className="num">
                {d.skuCount > 0 ? (
                  <>
                    {v(d.stockQ)}
                    <span className="fs-cellsub"> · {T("foresight.tbl.n_products", "{n} ürün", { n: d.skuCount })}</span>
                  </>
                ) : "—"}
              </td>
              <td className="fs-prio">
                {d.paretoK > 0 ? T("foresight.tbl.priority_val", "{k} müşteri = %80", { k: d.paretoK }) : "—"}
              </td>
              <td className="fs-chev" aria-hidden="true">›</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">{T("foresight.tbl.total", "Toplam")}</th>
            <td className="num"><span className="fs-riskcell"><span className="fs-riskval">{v(row.totalQ)}</span></span></td>
            <td className="num">{v(row.silentQ)}</td>
            <td className="num">{v(row.stockQ)}</td>
            <td />
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** Tek distribütör: özet (hero deseni) + iki liste YAN YANA, her biri özetteki parçasının altında. */
function DistDetail({
  snap, dist, view, regionRow, regionLabel, T, unit, horizon,
}: {
  snap: CockpitForesightSnapshot; dist: DistRiskRow; view: RiskView; regionRow: RiskRow; regionLabel: string;
  T: TFn; unit: string; horizon: Horizon;
}) {
  const sd = snap.silent.dists.find((d) => d.distId === dist.distId);
  const od = snap.stockout.dists.find((d) => d.distId === dist.distId);
  const customers = useMemo(
    () => [...(sd?.customers ?? [])].sort((a, b) => b.monthlyVolume - a.monthlyVolume),
    [sd],
  );
  const skus = useMemo(() => [...(od?.skus ?? [])].sort((a, b) => b.lostVolume - a.lostVolume), [od]);
  const dayU = T("foresight.unit.day", "g");
  const maxC = customers[0]?.monthlyVolume ?? 0;
  const maxS = skus[0]?.lostVolume ?? 0;
  return (
    <>
      <SplitSummary
        T={T} unit={unit} scale={view.scale}
        lead={T("foresight.summary.lead", "{name} · hacim kaybı riski ({h} ay)", { name: displayName(dist.name), h: horizon })}
        tail={T("foresight.hero.tail", "hacim risk altında")}
        totalQ={dist.totalQ} silentQ={dist.silentQ} stockQ={dist.stockQ}
        density={{
          title: T("foresight.dens.title", "Risk yoğunluğu"),
          sub: T("foresight.dens.sub_dist", "hacim kaybı riskinin kendi hacmine oranı ({h} ay)", { h: horizon }),
          items: distTriple(snap, view, horizon, regionRow, dist, {
            dist: displayName(dist.name),
            region: T("foresight.dens.region_avg", "{name} ortalaması", { name: regionLabel }),
            country: T("foresight.dens.avg_country", "Türkiye ortalaması"),
          }),
        }}
        silentSub={T("foresight.part.customers", "{n} müşteri", { n: dist.customerCount })}
        stockSub={T("foresight.tbl.n_products", "{n} ürün", { n: dist.skuCount })}
      />
      <div className="fs-combo">
        <div className="fs-col">
          <h4 className="fs-sec">{T("foresight.detail.tab_silent", "Sessizleşen müşteriler ({n})", { n: dist.customerCount })}</h4>
          {customers.length === 0 ? (
            <p className="fs-empty">{T("foresight.empty.silent", "Bu distribütörde sessizleşen müşteri yok.")}</p>
          ) : (
            <>
              <table className="fs-table">
                <thead>
                  <tr>
                    <th scope="col">{T("foresight.col.customer", "Müşteri")}</th>
                    <th scope="col" className="num">{T("foresight.col.silent_days", "Sessiz gün")}</th>
                    <th scope="col">{T("foresight.col.loss_month", "Kayıp / ay")}</th>
                  </tr>
                </thead>
                <tbody>
                  {customers.map((c) => (
                    <tr key={c.id}>
                      <td><CustomerLink c={c} T={T} /></td>
                      <td className="num">{c.sessizGun}</td>
                      <td><LossBar value={c.monthlyVolume} max={maxC} unit={unit} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="fs-foot">
                {T("foresight.pareto_level", "Bu seviyede {k} müşteri kaybın %80'i", { k: sd?.paretoCount ?? 0 })}
              </p>
            </>
          )}
        </div>
        <div className="fs-col">
          <h4 className="fs-sec">{T("foresight.detail.sec_stock", "Tükenecek ürünler ({s})", { s: dist.skuCount })}</h4>
          {skus.length === 0 ? (
            <p className="fs-empty">{T("foresight.empty.stock", "Bu distribütörde 30 gün içinde tükenecek ürün yok.")}</p>
          ) : (
            <table className="fs-table">
              <thead>
                <tr>
                  <th scope="col">{T("foresight.col.product", "Ürün")}</th>
                  <th scope="col" className="num">{T("foresight.col.days_left", "Kalan gün")}</th>
                  <th scope="col">{T("foresight.col.loss_30", "30 günde kayıp")}</th>
                </tr>
              </thead>
              <tbody>
                {skus.map((s) => (
                  <tr key={s.skuId}>
                    <td>
                      <Link
                        href={`/v3/stok-tukenme?distId=${dist.distId}`}
                        className="fs-rowbtn"
                        title={T("foresight.leaf.stock_hint", "Stok tükenmeyi aç")}
                      >
                        {displayName(s.skuName)}
                      </Link>
                      <span className="fs-sub2">
                        {T("foresight.sku.sub", "günde {x} {unit} · devir {d}", {
                          x: formatCompact(s.forecastDailyVolume),
                          unit,
                          d: s.turnoverDays != null ? `${Math.round(s.turnoverDays)} ${dayU}` : "—",
                        })}
                      </span>
                    </td>
                    <td className="num"><DaysLeft s={s} unit={dayU} /></td>
                    <td><LossBar value={s.lostVolume} max={maxS} unit={unit} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------

type NavProps = {
  T: TFn;
  regionLabel: string;
  distName: string | null;
  setDistId: (id: number | null) => void;
};

/** "{Bölge} › {Dist}" — bölge parçası distribütör listesine geri döner. */
function Breadcrumb({ T, regionLabel, distName, setDistId }: NavProps) {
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

/**
 * Müşteri satırı — customer-modal.tsx tam MapCustomer (lat/lng, risk alanları)
 * ister; öngörü verisi bunu taşımadığı için modal açılamaz. Harita ?sehir=
 * filtresini destekler (sales-map); müşteri-id odaklama paramı yok.
 */
function CustomerLink({ c, T }: { c: ForesightSilentCustomer; T: TFn }) {
  const href = c.sehir ? `/v3/harita?sehir=${encodeURIComponent(c.sehir)}` : "/v3/harita";
  return (
    <>
    <Link href={href} className="fs-rowbtn" title={T("foresight.leaf.map_hint", "Haritada aç")}>
      {displayName(c.unvan)}
    </Link>
    {c.sehir && <span className="fs-sub2">{displayName(c.sehir)}</span>}
    </>
  );
}

function DaysLeft({ s, unit }: { s: ForesightStockSku; unit: string }) {
  if (s.daysLeft == null) return <>—</>;
  const tone = s.daysLeft <= 3 ? "danger" : s.daysLeft <= 7 ? "slate" : "neutral";
  return <span className={`fs-pill ${tone}`}>{Math.round(s.daysLeft)} {unit}</span>;
}
