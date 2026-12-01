/**
 * FMCG Demo seed — Müşteri Segmentasyon (Wietnauer Dashboard #3) cache pre-bake.
 *
 * `packages/core/src/wietnauer-segment.ts`'teki `getWietnauerSegmentSnapshot()`
 * fonksiyonu `withCache<RawSegmentBundle>(CACHE_DOMAIN, cacheKey, loader)` ile
 * MSSQL'e gider. Demo'da (fmcg-demo, MSSQL yok) bu loader hiç tetiklenmemeli —
 * bu dosya `cache_entries` tablosuna doğrudan aynı domain/key altında sentetik
 * bir `RawSegmentBundle` yazar; böylece cache HIT olur ve ekran offline çalışır.
 *
 * KESİN domain + key (wietnauer-segment.ts kaynağından doğrulandı):
 *   CACHE_DOMAIN  = "wietnauer-segment"
 *   CACHE_VERSION = "v8"   (md10 — 4 müşteri kırılımı)
 *   cacheKey      = `${CACHE_VERSION}-${win.key}-${cityCacheTag(cities)}`
 *   - varsayılan istek (dateFrom/dateTo yok) → win.key = "30g"
 *   - demo merkez scope → cityCacheTag(null) = "all"
 *   ⇒ CACHE_KEY = "v8-30g-all"
 *
 * v8 alan ↔ kaynak eşleşmesi (wietnauer-segment.ts başlık yorumu):
 *   A) musteriGrubu — TBLMUSTERIGRUP (cockpit Kanal Mix ile AYNI boyut):
 *      Zincir Market / Bakkal / Mini Market / Horeca / Okul Kantini / … —
 *      `tools/seed-fmcg-demo.ts` CHANNEL_TYPES ile birebir isim + ciro payı.
 *   B) ekSaha — birleşik ek saha (Saha1 OFF-TRADE + Saha2 ON-TRADE, tenant
 *      `getCustomerBreakdownMeta()` kaynağı). Saha Operasyon (Panel B kapsama)
 *      ve Aktivasyon (Panel A segment) ekranları AYNI meta'yı kullandığı için
 *      `EK_SAHA_LABELS` o seed'lerde de birebir kullanılır.
 *   C) ekGrup — bayilik formatı (Bakkal/Market/Büfe/Franchise/…), aktif müşteri.
 *   D) grupKirilim — TBLMUSTERIGRUPKIRILIM (Prestige/Premium Plus/…/Ekonomik).
 *   F) cross — Müşteri Grubu (A ile aynı kodlar) × Marka.
 *   G) ekGrupIskonto + musteriIskonto — iskonto kırılımı (md35).
 *
 * Tutarlılık: A, B ve D aynı müşteri evrenini (TOPLAM_MUSTERI) ve aynı 30g
 * net ciroyu (TOPLAM_CIRO) farklı eksenlerde böler; C (bayilik formatı) ek
 * grubu atanmış alt kümeyi kapsar ve 30g aktif müşteri toplamı Marka
 * ekranındaki `aktifToplam` (~8.0K) ve Yönetim Kurulu portföyü (~37M TL net,
 * ~10.8K müşteri) ile aynı mertebededir.
 *
 * `RawSegmentBundle` ve alt `*RawRow` tipleri wietnauer-segment.ts içinde
 * `export` EDİLMEMİŞ — burada alan-alan birebir eşleşen yerel kopyalar var.
 * Şema kayarsa (CACHE_VERSION v9+) bu dosya da güncellenmeli.
 */
import { cachedWrite } from "@enroute/core";
import {
  PRESET_WINDOWS,
  reach,
  revenueScale,
  scaleColumn,
  splitTotal,
  windowRng,
  type DemoWindow,
  type Rng,
} from "./demo-window";

const CACHE_DOMAIN = "wietnauer-segment";
const CACHE_KEY = "v8-30g-all";
/** Dönem preset'i cache key'i (`resolveWindowBounds` key = `${from}_${to}`). */
const windowCacheKey = (w: DemoWindow) => `v8-${w.rangeKey}-all`;

// ---------- Deterministik RNG (xorshift32) ----------------------------------
function makeRng(seed: number) {
  let s = seed | 0;
  return () => {
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000_000) / 1_000_000_000;
  };
}
const rng = makeRng(20260731);
const rand = (min: number, max: number) => min + rng() * (max - min);

