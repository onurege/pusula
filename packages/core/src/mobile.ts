/**
 * Saha Asistanı (mobil) — ST-scope'lu, SALT-OKUNUR sorgu modülü.
 *
 * Değişmez kural: her fonksiyon temsilcinin `LNGSTKOD`'una bağlıdır. Bir
 * müşteri "temsilcinin müşterisi" sayılır ⇔ temsilcinin rut planındaki
 * (TBLSTRUTPLAN → TBLRUTTANIMDETAY) bir rutta yer alır. 360 gibi tekil uçlar
 * zaten rut CTE'sinden başladığı için üyeliği sorguda zorlar; yoksa `StScopeError` fırlatır (API → 403, IDOR
 * engeli). Var olmayan ve başkasına ait müşteri AYNI hatayı verir (varlık
 * sızıntısı yok).
 *
 * Şema eşlemesi:
 *   - Rota   : TBLSTRUTPLAN(LNGSTKOD, LNGRUTKOD, BYTSEVKGUNU)
 *              → TBLRUTTANIMBASLIK(LNGTAKIPKOD = LNGRUTKOD)
 *              → TBLRUTTANIMDETAY(LNGTAKIPKOD, LNGMUSTERIKOD, LNGZIYARETSIRA)
 *   - Konum  : TBLMUSTERI.DBLKOORDINATX = enlem (lat), DBLKOORDINATY = boylam (lng)
 *   - Ciro   : TBLMSDFATURA (BYTTUR=0 satış, BYTDURUM=0 aktif)
 *   - Ziyaret: TBLPMPZIYARETBASLIK (TRHGIRIS dolu = gerçekleşmiş ziyaret)
 *   - Bakiye : hesaplanır = Σ TBLMSDFATURA.DBLNETTUTAR − Σ TBLMSDTAHSILAT.DBLTUTAR (TBLTICARIBAKIYE boş)
 *   - Gecikme: TBLMSDTAHSILAT açık (BYTODENDI=0) kayıtların vadesi geçmiş DBLKALANTUTAR toplamı
 *
 * SQL değerleri `runReadOnly` parametre bağlamadığı için YALNIZ `requireInteger`
 * ile tam sayıya zorlanmış kimliklerden oluşur; metin girdisi SQL'e girmez.
 */
import { runReadOnly } from "./db.js";
import { sqlNow } from "./now.js";
import { getCustomerReorder } from "./reorder.js";
import { factYearClause } from "./fact-year.js";

const MAX_ROUTE_CUSTOMERS = 2000;
const MAX_SUGGESTIONS = 10;

/** Müşteri bu temsilcinin rotasında değil (veya yok) — API 403'e çevirir. */
export class StScopeError extends Error {
  constructor() {
    super("Bu müşteriye erişim yetkiniz yok");
    this.name = "StScopeError";
  }
}

export type RepInfo = {
  lngStKod: number;
  ad: string;
  lngDistKod: number;
  distAd: string | null;
};

export type RouteCustomer = {
  lngMusteriKod: number;
  unvan: string;
  adres: string | null;
  lat: number | null;
  lng: number | null;
  ziyaretSira: number | null;
  sonSiparis: string | null;
  sonZiyaret: string | null;
  ytdCiro: number;
  bugunZiyaretEdildi: boolean;
};

export type TodayRoute = {
  planli: number;
  tamamlanan: number;
  musteriler: RouteCustomer[];
};

export type RepPerformance = {
  /** Bugünün net satış toplamı — temsilcinin KENDİ faturaları (LNGSTKOD). */
  gunlukCiro: number;
  /** Bugün kesilen sipariş (adet + net tutar) — TBLMSDSIPARIS, temsilcinin KENDİ
   *  siparişleri. Fatura günlük gecikebildiği için "bugün" göstergesi asıl bunda
   *  anlamlı (temsilci siparişi aynı gün girer, fatura ertesi güne kayabilir). */
  gunlukSiparis: { adet: number; tutar: number };
  /** Ay başından bugüne kesilen sipariş (adet + net tutar). */
  aylikSiparis: { adet: number; tutar: number };
  /** Ay başından bugüne net satış (MTD). */
  aylikCiro: number;
  /** Geçen ayın aynı dönemi (MTD) — trend karşılaştırması için. */
  gecenAyAyniDonemCiro: number;
  /** Aylık ciro trendi (%), geçen ay aynı döneme göre. Baz 0 ise null. */
  ciroTrendPct: number | null;
  /** Bugünkü ziyaret: tamamlanan / planlanan (getTodayRoute mantığı). */
  bugunZiyaret: { planlanan: number; tamamlanan: number };
  /** Bu ay gerçekleşen toplam ziyaret sayısı. */
  aylikZiyaret: number;
  /** Kapsama: bu ay ziyaret edilen tekil müşteri / aktif müşteri (+ oran %). */
  kapsama: { ziyaretEdilen: number; aktifMusteri: number; oranPct: number | null };
};

export type Suggestion = {
  tip: "gecikmis" | "winback" | "caprazSatis";
  urunKod: number;
  urunAd: string;
  detay: string;
};

export type RecentOrder = {
  tarih: string;
  tutar: number;
  /** Siparişteki farklı ürün sayısı (TBLMSDSIPARIS.LNGURUNCESITSAYISI). */
  kalemSayisi: number;
};

