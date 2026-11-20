// Öngörü "komuta masası" — bölge yöneticisine iletilecek hazır direktiflerin
// saf (React'siz) üreticileri. Uygulama hiçbir şey göndermez; yönetici metni
// kopyalayıp telefon/WhatsApp/toplantıda kendisi iletir. Bölge yöneticisi adı
// veride yok → direktifler BÖLGE ADIYLA hitap eder.
import type { CockpitForesightSnapshot } from "@/lib/api";
import { formatCompact } from "@/components/komuta/format";
import type { Locale } from "@/lib/i18n";
import { displayName } from "@/lib/display-case";

export type Horizon = 1 | 3 | 6;
export type TFn = (key: string, def: string, vars?: Record<string, string | number>) => string;

export const NO_REGION = "__none__";
export const keyOf = (region: string | null) => region ?? NO_REGION;

/**
 * Kayba göre azalan sıralı değerlerden toplamın %80'ini kapatan en az eleman.
 * `levelTotal`: seviyenin GERÇEK toplamı (backend dist toplamları). Müşteri
 * listeleri dist başına kırpılı gelir ve kırpılan kuyruk en küçük değerlerdir;
 * eşiği dizinin kendi toplamına değil gerçek toplama göre almak sonucu tam
 * (backend `paretoCount` ile aynı) yapar.
 */
export function paretoCount(values: number[], share = 0.8, levelTotal?: number): number {
  const sorted = values.filter((v) => v > 0).sort((a, b) => b - a);
  const total = levelTotal != null && levelTotal > 0 ? levelTotal : sorted.reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  let acc = 0;
  for (let i = 0; i < sorted.length; i++) {
    acc += sorted[i];
    if (acc >= total * share) return i + 1;
  }
  return sorted.length;
}

type SilentPlan = {
  customerCount: number;
  /** Pareto (%80) müşteri sayısı, bölge seviyesinde. */
  k: number;
  volK: number;
  names: string[];
  /** Listelenen müşterilerin en kısa sessiz günü, 10'a aşağı yuvarlı. */
  minSilentDays: number;
};
type StockPlan = {
  distCount: number;
  skuCount: number;
  minDays: number;
  lostVol: number;
  urgent: { skuName: string; distName: string; days: number } | null;
};
export type RegionPlan = {
  key: string;
  region: string | null;
  /** Hacim riski — ufuk uygulanmış. */
  riskVol: number;
  silent: SilentPlan | null;
  stock: StockPlan | null;
};

/** Bölge bazlı risk + direktif girdileri; hacim riski azalan sıralı. */
export function buildRegionPlans(
  snap: CockpitForesightSnapshot,
  horizon: Horizon
): RegionPlan[] {
  const keys = new Map<string, string | null>();
  for (const d of snap.silent.dists) keys.set(keyOf(d.region), d.region);
  for (const d of snap.stockout.dists) keys.set(keyOf(d.region), d.region);

  const plans: RegionPlan[] = [];
  for (const [key, region] of keys) {
    const sDists = snap.silent.dists.filter((d) => keyOf(d.region) === key);
    const oDists = snap.stockout.dists.filter((d) => keyOf(d.region) === key);

    let silent: SilentPlan | null = null;
    let silentVol = 0;
    const customerCount = sDists.reduce((a, d) => a + d.customerCount, 0);
    if (customerCount > 0) {
      const customers = sDists.flatMap((d) => d.customers).sort((a, b) => b.monthlyVolume - a.monthlyVolume);
      const levelTotal = sDists.reduce((a, d) => a + d.monthlyVolumeLoss, 0);
      silentVol = levelTotal * horizon;
      const k = Math.min(
        paretoCount(customers.map((c) => c.monthlyVolume), 0.8, levelTotal),
        customers.length,
      );
      const top = customers.slice(0, k);
      const minSilent = customers.length ? Math.min(...customers.map((c) => c.sessizGun)) : 0;
      silent = {
        customerCount,
        k,
        volK: top.reduce((a, c) => a + c.monthlyVolume, 0),
        // Aynı unvanlı ayrı müşteri kayıtları olabiliyor — ad listesinde tekrar etmesin.
        names: [...new Set(customers.map((c) => displayName(c.unvan)))].slice(0, 3),
        minSilentDays: Math.floor(minSilent / 10) * 10,
      };
    }

    let stock: StockPlan | null = null;
    let stockVol = 0;
    const skuCount = oDists.reduce((a, d) => a + d.skuCount, 0);
    if (skuCount > 0) {
      let urgent: StockPlan["urgent"] = null;
      for (const d of oDists) {
        for (const s of d.skus) {
          if (s.daysLeft == null) continue;
          if (!urgent || s.daysLeft < urgent.days) {
            urgent = { skuName: s.skuName, distName: d.distName, days: Math.max(0, Math.round(s.daysLeft)) };
          }
        }
      }
      stockVol = oDists.reduce((a, d) => a + d.lostVolume, 0);
      stock = {
        distCount: oDists.filter((d) => d.skuCount > 0).length,
        skuCount,
        minDays: urgent ? urgent.days : 30,
        lostVol: stockVol,
        urgent,
      };
    }

    if (!silent && !stock) continue;
    plans.push({ key, region, riskVol: silentVol + stockVol, silent, stock });
  }
  return plans.sort((a, b) => b.riskVol - a.riskVol);
}