// ---------- RawSegmentBundle yerel kopyası ----------------------------------

/** A/B/D ortak ham satır şekli (TipSegmentRawRow). */
type TipSegmentRawRow = {
  kod: string;
  ad: string;
  distId: number | null;
  musteriSayi: number;
  ciro: number;
  brut: number;
  iskonto: number;
};

/** C) Müşteri Ek Grubu (bayilik formatı) — EkGrupSegmentRawRow. */
type EkGrupSegmentRawRow = {
  kod: string;
  ad: string;
  distId: number | null;
  musteriSayi: number;
  aktifMusteri: number;
  ciro: number;
};

/** E) Cirosal segment — md32'den beri sayfada render edilmiyor. */
type CirosalSegmentRawRow = {
  segment: string;
  distId: number | null;
  musteriSayi: number;
  ciro: number;
};

/** F) Müşteri Grubu × Marka cross — SegmentBrandCrossRawRow. */
type SegmentBrandCrossRawRow = {
  tipKod: string;
  tipAd: string;
  markaKod: string;
  marka: string;
  distId: number | null;
  ciro: number;
};

/** G) Ek Grup bazında iskonto — EkGrupIskontoRawRow. */
type EkGrupIskontoRawRow = {
  kod: string;
  ad: string;
  distId: number | null;
  iskonto: number;
  brut: number;
  ciro: number;
};

/** G) Nokta bazında iskonto — MusteriIskontoRawRow. */
type MusteriIskontoRawRow = {
  musteriKod: number;
  distId: number | null;
  unvan: string;
  ekGrupAd: string | null;
  iskonto: number;
  brut: number;
  ciro: number;
};

/** wietnauer-segment.ts `RawSegmentBundle` (v8) ile birebir. */
type RawSegmentBundle = {
  musteriGrubu: TipSegmentRawRow[];
  ekSaha: TipSegmentRawRow[];
  ekGrup: EkGrupSegmentRawRow[];
  grupKirilim: TipSegmentRawRow[];
  cirosal: CirosalSegmentRawRow[];
  ekGrupIskonto: EkGrupIskontoRawRow[];
  musteriIskonto: MusteriIskontoRawRow[];
  cross: SegmentBrandCrossRawRow[];
  generatedAt: string;
};

// Tüm ham satırlarda `distId: null` — demo merkez scope'unda
// (`effectiveDistKods == null`) `inScope()` her satırı kapsar. Satırlar
// boyut bazında ÖN-toplanmış tek satırdır; aggregate* fonksiyonları no-op
// re-aggregate yapar.

// ---------- Portföy sabitleri ------------------------------------------------

/** Tanımlı (BYTDURUM=0) müşteri evreni — A/B/D kırılımlarının ortak toplamı. */
const TOPLAM_MUSTERI = 10_860;
/** Son 30g net ciro (TL) — A/B/D kırılımlarının ortak toplamı. */
const TOPLAM_CIRO = 37_000_000 * rand(0.98, 1.02);

type DimSeed = { kod: string; ad: string; ciroPay: number; musteriSayi: number; iskontoPct: number };

/** Paylara göre bir boyutu üretir: Σ ciro = TOPLAM_CIRO, Σ müşteri = TOPLAM_MUSTERI. */
function buildDimension(seeds: readonly DimSeed[]): TipSegmentRawRow[] {
  const musteriToplam = seeds.reduce((a, s) => a + s.musteriSayi, 0);
  if (musteriToplam !== TOPLAM_MUSTERI) {
    throw new Error(`[demo-seed/segment] boyut müşteri toplamı ${musteriToplam} ≠ ${TOPLAM_MUSTERI}`);
  }
  // Hafif jitter, sonra toplam ciroya yeniden ölçekle (boyutlar arası tutarlılık).
  const jittered = seeds.map((s) => s.ciroPay * rand(0.95, 1.05));
  const jitterSum = jittered.reduce((a, b) => a + b, 0);
  return seeds.map((s, i) => {
    const ciro = Math.round((TOPLAM_CIRO * jittered[i]!) / jitterSum);
    const pct = s.iskontoPct * rand(0.96, 1.04);
    const brut = Math.round(ciro / (1 - pct / 100));
    return {
      kod: s.kod,
      ad: s.ad,
      distId: null,
      musteriSayi: s.musteriSayi,
      ciro,
      brut,
      iskonto: brut - ciro,
    };
  });
}

