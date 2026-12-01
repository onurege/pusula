/**
 * Demo Finans Agentı — `demoData` tenant'larında (fmcg-demo) `analyzeRegionAnomaly`
 * MSSQL ve LLM yerine bu modülü kullanır.
 *
 * Rakamlar Cockpit'in sentetik modelinden (komuta-demo.ts) gelir; gerçek
 * agent'la aynı pencere: son 30 gün [-30, +1) vs geçen yılın aynı 30 günü
 * [-395, -365). Bölge × marka hücresinin YoY'u Cockpit ısı haritasının 30g
 * görünümündeki hücreyle birebir aynıdır. Kırılımlar:
 *   - distFactors    : bölgenin demo distribütörleri (model payları; ürün
 *                      grubu seçiliyse distribütör × grup sapmasıyla)
 *   - channelFactors : Müşteri Grup Kırılımı (Prestige … Standart — Cockpit
 *                      "Kanal" filtresiyle aynı adlar)
 *   - productFactors : markalar (Cockpit adları) ya da seçili markanın SKU'ları;
 *                      "Diğer/Other" seçiliyse Top 8 dışındaki markalar
 *   - customers      : bölgenin map_customers aktivitesi
 * Markdown analiz deterministik şablondur (TR/EN) — modalın parser'ının
 * beklediği "## Özet / ## Kök Nedenler / ## Aksiyon Önerisi" yapısında.
 */
import type {
  FinanceAnalysis,
  FinanceCustomerStats,
  FinanceFactor,
  FinanceFacts,
  FinanceLocale,
} from "../finance-agent.js";
import {
  KOMUTA_DEMO_BRANDS,
  KOMUTA_DEMO_NM,
  KOMUTA_DEMO_SEGMENTS,
  demoHash01,
  demoMatchKey,
  komutaDemoDot,
  komutaDemoSeries,
  komutaDemoTopBrands,
  komutaDemoWindow,
  komutaDemoYears,
  type KomutaDemoModel,
} from "./komuta-demo.js";

/** Marka → SKU portföyü (tools/demo-seed/marka.ts ile aynı ad ve ciro payları). */
const SKUS: Record<string, readonly { ad: string; pay: number }[]> = {
  CIKOMASTER: [
    { ad: "ÇİKOMASTER Sütlü Tablet 80g", pay: 0.34 },
    { ad: "ÇİKOMASTER Bitter %70 100g", pay: 0.22 },
    { ad: "ÇİKOMASTER Fındıklı Bar 45g", pay: 0.2 },
    { ad: "ÇİKOMASTER Draje Karışık 150g", pay: 0.14 },
    { ad: "ÇİKOMASTER Mini Ekonomik 24'lü", pay: 0.1 },
  ],
  JELSTAR: [
    { ad: "JELSTAR Meyveli Jöle 80g", pay: 0.4 },
    { ad: "JELSTAR Ekşi Şeker 60g", pay: 0.28 },
    { ad: "JELSTAR Marshmallow 100g", pay: 0.19 },
    { ad: "JELSTAR Mini Poşet 12'li", pay: 0.13 },
  ],
  GOFRETKING: [
    { ad: "GOFRETKING Fındıklı Gofret 36g", pay: 0.31 },
    { ad: "GOFRETKING Kakaolu Gofret 40g", pay: 0.26 },
    { ad: "GOFRETKING Karamelli Bar 32g", pay: 0.18 },
    { ad: "GOFRETKING Aile Boy 8'li Kutu", pay: 0.16 },
    { ad: "GOFRETKING Mini 24'lü Ekonomik", pay: 0.09 },
  ],
  CIKIRBIS: [
    { ad: "ÇIKIRBİS Kakaolu Bisküvi 150g", pay: 0.37 },
    { ad: "ÇIKIRBİS Sandviç Bisküvi 200g", pay: 0.29 },
    { ad: "ÇIKIRBİS Tam Buğday 175g", pay: 0.21 },
    { ad: "ÇIKIRBİS Mini Paket 30'lu", pay: 0.13 },
  ],
  KAHVELIDER: [
    { ad: "KAHVELİDER Filtre Kahve 250g", pay: 0.33 },
    { ad: "KAHVELİDER 3'ü 1 Arada 24'lü", pay: 0.27 },
    { ad: "KAHVELİDER Türk Kahvesi 100g", pay: 0.22 },
    { ad: "KAHVELİDER Espresso Kapsül 10'lu", pay: 0.11 },
    { ad: "KAHVELİDER Ofis Boy 1kg", pay: 0.07 },
  ],
  TAMMAVI: [
    { ad: "TAMMAVİ Kahve Kreması 200g", pay: 0.42 },
    { ad: "TAMMAVİ Sütlü Granül 400g", pay: 0.31 },
    { ad: "TAMMAVİ Stick 50'li Kutu", pay: 0.27 },
  ],
  MISIRKING: [
    { ad: "MISIRKING Tuzlu Cips 90g", pay: 0.3 },
    { ad: "MISIRKING Karamelli Patlamış 80g", pay: 0.25 },
    { ad: "MISIRKING Baharatlı Çubuk 100g", pay: 0.23 },
    { ad: "MISIRKING Aile Boy 200g", pay: 0.14 },
    { ad: "MISIRKING Mini 20'li Ekonomik", pay: 0.08 },
  ],
  TEMIZYOL: [
    { ad: "TEMİZ-YOL Fırınlanmış Cips 100g", pay: 0.38 },
    { ad: "TEMİZ-YOL Kuruyemiş Karışık 150g", pay: 0.34 },
    { ad: "TEMİZ-YOL Meyve Cipsi 60g", pay: 0.28 },
  ],
  ATISTIRMALIK: [
    { ad: "ATIŞTIRMALIK PL Karışık Kuruyemiş 150g", pay: 0.36 },
    { ad: "ATIŞTIRMALIK PL Tuzlu Kraker 100g", pay: 0.27 },
    { ad: "ATIŞTIRMALIK PL Mısır Cipsi 80g", pay: 0.22 },
    { ad: "ATIŞTIRMALIK PL Mini Paket 20'li", pay: 0.15 },
  ],
  CAYEXPRESS: [
    { ad: "ÇAY EXPRESS Siyah Çay 500g", pay: 0.41 },
    { ad: "ÇAY EXPRESS Demlik Poşet 100'lü", pay: 0.31 },
    { ad: "ÇAY EXPRESS Bitki Çayı 20'li", pay: 0.16 },
    { ad: "ÇAY EXPRESS Sıcak Çikolata 1kg", pay: 0.12 },
  ],
  KONSERVEX: [
    { ad: "KONSERVEX Kuru Fasulye 400g", pay: 0.34 },
    { ad: "KONSERVEX Nohut 400g", pay: 0.27 },
    { ad: "KONSERVEX Domates Salça 830g", pay: 0.25 },
    { ad: "KONSERVEX Bezelye 400g", pay: 0.14 },
  ],
};