/** Toplam hacim riski: sessizleşme (aylık × ufuk) + stok-out (30 gün). */
export function heroRisk(snap: CockpitForesightSnapshot, horizon: Horizon) {
  const silentVol = snap.silent.monthlyVolumeLoss * horizon;
  const stockVol = snap.stockout.lostVolume;
  return { silentVol, stockVol, totalVol: silentVol + stockVol };
}

// ---------------------------------------------------------------------------
// Yönetici görünümü — TUTARLILIK KURALI: ekranda görünen her sayı, görünen
// hassasiyete (ortak ölçek) ÖNCE yuvarlanır; toplamlar yuvarlanmış parçaların
// toplamıdır. Tamsayı "ölçek birimi" (q) üzerinden çalışırız → kayan nokta yok.
// ---------------------------------------------------------------------------

export type RiskScale = { div: number; dec: number; suffix: string };

/** Bant genelinde TEK ölçek (toplama göre) — parçalar aynı birimde toplanabilsin. */
export function pickScale(total: number): RiskScale {
  const a = Math.abs(total);
  if (a >= 999_950_000) return { div: 1e9, dec: 1, suffix: "Mr" };
  if (a >= 999_950) return { div: 1e6, dec: 1, suffix: "M" };
  if (a >= 1_000) return { div: 1e3, dec: 1, suffix: "K" };
  return { div: 1, dec: 0, suffix: "" };
}

const stepOf = (s: RiskScale) => Math.pow(10, s.dec);
export const toQ = (v: number, s: RiskScale) => Math.round((v / s.div) * stepOf(s));
export const fmtQ = (q: number, s: RiskScale) => `${(q / stepOf(s)).toFixed(s.dec)}${s.suffix}`;

/** En büyük kalan yöntemi: ağırlıklara orantılı, toplamı TAM `target` olan tamsayılar. */
export function apportion(weights: number[], target: number): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0 || target <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (w / sum) * target);
  const out = exact.map(Math.floor);
  let left = target - out.reduce((a, b) => a + b, 0);
  const order = exact
    .map((e, i) => ({ i, r: e - Math.floor(e) }))
    .sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; left > 0 && order.length > 0; k = (k + 1) % order.length, left--) out[order[k].i] += 1;
  return out;
}

export type RiskRow = {
  plan: RegionPlan;
  /** Ölçek birimi (q) cinsinden GÖRÜNEN değerler; totalQ = silentQ + stockQ. */
  silentQ: number;
  stockQ: number;
  totalQ: number;
};
export type RiskView = {
  scale: RiskScale;
  silentQ: number;
  stockQ: number;
  totalQ: number;
  /** Yuvarlanmış parçalardan; toplamı 100. */
  silentPct: number;
  stockPct: number;
  rows: RiskRow[];
  maxRowQ: number;
};