// ---------- A) Müşteri Grubu — TBLMUSTERIGRUP (kanal) -----------------------
// İsim + ciro payı seed-fmcg-demo.ts CHANNEL_TYPES (cockpit Kanal Mix) ile aynı.
const MUSTERI_GRUBU: readonly DimSeed[] = [
  { kod: "01", ad: "Zincir Market", ciroPay: 0.32, musteriSayi: 780, iskontoPct: 7.4 },
  { kod: "02", ad: "Bakkal", ciroPay: 0.25, musteriSayi: 4_440, iskontoPct: 9.6 },
  { kod: "03", ad: "Mini Market", ciroPay: 0.18, musteriSayi: 2_460, iskontoPct: 8.9 },
  { kod: "04", ad: "Horeca", ciroPay: 0.1, musteriSayi: 1_560, iskontoPct: 10.4 },
  { kod: "05", ad: "Okul Kantini", ciroPay: 0.07, musteriSayi: 990, iskontoPct: 8.2 },
  { kod: "06", ad: "Hipermarket", ciroPay: 0.05, musteriSayi: 135, iskontoPct: 6.8 },
  { kod: "07", ad: "Diğer", ciroPay: 0.03, musteriSayi: 495, iskontoPct: 9.0 },
];

// ---------- B) Birleşik Ek Saha (Saha1 OFF-TRADE + Saha2 ON-TRADE) ----------

/**
 * Birleşik ek-saha seçenek etiketleri — `getCustomerBreakdownMeta()` kaynağı.
 * Saha (Panel B kapsama) ve Aktivasyon (Panel A segment) seed'leri de bu
 * etiketleri kullanır (aynı meta → aynı etiket evreni).
 */
export const EK_SAHA_LABELS = [
  "Off-Trade · Geleneksel Kanal",
  "Off-Trade · Ulusal Zincir",
  "Off-Trade · Yerel Zincir",
  "On-Trade · Horeca",
  "On-Trade · Kafe & Pastane",
  "Alternatif · Okul & Kurum",
  "(Tanımsız)",
] as const;

const EK_SAHA: readonly DimSeed[] = [
  { kod: "11", ad: EK_SAHA_LABELS[0], ciroPay: 0.36, musteriSayi: 5_340, iskontoPct: 9.4 },
  { kod: "12", ad: EK_SAHA_LABELS[1], ciroPay: 0.27, musteriSayi: 630, iskontoPct: 7.2 },
  { kod: "13", ad: EK_SAHA_LABELS[2], ciroPay: 0.17, musteriSayi: 1_620, iskontoPct: 8.5 },
  { kod: "21", ad: EK_SAHA_LABELS[3], ciroPay: 0.09, musteriSayi: 1_410, iskontoPct: 10.6 },
  { kod: "22", ad: EK_SAHA_LABELS[4], ciroPay: 0.04, musteriSayi: 780, iskontoPct: 9.8 },
  { kod: "31", ad: EK_SAHA_LABELS[5], ciroPay: 0.05, musteriSayi: 870, iskontoPct: 8.0 },
  { kod: "0", ad: EK_SAHA_LABELS[6], ciroPay: 0.02, musteriSayi: 210, iskontoPct: 9.0 },
];

/** Ek-saha etiketi → tanımlı müşteri evreni (Saha dönem türetimi kapsama
 *  `aktif`'ini bu evrene doygun büyütür). */
export const EK_SAHA_UNIVERSE: ReadonlyMap<string, number> = new Map(
  EK_SAHA.map((s) => [s.ad, s.musteriSayi]),
);

// ---------- D) Müşteri Grup Kırılımı — TBLMUSTERIGRUPKIRILIM ----------------
const GRUP_KIRILIM: readonly DimSeed[] = [
  { kod: "P1", ad: "Prestige", ciroPay: 0.22, musteriSayi: 285, iskontoPct: 6.9 },
  { kod: "P2", ad: "Premium Plus", ciroPay: 0.17, musteriSayi: 540, iskontoPct: 7.6 },
  { kod: "P3", ad: "Premium", ciroPay: 0.19, musteriSayi: 1_260, iskontoPct: 8.4 },
  { kod: "S1", ad: "Standart Plus", ciroPay: 0.15, musteriSayi: 1_920, iskontoPct: 9.1 },
  { kod: "S2", ad: "Standart", ciroPay: 0.14, musteriSayi: 3_150, iskontoPct: 9.8 },
  { kod: "E1", ad: "Ekonomik", ciroPay: 0.11, musteriSayi: 3_405, iskontoPct: 10.7 },
  { kod: "0", ad: "(Tanımsız)", ciroPay: 0.02, musteriSayi: 300, iskontoPct: 9.5 },
];