const NM = KOMUTA_DEMO_NM;
const OTHER_KEYS = new Set(["DIGER", "OTHER", "OTHERS"]);

type Series = { ad: string; arr: Float64Array };
type FactorKind = "product" | "sku" | "dist" | "segment";

/** Split `total` into members whose share drifts with a per-member growth
 *  factor (normalized every month → members always sum to `total`). */
function splitByDrift(
  total: Float64Array,
  members: readonly { ad: string; base: number; g: number }[],
): Series[] {
  const out = members.map((m) => ({ ad: m.ad, arr: new Float64Array(NM) }));
  for (let k = 0; k < NM; k++) {
    const t = komutaDemoYears(k);
    const w = members.map((m) => m.base * Math.pow(m.g, t));
    const s = w.reduce((a, v) => a + v, 0);
    if (s <= 0) continue;
    members.forEach((_, i) => {
      out[i]!.arr[k] = (total[k]! * w[i]!) / s;
    });
  }
  return out;
}

function toFactors(series: readonly Series[], son: Float64Array, yoy: Float64Array, limit = 10): FinanceFactor[] {
  return series
    .map(({ ad, arr }) => {
      const bu = komutaDemoDot(son, arr);
      const gecen = komutaDemoDot(yoy, arr);
      const delta = bu - gecen;
      return { ad, buDonem: bu, gecenYil: gecen, delta, yoyPct: gecen > 0 ? (delta / gecen) * 100 : null, contributionPct: 0 };
    })
    .filter((f) => f.buDonem > 0 || f.gecenYil > 0)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    .slice(0, limit);
}

function fillContributions(factors: FinanceFactor[], totalDelta: number): void {
  if (totalDelta === 0) return;
  for (const f of factors) f.contributionPct = (f.delta / totalDelta) * 100;
}