export function buildRiskView(snap: CockpitForesightSnapshot, horizon: Horizon): RiskView {
  const hero = heroRisk(snap, horizon);
  const scale = pickScale(hero.totalVol);
  const silentQ = toQ(hero.silentVol, scale);
  const stockQ = toQ(hero.stockVol, scale);
  const totalQ = silentQ + stockQ;
  const silentPct = totalQ > 0 ? Math.round((silentQ / totalQ) * 100) : 0;
  const stockPct = totalQ > 0 ? 100 - silentPct : 0;

  const plans = buildRegionPlans(snap, horizon);
  // Sütun toplamları hero parçalarına TAM eşitlenir (bölge ham toplamı ≠ özet ise orantılanır).
  const sQ = apportion(plans.map((p) => (p.silent ? p.riskVol - (p.stock?.lostVol ?? 0) : 0)), silentQ);
  const oQ = apportion(plans.map((p) => p.stock?.lostVol ?? 0), stockQ);
  const rows = plans
    .map((plan, i) => ({ plan, silentQ: sQ[i], stockQ: oQ[i], totalQ: sQ[i] + oQ[i] }))
    .sort((a, b) => b.totalQ - a.totalQ || b.plan.riskVol - a.plan.riskVol);
  return { scale, silentQ, stockQ, totalQ, silentPct, stockPct, rows, maxRowQ: rows[0]?.totalQ ?? 0 };
}

/** Beklenen hacim (ham) = aylık baz × ufuk. Seviye: bütün / bölge / distribütör. */
export function expectedVolume(
  snap: CockpitForesightSnapshot,
  horizon: Horizon,
  level: { regionKey?: string; distId?: number } = {},
): number {
  const b = snap.baseline;
  if (!b) return 0;
  let monthly = b.monthlyVolume;
  if (level.distId != null) monthly = b.byDist.find((d) => d.distId === level.distId)?.monthlyVolume ?? 0;
  else if (level.regionKey != null)
    monthly = b.byDist.filter((d) => keyOf(d.region) === level.regionKey).reduce((a, d) => a + d.monthlyVolume, 0);
  return monthly * horizon;
}

export type DensityItem = {
  key: string;
  label: string;
  /** Risk ÷ beklenen hacim, % (1 ondalık). */
  pct: number;
  tone: "silent" | "slate";
  /** Ortalama referans satırı (kesikli). */
  ref?: boolean;
};

const densityPct = (q: number, expectedQ: number): number | null =>
  expectedQ > 0 ? Math.round((q / expectedQ) * 1000) / 10 : null;

/** Azalan sıralı çubuklar; ortalama satırı doğru konuma eklenir, ortalamanın üstü --silent, altı slate. */
function assembleDensity(
  entries: { key: string; label: string; pct: number }[],
  avg: { label: string; pct: number } | null,
): DensityItem[] {
  const bars = [...entries].sort((a, b) => b.pct - a.pct);
  const items: DensityItem[] = bars.map((b) => ({ ...b, tone: avg && b.pct > avg.pct ? "silent" : "slate" }));
  if (avg) {
    let at = bars.findIndex((b) => b.pct <= avg.pct);
    if (at < 0) at = bars.length;
    items.splice(at, 0, { key: "__avg__", label: avg.label, pct: avg.pct, tone: "slate", ref: true });
  }
  return items;
}