export type Customer360 = {
  lngMusteriKod: number;
  unvan: string;
  adres: string | null;
  lat: number | null;
  lng: number | null;
  ytdCiro: number;
  sonSiparis: string | null;
  sonZiyaret: string | null;
  bakiye: number | null;
  gecikme: { sonSiparisGun: number | null; gecikmisUrunSayisi: number; gecikmisTutar: number | null };
  sonSiparisler: RecentOrder[];
  oneriler: Suggestion[];
};

export type TodayRouteOptions = {
  /** Verilirse yalnız `TBLSTRUTPLAN.BYTSEVKGUNU` bu değere eşit planlar (gün filtresi). */
  serviceDay?: number;
};

// ---------------------------------------------------------------------------
// Küçük yardımcılar
// ---------------------------------------------------------------------------

function requireInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value)) throw new Error(`Geçersiz ${label}`);
  return value;
}

function toIsoOrNull(value: unknown): string | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : null;
}

function toNumberOrNull(value: unknown): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toTextOrNull(value: unknown): string | null {
  const text = value == null ? "" : String(value).trim();
  return text === "" ? null : text;
}

type RouteFilters = { serviceDay?: number; customerCode?: number; dueToday?: boolean };

/**
 * "Bugüne düşen rut" filtresi. Weitnauer/Panorama'da `BYTSEVKGUNU` günü
 * kodlamaz (neredeyse tüm planlar 1); gün bilgisi planın BAŞLANGIÇ TARİHİ
 * (haftanın günü) + FREKANSINDA saklıdır:
 *   - BYTFREKANSBIRIM = 1 (hafta): her `LNGFREKANSDEGER` haftada bir, aynı
 *     hafta-günü → DATEDIFF(gün) % (7 × değer) = 0 (hem gün hem hafta fazı).
 *   - BYTFREKANSBIRIM = 0 (gün):   her `değer` günde bir.
 *   - BYTFREKANSBIRIM = 2 (ay):    her `değer` ayda bir, aynı ayın-günü.
 * Plan yalnız [TXTBASLANGICTARIH, TXTBITISTARIH] aralığında aktiftir.
 * Tarihler YYYYMMDD metni; bozuk/boş değer `TRY_CONVERT` ile NULL → plan elenir.
 */
function todayDueClause(): string {
  const now = sqlNow();
  const anchor = `TRY_CONVERT(date, p.TXTBASLANGICTARIH, 112)`;
  const today = `CAST(${now} AS date)`;
  return ` AND ${anchor} IS NOT NULL AND ${anchor} <= ${today}
      AND (p.TXTBITISTARIH IS NULL OR p.TXTBITISTARIH = ''
           OR TRY_CONVERT(date, p.TXTBITISTARIH, 112) >= ${today})
      AND p.LNGFREKANSDEGER > 0
      AND (
        (p.BYTFREKANSBIRIM = 1 AND DATEDIFF(day, ${anchor}, ${today}) % (7 * p.LNGFREKANSDEGER) = 0)
        OR (p.BYTFREKANSBIRIM = 0 AND DATEDIFF(day, ${anchor}, ${today}) % p.LNGFREKANSDEGER = 0)
        OR (p.BYTFREKANSBIRIM = 2 AND DAY(${anchor}) = DAY(${today})
            AND DATEDIFF(month, ${anchor}, ${today}) % p.LNGFREKANSDEGER = 0)
      )`;
}

/**
 * Temsilcinin rut planındaki benzersiz müşteriler (+ en küçük ziyaret sırası).
 * `dueToday` verilirse yalnız bugüne düşen rutlar (bkz. `todayDueClause`);
 * verilmezse temsilcinin TÜM rut üyeliği (360 IDOR kapsamı için).
 */
function repCustomersCte(repCode: number, filters: RouteFilters = {}): string {
  const serviceDayClause =
    filters.serviceDay === undefined
      ? ""
      : ` AND p.BYTSEVKGUNU = ${requireInteger(filters.serviceDay, "serviceDay")}`;
  const customerClause =
    filters.customerCode === undefined
      ? ""
      : ` AND d.LNGMUSTERIKOD = ${requireInteger(filters.customerCode, "lngMusteriKod")}`;
  const dueClause = filters.dueToday ? todayDueClause() : "";
  return `rep_customers AS (
      SELECT d.LNGMUSTERIKOD, MIN(d.LNGZIYARETSIRA) AS ziyaretSira
      FROM dbo.TBLSTRUTPLAN p
      INNER JOIN dbo.TBLRUTTANIMBASLIK b ON b.LNGTAKIPKOD = p.LNGRUTKOD
      INNER JOIN dbo.TBLRUTTANIMDETAY d ON d.LNGTAKIPKOD = b.LNGTAKIPKOD
      WHERE p.LNGSTKOD = ${repCode}${serviceDayClause}${customerClause}${dueClause}
      GROUP BY d.LNGMUSTERIKOD
    )`;
}

