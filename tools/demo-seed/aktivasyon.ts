/**
 * FMCG Demo seed — Aktivasyon & Risk ekranı (Dashboard #6) pre-bake.
 *
 * `packages/core/src/wietnauer-aktivasyon.ts` → `getWietnauerAktivasyonSnapshot()`
 * Panel A/B/C (aktif müşteri, sessizleşen müşteri, stratejik marka sessizliği)
 * `withCache(CACHE_DOMAIN, cacheKey, loader)` ile MSSQL'e gider. fmcg-demo
 * tenant'ında MSSQL YOK — `withCache` cache HIT olursa loader hiç çağrılmaz
 * (bkz. packages/core/src/cache.ts `withCache`), cache MISS olursa
 * `runReadOnly` MSSQL bağlantısı deneyip patlar. Bu yüzden demo'da bu anahtar
 * ÖNCEDEN yazılmış olmalı.
 *
 * KESIN cache anahtarı türetimi (wietnauer-aktivasyon.ts satır 33-43, 602-609):
 *   CACHE_DOMAIN  = "wietnauer-aktivasyon"
 *   CACHE_VERSION = "v5"
 *   stratKey      = (tenant.strategicBrands ?? []).map(lowercase).sort().join("|")
 *                   fmcg-demo config'te `strategicBrands` TANIMSIZ →
 *                   `tenant.strategicBrands ?? []` (server.ts satır 1756) → []
 *                   → stratKey = "" → `stratKey || "none"` = "none"
 *   cityTag       = cityCacheTag(allowedCities) — demo scope `cities: null`
 *                   (auth.ts `resolveTenantScope`: `demoData === true` →
 *                   `{ type: "merkez", distKods: null, cities: null }`) →
 *                   cityCacheTag(null) = "all" (auth.ts satır 405)
 *   cacheKey      = `${CACHE_VERSION}-90g-${stratKey || "none"}-${cityTag}`
 *                 = "v5-90g-none-all"  ← DOĞRULANDI (server.ts + auth.ts +
 *                   wietnauer-aktivasyon.ts okunarak, MSSQL/demo çalıştırılmadan
 *                   statik iz sürme ile).
 *
 * Demo branch notu: wietnauer-aktivasyon.ts içinde ayrı bir demo/sqlite
 * kısayolu YOK — A/B/C panelleri her koşulda `withCache` üzerinden gider
 * (cache hit'e düşene kadar). D (risk tier) ve E (yeniden kazanım) panelleri
 * zaten `getLocalDb` ile SQLite `map_customers` tablosunu SENKRON okuyor —
 * bu tablo `tools/seed-fmcg-demo.ts` tarafından ayrıca dolduruluyor (bu
 * dosyanın kapsamı DIŞINDA, dokunulmadı). Yani eksik olan tek şey bu cache
 * anahtarıydı; SQLite tablo şeması için ek çözüm gerekmiyor.
 *
 * Senaryo (sentetik, deterministik xorshift32 — Math.random YOK; tüm tarihler
 * DEMO_DATE=2026-07-31 anchor'ına göre):
 *   - Panel A: 9.300 aktif (son 90g) / 9.110 önceki-90g müşteri (+%2.1),
 *     segment = birleşik ek saha (segment.ts `EK_SAHA_LABELS`), dist =
 *     1000+i (30 dist, Pareto). Yönetim Kurulu portföyüyle (~10.8K müşteri,
 *     ~8K 30g aktif) aynı mertebe.
 *   - Panel B: 690 pasifleşen müşteri (Panel A'daki pasifleşenlerle AYNI id'ler),
 *     son satış anchor −91..−178 gün → sessizGun 91-178.
 *   - Panel C: 8 marka × 30 dist alıcı/sessiz — KAHVELİDER/TEMİZ-YOL/JELSTAR'da
 *     belirgin sessizlik (%38-47).
 */
import { cachedWrite, getTenantConfig } from "@enroute/core";
/** Fetcher'ın stratKey kuralı (wietnauer-marka/aktivasyon.ts) — tenant strategicBrands'ten. */
function demoStratKey(): string {
  const key = (getTenantConfig().strategicBrands ?? [])
    .map((b) => b.toLocaleLowerCase("tr"))
    .sort()
    .join("|");
  return key || "none";
}

import { EK_SAHA_LABELS } from "./segment";

// ---------- Cache hedefi (wietnauer-aktivasyon.ts ile birebir) --------------

const CACHE_DOMAIN = "wietnauer-aktivasyon";
const cacheKey = (): string => `v5-90g-${demoStratKey()}-all`;

// ---------- Yerel tip kopyaları (wietnauer-aktivasyon.ts export etmiyor) ----

type ActiveCustomers90dRawRow = {
  distId: number | null;
  musteriId: number;
  isAktif: boolean;
  isOnceki: boolean;
  segment: string;
};

type SilentCustomerRawRow = {
  id: number;
  unvan: string;
  sehir: string | null;
  sonSatisTarihi: string | null;
  oncekiCiro: number;
  sonMarka: string | null;
  distId: number | null;
};