/** Hero: tüm bölgeler + Türkiye ortalaması. Değerler tablodaki GÖRÜNEN toplamlardan. */
export function regionDensity(
  snap: CockpitForesightSnapshot, view: RiskView, horizon: Horizon,
  labelOf: (region: string | null) => string, avgLabel: string,
): DensityItem[] {
  const entries: { key: string; label: string; pct: number }[] = [];
  for (const r of view.rows) {
    const pct = densityPct(r.totalQ, toQ(expectedVolume(snap, horizon, { regionKey: r.plan.key }), view.scale));
    if (pct != null) entries.push({ key: r.plan.key, label: labelOf(r.plan.region), pct });
  }
  const a = densityPct(view.totalQ, toQ(expectedVolume(snap, horizon), view.scale));
  return assembleDensity(entries, a != null ? { label: avgLabel, pct: a } : null);
}

/** Bölge detayı: bölgenin distribütörleri + bölge ortalaması. */
export function distDensity(
  snap: CockpitForesightSnapshot, scale: RiskScale, horizon: Horizon,
  regionKey: string, regionTotalQ: number, dists: DistRiskRow[],
  labelOf: (name: string) => string, avgLabel: string,
): DensityItem[] {
  const entries: { key: string; label: string; pct: number }[] = [];
  for (const d of dists) {
    const pct = densityPct(d.totalQ, toQ(expectedVolume(snap, horizon, { distId: d.distId }), scale));
    if (pct != null) entries.push({ key: String(d.distId), label: labelOf(d.name), pct });
  }
  const a = densityPct(regionTotalQ, toQ(expectedVolume(snap, horizon, { regionKey }), scale));
  return assembleDensity(entries, a != null ? { label: avgLabel, pct: a } : null);
}

/** Distribütör detayı: distribütör, bölge ortalaması, Türkiye ortalaması (üç çubuk). */
export function distTriple(
  snap: CockpitForesightSnapshot, view: RiskView, horizon: Horizon,
  regionRow: RiskRow, dist: DistRiskRow,
  labels: { dist: string; region: string; country: string },
): DensityItem[] {
  const sc = view.scale;
  const d = densityPct(dist.totalQ, toQ(expectedVolume(snap, horizon, { distId: dist.distId }), sc));
  const r = densityPct(regionRow.totalQ, toQ(expectedVolume(snap, horizon, { regionKey: regionRow.plan.key }), sc));
  const c = densityPct(view.totalQ, toQ(expectedVolume(snap, horizon), sc));
  const out: DensityItem[] = [];
  if (d != null) out.push({ key: "dist", label: labels.dist, pct: d, tone: "silent" });
  if (r != null) out.push({ key: "region", label: labels.region, pct: r, tone: "slate" });
  if (c != null) out.push({ key: "country", label: labels.country, pct: c, tone: "slate" });
  return out;
}

export type DistRiskRow = {
  distId: number;
  name: string;
  silentQ: number;
  stockQ: number;
  totalQ: number;
  customerCount: number;
  skuCount: number;
  /** Backend %80 müşteri sayısı; sessizleşme yoksa 0. */
  paretoK: number;
};

/**
 * Bölge satırının GÖRÜNEN parçaları (silentQ/stockQ) distribütörler üzerine
 * dağıtılır → dağıtıcı toplamları bölge satırıyla birebir aynıdır.
 */
export function buildDistRows(
  snap: CockpitForesightSnapshot,
  regionKey: string,
  regionSilentQ: number,
  regionStockQ: number,
  horizon: Horizon,
): DistRiskRow[] {
  const sd = snap.silent.dists.filter((d) => keyOf(d.region) === regionKey);
  const od = snap.stockout.dists.filter((d) => keyOf(d.region) === regionKey);
  const ids = new Map<number, string>();
  for (const d of sd) if (d.customerCount > 0) ids.set(d.distId, d.distName);
  for (const d of od) if (d.skuCount > 0) ids.set(d.distId, d.distName);
  const list = [...ids.entries()].map(([distId, name]) => ({
    distId,
    name,
    s: sd.find((d) => d.distId === distId),
    o: od.find((d) => d.distId === distId),
  }));
  const sQ = apportion(list.map((x) => (x.s ? x.s.monthlyVolumeLoss * horizon : 0)), regionSilentQ);
  const oQ = apportion(list.map((x) => x.o?.lostVolume ?? 0), regionStockQ);
  return list
    .map((x, i) => ({
      distId: x.distId,
      name: x.name,
      silentQ: sQ[i],
      stockQ: oQ[i],
      totalQ: sQ[i] + oQ[i],
      customerCount: x.s?.customerCount ?? 0,
      skuCount: x.o?.skuCount ?? 0,
      paretoK: x.s && x.s.customerCount > 0 ? x.s.paretoCount : 0,
      raw: (x.s ? x.s.monthlyVolumeLoss * horizon : 0) + (x.o?.lostVolume ?? 0),
    }))
    .sort((a, b) => b.totalQ - a.totalQ || b.raw - a.raw)
    .map(({ raw: _raw, ...r }) => r);
}