/** Müşteri başına son sipariş / YTD ciro / son ziyaret türev tabloları (rep_customers CTE'sine bağlı). */
function activitySubqueries(): string {
  const now = sqlNow();
  return `LEFT JOIN (
      SELECT f.LNGMUSTERIKOD,
             MAX(f.TRHISLEMTARIHI) AS sonSiparis,
             SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEFROMPARTS(YEAR(${now}), 1, 1)
                      THEN f.DBLNETTUTAR ELSE 0 END) AS ytdCiro
      FROM dbo.TBLMSDFATURA f
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0 AND f.TRHISLEMTARIHI <= ${now}
        AND f.LNGMUSTERIKOD IN (SELECT LNGMUSTERIKOD FROM rep_customers)
      GROUP BY f.LNGMUSTERIKOD
    ) sales ON sales.LNGMUSTERIKOD = rc.LNGMUSTERIKOD
    LEFT JOIN (
      SELECT z.LNGMUSTERIKOD, MAX(z.TRHGIRIS) AS sonZiyaret
      FROM dbo.TBLPMPZIYARETBASLIK z
      WHERE z.TRHGIRIS IS NOT NULL AND z.TRHGIRIS <= ${now}
        AND z.LNGMUSTERIKOD IN (SELECT LNGMUSTERIKOD FROM rep_customers)
      GROUP BY z.LNGMUSTERIKOD
    ) visits ON visits.LNGMUSTERIKOD = rc.LNGMUSTERIKOD`;
}

function toRouteCustomer(row: Record<string, unknown>): RouteCustomer {
  return {
    lngMusteriKod: Number(row.LNGMUSTERIKOD),
    unvan: String(row.TXTUNVAN ?? ""),
    adres: toTextOrNull(row.TXTADRES1),
    lat: toNumberOrNull(row.DBLKOORDINATX),
    lng: toNumberOrNull(row.DBLKOORDINATY),
    ziyaretSira: toNumberOrNull(row.ziyaretSira),
    sonSiparis: toIsoOrNull(row.sonSiparis),
    sonZiyaret: toIsoOrNull(row.sonZiyaret),
    ytdCiro: Number(row.ytdCiro ?? 0),
    bugunZiyaretEdildi: Number(row.bugunZiyaretEdildi ?? 0) === 1,
  };
}

// ---------------------------------------------------------------------------
// Temsilci
// ---------------------------------------------------------------------------

export async function getRepInfo(lngStKod: number): Promise<RepInfo | null> {
  const repCode = requireInteger(lngStKod, "lngStKod");
  const result = await runReadOnly(
    `SELECT TOP 1 st.LNGSTKOD, st.LNGDISTKOD, st.TXTSTAD, d.TXTAD AS distAd
     FROM dbo.TBLSATISTEMSILCISI st
     LEFT JOIN dbo.TBLDIST d ON d.LNGKOD = st.LNGDISTKOD
     WHERE st.LNGSTKOD = ${repCode} AND st.BYTDURUM = 0`,
    { limit: 1 },
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    lngStKod: Number(row.LNGSTKOD),
    ad: String(row.TXTSTAD ?? ""),
    lngDistKod: Number(row.LNGDISTKOD),
    distAd: toTextOrNull(row.distAd),
  };
}

// ---------------------------------------------------------------------------
// Bugünkü rota
// ---------------------------------------------------------------------------

/**
 * Temsilcinin BUGÜNKÜ rotası, ziyaret sırasıyla — yalnız bugüne düşen rut(lar)ın
 * müşterileri (frekans + başlangıç tarihi eşlemesi, bkz. `todayDueClause`).
 * `options.serviceDay` verilirse ayrıca `BYTSEVKGUNU` ile daraltılır (bu veri
 * setinde günü kodlamadığından çoğunlukla etkisiz; uyumluluk için korunur).
 */
export async function getTodayRoute(
  lngStKod: number,
  options: TodayRouteOptions = {},
): Promise<TodayRoute> {
  const repCode = requireInteger(lngStKod, "lngStKod");
  const now = sqlNow();
  const result = await runReadOnly(
    `WITH ${repCustomersCte(repCode, { serviceDay: options.serviceDay, dueToday: true })}
     SELECT rc.LNGMUSTERIKOD, rc.ziyaretSira,
            m.TXTUNVAN, m.TXTADRES1, m.DBLKOORDINATX, m.DBLKOORDINATY,
            sales.sonSiparis, ISNULL(sales.ytdCiro, 0) AS ytdCiro, visits.sonZiyaret,
            CASE WHEN visits.sonZiyaret >= CAST(CAST(${now} AS DATE) AS DATETIME)
                 THEN 1 ELSE 0 END AS bugunZiyaretEdildi
     FROM rep_customers rc
     INNER JOIN dbo.TBLMUSTERI m ON m.LNGKOD = rc.LNGMUSTERIKOD AND m.BYTDURUM = 0
     ${activitySubqueries()}
     ORDER BY CASE WHEN rc.ziyaretSira IS NULL THEN 1 ELSE 0 END, rc.ziyaretSira, m.TXTUNVAN`,
    { limit: MAX_ROUTE_CUSTOMERS, timeoutMs: 30_000 },
  );
  const musteriler = result.rows.map(toRouteCustomer);
  return {
    planli: musteriler.length,
    tamamlanan: musteriler.filter((customer) => customer.bugunZiyaretEdildi).length,
    musteriler,
  };
}

// ---------------------------------------------------------------------------
// Performansım (temsilci KPI)
// ---------------------------------------------------------------------------