// ---------- C) Müşteri Ek Grubu — bayilik formatı ---------------------------
// Ek grubu atanmış alt küme (10.710 / 10.860 müşteri, cironun ~%97'si).
// Σ aktif ≈ 8.0K — Yönetim Kurulu 30g aktif müşteri (Σ fkms) ve Marka `aktifToplam` ile aynı mertebe.
const EK_GRUP = [
  { kod: "B1", ad: "BAKKAL", musteriSayi: 3_750, aktifOran: 0.77, ciroPay: 0.2, iskontoPct: 8.8 },
  { kod: "B2", ad: "MARKET", musteriSayi: 2_280, aktifOran: 0.83, ciroPay: 0.22, iskontoPct: 8.1 },
  { kod: "B3", ad: "MİNİ MARKET", musteriSayi: 1_920, aktifOran: 0.8, ciroPay: 0.15, iskontoPct: 8.6 },
  { kod: "B4", ad: "BÜFE", musteriSayi: 1_080, aktifOran: 0.7, ciroPay: 0.05, iskontoPct: 7.2 },
  { kod: "B5", ad: "KAFE & RESTORAN", musteriSayi: 1_260, aktifOran: 0.78, ciroPay: 0.09, iskontoPct: 10.9 },
  { kod: "B6", ad: "FRANCHISE", musteriSayi: 285, aktifOran: 0.93, ciroPay: 0.12, iskontoPct: 10.2 },
  { kod: "B7", ad: "HİPERMARKET", musteriSayi: 135, aktifOran: 0.96, ciroPay: 0.14, iskontoPct: 11.8 },
] as const;

function buildEkGrup(): EkGrupSegmentRawRow[] {
  return EK_GRUP.map((g) => ({
    kod: g.kod,
    ad: g.ad,
    distId: null,
    musteriSayi: g.musteriSayi,
    aktifMusteri: Math.min(g.musteriSayi, Math.round(g.musteriSayi * g.aktifOran * 0.95 * rand(0.98, 1.02))),
    ciro: Math.round(TOPLAM_CIRO * g.ciroPay * rand(0.96, 1.04)),
  }));
}

// ---------- G) Ek Grup bazında iskonto (md35) -------------------------------

function buildEkGrupIskonto(ekGrup: EkGrupSegmentRawRow[]): EkGrupIskontoRawRow[] {
  return ekGrup.map((g) => {
    const pct = (EK_GRUP.find((e) => e.kod === g.kod)?.iskontoPct ?? 9) * rand(0.97, 1.03);
    const brut = Math.round(g.ciro / (1 - pct / 100));
    return { kod: g.kod, ad: g.ad, distId: null, iskonto: brut - g.ciro, brut, ciro: g.ciro };
  });
}

// ---------- G) Nokta (müşteri) bazında iskonto ------------------------------
// Top 20 + uzun kuyruk: aggregateMusteriIskonto payPct'yi TÜM satırların
// iskonto toplamına böler — yalnız 20 satır verilirse ilk satırın payı yapay
// şekilde ~%12 çıkar. Kuyrukla Σ iskonto = ek grup iskonto toplamı olur.

const MUSTERI_HEADS = [
  "ASLAN", "GÜVEN", "ALTIN", "ZAFER", "MAVİ", "ANADOLU", "EGE", "GÜNEŞ",
  "YILDIZ", "DENİZ", "BÜYÜK", "SARP", "DOĞU", "KARTAL", "BEREKET", "PINAR",
  "TURGUT", "CESUR", "USTA", "DEMİR", "ÇINAR", "YEŞİL", "MERT", "AKDENİZ",
];