/**
 * Numaralı direktif cümleleri. Sayılar `**…**` ile işaretlidir (UI kalın
 * basar, düz metin sürümü işaretleri atar).
 */
export function buildDirectiveLines(
  plan: RegionPlan,
  T: TFn,
  unit: string,
): string[] {
  const b = (v: string | number) => `**${v}**`;
  const lines: string[] = [];
  const s = plan.silent;
  if (s) {
    lines.push(
      T(
        "foresight.dir.silent",
        "{n} müşteri {d}+ gündür alım yapmıyor. En kritik {k} müşteri bu bölgedeki kaybın %80'i. 14 gün içinde bu {k} müşteriyi ziyaret edip siparişe döndürün; ayda {vol} {unit} geri kazanılır. Öncelik: {names}.",
        {
          n: b(s.customerCount),
          d: b(s.minSilentDays),
          k: b(s.k),
          vol: b(formatCompact(s.volK)),
          unit,
          names: s.names.join(", "),
        },
      ),
    );
  }
  const o = plan.stock;
  if (o) {
    const now = o.minDays <= 0;
    const earliest = now
      ? T("foresight.dir.stock.earliest_now", "en erken bugün")
      : T("foresight.dir.stock.earliest", "en erken {n} gün sonra", { n: b(o.minDays) });
    const act = now
      ? T("foresight.dir.stock.act_now", "Bugün sevkiyatı netleştirin")
      : T("foresight.dir.stock.act", "{n} gün içinde sevkiyatı netleştirin", { n: b(o.minDays) });
    const urgent = o.urgent
      ? " " +
        T("foresight.dir.stock.urgent", "En acil: {sku} — {dist}, {days}.", {
          sku: displayName(o.urgent.skuName),
          dist: displayName(o.urgent.distName),
          days: o.urgent.days <= 0
            ? T("foresight.dir.stock.today", "bugün")
            : T("foresight.dir.stock.days", "{n} gün", { n: b(o.urgent.days) }),
        })
      : "";
    lines.push(
      T(
        "foresight.dir.stock",
        "{d} distribütörde {s} ürün 30 gün içinde tükeniyor; {earliest}. {act}; {vol} {unit} kayıp önlenir.",
        {
          d: b(o.distCount),
          s: b(o.skuCount),
          earliest,
          act,
          vol: b(formatCompact(o.lostVol)),
          unit,
        },
      ) + urgent,
    );
  }
  return lines;
}

export const stripBold = (text: string) => text.replace(/\*\*/g, "");

/** Kopyalanacak düz metin: başlık + "1) …\n2) …". */
export function buildPlainText(
  plan: RegionPlan,
  regionLabel: string,
  horizon: Horizon,
  lines: string[],
  T: TFn,
  locale: Locale,
  unit: string,
): string {
  const head = T("foresight.dir.copy_head", "{region} — önümüzdeki {h} ay için −{amount} {unit} hacim riski", {
    region: displayName(regionLabel),
    h: horizon,
    amount: formatCompact(plan.riskVol),
    unit,
  });
  return [head, ...lines.map((l, i) => `${i + 1}) ${stripBold(l)}`)].join("\n");
}