/**
 * "Performansım" KPI'ları — hepsi temsilciye scope'lu, SALT-OKUNUR.
 *
 * Ciro (günlük / aylık MTD / geçen ay aynı dönem): temsilcinin KENDİ faturaları
 * (TBLMSDFATURA.LNGSTKOD = temsilci; BYTTUR=0 satış, BYTDURUM=0 aktif,
 * DBLNETTUTAR). LNGSTKOD doğrudan atıf olduğundan "benim ciromum" için en doğru
 * scope'tur ve yalnız oturumdan gelen kendi kodunu okur (IDOR yok).
 *
 * Ziyaret & kapsama: rut üyeliği (`repCustomersCte`) üzerinden — ziyaret
 * tablosunda (TBLPMPZIYARETBASLIK) temsilci kolonu YOK, bu yüzden modülün geri
 * kalanıyla aynı rut-scope'u kullanılır:
 *   - bugünkü ziyaret: `getTodayRoute` planli/tamamlanan (tek kaynak, duplike yok).
 *   - aylık ziyaret: bu ay rep müşterilerine yapılan gerçekleşmiş ziyaretler.
 *   - kapsama: bu ay ziyaret edilen tekil müşteri / aktif rep müşteri sayısı.
 *
 * Hedef (kota): TBLSTBAZLIHEDEF pratikte boş, TBLSATISHEDEF başlığında tutar
 * kolonu yok — temiz kaynak bulunmadığından hedef KPI'ı KASITLI atlandı.
 *
 * Tüm pencereler `sqlNow()` ile. Küçük sorgu sayısı: getTodayRoute + 2 sorgu.
 */