const UNVAN_TAIL: Record<string, string> = {
  "HİPERMARKET": "HİPERMARKET",
  "FRANCHISE": "MARKET (FRANCHISE)",
  "MARKET": "MARKET",
  "KAFE & RESTORAN": "KAFE & RESTORAN",
  "BAKKAL": "BAKKAL",
  "MİNİ MARKET": "MİNİ MARKET",
  "BÜFE": "BÜFE",
};

function buildMusteriIskonto(ekGrupIskonto: EkGrupIskontoRawRow[]): MusteriIskontoRawRow[] {
  const toplamIskonto = ekGrupIskonto.reduce((a, g) => a + g.iskonto, 0);
  const N = 900;
  // Pareto ağırlıklar (Zipf ~ 1/rank^0.7) + hafif gürültü — en büyük nokta ~%4.
  const weights = Array.from({ length: N }, (_, i) => Math.pow(i + 1, -0.7) * rand(0.9, 1.1));
  weights.sort((a, b) => b - a);
  const wSum = weights.reduce((a, b) => a + b, 0);

  // Büyük iskontolu noktalar ağırlıklı olarak Franchise/Hipermarket/Market.
  const bigGroups = ["HİPERMARKET", "FRANCHISE", "MARKET", "KAFE & RESTORAN"];
  const smallGroups = ["BAKKAL", "MİNİ MARKET", "BÜFE", "MARKET", "KAFE & RESTORAN"];

  return weights.map((w, i) => {
    const iskonto = Math.round((toplamIskonto * w) / wSum);
    const pct = i < 20 ? rand(9.5, 14.5) : rand(6, 12);
    const brut = Math.round((iskonto * 100) / pct);
    const pool = i < 60 ? bigGroups : smallGroups;
    // İlk 20 (ekranda görünen) müşteri her zaman tanımlı bir gruba düşer — "(Tanımsız)" yalnız kuyrukta.
    const ekGrupAd = i < 20 || rng() < 0.94 ? pool[Math.floor(rng() * pool.length)]! : null;
    const head = MUSTERI_HEADS[i % MUSTERI_HEADS.length]!;
    const head2 =
      i >= MUSTERI_HEADS.length ? ` ${MUSTERI_HEADS[(i * 7 + 3) % MUSTERI_HEADS.length]!}` : "";
    const tail = ekGrupAd ? UNVAN_TAIL[ekGrupAd]! : "GIDA TİCARET";
    return {
      musteriKod: 2_100_000 + i * 7 + 13,
      distId: null,
      unvan: `${head}${head2} ${tail}`,
      ekGrupAd,
      iskonto,
      brut,
      ciro: brut - iskonto,
    };
  });
}

// ---------- F) Cross: Müşteri Grubu (A) × Marka -----------------------------
// Marka kodu/adı/taban ağırlık tools/demo-seed/yonetim.ts + marka.ts BRANDS ile
// aynı (11 marka; heatmap Top 10'u gösterir), kanal yatkınlığıyla modüle edilir.

const MARKALAR = [
  { kod: "CIKOMASTER", ad: "ÇİKOMASTER", taban: 18 },
  { kod: "GOFRETKING", ad: "GOFRETKING", taban: 14 },
  { kod: "CIKIRBIS", ad: "ÇIKIRBİS", taban: 11 },
  { kod: "MISIRKING", ad: "MISIRKING", taban: 9 },
  { kod: "TEMIZYOL", ad: "TEMİZ-YOL", taban: 9 },
  { kod: "KAHVELIDER", ad: "KAHVELİDER", taban: 8 },
  { kod: "TAMMAVI", ad: "TAMMAVİ", taban: 8 },
  { kod: "ATISTIRMALIK", ad: "ATIŞTIRMALIK PL", taban: 7 },
  { kod: "CAYEXPRESS", ad: "ÇAY EXPRESS", taban: 6 },
  { kod: "JELSTAR", ad: "JELSTAR", taban: 5 },
  { kod: "KONSERVEX", ad: "KONSERVEX", taban: 5 },
] as const;