/** Demo FinanceFacts for (region, productGroup) — no MSSQL. */
export function buildFinanceDemoFacts(
  model: KomutaDemoModel,
  region: string,
  productGroup: string | undefined,
): { facts: FinanceFacts; skuLevel: boolean } {
  const rKey = demoMatchKey(region);
  let r = model.regions.indexOf(region);
  if (r < 0) r = model.regions.findIndex((x) => demoMatchKey(x) === rKey);

  // Product group: one brand (kod or display name), "Diğer/Other" (brands
  // outside the default Cockpit Top 8), or unknown (→ no data).
  let brands: number[] | null = null;
  let brandKey: string | null = null;
  if (productGroup) {
    const pKey = demoMatchKey(productGroup);
    const b = KOMUTA_DEMO_BRANDS.findIndex((x) => demoMatchKey(x.kod) === pKey || demoMatchKey(x.ad) === pKey);
    if (b >= 0) {
      brands = [b];
      brandKey = KOMUTA_DEMO_BRANDS[b]!.kod;
    } else if (OTHER_KEYS.has(pKey)) {
      brands = komutaDemoTopBrands(model, 30).rest;
      brandKey = "OTHER";
    } else {
      brands = [];
      brandKey = "UNKNOWN";
    }
  }

  const son = komutaDemoWindow(-30, 1);
  const yoy = komutaDemoWindow(-395, -365);
  const empty = r < 0 || (brands != null && brands.length === 0);
  const total = empty ? new Float64Array(NM) : komutaDemoSeries(model, r, null, brands);
  const bu = komutaDemoDot(son, total);
  const gecen = komutaDemoDot(yoy, total);
  const delta = bu - gecen;
  const yoyPct = gecen > 0 ? (delta / gecen) * 100 : null;

  let distFactors: FinanceFactor[] = [];
  let channelFactors: FinanceFactor[] = [];
  let productFactors: FinanceFactor[] = [];
  let customers: FinanceCustomerStats = { aktifBu: 0, aktifGecen: 0, kaybedilen: 0 };

  if (!empty) {
    // Müşteri Grup Kırılımı (Cockpit "Kanal" filtresi adları).
    channelFactors = toFactors(
      KOMUTA_DEMO_SEGMENTS.map((seg, s) => ({ ad: seg.ad, arr: komutaDemoSeries(model, r, s, brands) })),
      son,
      yoy,
    );

    // Ürün kırılımı: tüm bölge → markalar; tek marka → SKU'lar; Diğer → markalar.
    if (brands != null && brands.length === 1) {
      const kod = KOMUTA_DEMO_BRANDS[brands[0]!]!.kod;
      const skus = SKUS[kod] ?? [{ ad: KOMUTA_DEMO_BRANDS[brands[0]!]!.ad, pay: 1 }];
      productFactors = toFactors(
        splitByDrift(
          total,
          skus.map((sku) => ({
            ad: sku.ad,
            base: sku.pay,
            g: 0.9 + 0.24 * demoHash01(`${model.regions[r]}|${sku.ad}`),
          })),
        ),
        son,
        yoy,
      );
    } else {
      const set = brands ?? KOMUTA_DEMO_BRANDS.map((_, b) => b);
      productFactors = toFactors(
        set.map((b) => ({ ad: KOMUTA_DEMO_BRANDS[b]!.ad, arr: komutaDemoSeries(model, r, null, [b]) })),
        son,
        yoy,
      );
    }

    // Distribütörler: bölgenin demo distribütörleri, model payları (+ grup
    // seçiliyse distribütör × grup sapması — toplam her ay bölge toplamına eşit).
    const regionDists = model.dists.map((d, di) => ({ d, di })).filter((x) => x.d.r === r);
    if (regionDists.length) {
      const distSeries = regionDists.map(({ d }) => ({ ad: d.ad, arr: new Float64Array(NM) }));
      for (let k = 0; k < NM; k++) {
        const t = komutaDemoYears(k);
        const w = regionDists.map(({ d, di }) => {
          const jit = brandKey ? 0.9 + 0.2 * demoHash01(`${d.ad}|${brandKey}`) : 1;
          return model.distGiven[k]![di]! * Math.pow(jit, t);
        });
        const s = w.reduce((a, v) => a + v, 0);
        if (s <= 0) continue;
        regionDists.forEach((_, i) => {
          distSeries[i]!.arr[k] = (total[k]! * w[i]!) / s;
        });
      }
      distFactors = toFactors(distSeries, son, yoy);
    }

    // Müşteri sayıları: bölgenin map_customers aktivitesi × grup penetrasyonu.
    const regionCustomers = model.customers.filter((x) => x.r === r);
    let pen = 1;
    if (brands != null) {
      const all = komutaDemoDot(son, komutaDemoSeries(model, r, null, null));
      const share = all > 0 ? bu / all : 0;
      pen = Math.min(0.95, 2.8 * share);
    }
    const aktifBu = regionCustomers.filter((x) => x.c.fatura30d > 0).length;
    const aktifGecen = regionCustomers.filter((x) => x.c.ciroYoy30d > 0).length;
    const kaybedilen = regionCustomers.filter((x) => x.c.ciroYoy30d > 0 && !(x.c.fatura30d > 0)).length;
    customers = {
      aktifBu: Math.round(aktifBu * pen),
      aktifGecen: Math.round(aktifGecen * pen),
      kaybedilen: Math.round(kaybedilen * pen),
    };
  }

  fillContributions(distFactors, delta);
  fillContributions(channelFactors, delta);
  fillContributions(productFactors, delta);

  const facts: FinanceFacts = {
    region,
    ...(productGroup ? { productGroup } : {}),
    buDonem: bu,
    gecenYil: gecen,
    delta,
    yoyPct,
    distFactors,
    channelFactors,
    productFactors,
    customers,
  };
  return { facts, skuLevel: !empty && brands != null && brands.length === 1 };
}