export async function getRepPerformance(lngStKod: number): Promise<RepPerformance> {
  const repCode = requireInteger(lngStKod, "lngStKod");
  const now = sqlNow();

  const [today, ciroResult, siparisResult, visitResult] = await Promise.all([
    getTodayRoute(repCode),
    runReadOnly(
      `SELECT
         ISNULL(SUM(CASE WHEN f.TRHISLEMTARIHI >= CAST(${now} AS DATE)
                         THEN f.DBLNETTUTAR ELSE 0 END), 0) AS gunlukCiro,
         ISNULL(SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEFROMPARTS(YEAR(${now}), MONTH(${now}), 1)
                         THEN f.DBLNETTUTAR ELSE 0 END), 0) AS aylikCiro,
         ISNULL(SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(month, -1, DATEFROMPARTS(YEAR(${now}), MONTH(${now}), 1))
                          AND f.TRHISLEMTARIHI <= DATEADD(month, -1, ${now})
                         THEN f.DBLNETTUTAR ELSE 0 END), 0) AS gecenAyCiro
       FROM dbo.TBLMSDFATURA f
       WHERE f.LNGSTKOD = ${repCode} AND f.BYTTUR = 0 AND f.BYTDURUM = 0
         AND f.TRHISLEMTARIHI >= DATEADD(month, -1, DATEFROMPARTS(YEAR(${now}), MONTH(${now}), 1))${factYearClause("f", `DATEADD(month, -1, DATEFROMPARTS(YEAR(${now}), MONTH(${now}), 1))`)}
         AND f.TRHISLEMTARIHI <= ${now}`,
      { limit: 1, timeoutMs: 30_000 },
    ),
    // Sipariş (TBLMSDSIPARIS, fatura ile aynı şema) — temsilcinin KENDİ siparişleri.
    runReadOnly(
      `SELECT
         ISNULL(SUM(CASE WHEN s.TRHISLEMTARIHI >= CAST(${now} AS DATE) THEN 1 ELSE 0 END), 0) AS gunlukAdet,
         ISNULL(SUM(CASE WHEN s.TRHISLEMTARIHI >= CAST(${now} AS DATE)
                         THEN s.DBLNETTUTAR ELSE 0 END), 0) AS gunlukTutar,
         ISNULL(SUM(CASE WHEN s.TRHISLEMTARIHI >= DATEFROMPARTS(YEAR(${now}), MONTH(${now}), 1) THEN 1 ELSE 0 END), 0) AS aylikAdet,
         ISNULL(SUM(CASE WHEN s.TRHISLEMTARIHI >= DATEFROMPARTS(YEAR(${now}), MONTH(${now}), 1)
                         THEN s.DBLNETTUTAR ELSE 0 END), 0) AS aylikTutar
       FROM dbo.TBLMSDSIPARIS s
       WHERE s.LNGSTKOD = ${repCode} AND s.BYTTUR = 0 AND s.BYTDURUM = 0
         AND s.TRHISLEMTARIHI >= DATEFROMPARTS(YEAR(${now}), MONTH(${now}), 1)
         AND s.TRHISLEMTARIHI <= ${now}`,
      { limit: 1, timeoutMs: 30_000 },
    ),
    runReadOnly(
      `WITH ${repCustomersCte(repCode)}
       SELECT
         (SELECT COUNT(*) FROM rep_customers rc
            INNER JOIN dbo.TBLMUSTERI m ON m.LNGKOD = rc.LNGMUSTERIKOD AND m.BYTDURUM = 0) AS aktifMusteri,
         (SELECT COUNT(*) FROM dbo.TBLPMPZIYARETBASLIK z
            WHERE z.LNGMUSTERIKOD IN (SELECT LNGMUSTERIKOD FROM rep_customers)
              AND z.TRHGIRIS IS NOT NULL
              AND z.TRHGIRIS >= DATEFROMPARTS(YEAR(${now}), MONTH(${now}), 1)
              AND z.TRHGIRIS <= ${now}) AS aylikZiyaret,
         (SELECT COUNT(DISTINCT z.LNGMUSTERIKOD) FROM dbo.TBLPMPZIYARETBASLIK z
            WHERE z.LNGMUSTERIKOD IN (SELECT LNGMUSTERIKOD FROM rep_customers)
              AND z.TRHGIRIS IS NOT NULL
              AND z.TRHGIRIS >= DATEFROMPARTS(YEAR(${now}), MONTH(${now}), 1)
              AND z.TRHGIRIS <= ${now}) AS ziyaretEdilen`,
      { limit: 1, timeoutMs: 30_000 },
    ),
  ]);

  const ciro = ciroResult.rows[0] ?? {};
  const siparis = siparisResult.rows[0] ?? {};
  const visit = visitResult.rows[0] ?? {};
  const aylikCiro = Number(ciro.aylikCiro ?? 0);
  const gecenAyAyniDonemCiro = Number(ciro.gecenAyCiro ?? 0);
  const aktifMusteri = Number(visit.aktifMusteri ?? 0);
  const ziyaretEdilen = Number(visit.ziyaretEdilen ?? 0);

  return {
    gunlukCiro: Number(ciro.gunlukCiro ?? 0),
    gunlukSiparis: { adet: Number(siparis.gunlukAdet ?? 0), tutar: Number(siparis.gunlukTutar ?? 0) },
    aylikSiparis: { adet: Number(siparis.aylikAdet ?? 0), tutar: Number(siparis.aylikTutar ?? 0) },
    aylikCiro,
    gecenAyAyniDonemCiro,
    ciroTrendPct:
      gecenAyAyniDonemCiro > 0
        ? Number((((aylikCiro - gecenAyAyniDonemCiro) / gecenAyAyniDonemCiro) * 100).toFixed(1))
        : null,
    bugunZiyaret: { planlanan: today.planli, tamamlanan: today.tamamlanan },
    aylikZiyaret: Number(visit.aylikZiyaret ?? 0),
    kapsama: {
      ziyaretEdilen,
      aktifMusteri,
      oranPct: aktifMusteri > 0 ? Number(((ziyaretEdilen / aktifMusteri) * 100).toFixed(1)) : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Müşteri 360
// ---------------------------------------------------------------------------

type CustomerCore = {
  customer: RouteCustomer;
  lngDistKod: number;
  sonSiparisGun: number | null;
};

/** Tek müşteri için son sipariş / YTD ciro / son ziyaret — `m.LNGKOD`'a bağlı OUTER APPLY (rut-dışı dahil her müşteride çalışır). */
function customerActivityApply(now: string): string {
  return `OUTER APPLY (
      SELECT MAX(f.TRHISLEMTARIHI) AS sonSiparis,
             SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEFROMPARTS(YEAR(${now}), 1, 1)
                      THEN f.DBLNETTUTAR ELSE 0 END) AS ytdCiro
      FROM dbo.TBLMSDFATURA f
      WHERE f.LNGMUSTERIKOD = m.LNGKOD AND f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI <= ${now}
    ) sale
    OUTER APPLY (
      SELECT MAX(z.TRHGIRIS) AS sonZiyaret
      FROM dbo.TBLPMPZIYARETBASLIK z
      WHERE z.LNGMUSTERIKOD = m.LNGKOD AND z.TRHGIRIS IS NOT NULL AND z.TRHGIRIS <= ${now}
    ) visit`;
}

/**
 * IDOR kapısı: müşteri temsilciye erişilebilir ⇔ temsilcinin rut üyeliğinde
 * VEYA (`repDistKod` verildiyse) temsilcinin bölgesinde (aynı `LNGDISTKOD`).
 * İkincisi "yakındaki rut-dışı" sekmesi için açılır; bölge dışı/var olmayan
 * müşteri AYNI null'ı döndürür (varlık sızıntısı yok → 403).
 */
async function fetchCustomerCore(
  repCode: number,
  customerCode: number,
  repDistKod?: number,
): Promise<CustomerCore | null> {
  const now = sqlNow();
  const distScope =
    repDistKod === undefined ? "" : ` OR m.LNGDISTKOD = ${requireInteger(repDistKod, "lngDistKod")}`;
  const result = await runReadOnly(
    `WITH ${repCustomersCte(repCode, { customerCode })}
     SELECT m.LNGKOD AS LNGMUSTERIKOD,
            (SELECT MIN(rc.ziyaretSira) FROM rep_customers rc WHERE rc.LNGMUSTERIKOD = m.LNGKOD) AS ziyaretSira,
            m.TXTUNVAN, m.TXTADRES1, m.DBLKOORDINATX, m.DBLKOORDINATY, m.LNGDISTKOD,
            sale.sonSiparis, ISNULL(sale.ytdCiro, 0) AS ytdCiro, visit.sonZiyaret,
            DATEDIFF(day, sale.sonSiparis, ${now}) AS sonSiparisGun
     FROM dbo.TBLMUSTERI m
     ${customerActivityApply(now)}
     WHERE m.LNGKOD = ${requireInteger(customerCode, "lngMusteriKod")} AND m.BYTDURUM = 0
       AND (EXISTS (SELECT 1 FROM rep_customers rc WHERE rc.LNGMUSTERIKOD = m.LNGKOD)${distScope})`,
    { limit: 1, timeoutMs: 30_000 },
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    customer: toRouteCustomer(row),
    lngDistKod: Number(row.LNGDISTKOD),
    sonSiparisGun: toNumberOrNull(row.sonSiparisGun),
  };
}

/** Hesaplanan ikincil metrik sorgusu; hata 360'ı düşürmez (null). */
async function fetchOptionalAmount(label: string, sql: string): Promise<number | null> {
  try {
    const result = await runReadOnly(sql, { limit: 1 });
    return toNumberOrNull(result.rows[0]?.amount);
  } catch (error) {
    console.error(`[mobile] ${label} okunamadı:`, error);
    return null;
  }
}

/**
 * Bakiye = Σ net satış faturası − Σ tahsilat (müşteri+dist bazlı).
 * `TBLTICARIBAKIYE` bu kurulumlarda boş olduğundan hesaplanır.
 */
function fetchBalance(distCode: number, customerCode: number): Promise<number | null> {
  const dist = requireInteger(distCode, "lngDistKod");
  return fetchOptionalAmount(
    "bakiye",
    `SELECT
       (SELECT ISNULL(SUM(f.DBLNETTUTAR), 0) FROM dbo.TBLMSDFATURA f
         WHERE f.LNGMUSTERIKOD = ${customerCode} AND f.LNGDISTKOD = ${dist}
           AND f.BYTTUR = 0 AND f.BYTDURUM = 0)
       -
       (SELECT ISNULL(SUM(t.DBLTUTAR), 0) FROM dbo.TBLMSDTAHSILAT t
         WHERE t.LNGMUSTERIKOD = ${customerCode} AND t.LNGDISTKOD = ${dist}) AS amount`,
  );
}

const RECENT_ORDERS_LIMIT = 5;

function toRecentOrder(row: Record<string, unknown>): RecentOrder | null {
  const tarih = toIsoOrNull(row.TRHISLEMTARIHI);
  if (tarih === null) return null;
  return {
    tarih,
    tutar: Number(row.DBLNETTUTAR ?? 0),
    kalemSayisi: toNumberOrNull(row.LNGURUNCESITSAYISI) ?? 0,
  };
}

/**
 * Müşterinin son N siparişi (tarih + net tutar + ürün çeşit sayısı).
 * `TBLMSDSIPARIS` — sipariş temsilci tarafından aynı gün girilir, bu yüzden
 * fatura (~1 gün gecikmeli) yerine en güncel satın-alma aktivitesini gösterir.
 * Hata 360'ı düşürmez (fail-open → boş liste).
 */
async function fetchRecentOrders(distCode: number, customerCode: number): Promise<RecentOrder[]> {
  const dist = requireInteger(distCode, "lngDistKod");
  try {
    const result = await runReadOnly(
      `SELECT TOP ${RECENT_ORDERS_LIMIT} s.TRHISLEMTARIHI, s.DBLNETTUTAR, s.LNGURUNCESITSAYISI
       FROM dbo.TBLMSDSIPARIS s
       WHERE s.LNGMUSTERIKOD = ${customerCode} AND s.LNGDISTKOD = ${dist}
         AND s.BYTTUR = 0 AND s.BYTDURUM = 0 AND s.TRHISLEMTARIHI <= ${sqlNow()}
       ORDER BY s.TRHISLEMTARIHI DESC, s.LNGBELGEKOD DESC`,
      { limit: RECENT_ORDERS_LIMIT },
    );
    return result.rows
      .map(toRecentOrder)
      .filter((order): order is RecentOrder => order !== null);
  } catch (error) {
    console.error("[mobile] son siparişler okunamadı:", error);
    return [];
  }
}

/** Vadesi geçmiş tutar = açık (ödenmemiş) tahsilat kayıtlarının vadesi bugünden önce kalan tutarı. */
function fetchOverdueAmount(distCode: number, customerCode: number): Promise<number | null> {
  const dist = requireInteger(distCode, "lngDistKod");
  return fetchOptionalAmount(
    "gecikmis tutar",
    `SELECT ISNULL(SUM(t.DBLKALANTUTAR), 0) AS amount
     FROM dbo.TBLMSDTAHSILAT t
     WHERE t.LNGMUSTERIKOD = ${customerCode} AND t.LNGDISTKOD = ${dist}
       AND t.BYTODENDI = 0 AND t.TRHVADETARIHI < ${sqlNow()}`,
  );
}

type SuggestionBundle = { suggestions: Suggestion[]; overdueCount: number };

/**
 * Stok kontrolü: verilen ürünlerden distribütörde ELDE OLANLAR (türetilmiş
 * on-hand > 0). Weitnauer/Panorama'da doğrudan depo stok tabloları boş olduğu
 * için stok, `TBLMSDBELGEDETAY.LNGSTOKTIP` (-1 çıkış / +1 giriş) işaretli
 * hareketlerin dist bazlı net toplamından türetilir (bkz. `wietnauer-stok.ts`).
 * Stokta olmayan ürün temsilciye önerilmez.
 *
 * Fail-open: stok sorgusu hata verirse tüm ürünler elde-var sayılır — öneriler
 * ikincil veridir, geçici bir stok hatası 360'ı veya önerileri kör etmemeli.
 */
async function fetchInStockUrunKods(distCode: number, urunKods: number[]): Promise<Set<number>> {
  const dist = requireInteger(distCode, "lngDistKod");
  const ids = Array.from(new Set(urunKods.filter((k) => Number.isSafeInteger(k))));
  if (ids.length === 0) return new Set();
  try {
    const result = await runReadOnly(
      `SELECT d.LNGURUNKOD AS urunKod
       FROM dbo.TBLMSDBELGEDETAY d
       WHERE d.LNGDISTKOD = ${dist} AND d.LNGSTOKTIP IN (-1, 1)
         AND d.LNGURUNKOD IN (${ids.join(",")})
       GROUP BY d.LNGURUNKOD
       HAVING SUM(CAST(d.DBLMIKTAR * ISNULL(d.DBLCEVRIM, 1) * d.LNGSTOKTIP AS DECIMAL(18, 4))) > 0`,
      { limit: ids.length, timeoutMs: 30_000 },
    );
    return new Set(result.rows.map((row) => Number(row.urunKod)));
  } catch (error) {
    console.error("[mobile] stok kontrolü okunamadı (fail-open):", error);
    return new Set(ids);
  }
}

/**
 * Öneri motoru (reorder.ts) + stok filtresi — hata 360'ı düşürmez, boş öneri
 * döner. Stokta olmayan ürünler elenir; `overdueCount` da yalnız elde-var
 * gecikmiş ürünleri sayar (temsilci yalnız satabileceği ürünü görsün).
 */
async function fetchSuggestions(customerCode: number, distCode: number): Promise<SuggestionBundle> {
  try {
    const reorder = await getCustomerReorder({ musteriKod: customerCode, allowedDistKods: [distCode] });
    const all: Suggestion[] = [
      ...reorder.overdue.map((item) => ({
        tip: "gecikmis" as const,
        urunKod: item.urunKod,
        urunAd: item.urunAd,
        detay: `${item.gunGecikti} gün gecikti (ort. ${item.ortAralikGun} günde bir)`,
      })),
      ...reorder.winBack.map((item) => ({
        tip: "winback" as const,
        urunKod: item.urunKod,
        urunAd: item.urunAd,
        detay: `${item.gunGecti} gündür sipariş yok`,
      })),
      ...reorder.crossSell.map((item) => ({
        tip: "caprazSatis" as const,
        urunKod: item.urunKod,
        urunAd: item.urunAd,
        detay: `${item.anchorUrunAd} ile birlikte alınıyor`,
      })),
    ];
    // Stok kontrolü: stokta olmayan ürünleri ele (slice'tan ÖNCE, iyi öneri kaybolmasın).
    const inStock = await fetchInStockUrunKods(distCode, all.map((s) => s.urunKod));
    const available = all.filter((s) => inStock.has(s.urunKod));
    const overdueCount = available.filter((s) => s.tip === "gecikmis").length;
    return { suggestions: available.slice(0, MAX_SUGGESTIONS), overdueCount };
  } catch (error) {
    console.error("[mobile] öneriler okunamadı:", error);
    return { suggestions: [], overdueCount: 0 };
  }
}

/**
 * Müşteri 360. Müşteri temsilcinin rotasında değilse (veya yoksa) `StScopeError`.
 * Bakiye, gecikmiş tutar ve öneriler ikincil veridir: kaynakları hata verirse null/boş döner.
 */
export async function getCustomer360(
  lngStKod: number,
  lngMusteriKod: number,
  repDistKod?: number,
): Promise<Customer360> {
  const repCode = requireInteger(lngStKod, "lngStKod");
  const customerCode = requireInteger(lngMusteriKod, "lngMusteriKod");
  const core = await fetchCustomerCore(repCode, customerCode, repDistKod);
  if (!core) throw new StScopeError();

  const [bakiye, gecikmisTutar, sonSiparisler, { suggestions, overdueCount }] = await Promise.all([
    fetchBalance(core.lngDistKod, customerCode),
    fetchOverdueAmount(core.lngDistKod, customerCode),
    fetchRecentOrders(core.lngDistKod, customerCode),
    fetchSuggestions(customerCode, core.lngDistKod),
  ]);
  const { customer } = core;
  return {
    lngMusteriKod: customer.lngMusteriKod,
    unvan: customer.unvan,
    adres: customer.adres,
    lat: customer.lat,
    lng: customer.lng,
    ytdCiro: customer.ytdCiro,
    sonSiparis: customer.sonSiparis,
    sonZiyaret: customer.sonZiyaret,
    bakiye,
    gecikme: { sonSiparisGun: core.sonSiparisGun, gecikmisUrunSayisi: overdueCount, gecikmisTutar },
    sonSiparisler,
    oneriler: suggestions,
  };
}

// ---------------------------------------------------------------------------
// Yakındaki rut-dışı müşteriler (GPS)
// ---------------------------------------------------------------------------

/** 1 derece ≈ 111.045 km (enlem). Yaklaşık (equirectangular) mesafe için yeterli. */
const KM_PER_DEG = 111.045;
const NEARBY_LIMIT = 50;
const NEARBY_MAX_RADIUS_KM = 20;
/** Bu günden fazla sipariş yoksa "winback" rozeti. */
const NEARBY_WINBACK_DAYS = 45;

export type NearbyCustomer = {
  lngMusteriKod: number;
  unvan: string;
  adres: string | null;
  lat: number | null;
  lng: number | null;
  mesafeKm: number;
  sonSiparis: string | null;
  sonZiyaret: string | null;
  ytdCiro: number;
  /** Fırsat rozeti: hiç sipariş yok ("yeni") / uzun süredir sipariş yok ("winback"). */
  oneriTipi: "yeni" | "winback" | null;
  oneriDetay: string | null;
};

export type NearbyResult = {
  merkez: { lat: number; lng: number };
  radiusKm: number;
  musteriler: NearbyCustomer[];
};

function requireFinite(value: number, label: string): number {
  if (!Number.isFinite(value)) throw new Error(`Geçersiz ${label}`);
  return value;
}

/** NaN/Infinity engellenmiş sonlu sayıyı güvenli ondalık SQL literaline çevirir (string girdi SQL'e girmez). */
function sqlFloat(value: number): string {
  return requireFinite(value, "koordinat").toFixed(8);
}

function toNearbyCustomer(row: Record<string, unknown>): NearbyCustomer {
  const sonSiparis = toIsoOrNull(row.sonSiparis);
  const sonSiparisGun = toNumberOrNull(row.sonSiparisGun);
  let oneriTipi: "yeni" | "winback" | null = null;
  let oneriDetay: string | null = null;
  if (sonSiparis === null) {
    oneriTipi = "yeni";
    oneriDetay = "Hiç sipariş yok";
  } else if (sonSiparisGun !== null && sonSiparisGun > NEARBY_WINBACK_DAYS) {
    oneriTipi = "winback";
    oneriDetay = `${sonSiparisGun} gündür sipariş yok`;
  }
  return {
    lngMusteriKod: Number(row.LNGMUSTERIKOD),
    unvan: String(row.TXTUNVAN ?? ""),
    adres: toTextOrNull(row.TXTADRES1),
    lat: toNumberOrNull(row.DBLKOORDINATX),
    lng: toNumberOrNull(row.DBLKOORDINATY),
    mesafeKm: Math.round((toNumberOrNull(row.mesafeKm) ?? 0) * 100) / 100,
    sonSiparis,
    sonZiyaret: toIsoOrNull(row.sonZiyaret),
    ytdCiro: Number(row.ytdCiro ?? 0),
    oneriTipi,
    oneriDetay,
  };
}

/**
 * Temsilcinin bölgesinde (aynı `LNGDISTKOD`), verilen konuma yakın ve
 * temsilcinin HİÇBİR rutunda OLMAYAN müşteriler — mesafeye göre sıralı.
 * Koordinatlar bounding-box ile önce daraltılır, sonra yaklaşık mesafeyle
 * sıralanıp yarıçapa göre kırpılır. Salt-okunur; ST-scope = `lngDistKod`.
 */
export async function getNearbyOffRoute(
  lngStKod: number,
  lngDistKod: number,
  lat: number,
  lng: number,
  radiusKm: number,
): Promise<NearbyResult> {
  const repCode = requireInteger(lngStKod, "lngStKod");
  const dist = requireInteger(lngDistKod, "lngDistKod");
  const cLat = requireFinite(lat, "lat");
  const cLng = requireFinite(lng, "lng");
  const r = Math.min(Math.max(requireFinite(radiusKm, "radiusKm"), 0.1), NEARBY_MAX_RADIUS_KM);
  const now = sqlNow();

  const cosLat = Math.max(Math.cos((cLat * Math.PI) / 180), 0.01);
  const latMargin = r / KM_PER_DEG;
  const lngMargin = r / (KM_PER_DEG * cosLat);
  const distKmExpr = `SQRT(
       POWER((m.DBLKOORDINATX - ${sqlFloat(cLat)}) * ${sqlFloat(KM_PER_DEG)}, 2)
     + POWER((m.DBLKOORDINATY - ${sqlFloat(cLng)}) * ${sqlFloat(KM_PER_DEG * cosLat)}, 2))`;

  const result = await runReadOnly(
    `WITH ${repCustomersCte(repCode)}
     SELECT TOP (${NEARBY_LIMIT})
            m.LNGKOD AS LNGMUSTERIKOD, m.TXTUNVAN, m.TXTADRES1,
            m.DBLKOORDINATX, m.DBLKOORDINATY,
            sale.sonSiparis, ISNULL(sale.ytdCiro, 0) AS ytdCiro, visit.sonZiyaret,
            DATEDIFF(day, sale.sonSiparis, ${now}) AS sonSiparisGun,
            ${distKmExpr} AS mesafeKm
     FROM dbo.TBLMUSTERI m
     ${customerActivityApply(now)}
     WHERE m.LNGDISTKOD = ${dist} AND m.BYTDURUM = 0
       AND m.DBLKOORDINATX IS NOT NULL AND m.DBLKOORDINATY IS NOT NULL
       AND m.DBLKOORDINATX BETWEEN ${sqlFloat(cLat - latMargin)} AND ${sqlFloat(cLat + latMargin)}
       AND m.DBLKOORDINATY BETWEEN ${sqlFloat(cLng - lngMargin)} AND ${sqlFloat(cLng + lngMargin)}
       AND NOT EXISTS (SELECT 1 FROM rep_customers rc WHERE rc.LNGMUSTERIKOD = m.LNGKOD)
     ORDER BY mesafeKm`,
    { limit: NEARBY_LIMIT, timeoutMs: 30_000 },
  );

  const musteriler = result.rows
    .map(toNearbyCustomer)
    .filter((customer) => customer.mesafeKm <= r);
  return { merkez: { lat: cLat, lng: cLng }, radiusKm: r, musteriler };
}
