import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withCache } from "./cache.js";
import { runReadOnly } from "./db.js";
import { generate } from "./gemini.js";
import { currentDate } from "./now.js";
import { factYearClause } from "./fact-year.js";
import { getTenantConfig } from "./tenant/index.js";
import { buildDemoCustomerProfile, loadDemoCustomerContext } from "./demo/customer-data.js";
import { buildDemoForesight } from "./demo/customer-foresight.js";

// Resolve repo root from this file's own location — same trick we use in
// snapshot.ts so calendar lookup doesn't depend on cwd.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

export type CalendarEvent = {
  date: string;
  name: string;
  kind: "dini" | "milli" | "ozel" | "okul" | "maas";
  duration_days?: number;
  category_hints?: string[];
};

export type RecurringEvent = {
  name: string;
  kind: "maas";
  day_of_month: number;
  category_hints?: string[];
};

export type Calendar = {
  year: number;
  country: string;
  events: CalendarEvent[];
  recurring: RecurringEvent[];
};

let calendarCache: Calendar | null = null;

async function loadCalendar(year: number): Promise<Calendar> {
  if (calendarCache && calendarCache.year === year) return calendarCache;
  const p = path.join(REPO_ROOT, "data/calendar", `tr-${year}.json`);
  const raw = await readFile(p, "utf-8");
  calendarCache = JSON.parse(raw) as Calendar;
  return calendarCache;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

export type UpcomingEvent = {
  date: string;
  name: string;
  kind: string;
  daysAhead: number;
  category_hints?: string[];
};

/**
 * Returns calendar events falling within [today, today+windowDays]. Includes
 * both fixed-date events and recurring ones (maaş günleri) materialized into
 * the window.
 */
export async function getUpcomingEvents(
  windowDays = 14,
  today: Date = currentDate(),
): Promise<UpcomingEvent[]> {
  const cal = await loadCalendar(today.getFullYear());
  const start = isoDate(today);
  const end = isoDate(addDays(today, windowDays));

  const fixed: UpcomingEvent[] = cal.events
    .filter((e) => e.date >= start && e.date <= end)
    .map((e) => ({
      date: e.date,
      name: e.name,
      kind: e.kind,
      daysAhead: Math.round(
        (new Date(e.date).getTime() - today.getTime()) / 86_400_000,
      ),
      category_hints: e.category_hints,
    }));

  const recurring: UpcomingEvent[] = [];
  for (let i = 0; i <= windowDays; i++) {
    const d = addDays(today, i);
    const dom = d.getDate();
    for (const r of cal.recurring) {
      if (r.day_of_month === dom) {
        recurring.push({
          date: isoDate(d),
          name: r.name,
          kind: r.kind,
          daysAhead: i,
          category_hints: r.category_hints,
        });
      }
    }
  }

  return [...fixed, ...recurring].sort((a, b) => a.date.localeCompare(b.date));
}

export type YoyPurchase = {
  urunGrubu: string | null;
  ciro: number;
  miktar: number;
};

/**
 * Same calendar window one year ago: what product groups did this customer
 * buy? Used to spot seasonal patterns ("geçen yıl bu hafta hurma almıştı").
 */
export async function getCustomerYoyWindow(
  customerId: number,
  windowDays = 14,
  today: Date = currentDate(),
): Promise<YoyPurchase[]> {
  const lastYear = addDays(today, -365);
  const start = isoDate(addDays(lastYear, -3));
  const end = isoDate(addDays(lastYear, windowDays));
  // Group at product-group level when TBLURUNGRUP join exists, otherwise fall
  // back to product name. COALESCE means orphan products (no group match)
  // still surface with a usable name instead of collapsing into a NULL bucket.
  const sql = `
    SELECT TOP 10
      COALESCE(g.TXTAD, u.TXTAD) AS urunGrubu,
      SUM(d.DBLNETFIYAT) AS ciro,
      SUM(d.DBLMIKTAR) AS miktar
    FROM dbo.TBLMSDFATURA f
    INNER JOIN dbo.TBLMSDBELGEDETAY d
      ON d.LNGYIL = f.LNGYIL
     AND d.LNGFATURAKOD = f.LNGBELGEKOD
     AND d.LNGDISTKOD = f.LNGDISTKOD
    INNER JOIN dbo.TBLURUN u
      ON u.LNGKOD = d.LNGURUNKOD
    LEFT JOIN dbo.TBLURUNGRUP g
      ON g.TXTKOD = u.TXTURUNGRUPKOD
     AND g.LNGDISTKOD = u.LNGDISTKOD
    WHERE f.LNGMUSTERIKOD = ${Math.floor(customerId)}
      AND f.BYTTUR = 0 AND f.BYTDURUM = 0
      AND f.TRHISLEMTARIHI >= '${start}'${factYearClause("f", `'${start}'`)}
      AND f.TRHISLEMTARIHI <= '${end}'
    GROUP BY COALESCE(g.TXTAD, u.TXTAD)
    ORDER BY ciro DESC
  `;
  const out = await runReadOnly(sql, { limit: 50, timeoutMs: 30_000 });
  return out.rows.map((r) => ({
    urunGrubu: (r.urunGrubu as string) ?? null,
    ciro: Number(r.ciro ?? 0),
    miktar: Number(r.miktar ?? 0),
  }));
}

export type DroppedCategoryUrgency = "high" | "medium" | "low";

export type DroppedCategory = {
  urunGrubu: string;
  baselineCiro: number;
  baselineMiktar: number;
  recentCiro: number;
  daysSinceLast: number | null;
  urgency: DroppedCategoryUrgency;
};

/**
 * Urgency scoring for a dropped category. The signal that matters is
 * `baselineCiro × daysSinceLast` — a customer who used to buy 1M ₺ in this
 * category and hasn't ordered for 40+ days is a relationship risk, not a
 * routine re-engagement note. The thresholds are intentionally simple — a
 * field rep can override but the system should never bury a HIGH item.
 */
function computeDroppedUrgency(
  baselineCiro: number,
  daysSinceLast: number | null,
): DroppedCategoryUrgency {
  const days = daysSinceLast ?? 0;
  if (baselineCiro >= 100_000 && days >= 30) return "high";
  if (baselineCiro >= 250_000) return "high"; // huge historical relationship, even short pauses matter
  if (baselineCiro >= 20_000 && days >= 30) return "medium";
  if (baselineCiro >= 50_000) return "medium";
  return "low";
}

/**
 * Categories the customer used to buy regularly (in 31-120 day baseline) but
 * has dropped in the last `recentDays`. Re-engagement signal.
 *
 * Requires ≥2 baseline purchases to filter out noise from one-off buys.
 */
export async function getDroppedCategories(
  customerId: number,
  recentDays = 30,
  baselineDays = 90,
): Promise<DroppedCategory[]> {
  const sql = `
    WITH detay AS (
      SELECT
        COALESCE(g.TXTAD, u.TXTAD) AS urunGrubu,
        d.DBLNETFIYAT AS satirCiro,
        d.DBLMIKTAR AS satirMiktar,
        f.TRHISLEMTARIHI AS tarih
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMSDBELGEDETAY d
        ON d.LNGYIL = f.LNGYIL
       AND d.LNGFATURAKOD = f.LNGBELGEKOD
       AND d.LNGDISTKOD = f.LNGDISTKOD
      INNER JOIN dbo.TBLURUN u
        ON u.LNGKOD = d.LNGURUNKOD
      LEFT JOIN dbo.TBLURUNGRUP g
        ON g.TXTKOD = u.TXTURUNGRUPKOD
       AND g.LNGDISTKOD = u.LNGDISTKOD
      WHERE f.LNGMUSTERIKOD = ${Math.floor(customerId)}
        AND f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, -${baselineDays + recentDays}, GETDATE())${factYearClause("f", `DATEADD(day, -${baselineDays + recentDays}, GETDATE())`)}
    )
    SELECT
      urunGrubu,
      SUM(CASE WHEN tarih <  DATEADD(day, -${recentDays}, GETDATE()) THEN satirCiro ELSE 0 END) AS baselineCiro,
      SUM(CASE WHEN tarih <  DATEADD(day, -${recentDays}, GETDATE()) THEN satirMiktar ELSE 0 END) AS baselineMiktar,
      SUM(CASE WHEN tarih >= DATEADD(day, -${recentDays}, GETDATE()) THEN satirCiro ELSE 0 END) AS recentCiro,
      COUNT(DISTINCT CASE WHEN tarih < DATEADD(day, -${recentDays}, GETDATE()) THEN CAST(tarih AS date) END) AS baselineDays,
      DATEDIFF(day, MAX(tarih), GETDATE()) AS daysSinceLast
    FROM detay
    GROUP BY urunGrubu
    HAVING SUM(CASE WHEN tarih >= DATEADD(day, -${recentDays}, GETDATE()) THEN satirCiro ELSE 0 END) = 0
       AND COUNT(DISTINCT CASE WHEN tarih < DATEADD(day, -${recentDays}, GETDATE()) THEN CAST(tarih AS date) END) >= 2
    ORDER BY baselineCiro DESC
  `;
  const out = await runReadOnly(sql, { limit: 20, timeoutMs: 30_000 });
  return out.rows
    .map((r) => {
      const baselineCiro = Number(r.baselineCiro ?? 0);
      const daysSinceLast = r.daysSinceLast == null ? null : Number(r.daysSinceLast);
      return {
        urunGrubu: String(r.urunGrubu ?? ""),
        baselineCiro,
        baselineMiktar: Number(r.baselineMiktar ?? 0),
        recentCiro: Number(r.recentCiro ?? 0),
        daysSinceLast,
        urgency: computeDroppedUrgency(baselineCiro, daysSinceLast),
      };
    })
    // High first, then medium, then low — and within each tier highest baseline first
    .sort((a, b) => {
      const rank = { high: 0, medium: 1, low: 2 } as const;
      if (rank[a.urgency] !== rank[b.urgency]) return rank[a.urgency] - rank[b.urgency];
      return b.baselineCiro - a.baselineCiro;
    });
}

export type CohortPick = {
  urunGrubu: string;
  cohortBuyerCount: number;
  cohortTotalBuyers: number;
  cohortCiro: number;
};

/**
 * Customer's segment is (city, sales tier). Tier = sessiz / düşük / orta / yüksek
 * by 30-day ciro buckets. Returns product groups that ≥30% of the cohort bought
 * in the last `days` but this customer did NOT.
 *
 * Hand-crafted segmentation — no embeddings, no learned similarity. Good
 * enough for v1 cross-sell signal; learned similarity is a Stage-1 ML problem.
 */
export async function getCohortRecent(
  customerId: number,
  days = 7,
): Promise<CohortPick[]> {
  // Resolve segment from customer master + 30-day ciro
  const segSql = `
    SELECT
      LTRIM(RTRIM(m.TXTSEHIR)) AS sehir,
      ISNULL((
        SELECT SUM(f.DBLNETTUTAR)
        FROM dbo.TBLMSDFATURA f
        WHERE f.LNGMUSTERIKOD = m.LNGKOD
          AND f.BYTTUR = 0 AND f.BYTDURUM = 0
          AND f.TRHISLEMTARIHI >= DATEADD(day, -30, GETDATE())${factYearClause("f", `DATEADD(day, -30, GETDATE())`)}
      ), 0) AS ciro30
    FROM dbo.TBLMUSTERI m
    WHERE m.LNGKOD = ${Math.floor(customerId)}
  `;
  const segOut = await runReadOnly(segSql, { limit: 1, timeoutMs: 20_000 });
  const seg = segOut.rows[0] as { sehir?: string; ciro30?: number } | undefined;
  if (!seg?.sehir) return [];

  const ciro = Number(seg.ciro30 ?? 0);
  const tierMin =
    ciro >= 25_000 ? 15_000 :
    ciro >= 5_000 ? 2_500 :
    ciro >= 500 ? 100 : 0;
  const tierMax =
    ciro >= 25_000 ? 9_999_999 :
    ciro >= 5_000 ? 50_000 :
    ciro >= 500 ? 10_000 : 5_000;

  // Cohort: customers in same city + same ciro band, excluding self.
  // For each group bought by cohort in last `days`, count distinct buyers and
  // require ≥30% penetration. Then exclude groups this customer bought in same window.
  const sql = `
    WITH cohort AS (
      SELECT m.LNGKOD
      FROM dbo.TBLMUSTERI m
      WHERE LTRIM(RTRIM(m.TXTSEHIR)) = '${(seg.sehir ?? "").replace(/'/g, "''")}'
        AND m.LNGKOD <> ${Math.floor(customerId)}
        AND ISNULL((
          SELECT SUM(f.DBLNETTUTAR)
          FROM dbo.TBLMSDFATURA f
          WHERE f.LNGMUSTERIKOD = m.LNGKOD
            AND f.BYTTUR = 0 AND f.BYTDURUM = 0
            AND f.TRHISLEMTARIHI >= DATEADD(day, -30, GETDATE())${factYearClause("f", `DATEADD(day, -30, GETDATE())`)}
        ), 0) BETWEEN ${tierMin} AND ${tierMax}
    ),
    cohortBuys AS (
      SELECT
        COALESCE(g.TXTAD, u.TXTAD) AS urunGrubu,
        f.LNGMUSTERIKOD AS musteriKod,
        SUM(d.DBLNETFIYAT) AS ciro
      FROM dbo.TBLMSDFATURA f
      INNER JOIN cohort c ON c.LNGKOD = f.LNGMUSTERIKOD
      INNER JOIN dbo.TBLMSDBELGEDETAY d
        ON d.LNGYIL = f.LNGYIL
       AND d.LNGFATURAKOD = f.LNGBELGEKOD
       AND d.LNGDISTKOD = f.LNGDISTKOD
      INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
      LEFT JOIN dbo.TBLURUNGRUP g
        ON g.TXTKOD = u.TXTURUNGRUPKOD AND g.LNGDISTKOD = u.LNGDISTKOD
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, -${days}, GETDATE())${factYearClause("f", `DATEADD(day, -${days}, GETDATE())`)}
      GROUP BY COALESCE(g.TXTAD, u.TXTAD), f.LNGMUSTERIKOD
    ),
    selfBuys AS (
      SELECT DISTINCT COALESCE(g.TXTAD, u.TXTAD) AS urunGrubu
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMSDBELGEDETAY d
        ON d.LNGYIL = f.LNGYIL
       AND d.LNGFATURAKOD = f.LNGBELGEKOD
       AND d.LNGDISTKOD = f.LNGDISTKOD
      INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
      LEFT JOIN dbo.TBLURUNGRUP g
        ON g.TXTKOD = u.TXTURUNGRUPKOD AND g.LNGDISTKOD = u.LNGDISTKOD
      WHERE f.LNGMUSTERIKOD = ${Math.floor(customerId)}
        AND f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, -${days}, GETDATE())${factYearClause("f", `DATEADD(day, -${days}, GETDATE())`)}
    ),
    cohortSize AS (
      SELECT COUNT(*) AS n FROM cohort
    )
    SELECT TOP 10
      cb.urunGrubu,
      COUNT(DISTINCT cb.musteriKod) AS cohortBuyerCount,
      (SELECT n FROM cohortSize) AS cohortTotalBuyers,
      SUM(cb.ciro) AS cohortCiro
    FROM cohortBuys cb
    LEFT JOIN selfBuys s ON s.urunGrubu = cb.urunGrubu
    WHERE s.urunGrubu IS NULL
    GROUP BY cb.urunGrubu
    HAVING COUNT(DISTINCT cb.musteriKod) * 100 / NULLIF((SELECT n FROM cohortSize), 0) >= 30
    ORDER BY cohortBuyerCount DESC, cohortCiro DESC
  `;
  const out = await runReadOnly(sql, { limit: 20, timeoutMs: 40_000 });
  return out.rows.map((r) => ({
    urunGrubu: String(r.urunGrubu ?? ""),
    cohortBuyerCount: Number(r.cohortBuyerCount ?? 0),
    cohortTotalBuyers: Number(r.cohortTotalBuyers ?? 0),
    cohortCiro: Number(r.cohortCiro ?? 0),
  }));
}

export type RiskFlag = {
  kind: "dropped-high-value";
  urunGrubu: string;
  baselineCiro: number;
  daysSinceLast: number | null;
  message: string;
};

export type ForesightSignals = {
  customerId: number;
  generatedAt: string;
  events: UpcomingEvent[];
  yoy: YoyPurchase[];
  dropped: DroppedCategory[];
  cohort: CohortPick[];
  riskFlags: RiskFlag[];
};

/** Foresight brief/actions çıktı dili — `insider_locale` cookie'sinden
 *  server.ts çözer. Varsayılan "tr" — mevcut davranış AYNEN korunur. */
export type ForesightLocale = "tr" | "en";

export type ForesightResult = ForesightSignals & {
  brief: string;
  actions: string[];
};

function formatTl(n: number): string {
  return Math.round(n).toLocaleString("tr-TR") + " ₺";
}

/**
 * Orchestrator — calls all four tools in parallel, then asks Gemini to stitch
 * a foresight narrative (causal explanation + 2-3 concrete actions). Single
 * LLM call, NO agent loop. The signals themselves are the source of truth;
 * the LLM is only there to phrase them in business Turkish.
 */
/**
 * Aksiyon/brif kalite kapısı — pasif "ops fluff" kalıpları. `computeForesight`
 * LLM çıktısını bununla süzer; demo üreteci (demo/customer-foresight.ts) de
 * aynı kapıdan geçen aksiyonlar üretir (testte doğrulanır).
 */
export const FORESIGHT_FLUFF_RX =
  /\b(yapılması|edilmesi|geliştirilmesi|sağlanması|değerlendirilmesi|değerlend|göz önünde|potansiyeli|önemlidir|önemli ?\.?$|kontrol[üu] yap|görünürlüğü artır|kampanya geliştir|strateji|odaklan)/i;

export async function runForesight(
  customerId: number,
  customerLabel: string,
  windowDays = 14,
  options: {
    forceRefresh?: boolean;
    /** Gemini çıktı dili — `insider_locale` cookie'sinden server.ts çözer.
     *  Varsayılan "tr" — mevcut davranış AYNEN korunur. */
    locale?: ForesightLocale;
  } = {},
): Promise<ForesightResult> {
  const locale: ForesightLocale = options.locale === "en" ? "en" : "tr";
  // Demo tenant (MSSQL/LLM yok): sinyaller + brif + aksiyonlar müşterinin
  // harita satırından deterministik sentezlenir; cache'e yazılmaz (ucuz ve
  // her zaman aynı sonuç).
  if (getTenantConfig().demoData) {
    return computeDemoForesight(customerId, customerLabel, windowDays, locale);
  }
  // Locale'i cache key'e ekliyoruz — eski (locale'siz) key formatından farklı
  // olduğu için doğal bir versiyon ayrımı sağlıyor (TR sonuçları AYNI kalır,
  // yalnız bir kere yeniden hesaplanır); TR/EN sonuçları birbirini ezmez.
  const cacheKey = `${Math.floor(customerId)}:${Math.floor(windowDays)}:${locale}`;
  const cached = await withCache<ForesightResult>(
    "foresight",
    cacheKey,
    () => computeForesight(customerId, customerLabel, windowDays, locale),
    { forceRefresh: options.forceRefresh },
  );
  return cached.value;
}

async function computeDemoForesight(
  customerId: number,
  customerLabel: string,
  windowDays: number,
  locale: ForesightLocale,
): Promise<ForesightResult> {
  const events = await getUpcomingEvents(windowDays).catch(() => [] as UpcomingEvent[]);
  const ctx = loadDemoCustomerContext(customerId);
  if (ctx) {
    const profile = buildDemoCustomerProfile(ctx.row, ctx.peers);
    return buildDemoForesight(profile, customerLabel, events, windowDays, locale);
  }
  return {
    customerId,
    generatedAt: new Date().toISOString(),
    events,
    yoy: [],
    dropped: [],
    cohort: [],
    riskFlags: [],
    brief:
      locale === "en"
        ? `${customerLabel}: no purchase history is available for this account in the demo data set.`
        : `${customerLabel}: demo veri setinde bu hesap için satış geçmişi bulunmuyor.`,
    actions: [],
  };
}

async function computeForesight(
  customerId: number,
  customerLabel: string,
  windowDays: number,
  locale: ForesightLocale = "tr",
): Promise<ForesightResult> {
  const isEn = locale === "en";
  const [events, yoy, dropped, cohort] = await Promise.all([
    getUpcomingEvents(windowDays).catch(() => [] as UpcomingEvent[]),
    getCustomerYoyWindow(customerId, windowDays).catch(() => [] as YoyPurchase[]),
    getDroppedCategories(customerId).catch(() => [] as DroppedCategory[]),
    getCohortRecent(customerId).catch(() => [] as CohortPick[]),
  ]);

  const generatedAt = new Date().toISOString();
  const riskFlags: RiskFlag[] = dropped
    .filter((d) => d.urgency === "high")
    .map((d) => ({
      kind: "dropped-high-value" as const,
      urunGrubu: d.urunGrubu,
      baselineCiro: d.baselineCiro,
      daysSinceLast: d.daysSinceLast,
      message: isEn
        ? `Used to buy ${formatTl(d.baselineCiro)} of ${d.urunGrubu}, no order in ${d.daysSinceLast ?? "?"} days — customer may have shifted to another channel`
        : `${d.urunGrubu} kategorisinden eskiden ${formatTl(d.baselineCiro)} alıyordu, ${d.daysSinceLast ?? "?"} gündür hiç sipariş yok — müşteri başka kanala kaymış olabilir`,
    }));
  const signals: ForesightSignals = {
    customerId,
    generatedAt,
    events,
    yoy,
    dropped,
    cohort,
    riskFlags,
  };

  // If we have literally nothing to say, return empty brief instead of hallucinating.
  if (events.length === 0 && yoy.length === 0 && dropped.length === 0 && cohort.length === 0) {
    return {
      ...signals,
      brief: isEn
        ? "No meaningful foresight signal detected for the next 14 days. The customer's purchase history, segment comparison, and calendar did not provide enough signal."
        : "Önümüzdeki 14 günde anlamlı bir foresight sinyali tespit edilmedi. Müşterinin geçmiş satış verisi, segment kıyası ve takvim yeterli sinyal vermedi.",
      actions: [],
    };
  }

  const eventLines = events
    .map(
      (e) =>
        isEn
          ? `- ${e.date} (T+${e.daysAhead}d): ${e.name} [${e.kind}]${
              e.category_hints?.length ? ` — likely spike categories: ${e.category_hints.join(", ")}` : ""
            }`
          : `- ${e.date} (T+${e.daysAhead}g): ${e.name} [${e.kind}]${
              e.category_hints?.length ? ` — sıçrayan kategoriler: ${e.category_hints.join(", ")}` : ""
            }`,
    )
    .join("\n");
  const yoyLines = yoy
    .slice(0, 5)
    .map((y) =>
      isEn
        ? `- ${y.urunGrubu ?? "(no group)"} — same week last year ${formatTl(y.ciro)} / ${y.miktar} units`
        : `- ${y.urunGrubu ?? "(grup yok)"} — geçen yıl bu hafta ${formatTl(y.ciro)} / ${y.miktar} adet`,
    )
    .join("\n");
  const droppedLines = dropped
    .slice(0, 5)
    .map((d) =>
      isEn
        ? `- ${d.urunGrubu} — used to buy ${formatTl(d.baselineCiro)}, no order in the last ${
            d.daysSinceLast ?? "?"
          } days`
        : `- ${d.urunGrubu} — eskiden ${formatTl(d.baselineCiro)} alıyordu, son ${
            d.daysSinceLast ?? "?"
          } gündür hiç almadı`,
    )
    .join("\n");
  const cohortLines = cohort
    .slice(0, 5)
    .map((c) =>
      isEn
        ? `- ${c.urunGrubu} — ${c.cohortBuyerCount} of ${c.cohortTotalBuyers} customers in the same segment bought this week, this customer did not`
        : `- ${c.urunGrubu} — aynı segmentteki ${c.cohortTotalBuyers} müşteriden ${c.cohortBuyerCount}'i bu hafta aldı, bu müşteri almadı`,
    )
    .join("\n");

  const riskLines = riskFlags.map((r) => `- ${r.message}`).join("\n");

  const userPrompt = [
    isEn
      ? `Customer: ${customerLabel} (id ${customerId}).`
      : `Müşteri: ${customerLabel} (id ${customerId}).`,
    isEn
      ? `Today: ${currentDate().toISOString().slice(0, 10)}. Window: ${windowDays} days.`
      : `Bugün: ${currentDate().toISOString().slice(0, 10)}. Pencere: ${windowDays} gün.`,
    "",
    riskFlags.length > 0
      ? isEn
        ? "⚠️ HIGH-PRIORITY RISK SIGNALS (the FIRST sentence of the BRIEF must explain this):"
        : "⚠️ YÜKSEK ÖNCELİKLİ RİSK SİNYALLERİ (BRIEF'in İLK CÜMLESİ BUNU AÇIKLAYACAK):"
      : isEn
        ? "(no high-priority risk)"
        : "(yüksek öncelikli risk yok)",
    riskFlags.length > 0 ? riskLines : "",
    "",
    isEn ? "UPCOMING CALENDAR:" : "ÖNÜMÜZDEKİ TAKVİM:",
    eventLines || (isEn ? "(no special day in the next 14 days)" : "(önümüzdeki 14 günde özel gün yok)"),
    "",
    isEn ? "WHAT THIS CUSTOMER BOUGHT THE SAME WEEK LAST YEAR:" : "GEÇEN YIL AYNI HAFTA BU MÜŞTERİ NE ALDIYDI:",
    yoyLines || (isEn ? "(no record found for the same week last year)" : "(geçen yıl bu hafta için kayıt bulunamadı)"),
    "",
    isEn
      ? "DROPPED CATEGORIES (used to buy, none in the last 30 days) — labeled high/medium/low:"
      : "DÜŞMÜŞ KATEGORİLER (eskiden alıyordu, son 30 günde hiç) — high/medium/low etiketli:",
    droppedLines || (isEn ? "(no dropped category)" : "(düşmüş kategori yok)"),
    "",
    isEn
      ? "SEGMENT COMPARISON (customers in the same city + revenue band bought this week, this customer did not):"
      : "SEGMENT KIYASI (aynı şehir + ciro bandındaki müşteriler bu hafta aldı, bu müşteri almadı):",
    cohortLines || (isEn ? "(no segment signal)" : "(segment sinyali yok)"),
  ].join("\n");

  const systemTr = [
    "Sen Univera distribütör satış operasyonu için çalışan bir saha asistanısın.",
    "Sana bir müşteri için 4 sinyal kanalı verildi (takvim, geçen yıl, düşmüş kategoriler, segment).",
    "Sahaya çıkacak satış temsilcisi okuyacak; senin işin OPS dilinde aksiyon yazmak, jenerik öneri DEĞİL.",
    "",
    "BRIEF (2-3 cümle):",
    "- Bu hafta için bir NEDEN-SONUÇ hikâyesi kur.",
    "- Sinyaldeki ÜRÜN GRUBU adlarını birebir geçir (örn. 'BİSKÜVİ', 'YAĞ', 'ŞARKÜTERİ').",
    "  KENDİN KATEGORİ İCAT ETME ('Temel Gıda', 'Atıştırmalıklar' yasak).",
    "- Toplam ciro varsa onu da yaz ama en az 1 ürün grubu adı + tutarı zikret.",
    "",
    "AKSİYONLAR (en az 2, en fazla 3):",
    "- HER aksiyon spesifik bir SİNYALE bağlı olacak ve sinyaldeki adı/sayıyı içerecek.",
    "- AKTİF FİİL kullan: 'yükle', 'ziyaret et', 'hatırlat', 'sun', 'göster', 'teklif et'.",
    "  YASAK pasif fiiller: 'yapılması', 'edilmesi', 'geliştirilmesi', 'sağlanması', 'değerlendirilmesi'.",
    "- HER aksiyonun sonuna parantez içinde kaynak: '(geçen yıl bu hafta X aldı)', '(15 May maaş günü)', '(düşmüş kategori: Y)', '(segmentin %N'i aldı)'.",
    "- YASAK genel ifadeler: 'stok kontrolü yap', 'görünürlüğü artır', 'kampanya geliştir', 'strateji oluştur', 'potansiyeli değerlendir'.",
    "- En az bir aksiyonda bir SAYI olsun (kg, adet, ₺, kasa, gün).",
    "",
    "ÖRNEK iyi aksiyon:",
    "- Cuma maaş günü öncesi BİSKÜVİ kategorisinde 4 koli stok yükle — geçen yıl aynı hafta 5.200 ₺ ciro buradan gelmişti (geçen yıl bu hafta BİSKÜVİ)",
    "ÖRNEK kötü aksiyon (YAZMA):",
    "- Maaş günü öncesinde Temel Gıda ve Atıştırmalıklarda stok kontrolü yapılması (Nedeni: harcama potansiyelinin artmasıdır)",
    "",
    "Hiç güçlü sinyal yoksa AKSİYONLAR bölümünü tamamen boş bırak — uydurma.",
    "",
    "Çıktı formatı (KESİN UYULACAK):",
    "BRIEF:",
    "<2-3 cümle>",
    "AKSİYONLAR:",
    "- <aksiyon 1>",
    "- <aksiyon 2>",
  ].join("\n");

  // İngilizce karşılığı — yapı/kural birebir paralel. Çıktı format anahtarı
  // "ACTIONS:" (parseForesightOutput hem AKSİYONLAR hem ACTIONS'ı tanıyor).
  const systemEn = [
    "You are a field assistant working for Univera's distributor sales operation.",
    "You've been given 4 signal channels for a customer (calendar, last year, dropped categories, segment).",
    "A sales rep going into the field will read this; your job is to write OPS-language actions, NOT generic advice.",
    "",
    "BRIEF (2-3 sentences):",
    "- Build a CAUSE-AND-EFFECT story for this week.",
    "- Carry over the PRODUCT GROUP names from the signals verbatim (e.g. 'BİSKÜVİ', 'YAĞ', 'ŞARKÜTERİ').",
    "  DO NOT invent your own categories (generic buckets like 'Staples', 'Snacks' are forbidden).",
    "- Mention total revenue if available, but cite at least 1 product group name + amount.",
    "",
    "ACTIONS (at least 2, at most 3):",
    "- EACH action must tie to a specific SIGNAL and include the name/number from that signal.",
    "- Use ACTIVE verbs: 'load', 'visit', 'remind', 'offer', 'show', 'pitch'.",
    "  FORBIDDEN passive phrasing: 'should be done', 'should be improved', 'should be provided', 'should be considered'.",
    "- End EACH action with a parenthetical source: '(bought X the same week last year)', '(May 15 payday)', '(dropped category: Y)', '(N% of the segment bought)'.",
    "- FORBIDDEN generic phrases: 'check stock levels', 'increase visibility', 'develop a campaign', 'build a strategy', 'explore the potential'.",
    "- At least one action must contain a NUMBER (kg, units, ₺, cases, days).",
    "",
    "GOOD action EXAMPLE:",
    "- Load 4 cases of BİSKÜVİ stock before Friday's payday — same week last year this brought in ₺5,200 in revenue (BİSKÜVİ, same week last year)",
    "BAD action EXAMPLE (DO NOT WRITE):",
    "- Stock levels for Staples and Snacks should be checked before payday (Reason: spending potential is increasing)",
    "",
    "If there is no strong signal at all, leave the ACTIONS section completely empty — do not make things up.",
    "",
    "Output format (MUST be followed exactly):",
    "BRIEF:",
    "<2-3 sentences>",
    "ACTIONS:",
    "- <action 1>",
    "- <action 2>",
  ].join("\n");

  const system = isEn ? systemEn : systemTr;

  let llmOut = "";
  try {
    llmOut = await generate(system, userPrompt, { temperature: 0.3, maxOutputTokens: 1024 });
  } catch (err) {
    console.error("[foresight] generate failed:", err);
    llmOut = "";
  }

  const { brief: llmBrief, actions: rawActions } = parseForesightOutput(llmOut);

  // Quality filter: drop actions that are (a) passive-voice ops fluff or
  // (b) reference categories not present in any signal. The signals are the
  // truth set — if an action names a kategori the data doesn't support, it's
  // hallucinated and should not reach the rep.
  const signalNames = new Set<string>();
  for (const e of events) {
    signalNames.add(e.name.toLocaleLowerCase("tr"));
    for (const h of e.category_hints ?? []) signalNames.add(h.toLocaleLowerCase("tr"));
  }
  for (const y of yoy) if (y.urunGrubu) signalNames.add(y.urunGrubu.toLocaleLowerCase("tr"));
  for (const d of dropped) signalNames.add(d.urunGrubu.toLocaleLowerCase("tr"));
  for (const c of cohort) signalNames.add(c.urunGrubu.toLocaleLowerCase("tr"));

  const fluffRx = FORESIGHT_FLUFF_RX;

  const llmActions = rawActions.filter((a) => {
    if (fluffRx.test(a)) return false;
    const lower = a.toLocaleLowerCase("tr");
    const refsSignal = [...signalNames].some((n) => n.length > 2 && lower.includes(n));
    return refsSignal;
  });

  // Deterministic floor: brief + actions built mechanically from signals.
  // Used either standalone (LLM down/failed) or as a fallback when the LLM
  // output is fluff that doesn't survive the quality gate.
  const detBrief = buildDeterministicBrief(customerLabel, signals, locale);
  const detActions = buildDeterministicActions(signals, locale);

  // Accept LLM brief only if (a) it has at least one signal name AND (b) no
  // banned fluff phrase. Otherwise prefer deterministic.
  const llmBriefLower = llmBrief.toLocaleLowerCase("tr");
  const briefRefsSignal = [...signalNames].some(
    (n) => n.length > 2 && llmBriefLower.includes(n),
  );
  const briefIsClean = !fluffRx.test(llmBrief);
  const brief = llmBrief && briefRefsSignal && briefIsClean ? llmBrief : detBrief;

  // Actions: prefer LLM if it survived the filter with ≥2 entries, else fall
  // back to deterministic. Never return empty if signals exist.
  const actions = llmActions.length >= 2 ? llmActions : detActions;

  return { ...signals, brief, actions };
}

function buildDeterministicBrief(
  customerLabel: string,
  s: ForesightSignals,
  locale: ForesightLocale = "tr",
): string {
  const isEn = locale === "en";
  const parts: string[] = [];

  // Lead with risk if any HIGH urgency dropped category exists. A relationship
  // worth six figures going dark is the headline, not the upcoming bayram.
  const risk = s.riskFlags[0];
  if (risk) {
    parts.push(
      isEn
        ? `${customerLabel}: used to buy ${formatTl(risk.baselineCiro)} of ${risk.urunGrubu}, no order in ${risk.daysSinceLast ?? "?"} days — high-priority risk.`
        : `${customerLabel}: ${risk.urunGrubu} kategorisinden eskiden ${formatTl(risk.baselineCiro)} alıyordu, ${risk.daysSinceLast ?? "?"} gündür hiç sipariş yok — yüksek öncelikli risk.`,
    );
  }

  const topEvents = s.events.slice(0, 2);
  if (topEvents.length > 0) {
    const evt = topEvents
      .map((e) => `${e.date} ${e.name}`)
      .join(" + ");
    const prefix = isEn
      ? risk
        ? "Also, in the next 14 days"
        : `For ${customerLabel}, in the next 14 days`
      : risk
        ? "Bu arada önümüzdeki 14 günde"
        : `${customerLabel} için önümüzdeki 14 günde`;
    parts.push(`${prefix}: ${evt}.`);
  }

  if (s.yoy.length > 0) {
    const total = s.yoy.reduce((a, b) => a + b.ciro, 0);
    const top = s.yoy.filter((y) => y.urunGrubu).slice(0, 2);
    if (top.length > 0) {
      const topStr = top.map((y) => `${y.urunGrubu} (${formatTl(y.ciro)})`).join(", ");
      parts.push(
        isEn
          ? `Same week last year, total revenue was ${formatTl(total)}, top items: ${topStr}.`
          : `Geçen yıl aynı hafta toplam ${formatTl(total)} ciro, en yüksek kalemler: ${topStr}.`,
      );
    } else {
      parts.push(
        isEn
          ? `Same week last year, total revenue was ${formatTl(total)}.`
          : `Geçen yıl aynı hafta toplam ${formatTl(total)} ciro yapılmıştı.`,
      );
    }
  }

  const d = s.dropped[0];
  if (d) {
    parts.push(
      isEn
        ? `No order in the ${d.urunGrubu} category for ${d.daysSinceLast ?? "?"} days (used to buy ${formatTl(d.baselineCiro)}).`
        : `${d.urunGrubu} kategorisi ${d.daysSinceLast ?? "?"} gündür hiç sipariş edilmiyor (eskiden ${formatTl(d.baselineCiro)} alıyordu).`,
    );
  }

  const c = s.cohort[0];
  if (c) {
    parts.push(
      isEn
        ? `${c.cohortBuyerCount}/${c.cohortTotalBuyers} customers in the same segment bought ${c.urunGrubu} this week, this customer did not.`
        : `Aynı segmentten ${c.cohortBuyerCount}/${c.cohortTotalBuyers} müşteri bu hafta ${c.urunGrubu} aldı, bu müşteri almadı.`,
    );
  }

  if (parts.length === 0) {
    return isEn
      ? "No meaningful foresight signal for the next 14 days."
      : "Önümüzdeki 14 günde anlamlı bir foresight sinyali yok.";
  }
  return parts.join(" ");
}

function buildDeterministicActions(
  s: ForesightSignals,
  locale: ForesightLocale = "tr",
): string[] {
  const isEn = locale === "en";
  const out: string[] = [];

  // 1) HIGH-urgency risk first — relationship at risk trumps event-based picks
  const risk = s.riskFlags[0];
  if (risk) {
    out.push(
      isEn
        ? `Add to this week's visit list and ask why no order has come in for ${risk.urunGrubu} — ${risk.daysSinceLast ?? "?"} days with nothing, used to buy ${formatTl(risk.baselineCiro)} (high-priority risk)`
        : `Bu hafta ziyaret listesine al ve ${risk.urunGrubu} için neden sipariş gelmediğini sor — ${risk.daysSinceLast ?? "?"} gündür hiç almıyor, eskiden ${formatTl(risk.baselineCiro)} alıyordu (yüksek öncelikli risk)`,
    );
  }

  // 2) Strongest YoY pick around the next calendar event
  const nextEvent = s.events[0];
  const topYoy = s.yoy.find((y) => y.urunGrubu);
  if (nextEvent && topYoy) {
    out.push(
      isEn
        ? `Remind about the ${topYoy.urunGrubu} category before ${nextEvent.date} ${nextEvent.name} — same week last year this brought in ${formatTl(topYoy.ciro)} in revenue`
        : `${nextEvent.date} ${nextEvent.name} öncesi ${topYoy.urunGrubu} kategorisini hatırlat — geçen yıl aynı hafta ${formatTl(topYoy.ciro)} ciro buradan gelmişti`,
    );
  } else if (topYoy) {
    out.push(
      isEn
        ? `Offer stock in the ${topYoy.urunGrubu} category this week — same week last year this brought in ${formatTl(topYoy.ciro)} in revenue`
        : `${topYoy.urunGrubu} kategorisinde bu hafta stok teklif et — geçen yıl aynı hafta ${formatTl(topYoy.ciro)} ciro buradan gelmişti`,
    );
  } else if (nextEvent) {
    const cats = nextEvent.category_hints?.slice(0, 2).join(", ");
    if (cats) {
      out.push(
        isEn
          ? `Remind about stock in ${cats} categories before ${nextEvent.date} ${nextEvent.name} (calendar signal)`
          : `${nextEvent.date} ${nextEvent.name} öncesi ${cats} kategorilerinde stok hatırlat (takvim sinyali)`,
      );
    }
  }

  // 3) If no HIGH risk already covered, include lower-urgency dropped item
  if (!risk) {
    const dropped = s.dropped[0];
    if (dropped) {
      out.push(
        isEn
          ? `Pitch ${dropped.urunGrubu} again — no order in ${dropped.daysSinceLast ?? "?"} days, used to buy ${formatTl(dropped.baselineCiro)} (dropped category)`
          : `${dropped.urunGrubu} için yeniden teklif sun — ${dropped.daysSinceLast ?? "?"} gündür hiç almadı, eskiden ${formatTl(dropped.baselineCiro)} alıyordu (düşmüş kategori)`,
      );
    }
  }

  // 4) Cross-sell via cohort
  const cohort = s.cohort[0];
  if (cohort) {
    out.push(
      isEn
        ? `Suggest ${cohort.urunGrubu} — ${cohort.cohortBuyerCount}/${cohort.cohortTotalBuyers} customers in the same segment bought this week, this account did not (segment comparison)`
        : `${cohort.urunGrubu} öner — aynı segmentteki ${cohort.cohortBuyerCount}/${cohort.cohortTotalBuyers} müşteri bu hafta aldı, bu hesap almadı (segment kıyası)`,
    );
  }

  return out.slice(0, 3);
}

function parseForesightOutput(raw: string): { brief: string; actions: string[] } {
  if (!raw) return { brief: "", actions: [] };
  // Match AKSIYONLAR/AKSİYONLAR (TR prompt; model writes both ways depending
  // on whether dotted-I makes it through the tokenizer cleanly) OR ACTIONS
  // (EN prompt, see systemEn above).
  const aksRx = /(AKS[İI]YONLAR|ACTIONS):/i;
  const briefMatch = raw.match(new RegExp(`BRIEF:\\s*([\\s\\S]*?)(?:${aksRx.source}|$)`, "i"));
  const actionsMatch = raw.match(/(?:AKS[İI]YONLAR|ACTIONS):\s*([\s\S]*)$/i);
  const brief = (briefMatch?.[1] ?? "").trim();
  const actionsBlock = (actionsMatch?.[1] ?? "").trim();
  const actions = actionsBlock
    .split("\n")
    // Strip only well-formed list prefixes: "1. ", "1) ", "- ", "* ", "• ".
    // The greedy "[-*•\s\d.)]+" variant also ate genuine leading digits in the
    // action text (e.g. "48 gündür..." became "gündür..."). Match the prefix
    // shape explicitly instead.
    .map((l) => l.replace(/^\s*(?:\d+[.)]\s+|[-*•]\s+)/, "").trim())
    .filter((l) => l.length > 2);
  return { brief: brief || raw.trim(), actions };
}
