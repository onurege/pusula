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
        names: customers.slice(0, 3).map((c) => displayName(c.unvan)),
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