// ---------- Markdown (deterministic FP&A note) --------------------------------

function makeFmt(locale: FinanceLocale) {
  const en = locale === "en";
  const amount = (n: number) => {
    const a = Math.abs(n);
    if (a >= 1_000_000_000) return `${(a / 1_000_000_000).toFixed(2)} ${en ? "B" : "Mr"}`;
    if (a >= 1_000_000) return `${(a / 1_000_000).toFixed(1)} M`;
    if (a >= 1_000) return `${(a / 1_000).toFixed(1)} K`;
    return `${Math.round(a)}`;
  };
  const money = (n: number) => `₺${amount(n)}`;
  const signedMoney = (n: number) => (Math.abs(n) < 0.5 ? "₺0" : `${n < 0 ? "-" : "+"}₺${amount(n)}`);
  const pct = (n: number | null, digits = 1) => {
    if (n == null || !Number.isFinite(n)) return en ? "n/a" : "—";
    const sign = n < 0 ? "-" : n > 0 ? "+" : "";
    return en ? `${sign}${Math.abs(n).toFixed(digits)}%` : `${sign}%${Math.abs(n).toFixed(digits)}`;
  };
  const share = (n: number) => (en ? `${n.toFixed(1)}%` : `%${n.toFixed(1)}`);
  const pp = (n: number) => `${n > 0 ? "+" : n < 0 ? "-" : ""}${Math.abs(n).toFixed(1)}`;
  const int = (n: number) => Math.round(n).toLocaleString(en ? "en-US" : "tr-TR");
  return { money, signedMoney, pct, share, pp, int };
}

type Driver = FinanceFactor & { kind: FactorKind };