/** Kanal × marka yatkınlık çarpanları (1 = nötr). */
const YATKINLIK: Record<string, Partial<Record<string, number>>> = {
  "Zincir Market": { TEMIZYOL: 1.4, TAMMAVI: 1.2, KAHVELIDER: 1.1 },
  "Bakkal": { GOFRETKING: 1.3, CIKIRBIS: 1.25, JELSTAR: 1.2, KAHVELIDER: 0.8 },
  "Mini Market": { MISIRKING: 1.2, CIKOMASTER: 1.1 },
  "Horeca": { KAHVELIDER: 2.2, TAMMAVI: 1.6, JELSTAR: 0.4, TEMIZYOL: 0.5 },
  "Okul Kantini": { GOFRETKING: 1.8, JELSTAR: 2.0, MISIRKING: 1.5, KAHVELIDER: 0.2, TEMIZYOL: 0.3 },
  "Hipermarket": { TEMIZYOL: 1.5, CIKOMASTER: 1.2, KAHVELIDER: 1.2 },
};

/** Marka tablosuna bağlı ürünlerin ciro payı (bağsız ürünler cross'a girmez). */
const MARKALI_PAY = 0.97;

function buildCross(musteriGrubu: TipSegmentRawRow[]): SegmentBrandCrossRawRow[] {
  const cells: SegmentBrandCrossRawRow[] = [];
  for (const tip of musteriGrubu) {
    const aff = YATKINLIK[tip.ad] ?? {};
    const w = MARKALAR.map((m) => m.taban * (aff[m.kod] ?? 1) * rand(0.88, 1.12));
    const wSum = w.reduce((a, b) => a + b, 0);
    MARKALAR.forEach((m, i) => {
      cells.push({
        tipKod: tip.kod,
        tipAd: tip.ad,
        markaKod: m.kod,
        marka: m.ad,
        distId: null,
        ciro: Math.round((tip.ciro * MARKALI_PAY * w[i]!) / wSum),
      });
    });
  }
  return cells;
}

// ---------- E) Cirosal segment (snapshot'ta korunur, sayfada yok) -----------

function buildCirosal(): CirosalSegmentRawRow[] {
  const dilimler = [
    { segment: "A", musteriSayi: 1_080, pay: 0.52 },
    { segment: "B", musteriSayi: 2_715, pay: 0.29 },
    { segment: "C", musteriSayi: 7_065, pay: 0.19 },
  ];
  return dilimler.map((d) => ({
    segment: d.segment,
    distId: null,
    musteriSayi: d.musteriSayi,
    ciro: Math.round(TOPLAM_CIRO * d.pay),
  }));
}

// ---------- Public API -------------------------------------------------------

/** Bundle'ı üretir (yazmadan) — sanity script'leri için ayrık tutuldu. */
export function buildSegmentBundle(): RawSegmentBundle {
  const musteriGrubu = buildDimension(MUSTERI_GRUBU);
  const ekSaha = buildDimension(EK_SAHA);
  const grupKirilim = buildDimension(GRUP_KIRILIM);
  const ekGrup = buildEkGrup();
  const ekGrupIskonto = buildEkGrupIskonto(ekGrup);
  return {
    musteriGrubu,
    ekSaha,
    ekGrup,
    grupKirilim,
    cirosal: buildCirosal(),
    ekGrupIskonto,
    musteriIskonto: buildMusteriIskonto(ekGrupIskonto),
    cross: buildCross(musteriGrubu),
    generatedAt: new Date().toISOString(),
  };
}

// ---------- Dönem (preset) türetimi -----------------------------------------
// Preset bundle'ları 30g bundle'ından türetilir (bkz. demo-window.ts). A/B/D
// `musteriSayi` tanımlı müşteri EVRENİdir (pencereden bağımsız, core
// COUNT(*) TBLMUSTERI) → sabit; ciro × revenueScale(w) ve üç boyut aynı
// toplamı böler; iskonto oranları ±%3 oynar. C `aktifMusteri` (pencerede
// fatura kesen) doygun reach() ile büyür (≤ musteriSayi). Cirosal dilim
// müşterisi alt-doğrusal, nokta iskontoları ve cross hücreleri ölçeklenir.

function deriveTipDimension(base: readonly TipSegmentRawRow[], total: number, r: Rng): TipSegmentRawRow[] {
  const ciro = scaleColumn(base.map((x) => x.ciro), 1, r, 0.03, total / base.reduce((a, x) => a + x.ciro, 0));
  return base.map((x, i) => {
    const pct = (x.iskonto / Math.max(x.brut, 1)) * r.jit(0.03);
    const brut = Math.round(ciro[i]! / (1 - pct));
    return { ...x, ciro: ciro[i]!, brut, iskonto: brut - ciro[i]! };
  });
}