type StrategicBrandSilenceRawRow = {
  marka: string;
  distId: number | null;
  toplamMusteri: number;
  sessizMusteri: number;
};

type RawAktivasyonMssqlBundle = {
  active: ActiveCustomers90dRawRow[];
  silent: SilentCustomerRawRow[];
  strategicSilence: StrategicBrandSilenceRawRow[];
  generatedAt: string;
};

// ---------- Deterministik PRNG (Math.random yok — xorshift32) --------------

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
const randInt = (min: number, max: number) => Math.floor(rand(min, max + 1));
function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)]!;
}
function pickWeighted<T>(arr: readonly { item: T; weight: number }[]): T {
  const total = arr.reduce((a, b) => a + b.weight, 0);
  let r = rng() * total;
  for (const { item, weight } of arr) {
    r -= weight;
    if (r <= 0) return item;
  }
  return arr[arr.length - 1]!.item;
}

// ---------- Sabit havuzlar (FMCG demo taksonomisiyle tutarlı) ---------------

/** Demo anchor — runtime `currentDate()` DEMO_DATE=2026-07-31 23:59:59'a çözülür;
 *  `sessizGun` = anchor − sonSatisTarihi. Gerçek saat (Date.now) KULLANILMAZ. */
const DEMO_DATE = "2026-07-31";

/**
 * Panel A segmenti `getCustomerBreakdownMeta()` kaynağından gelir — Segment
 * ekranındaki "Müşteri Ek Saha" (birleşik ek saha) ve Saha Panel B ile AYNI
 * etiket evreni (tools/demo-seed/segment.ts `EK_SAHA_LABELS`). Ağırlıklar
 * 90g aktif müşteri dağılımı.
 */
const SEGMENTS: readonly { item: string; weight: number }[] = [
  { item: EK_SAHA_LABELS[0], weight: 49 },
  { item: EK_SAHA_LABELS[1], weight: 7 },
  { item: EK_SAHA_LABELS[2], weight: 16 },
  { item: EK_SAHA_LABELS[3], weight: 13 },
  { item: EK_SAHA_LABELS[4], weight: 7 },
  { item: EK_SAHA_LABELS[5], weight: 7 },
  { item: EK_SAHA_LABELS[6], weight: 1 },
];

// tools/seed-fmcg-demo.ts / yonetim.ts / satis.ts ile AYNI 30 distribütör
// (id = 1000 + index). Satırlar dist'e Pareto ağırlıkla dağıtılır — dist
// drill-down (`?distId=`) seçilirse de dolu döner.
const DIST_COUNT = 30;
const DIST_WEIGHTS = Array.from({ length: DIST_COUNT }, (_, i) => Math.pow(0.905, i) * rand(0.82, 1.18));
function pickDistId(): number {
  return 1000 + pickWeighted(DIST_WEIGHTS.map((weight, i) => ({ item: i, weight })));
}

const STRATEGIC_BRANDS = [
  "ÇİKOMASTER",
  "GOFRETKING",
  "KAHVELİDER",
  "ÇIKIRBİS",
  "MISIRKING",
  "TAMMAVİ",
  "TEMİZ-YOL",
  "JELSTAR",
] as const;

const CITIES = [
  "İstanbul", "Ankara", "İzmir", "Bursa", "Antalya", "Adana", "Konya",
  "Gaziantep", "Kocaeli", "Mersin", "Samsun", "Kayseri", "Denizli",
] as const;

const COMPANY_HEADS = [
  "ASLAN", "GÜVEN", "ALTIN", "ZAFER", "MAVİ", "ANADOLU", "EGE", "GÜNEŞ",
  "YILDIZ", "DENİZ", "BÜYÜK", "SARP", "DOĞU", "KARTAL", "ÖZ", "AKDENİZ",
  "MERT", "ÇINAR", "DEMİR", "PINAR", "TURGUT", "YEŞİL",
] as const;

const COMPANY_TAILS = [
  { tail: "MARKET", weight: 5 },
  { tail: "BAKKAL", weight: 4 },
  { tail: "MİNİ MARKET", weight: 4 },
  { tail: "GIDA", weight: 3 },
  { tail: "ŞARKÜTERİ", weight: 2 },
  { tail: "TİCARET", weight: 2 },
  { tail: "BÜFE", weight: 2 },
  { tail: "KAFE & RESTORAN", weight: 1 },
] as const;

function generateCompanyName(): string {
  const head = pick(COMPANY_HEADS);
  const tail = pickWeighted(COMPANY_TAILS.map((t) => ({ item: t.tail, weight: t.weight })));
  return `${head} ${tail}`;
}