function buildNoDataMarkdown(facts: FinanceFacts, model: KomutaDemoModel, locale: FinanceLocale): string {
  const en = locale === "en";
  const f = makeFmt(locale);
  const pg = facts.productGroup;
  // Reference market: the biggest active region (same 30-day window).
  const son = komutaDemoWindow(-30, 1);
  const yoy = komutaDemoWindow(-395, -365);
  const ref = model.regions
    .map((ad, r) => {
      const arr = komutaDemoSeries(model, r, null, null);
      const bu = komutaDemoDot(son, arr);
      const gecen = komutaDemoDot(yoy, arr);
      const n = model.customers.filter((x) => x.r === r && x.c.fatura30d > 0).length;
      return { ad, bu, yoyPct: gecen > 0 ? ((bu - gecen) / gecen) * 100 : null, perOutlet: n > 0 ? bu / n : 0 };
    })
    .filter((x) => x.bu > 0)
    .sort((a, b) => b.bu - a.bu)[0];
  const known = model.regions.some((x) => demoMatchKey(x) === demoMatchKey(facts.region));
  const regionHasData = known && model.customers.some((x) => demoMatchKey(model.regions[x.r]!) === demoMatchKey(facts.region));
  const unknownGroup = !!pg && regionHasData;

  if (en) {
    const scope = pg ? `the **${pg}** product group in **${facts.region}**` : `**${facts.region}**`;
    return [
      "## Summary",
      `${scope.charAt(0).toUpperCase()}${scope.slice(1)} shows no invoiced sales in the last 30 days or in the same 30-day window last year (₺0 vs ₺0). ` +
        (unknownGroup
          ? "The product group is not part of this region's active portfolio, so there is no YoY variance to decompose — this is a coverage gap, not a decline."
          : "No active distributor or customer is assigned to the region, so YoY variance cannot be computed — this is an inactive market, not a revenue loss."),
      "",
      "## Root Causes",
      `- **Distributor coverage**: ₺0 (n/a YoY) — ${unknownGroup ? "no distributor in the region invoices this group" : "no active distributor is assigned to the region; its rotation is invoiced through other regions"}.`,
      `- **Customer base**: ₺0 (n/a YoY) — 0 active customers this period and 0 last year; no churn base exists.`,
      `- **Portfolio**: ₺0 (n/a YoY) — ${unknownGroup ? "the group has no listed SKUs in the region" : "no brand or product group was invoiced"}, so mix and volume effects are both zero.`,
      "",
      "## Recommended Actions",
      ref
        ? `- **Market sizing**: use ${ref.ad} as the reference market (${f.money(ref.bu)} in 30 days, ${f.pct(ref.yoyPct)} YoY, ${f.money(ref.perOutlet)} per active outlet) to estimate the revenue potential before any target is set.`
        : "- **Market sizing**: build a bottom-up revenue estimate before any target is set.",
      `- **Reporting**: flag ${facts.region}${pg ? ` / ${pg}` : ""} as "not active" in monthly finance reviews and exclude it from YoY variance tracking until a distributor is appointed.`,
    ].join("\n");
  }
  const scope = pg ? `**${facts.region}** bölgesinde **${pg}** ürün grubu` : `**${facts.region}** bölgesi`;
  return [
    "## Özet",
    `${scope} son 30 günde ve geçen yılın aynı 30 gününde faturalanmış satış göstermiyor (₺0 / ₺0). ` +
      (unknownGroup
        ? "Ürün grubu bölgenin aktif portföyünde yer almadığı için decompose edilecek bir YoY variance yok — bu bir düşüş değil, kapsam boşluğu."
        : "Bölgeye bağlı aktif distribütör ve müşteri bulunmadığı için YoY variance hesaplanamıyor — bu bir ciro kaybı değil, aktif olmayan bir pazar."),
    "",
    "## Kök Nedenler",
    `- **Distribütör kapsamı**: ₺0 (— YoY) — ${unknownGroup ? "bölgedeki hiçbir distribütör bu grubu faturalamıyor" : "bölgeye atanmış aktif distribütör yok; rotasyondaki distribütörler diğer bölgeler üzerinden faturalıyor"}.`,
    `- **Müşteri tabanı**: ₺0 (— YoY) — bu dönem 0, geçen yıl 0 aktif müşteri; kayıp hesaplanacak taban yok.`,
    `- **Portföy**: ₺0 (— YoY) — ${unknownGroup ? "grubun bölgede listelenmiş SKU'su yok" : "hiçbir marka/ürün grubu faturalanmadı"}; mix ve hacim etkisi sıfır.`,
    "",
    "## Aksiyon Önerisi",
    ref
      ? `- **Pazar büyüklüğü**: hedef atanmadan önce ${ref.ad} referans pazar alınmalı (30 günde ${f.money(ref.bu)}, YoY ${f.pct(ref.yoyPct)}, aktif nokta başı ${f.money(ref.perOutlet)}) ve bölge için potansiyel ciro tahmini çıkarılmalı.`
      : "- **Pazar büyüklüğü**: hedef atanmadan önce aşağıdan-yukarı ciro tahmini çıkarılmalı.",
    `- **Raporlama**: ${facts.region}${pg ? ` / ${pg}` : ""} aylık finans incelemelerinde "aktif değil" olarak işaretlenmeli; distribütör ataması yapılana kadar YoY variance takibinden çıkarılmalı.`,
  ].join("\n");
}