function deriveSegmentBundle(base: RawSegmentBundle, w: DemoWindow): RawSegmentBundle {
  const r = windowRng("segment", w);
  const S = revenueScale(w);
  const total30 = base.musteriGrubu.reduce((a, x) => a + x.ciro, 0);
  const total = Math.round(total30 * S * r.jit(0.015));
  const ratio = total / total30;

  const musteriGrubu = deriveTipDimension(base.musteriGrubu, total, r);
  const ekSaha = deriveTipDimension(base.ekSaha, total, r);
  const grupKirilim = deriveTipDimension(base.grupKirilim, total, r);

  const ekGrup: EkGrupSegmentRawRow[] = base.ekGrup.map((g) => ({
    ...g,
    aktifMusteri: Math.min(
      g.musteriSayi,
      Math.round(g.musteriSayi * reach(g.aktifMusteri / Math.max(g.musteriSayi, 1), w)),
    ),
    ciro: Math.round(g.ciro * ratio * r.jit(0.03)),
  }));
  const ekGrupIskonto: EkGrupIskontoRawRow[] = ekGrup.map((g) => {
    const b = base.ekGrupIskonto.find((x) => x.kod === g.kod);
    const pct = (b ? b.iskonto / Math.max(b.brut, 1) : 0.09) * r.jit(0.03);
    const brut = Math.round(g.ciro / (1 - pct));
    return { kod: g.kod, ad: g.ad, distId: g.distId, iskonto: brut - g.ciro, brut, ciro: g.ciro };
  });

  const toplamIskonto = ekGrupIskonto.reduce((a, g) => a + g.iskonto, 0);
  const mIskonto = splitTotal(toplamIskonto, base.musteriIskonto.map((m) => m.iskonto * r.jit(0.06)));
  const musteriIskonto: MusteriIskontoRawRow[] = base.musteriIskonto
    .map((m, i) => {
      const pct = (m.iskonto / Math.max(m.brut, 1)) * r.jit(0.03);
      const iskonto = Math.max(1, mIskonto[i]!);
      const brut = Math.round(iskonto / pct);
      return { ...m, iskonto, brut, ciro: brut - iskonto };
    })
    .sort((a, b) => b.iskonto - a.iskonto);

  const cirosal: CirosalSegmentRawRow[] = base.cirosal.map((c) => ({
    ...c,
    // A/B/C dilimleri 30g'de zaten tüm evreni kapsıyor → müşteri sayısı sabit.
    ciro: Math.round(c.ciro * ratio * r.jit(0.02)),
  }));

  // Cross: her müşteri grubu için marka hücreleri o grubun yeni cirosunu böler.
  const tipCiro = new Map(musteriGrubu.map((t) => [t.kod, t.ciro]));
  const tipBase = new Map<string, number>();
  for (const c of base.cross) tipBase.set(c.tipKod, (tipBase.get(c.tipKod) ?? 0) + c.ciro);
  const cross: SegmentBrandCrossRawRow[] = base.cross.map((c) => ({
    ...c,
    ciro: Math.round(
      c.ciro * ((tipCiro.get(c.tipKod) ?? 0) * MARKALI_PAY / Math.max(tipBase.get(c.tipKod) ?? 1, 1)) * r.jit(0.03),
    ),
  }));

  return {
    musteriGrubu,
    ekSaha,
    ekGrup,
    grupKirilim,
    cirosal,
    ekGrupIskonto,
    musteriIskonto,
    cross,
    generatedAt: base.generatedAt,
  };
}

/**
 * `cache_entries` tablosuna `wietnauer-segment` domain'i altında sentetik
 * `RawSegmentBundle`'lar yazar (upsert): varsayılan `v8-30g-all` + her
 * GlobalDonemFilter preset'i (mtd/ytd/q1/q2/q3) için `v8-<from>_<to>-all`.
 */
export function seedSegment(): void {
  const bundle = buildSegmentBundle();
  cachedWrite(CACHE_DOMAIN, CACHE_KEY, bundle, 420);
  for (const w of PRESET_WINDOWS) {
    cachedWrite(CACHE_DOMAIN, windowCacheKey(w), deriveSegmentBundle(bundle, w), 420);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  seedSegment();
  console.log(`[demo-seed/segment] cache_entries yazıldı: ${CACHE_DOMAIN} / ${CACHE_KEY}`);
}