/** DEMO_DATE'ten `days` gün önce, gün içi rastgele saat (ISO). */
function daysBeforeAnchorIso(days: number): string {
  const d = new Date(`${DEMO_DATE}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  d.setUTCHours(randInt(6, 15), randInt(0, 59), 0, 0);
  return d.toISOString();
}

// ---------- Panel A — Aktif Müşteri (90g) -----------------------------------

/** Son 90g & önceki 90g distinct müşteri havuzu — Yönetim Kurulu ~10.8K
 *  portföy / ~8K 30g aktif ile aynı mertebe. */
const DEVAM_EDEN = 8_420;
const YENI_AKTIF = 880;
const PASIFLESEN = 690;

/**
 * Σ aktif = 9.300, önceki = 9.110 → hafif büyüme (+%2.1). Pasifleşen
 * müşteriler (önceki ✓, şimdi ✗) Panel B satırlarıyla AYNI musteriId'leri
 * kullanır (1 pasifleşen = 1 sessiz müşteri satırı).
 */
function buildActiveRows(silent: SilentCustomerRawRow[]): ActiveCustomers90dRawRow[] {
  const rows: ActiveCustomers90dRawRow[] = [];
  const seg = () => pickWeighted(SEGMENTS);
  let musteriId = 800_000;
  for (let i = 0; i < DEVAM_EDEN; i++) {
    rows.push({ distId: pickDistId(), musteriId: musteriId++, isAktif: true, isOnceki: true, segment: seg() });
  }
  for (let i = 0; i < YENI_AKTIF; i++) {
    rows.push({ distId: pickDistId(), musteriId: musteriId++, isAktif: true, isOnceki: false, segment: seg() });
  }
  for (const s of silent) {
    rows.push({ distId: s.distId, musteriId: s.id, isAktif: false, isOnceki: true, segment: seg() });
  }
  return rows;
}

// ---------- Panel B — Sessizleşen (Pasifleşen) Müşteri ----------------------

/**
 * Önceki 90g'de (anchor −180..−91 gün) fatura kesilmiş, son 90g'de sessiz
 * müşteriler. Top 50 (oncekiCiro DESC) ekranda; kalan satırlar dist
 * drill-down için. Pareto geçmiş ciro — birkaç büyük kayıp, çoğu orta ölçek.
 */
function buildSilentRows(): SilentCustomerRawRow[] {
  const rows: SilentCustomerRawRow[] = [];
  for (let i = 0; i < PASIFLESEN; i++) {
    const oncekiCiro = Math.round(4_000 + Math.pow(rng(), 3.2) * 240_000);
    const sessizGun = randInt(91, 178);
    rows.push({
      id: 900_000 + i,
      distId: pickDistId(),
      unvan: generateCompanyName(),
      sehir: pick(CITIES),
      sonSatisTarihi: daysBeforeAnchorIso(sessizGun),
      oncekiCiro,
      sonMarka: pick(STRATEGIC_BRANDS),
    });
  }
  return rows;
}

// ---------- Panel C — Stratejik Marka Sessizliği ----------------------------

/**
 * Her marka için 180g alıcı / son 90g sessiz müşteri — KAHVELİDER, TEMİZ-YOL
 * ve JELSTAR'da belirgin sessizlik (%40+) anlatısı. Dist bazlı satırlar
 * (scope sonrası SUM ile toplanır).
 */
function buildStrategicSilenceRows(): StrategicBrandSilenceRawRow[] {
  const brand: Record<string, { alici: number; sessizPct: number }> = {
    "ÇİKOMASTER": { alici: 6_100, sessizPct: 0.14 },
    "GOFRETKING": { alici: 5_600, sessizPct: 0.19 },
    "KAHVELİDER": { alici: 3_300, sessizPct: 0.47 },
    "ÇIKIRBİS": { alici: 4_700, sessizPct: 0.24 },
    "MISIRKING": { alici: 4_200, sessizPct: 0.21 },
    "TAMMAVİ": { alici: 3_600, sessizPct: 0.27 },
    "TEMİZ-YOL": { alici: 3_100, sessizPct: 0.43 },
    "JELSTAR": { alici: 2_400, sessizPct: 0.38 },
  };
  const wSum = DIST_WEIGHTS.reduce((a, b) => a + b, 0);
  const rows: StrategicBrandSilenceRawRow[] = [];
  for (const marka of STRATEGIC_BRANDS) {
    const b = brand[marka]!;
    DIST_WEIGHTS.forEach((w, i) => {
      const toplamMusteri = Math.max(1, Math.round((b.alici * w) / wSum * rand(0.9, 1.1)));
      const sessizMusteri = Math.min(
        toplamMusteri,
        Math.round(toplamMusteri * b.sessizPct * rand(0.75, 1.25)),
      );
      rows.push({ marka, distId: 1000 + i, toplamMusteri, sessizMusteri });
    });
  }
  return rows;
}

// ---------- Public API -------------------------------------------------------

/**
 * fmcg-demo tenant'ı için Aktivasyon & Risk (A/B/C panel) cache bundle'ını
 * `cache_entries` tablosuna pre-bake eder — `getWietnauerAktivasyonSnapshot()`
 * çağrıldığında `withCache` cache HIT bulup MSSQL'e hiç gitmez.
 */
export function seedAktivasyon(): void {
  const silent = buildSilentRows();
  const bundle: RawAktivasyonMssqlBundle = {
    active: buildActiveRows(silent),
    silent,
    strategicSilence: buildStrategicSilenceRows(),
    generatedAt: new Date().toISOString(),
  };

  cachedWrite(CACHE_DOMAIN, cacheKey(), bundle, 640);
}