export function buildFinanceDemoMarkdown(
  facts: FinanceFacts,
  model: KomutaDemoModel,
  locale: FinanceLocale,
  skuLevel = false,
): string {
  if (!(facts.buDonem > 0) && !(facts.gecenYil > 0)) return buildNoDataMarkdown(facts, model, locale);
  const en = locale === "en";
  const f = makeFmt(locale);
  const pg = facts.productGroup;
  const productKind: FactorKind = skuLevel ? "sku" : "product";
  const growing = facts.delta >= 0;
  const c = facts.customers;

  // Volume (active customer) vs rate (revenue per customer: price/mix) split.
  const perCustPrev = c.aktifGecen > 0 ? facts.gecenYil / c.aktifGecen : 0;
  const volEff = c.aktifGecen > 0 ? (c.aktifBu - c.aktifGecen) * perCustPrev : 0;
  const rateEff = facts.delta - volEff;

  const shareOf = (x: FinanceFactor) => ({
    now: facts.buDonem > 0 ? (x.buDonem / facts.buDonem) * 100 : 0,
    prev: facts.gecenYil > 0 ? (x.gecenYil / facts.gecenYil) * 100 : 0,
  });

  const drivers: Driver[] = [
    ...facts.productFactors.map((x) => ({ ...x, kind: productKind })),
    ...facts.distFactors.map((x) => ({ ...x, kind: "dist" as const })),
    ...facts.channelFactors.map((x) => ({ ...x, kind: "segment" as const })),
  ];
  const kindLabel = (k: FactorKind) =>
    en
      ? { product: "brand", sku: "SKU", dist: "distributor", segment: "customer group" }[k]
      : { product: "marka", sku: "SKU", dist: "distribütör", segment: "müşteri grubu" }[k];

  // ----- Summary -----
  const topProduct = facts.productFactors[0];
  const topDist = facts.distFactors[0];
  const mixMoves = facts.productFactors
    .map((x) => ({ ad: x.ad, d: shareOf(x).now - shareOf(x).prev }))
    .sort((a, b) => b.d - a.d);
  const mixUp = mixMoves[0];
  const mixDown = mixMoves[mixMoves.length - 1];
  const sameDir = (x: FinanceFactor) => (growing ? x.delta > 0 : x.delta < 0);

  const summary = en
    ? `**${facts.region}**${pg ? ` (**${pg}** product group)` : ""} generated ${f.money(facts.buDonem)} net revenue in the last 30 days, a ${f.signedMoney(facts.delta)} (${f.pct(facts.yoyPct)}) variance against the same 30 days last year (${f.money(facts.gecenYil)}). ` +
      `Volume effect from the active customer base (${f.int(c.aktifGecen)} → ${f.int(c.aktifBu)}) is ${f.signedMoney(volEff)}; the rate effect (revenue per customer: price and mix) is ${f.signedMoney(rateEff)}` +
      (c.kaybedilen > 0 ? `, with ${f.int(c.kaybedilen)} customers who bought last year not buying in this window. ` : ". ") +
      (topProduct
        ? `The largest ${kindLabel(productKind)} swing is ${topProduct.ad} (${f.signedMoney(topProduct.delta)}, ${f.pct(topProduct.yoyPct)})`
        : "") +
      (topDist
        ? Math.abs(topDist.contributionPct) <= 150
          ? `${topProduct ? "; " : ""}${topDist.ad} accounts for ${f.pct(topDist.contributionPct)} of the variance on the distributor side.`
          : `${topProduct ? "; " : ""}the net variance is small because drivers offset each other — the largest distributor swing is ${topDist.ad} (${f.signedMoney(topDist.delta)}).`
        : ".") +
      (mixUp && mixDown && mixUp.ad !== mixDown.ad && Math.abs(mixUp.d) >= 0.1
        ? ` On mix, ${mixUp.ad} gained ${f.pp(mixUp.d)} pp of share while ${mixDown.ad} moved ${f.pp(mixDown.d)} pp.`
        : "")
    : `**${facts.region}** ${pg ? `bölgesinde **${pg}** ürün grubu` : "bölgesi"} son 30 günde ${f.money(facts.buDonem)} net ciro üretti; geçen yılın aynı 30 gününe (${f.money(facts.gecenYil)}) göre ${f.signedMoney(facts.delta)} (${f.pct(facts.yoyPct)}) variance var. ` +
      `Aktif müşteri tabanından gelen hacim etkisi (${f.int(c.aktifGecen)} → ${f.int(c.aktifBu)}) ${f.signedMoney(volEff)}, müşteri başı ciro (fiyat ve mix) etkisi ${f.signedMoney(rateEff)}` +
      (c.kaybedilen > 0 ? `; geçen yıl alıp bu pencerede almayan ${f.int(c.kaybedilen)} müşteri var. ` : ". ") +
      (topProduct
        ? `En büyük ${kindLabel(productKind)} hareketi ${topProduct.ad} (${f.signedMoney(topProduct.delta)}, ${f.pct(topProduct.yoyPct)})`
        : "") +
      (topDist
        ? Math.abs(topDist.contributionPct) <= 150
          ? `${topProduct ? "; " : ""}distribütör tarafında ${topDist.ad} variance'ın ${f.pct(topDist.contributionPct)} kadarını taşıyor.`
          : `${topProduct ? "; " : ""}net variance küçük çünkü kalemler birbirini dengeliyor — en büyük distribütör salınımı ${topDist.ad} (${f.signedMoney(topDist.delta)}).`
        : ".") +
      (mixUp && mixDown && mixUp.ad !== mixDown.ad && Math.abs(mixUp.d) >= 0.1
        ? ` Mix tarafında ${mixUp.ad} payını ${f.pp(mixUp.d)} puan artırırken ${mixDown.ad} ${f.pp(mixDown.d)} puan değişti.`
        : "");

  // ----- Root causes (3-5, by absolute delta) -----
  const pick: Driver[] = [];
  const add = (xs: Driver[], n: number) => {
    for (const x of xs) {
      if (pick.length >= 5 || n <= 0) break;
      if (pick.some((p) => p.kind === x.kind && p.ad === x.ad)) continue;
      pick.push(x);
      n--;
    }
  };
  const byKind = (k: FactorKind) => drivers.filter((d) => d.kind === k);
  add(byKind(productKind), 2);
  add(byKind("dist"), 2);
  add(byKind("segment"), 1);
  if (pick.length < 3) add([...drivers].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)), 3 - pick.length);
  pick.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  const explain = (d: Driver): string => {
    const s = shareOf(d);
    const contrib = f.pct(d.contributionPct);
    const opposite = !sameDir(d) && d.delta !== 0;
    const offsetting = Math.abs(d.contributionPct) > 150;
    if (en) {
      const dir = offsetting
        ? `${opposite ? "offsets" : "drives"} a small net variance between offsetting drivers`
        : opposite ? `moves against the overall trend (contribution ${contrib})` : `contribution to the variance ${contrib}`;
      switch (d.kind) {
        case "product":
          return `${dir}; share of ${pg ? "the group" : "regional"} revenue ${f.share(s.prev)} → ${f.share(s.now)} (${f.pp(s.now - s.prev)} pp mix effect).`;
        case "sku":
          return `${dir}; share within ${pg} ${f.share(s.prev)} → ${f.share(s.now)} (${f.pp(s.now - s.prev)} pp).`;
        case "dist":
          return `${dir}; carries ${f.share(s.now)} of ${pg ? `${pg} revenue` : "regional revenue"} (last year ${f.share(s.prev)})${d.delta < 0 ? " — volume loss is distributor-driven" : ""}.`;
        case "segment":
          return `customer group; ${dir}, ${f.share(s.now)} of revenue (last year ${f.share(s.prev)}).`;
      }
    }
    const dir = offsetting
      ? `küçük net variance'ı ${opposite ? "dengeleyen" : "belirleyen"} kalem (kalemler birbirini dengeliyor)`
      : opposite ? `genel trendin tersine hareket ediyor (katkı ${contrib})` : `variance'a katkı ${contrib}`;
    switch (d.kind) {
      case "product":
        return `${dir}; ${pg ? "grup" : "bölge"} cirosundaki payı ${f.share(s.prev)} → ${f.share(s.now)} (${f.pp(s.now - s.prev)} puan mix etkisi).`;
      case "sku":
        return `${dir}; ${pg} içindeki payı ${f.share(s.prev)} → ${f.share(s.now)} (${f.pp(s.now - s.prev)} puan).`;
      case "dist":
        return `${dir}; ${pg ? `${pg} cirosunun` : "bölge cirosunun"} ${f.share(s.now)} kadarını taşıyor (geçen yıl ${f.share(s.prev)})${d.delta < 0 ? " — hacim kaybı distribütör kaynaklı" : ""}.`;
      case "segment":
        return `müşteri grubu; ${dir}, cironun ${f.share(s.now)} kadarı (geçen yıl ${f.share(s.prev)}).`;
    }
  };
  const bullet = (d: Driver) => `- **${d.ad}**: ${f.signedMoney(d.delta)} (${f.pct(d.yoyPct)} YoY) — ${explain(d)}`;

  // ----- Actions (2-3) -----
  const actions: string[] = [];
  const distsByYoy = [...facts.distFactors].filter((x) => x.yoyPct != null).sort((a, b) => a.yoyPct! - b.yoyPct!);
  const worstDist = distsByYoy[0];
  const bestDist = distsByYoy[distsByYoy.length - 1];
  const biggestDist = [...facts.distFactors].sort((a, b) => b.buDonem - a.buDonem)[0];
  const owner = biggestDist?.ad ?? (en ? "The regional distributor" : "Bölge distribütörü");
  if (c.kaybedilen > 0 && perCustPrev > 0) {
    const winback = Math.max(1, Math.ceil(c.kaybedilen * 0.4));
    actions.push(
      en
        ? `- **${owner}**: ${f.int(c.kaybedilen)} of the ${f.int(c.aktifGecen)} customers who bought last year did not purchase in this window — request a customer-level lost-sales report from the field sales manager; winning back ${f.int(winback)} of them within 30 days is worth ≈${f.money(winback * perCustPrev)} of revenue.`
        : `- **${owner}**: geçen yıl alan ${f.int(c.aktifGecen)} müşteriden ${f.int(c.kaybedilen)} tanesi bu pencerede alış yapmadı — saha satış müdüründen müşteri bazında kayıp nedeni raporu istenmeli; 30 gün içinde ${f.int(winback)} müşterinin geri kazanılması ≈${f.money(winback * perCustPrev)} ciro demek.`,
    );
  }
  const products = facts.productFactors;
  const worstProd = [...products].sort((a, b) => a.delta - b.delta)[0];
  const segs = [...facts.channelFactors].sort((a, b) => (a.yoyPct ?? 0) - (b.yoyPct ?? 0));
  const worstSeg = segs[0];
  if (worstProd && worstProd.delta < 0) {
    const half = Math.abs(worstProd.delta) / 2;
    const newYoy = facts.gecenYil > 0 ? ((facts.delta + half) / facts.gecenYil) * 100 : null;
    actions.push(
      en
        ? `- **${worstProd.ad}**: revise shelf and order plans${worstSeg ? ` in the ${worstSeg.ad} customer group (${f.pct(worstSeg.yoyPct)} YoY)` : ""}; closing half of the gap (${f.money(half)}) lifts the ${pg ? "group" : "regional"} YoY from ${f.pct(facts.yoyPct)} to ${f.pct(newYoy)}.`
        : `- **${worstProd.ad}**: ${worstSeg ? `${worstSeg.ad} müşteri grubunda (YoY ${f.pct(worstSeg.yoyPct)}) ` : ""}raf ve sipariş planı revize edilmeli; açığın yarısını (${f.money(half)}) kapatmak ${pg ? "grup" : "bölge"} YoY'unu ${f.pct(facts.yoyPct)} seviyesinden ${f.pct(newYoy)} seviyesine taşır.`,
    );
  } else {
    const bestProd = [...products].sort((a, b) => (b.yoyPct ?? -Infinity) - (a.yoyPct ?? -Infinity))[0];
    if (bestProd && worstSeg) {
      const onePt = worstSeg.buDonem * 0.01;
      actions.push(
        en
          ? `- **${bestProd.ad}**: extend its ${f.pct(bestProd.yoyPct)} momentum to the ${worstSeg.ad} customer group, the slowest at ${f.pct(worstSeg.yoyPct)} YoY; each +1 pp of distribution there is worth ≈${f.money(onePt)} per month.`
          : `- **${bestProd.ad}**: ${f.pct(bestProd.yoyPct)} büyüme ivmesi en yavaş müşteri grubu ${worstSeg.ad} (YoY ${f.pct(worstSeg.yoyPct)}) tarafına yayılmalı; bu grupta +1 puanlık dağılım artışı aylık ≈${f.money(onePt)} ek ciro demek.`,
      );
    }
  }
  if (worstDist && bestDist && worstDist.ad !== bestDist.ad) {
    actions.push(
      en
        ? `- **${worstDist.ad}**: weakest distributor in the region at ${f.pct(worstDist.yoyPct)} YoY vs ${bestDist.ad} at ${f.pct(bestDist.yoyPct)} — transfer ${bestDist.ad}'s order-frequency and basket practices, and track distributor-level YoY variance monthly within a ±5% band.`
        : `- **${worstDist.ad}**: YoY ${f.pct(worstDist.yoyPct)} ile bölgenin en zayıf distribütörü (${bestDist.ad}: ${f.pct(bestDist.yoyPct)}) — ${bestDist.ad} sipariş sıklığı ve sepet uygulamaları aktarılmalı; distribütör bazlı YoY variance aylık finans takibinde ±%5 bandında izlenmeli.`,
    );
  } else if (worstDist) {
    actions.push(
      en
        ? `- **${worstDist.ad}**: the region's revenue depends on a single distributor (${f.pct(worstDist.yoyPct)} YoY) — concentration risk; agree a monthly revenue and collection plan and review it in the finance meeting.`
        : `- **${worstDist.ad}**: bölge cirosu tek distribütöre bağlı (YoY ${f.pct(worstDist.yoyPct)}) — yoğunlaşma riski; aylık ciro ve tahsilat planı mutabakatı yapılıp finans toplantısında izlenmeli.`,
    );
  }
  if (actions.length < 2) {
    actions.push(
      en
        ? `- **${facts.region}**: set a 30-day revenue target of ${f.money(facts.gecenYil * 1.05)} (+5% on last year's window) and review the distributor and customer-group variance weekly.`
        : `- **${facts.region}**: 30 günlük ciro hedefi ${f.money(facts.gecenYil * 1.05)} (geçen yıl penceresinin +%5 üstü) olarak konmalı; distribütör ve müşteri grubu variance'ı haftalık izlenmeli.`,
    );
  }

  return [
    en ? "## Summary" : "## Özet",
    summary,
    "",
    en ? "## Root Causes" : "## Kök Nedenler",
    ...pick.map(bullet),
    "",
    en ? "## Recommended Actions" : "## Aksiyon Önerisi",
    ...actions.slice(0, 3),
  ].join("\n");
}

/** Full demo analysis for `analyzeRegionAnomaly` (no MSSQL, no LLM). */
export function buildFinanceDemoAnalysis(
  model: KomutaDemoModel,
  region: string,
  productGroup: string | undefined,
  locale: FinanceLocale,
  generatedAt: string = new Date().toISOString(),
): FinanceAnalysis {
  const { facts, skuLevel } = buildFinanceDemoFacts(model, region, productGroup);
  return { region, generatedAt, facts, markdown: buildFinanceDemoMarkdown(facts, model, locale, skuLevel) };
}

