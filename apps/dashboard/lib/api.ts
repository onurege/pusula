import type {
  OverdueItem,
  WinBackItem,
  CrossSellItem,
  WalletGapItem as CoreWalletGapItem,
  PeerCrossSellItem as CorePeerCrossSellItem,
  ReorderResult as CoreReorderResult,
  // Madde 10 — segment ekranı 4. boyut (`grupKirilim`) core'da zaten tam
  // taşınıyor (bkz. `packages/core/src/wietnauer-segment.ts`); burada
  // duplike etmek yerine tek kaynaktan import edilip aşağıda re-export edilir.
  WietnauerSegmentSnapshot as CoreWietnauerSegmentSnapshot,
  // Madde 13 — "visit-order" risk modeli (Wietnauer) sonuç tipi core'da
  // tanımlı (bkz. `packages/core/src/map.ts` `computeVisitOrderRisk`); FE
  // burada tekrar tanımlamak yerine tek kaynaktan import edip re-export eder.
  VisitOrderRiskResult as CoreVisitOrderRiskResult,
} from "@enroute/core";

const API_URL = process.env.ENROUTE_API_URL ?? "http://localhost:8080";

export type ReportSummary = {
  id: string;
  name: string;
  description?: string;
  userPrompt?: string;
  createdAt: string;
  updatedAt: string;
  retrievedTables?: string[];
};

export type ReportRun = {
  reportId: string;
  startedAt: string;
  durationMs: number;
  rowCount: number;
  truncated: boolean;
  sampleRows: Record<string, unknown>[];
};

export type Report = ReportSummary & {
  sql: string;
  brief?: string;
  latestRun?: ReportRun;
};

export type RetrievedTable = {
  fullName: string;
  label?: string;
  description?: string;
  score: number;
  reasons: string[];
  primaryKeys: string[];
  columns: Array<{
    name: string;
    dataType: string;
    isNullable: boolean;
    isPrimaryKey: boolean;
    description?: string;
    label?: string;
  }>;
  fkNeighbors: Array<{ table: string; via: string }>;
};

export type GenerateReportResponse = {
  sql: string;
  brief: string;
  result: {
    rowCount: number;
    truncated: boolean;
    durationMs: number;
    rows: Record<string, unknown>[];
  };
  retrieved: Array<{ fullName: string; score: number; description?: string }>;
  savedId?: string;
};

/**
 * API domain'lerini path'ten çıkar — her domain için ayrı `revalidateTag`
 * çağrısı yapılabilir. Saha DB mirror'ı (SQLite) gece cron'da tazelendiği
 * için RAM Data Cache 5 dk boyunca tutulur; bu sayede sayfa-to-sayfa geçiş
 * 60sn yerine <1sn'ye düşer.
 *
 * Bilinçli olarak coarse-grained: `/api/map/*` hepsi tek "map" tag'i;
 * GlobalRefreshButton tek `revalidateTag("map")` ile her şeyi tazeler.
 */
function inferCacheTag(path: string): string {
  if (path.startsWith("/api/map")) return "map";
  if (path.startsWith("/api/komuta")) return "komuta";
  if (path.startsWith("/api/cockpit/foresight")) return "foresight";
  if (path.startsWith("/api/wietnauer")) return "wietnauer";
  if (path.startsWith("/api/reports")) return "reports";
  if (path.startsWith("/api/radars")) return "radar";
  if (path.startsWith("/api/retrieve")) return "schema";
  return "default";
}

const AUTH_COOKIE = "enroute_auth";

/**
 * Server component bağlamında gelen isteğin auth cookie'sini oku. Hono API'ye
 * `Authorization: Bearer` olarak iletilir → sunucu-otoriter dist filtresi.
 * Client bağlamında next/headers yoktur; sessizce null döner.
 */
async function readAuthToken(): Promise<string | null> {
  try {
    const { cookies } = await import("next/headers");
    const store = await cookies();
    return store.get(AUTH_COOKIE)?.value ?? null;
  } catch {
    return null;
  }
}

const LOCALE_COOKIE = "insider_locale";

/**
 * Server component bağlamında istek locale'ini oku ve Hono API'ye `Cookie:
 * insider_locale=<v>` olarak ilet. API tarafı `localeFromRequest` bu cookie'yi
 * okuyup dil-duyarlı çıktı üretir (ör. Komuta KPI etiketleri, Finans/Öngörü
 * ajan metni). SSR fetch tarayıcı cookie'sini otomatik taşımadığı için burada
 * elle iletiriz; client bağlamında (next/headers yok) sessizce null döner ve
 * tarayıcı zaten cookie'yi kendisi gönderir.
 */
async function readLocaleCookie(): Promise<string | null> {
  try {
    const { cookies } = await import("next/headers");
    const store = await cookies();
    return store.get(LOCALE_COOKIE)?.value === "en" ? "en" : null;
  } catch {
    return null;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const isReadOp = method === "GET" || method === "HEAD";
  // refresh=1 query param → SQLite cache'i bypass eden istek; Next.js Data
  // Cache'i de bypass etmeli ki taze sonuç dönsün.
  const isForceRefresh = path.includes("refresh=1");

  // Auth token varsa Bearer olarak ilet. Token'lı istekler kullanıcıya-özel
  // (dist kullanıcı alt küme görür); Next Data Cache URL bazlı olduğundan
  // token'lı okumalar CACHE'LENMEMELİ — aksi halde bir kullanıcının cevabı
  // başkasına sızar. Bu yüzden token varken no-store zorlanır.
  const token = await readAuthToken();
  const localeCookie = await readLocaleCookie();

  // Cache stratejisi:
  //   - Yazma / refresh=1 / token'lı istek → no-store
  //   - Diğer (anonim) okumalar → 5 dk revalidate + domain tag
  const cacheConfig: RequestInit = isReadOp && !isForceRefresh && !token
    ? {
        next: {
          revalidate: 300,
          tags: [inferCacheTag(path)],
        },
      }
    : { cache: "no-store" };

  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(localeCookie ? { Cookie: `${LOCALE_COOKIE}=${localeCookie}` } : {}),
      ...(init?.headers ?? {}),
    },
    ...cacheConfig,
  });
  if (!res.ok) {
    const text = await res.text();
    // If the body is JSON with an error/stack pair, surface them readably;
    // otherwise just include the raw text.
    let detail = text;
    try {
      const j = JSON.parse(text) as { error?: string; stack?: string };
      detail = [j.error, j.stack].filter(Boolean).join("\n");
    } catch {
      /* leave as-is */
    }
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return res.json() as Promise<T>;
}

export async function listReports(): Promise<ReportSummary[]> {
  const data = await request<{ reports: ReportSummary[] }>("/api/reports");
  return data.reports;
}

export async function getReport(id: string): Promise<Report> {
  return request<Report>(`/api/reports/${encodeURIComponent(id)}`);
}

export async function runReport(id: string, limit = 1000): Promise<{ run: ReportRun }> {
  return request<{ run: ReportRun }>(`/api/reports/${encodeURIComponent(id)}/run?limit=${limit}`, {
    method: "POST",
  });
}

export async function generateReport(prompt: string, save: boolean): Promise<GenerateReportResponse> {
  return request<GenerateReportResponse>("/api/reports/generate", {
    method: "POST",
    body: JSON.stringify({ prompt, save }),
  });
}

export async function retrieveSchema(query: string, topK = 8): Promise<{ results: RetrievedTable[]; promptContext: string }> {
  return request("/api/retrieve", {
    method: "POST",
    body: JSON.stringify({ query, topK }),
  });
}

export type RadarSummary = {
  id: string;
  title: string;
  description: string;
  tagline?: string;
  defaultParams?: Record<string, string | number>;
};

export type RadarKpi = {
  id: string;
  label: string;
  value: number | string;
  unit?: string;
  delta?: number;
  tone: "good" | "warn" | "bad" | "neutral";
  hint?: string;
};

export type RadarChartSpec =
  | { kind: "bar"; xKey: string; yKey: string; orientation?: "vertical" | "horizontal" }
  | { kind: "line"; xKey: string; yKey: string }
  | { kind: "pie"; nameKey: string; valueKey: string };

export type AnomalyItem = {
  id: string;
  label: string;
  current: number;
  baseline: number;
  deltaPct: number;
  unit?: string;
  tone: "good" | "warn" | "bad" | "neutral";
  explainPrompt: string;
};

export type RadarBlockResult = {
  id: string;
  title: string;
  description?: string;
  display: "table" | "chart" | "kpi-row" | "anomalies";
  chart?: RadarChartSpec;
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  durationMs: number;
  kpis?: RadarKpi[];
  anomalies?: AnomalyItem[];
  narrative?: string;
  error?: string;
};

export type ExplainResponse = {
  question: string;
  brief?: string;
  sql?: string;
  rowCount: number;
  sampleRows: Record<string, unknown>[];
  steps: unknown[];
};

export async function explainOnRadar(
  radarId: string,
  question: string,
): Promise<ExplainResponse> {
  return request<ExplainResponse>(`/api/radars/${encodeURIComponent(radarId)}/explain`, {
    method: "POST",
    body: JSON.stringify({ question }),
  });
}

/** @deprecated Eski 4-tier model. Yeni UI `RiskTierV2` kullanır. */
export type RiskTier = "high" | "medium" | "low" | "active";

/** Composite Risk Score tier'ları (0..100 skoru bucket'lar). */
export type RiskTierV2 =
  | "healthy"
  | "watch"
  | "risk"
  | "critical"
  | "unknown";

export type RiskComponentKey =
  | "momentum"
  | "behavioral"
  | "payment"
  | "engagement";

export type CustomerRiskScore = {
  /** 0..100 ya da yetersiz veri için null. */
  score: number | null;
  tier: RiskTierV2;
  /** Her bileşen 0..100 veya hesap edilemediyse null. */
  components: Record<RiskComponentKey, number | null>;
  /** UI'da kart altında bullet listesi olarak gösterilen kısa açıklamalar. */
  reasons: string[];
};

/** Madde 13 — "visit-order" risk modeli sonucu (core ile birebir). */
export type VisitOrderRiskResult = CoreVisitOrderRiskResult;
/** kötüden iyiye: red (ziyaret+sipariş YOK) → orange → yellow → green. */
export type VisitOrderRiskTier = VisitOrderRiskResult["tier"];

export type MapCustomer = {
  id: number;
  distKod: number | null;
  unvan: string;
  kisaAd: string | null;
  /** Müşteri kodu (TXTKOD) — md9 harita aramasında ünvan yanında bununla da
   *  eşleşme yapılır. */
  musteriKodu: string | null;
  /** Takip kodu (TXTERPKOD) — distribütör ERP eşleştirme kodu. */
  takipKodu: string | null;
  adres: string | null;
  sehir: string | null;
  ilce: string | null;
  distributor: string | null;
  bolge: string | null;
  lat: number;
  lng: number;
  hasSales: boolean;
  daysSinceLastSale: number | null;
  daysSinceLastVisit: number | null;
  /** Madde 13 — son sipariş üzerinden geçen gün (TBLMSDSIPARIS). NULL = hiç
   *  sipariş yok. `daysSinceLastVisit`'in ikizi — "visit-order" risk modelinin
   *  ikinci sinyali; composite Risk Score'u etkilemez. */
  daysSinceLastOrder: number | null;
  ciro30: number;
  ciroPrev30: number;
  /** md11 — üstteki dönem filtresiyle seçilen pencere (30/60/90 gün, varsayılan 30). */
  activityDays: number;
  /** md11 — `activityDays` penceresine göre hesaplanan ciro (haritada gösterilen birincil metrik). */
  activityCiro: number;
  /** Madde 13 — `activityDays` penceresine göre hesaplanan hacim
   *  (Σ miktar × TBLURUN.DBLLITRE) — `activityCiro`'nun hacim ikizi. Tenant
   *  hacim biriminde (`tenant.volume`) gösterilir. */
  activityHacim: number;
  /** @deprecated Eski 4-tier alan. Yeni UI `riskScore.tier` kullanır. */
  riskTier: RiskTier;
  /** Composite Risk Score — 0..100 + bileşenler + sebepler. */
  riskScore: CustomerRiskScore;
  /** Madde 13 — "visit-order" risk modeli sonucu (`tenant.riskModel ===
   *  "visit-order"` seçen tenant'larda dolu — bugün yalnız Wietnauer).
   *  Composite tenant'larda (Pernod/fmcg-demo) HER ZAMAN null — geriye
   *  uyumluluk, mevcut composite renk/filtre davranışı bozulmaz. */
  visitOrderRisk: VisitOrderRiskResult | null;
};

export async function listMapCustomers(params: {
  sehir?: string;
  distKod?: number;
  bolge?: string;
  region?: string;
  salesFilter?: "with" | "without";
  /** @deprecated Yeni UI `tier` kullanır. */
  riskTier?: RiskTier;
  /** Composite Risk Score tier filter. */
  tier?: RiskTierV2;
  minDaysSinceVisit?: number;
  /** md11 — üstteki dönem filtresi (30/60/90 gün). Verilmezse 30 (mevcut davranış). */
  activityDays?: 30 | 60 | 90;
  /**
   * Madde 13 — "visit-order" risk modeli (yalnız `tenant.riskModel ===
   * "visit-order"` seçen tenant'larda etkili — composite tenant'larda backend
   * bu 3 parametreyi yok sayar, zararsız) ekran-bazlı override'ları. Verilmezse
   * tenant'ın `riskConfig` varsayılanı (+ `activityDays` penceresi) kullanılır.
   */
  riskPriority?: "visit" | "order";
  /** Hangi tier'lar "risk" sayılır (`visitOrderRisk.isRisk`) — noktanın
   *  RENGİNİ değiştirmez, yalnız yorumu değiştirir. */
  riskTiersInScope?: VisitOrderRiskTier[];
  /** visit-order risk penceresi (gün) — `activityDays` ile AYNI whitelist
   *  (30/60/90). Verilmezse `activityDays` (o da yoksa 30) kullanılır. */
  riskWindowDays?: 30 | 60 | 90;
  limit?: number;
} = {}): Promise<{ count: number; customers: MapCustomer[] }> {
  const qp = new URLSearchParams();
  if (params.sehir) qp.set("sehir", params.sehir);
  if (typeof params.distKod === "number") qp.set("distKod", String(params.distKod));
  if (params.bolge) qp.set("bolge", params.bolge);
  if (params.region) qp.set("region", params.region);
  if (params.salesFilter) qp.set("salesFilter", params.salesFilter);
  if (params.riskTier) qp.set("riskTier", params.riskTier);
  if (params.tier) qp.set("tier", params.tier);
  if (typeof params.minDaysSinceVisit === "number") qp.set("minDaysSinceVisit", String(params.minDaysSinceVisit));
  if (typeof params.activityDays === "number") qp.set("activityDays", String(params.activityDays));
  if (params.riskPriority) qp.set("riskPriority", params.riskPriority);
  if (params.riskTiersInScope && params.riskTiersInScope.length > 0) {
    qp.set("riskTiersInScope", params.riskTiersInScope.join(","));
  }
  if (typeof params.riskWindowDays === "number") qp.set("riskWindowDays", String(params.riskWindowDays));
  if (typeof params.limit === "number") qp.set("limit", String(params.limit));
  return request(`/api/map/customers?${qp.toString()}`);
}

// -- BÖLGE BAZLI GÖRÜNÜM ---------------------------------------------------

export type MapRegion = {
  bolge: string;
  musteriSayisi: number;
  /** @deprecated Eski 4-tier dağılımı. UI cutover sonrası kaldırılır. */
  high: number;
  medium: number;
  active: number;
  low: number;
  /** Composite Risk Score tier dağılımı — yeni model. */
  critical: number;
  risk: number;
  watch: number;
  healthy: number;
  unknown: number;
  lat: number;
  lng: number;
  ciro30: number;
  color: string;
  provinces: string[];
};

// Şehir bazlı YoY (son 30g vs geçen yıl aynı 30g) — /map view=city için.
export type MapCityYoY = {
  sehir: string;
  sehirNorm: string;
  ciro: number;
  ciroPrev: number;
  deltaPct: number | null;
};

export async function listMapCityYoY(params: {
  region?: string;
} = {}): Promise<{ count: number; cities: MapCityYoY[] }> {
  const qp = new URLSearchParams();
  if (params.region) qp.set("region", params.region);
  const qs = qp.toString();
  return request(`/api/map/cities${qs ? `?${qs}` : ""}`);
}

export async function listMapRegions(params: {
  sehir?: string;
  distKod?: number;
  salesFilter?: "with" | "without";
  /** @deprecated Yeni UI `tier` kullanır. */
  riskTier?: RiskTier;
  tier?: RiskTierV2;
  minDaysSinceVisit?: number;
} = {}): Promise<{ count: number; regions: MapRegion[] }> {
  const qp = new URLSearchParams();
  if (params.sehir) qp.set("sehir", params.sehir);
  if (typeof params.distKod === "number") qp.set("distKod", String(params.distKod));
  if (params.salesFilter) qp.set("salesFilter", params.salesFilter);
  if (params.riskTier) qp.set("riskTier", params.riskTier);
  if (params.tier) qp.set("tier", params.tier);
  if (typeof params.minDaysSinceVisit === "number") qp.set("minDaysSinceVisit", String(params.minDaysSinceVisit));
  return request(`/api/map/regions?${qp.toString()}`);
}

export type CustomerSales = {
  ciro30: number;
  fatura30: number;
  sonFaturaTarihi: string | null;

  ziyaret30: number;
  rutIciZiyaret: number;
  rutDisiZiyaret: number;
  sonZiyaretTarihi: string | null;

  tahsilatNakit: number;
  tahsilatCek: number;
  tahsilatSenet: number;
  tahsilatKK: number;

  ziyaretFaturaSayisi: number;
  ziyaretIrsaliyeSayisi: number;
  ziyaretSiparisSayisi: number;
};

export async function getCustomerSales(
  id: number,
  distKod: number | null,
  days = 30,
  options: { refresh?: boolean } = {},
): Promise<CustomerSales> {
  const qp = new URLSearchParams();
  if (typeof distKod === "number") qp.set("distKod", String(distKod));
  qp.set("days", String(days));
  if (options.refresh) qp.set("refresh", "1");
  return request(`/api/map/customers/${id}/sales?${qp.toString()}`);
}

export type ForesightEvent = {
  date: string;
  name: string;
  kind: string;
  daysAhead: number;
  category_hints?: string[];
};

export type ForesightYoy = {
  urunGrubu: string | null;
  ciro: number;
  miktar: number;
};

export type ForesightDropped = {
  urunGrubu: string;
  baselineCiro: number;
  baselineMiktar: number;
  recentCiro: number;
  daysSinceLast: number | null;
  urgency: "high" | "medium" | "low";
};

export type ForesightRiskFlag = {
  kind: "dropped-high-value";
  urunGrubu: string;
  baselineCiro: number;
  daysSinceLast: number | null;
  message: string;
};

export type ForesightCohort = {
  urunGrubu: string;
  cohortBuyerCount: number;
  cohortTotalBuyers: number;
  cohortCiro: number;
};

export type ForesightResult = {
  customerId: number;
  generatedAt: string;
  events: ForesightEvent[];
  yoy: ForesightYoy[];
  dropped: ForesightDropped[];
  cohort: ForesightCohort[];
  riskFlags: ForesightRiskFlag[];
  brief: string;
  actions: string[];
};

// -- SİPARİŞ ÖNERİSİ (reorder) ----------------------------------------------
// Miktar kasten yok — ürün kararı: satışçı miktarı kendi girer, biz sadece
// "hangi ürün, ne zaman" sinyalini veririz.
//
// Tipler artık `packages/core/src/reorder.ts`/`peer-aggregate.ts`'ten
// PAYLAŞILIR (Faz 0 D3 borcu kapatıldı — önceden burada BAĞIMSIZ birebir
// kopya tanımlanıyordu, tek gerçek kaynak backend'e taşındı). İsimler
// (`ReorderOverdueItem` vb.) geriye-uyum için KORUNUR — bu dosyayı import
// eden hiçbir yer (ör. `customer-modal.tsx`) değişmek zorunda kalmaz.

export type ReorderOverdueItem = OverdueItem;
export type ReorderWinBackItem = WinBackItem;
export type ReorderCrossSellItem = CrossSellItem;

// -- v2 (additive) — wallet-share gap + peer-temelli çapraz-satış ----------
// Alanlar OPSİYONEL (`ReorderResult.walletGap`/`peerCrossSell`) — backend bu
// ek-grup+scope için akran-agregatını henüz ısıtmadıysa (cache boş) UI ilgili
// bölümü gizler (geriye-uyum, bkz. `customer-modal.tsx`).

export type WalletGapItem = CoreWalletGapItem;
export type PeerCrossSellItem = CorePeerCrossSellItem;
export type ReorderResult = CoreReorderResult;

/**
 * Dist-scope sunucu-otoriter uygulanır (auth cookie → Bearer → API guard);
 * `distKod` burada sadece `getCustomerSales`/`getCustomerForesight` ile aynı
 * çağrı imzasını korumak için var, endpoint'e iletilmez.
 */
export async function getCustomerReorder(
  id: number,
  distKod: number | null,
): Promise<ReorderResult> {
  void distKod;
  const qp = new URLSearchParams();
  qp.set("musteriKod", String(id));
  return request(`/api/reorder/customer?${qp.toString()}`);
}

// Komuta Köprüsü types ------------------------------------------------------

export type KomutaKpiCard = {
  id: string;
  label: string;
  value: number;
  format: "currency" | "count" | "percent" | "compact";
  unit?: string;
  delta?: number;
  deltaSub?: string;
};

export type KomutaCityBreakdown = {
  sehir: string;
  /** Diacritic-strip normalize edilmiş il adı (örn. "İSTANBUL" → "ISTANBUL")
   *  — geojson feature `properties.name`/`properties.shapeName` ile eşleşmek için. */
  sehirNorm: string;
  ciro: number;
  ciroPrev: number;
  deltaPct: number | null;
};

export type KomutaRegionRow = {
  /** Klasik 7 bölge + Kıbrıs (Marmara/Ege/Akdeniz/İç Anadolu/Karadeniz/
   *  Doğu Anadolu/Güneydoğu Anadolu/Kıbrıs) — backend müşteri şehri →
   *  master JSON ile bu adlardan birine map eder. */
  bolge: string;
  ciro: number;
  ciroPrev: number;
  deltaPct: number | null;
  /** Master JSON'dan gelen bölge rengi — /map sayfası ile aynı palette. */
  color: string;
  /** Bu bölgeye agrege edilen Pernod şehirlerinin listesi (debug/tooltip). */
  sehirler: string[];
  /** Bölge içindeki her şehrin YoY kırılımı — Komuta haritası drill-down
   *  modunda şehirler bu kırılımdan boyanır. */
  cities: KomutaCityBreakdown[];
};

export type KomutaChannelSlice = {
  name: string;
  ciro: number;
  pct: number;
  color: string;
};

export type KomutaChannelMonthlyRow = {
  yyyymm: string;
  ay: string;
  kanal: string;
  ciro: number;
};

export type KomutaMonthlyBar = {
  yyyymm: string;
  ay: string;
  ciro: number;
  ciroPrev: number | null;
  isRamazan: boolean;
  isCurrent: boolean;
  isSummer: boolean;
};

export type ProductTier = "luxury" | "premium" | "core" | "value";

export type KomutaMatrixRow = {
  grup: string;
  tier: ProductTier;
  buAy: number;
  gecenAy: number;
  ucAyOnce: number;
  gecenYil: number;
  ikiYilOnce: number;
  yoyPct: number | null;
  trend: "rocket" | "up" | "flat" | "down";
  /** "Diğer" katlanmış satır (Top-8 dışı kalan ürün gruplarının toplamı). */
  isOther?: boolean;
  /** Dip toplam satırı (Top-8 + Diğer toplamı). */
  isTotal?: boolean;
};

export type KomutaHeatmapCell = {
  bolge: string;
  grup: string;
  yoyPct: number | null;
  bucket: "fire" | "hot" | "warm" | "flat" | "cool" | "cold";
};

export type KomutaHeatmapRow = {
  bolge: string;
  distSayisi: number;
  cells: KomutaHeatmapCell[];
  rowAvgPct: number | null;
};

export type KomutaRep = {
  ad: string;
  distributor: string | null;
  ciro: number;
  faturaSayisi: number;
  rank: number;
};

export type KomutaTopDist = {
  ad: string;
  bolge: string | null;
  ciro: number;
  faturaSayisi: number;
  rank: number;
};

export type KomutaPortfolioRow = {
  grup: string;
  tier: ProductTier;
  bu: number;
  oneYearAgo: number;
  twoYearsAgo: number;
  yoyPct: number | null;
  twoYrPct: number | null;
};

export type KomutaUpcomingEvent = {
  name: string;
  date: string;
  daysAhead: number;
  kind: string;
  yoyImpact?: number;
};

/** md34 — Müşteri Tipi (Ek Saha 8) × Marka kırılımı, son 30g. Satırlar
 *  müşteri tipi, sütunlar Top 8 marka + "Diğer"; her hücrede ciro + hacim. */
export type KomutaCustomerTypeBrandCell = {
  marka: string;
  ciro: number;
  miktar: number;
  /** Tenant hacim birimi (Pernod 9LE / Wietnauer 70cl). */
  hacim: number;
};

export type KomutaCustomerTypeBrandRow = {
  musteriTipi: string;
  cells: KomutaCustomerTypeBrandCell[];
  /** Dip toplam satırı (tüm müşteri tiplerinin toplamı). */
  isTotal?: boolean;
};

export type KomutaCustomerTypeBrandSnapshot = {
  /** Sütun başlıkları: Top 8 marka (toplam ciroya göre) + "Diğer". */
  markalar: string[];
  rows: KomutaCustomerTypeBrandRow[];
};

/** TL (currency, ₺) ya da 9LE (9-Liter-Equivalent volume). Tüm value alanları
 *  bu birimde gelir; snapshot.unit alanı UI'da suffix formatlamasını sürer. */
export type ValueUnit = "tl" | "9le";

export type KomutaSnapshot = {
  generatedAt: string;
  reelTL: boolean;
  demoDate: string | null;
  /** Snapshot'taki tüm value'ların birimi — UI suffix'i bundan beslenir. */
  unit: ValueUnit;
  kpis: KomutaKpiCard[];
  regions: KomutaRegionRow[];
  channels: KomutaChannelSlice[];
  channelMonthly: KomutaChannelMonthlyRow[];
  /** Pernod Müşteri Tipi (TBLMUSTERIEKSAHA saha 8) × 12 ay stacked breakdown. */
  channelByType: KomutaChannelMonthlyRow[];
  monthlyTrend: KomutaMonthlyBar[];
  upcomingEvent: KomutaUpcomingEvent | null;
  matrix: KomutaMatrixRow[];
  heatmap: KomutaHeatmapRow[];
  reps: KomutaRep[];
  topDists: KomutaTopDist[];
  portfolio: KomutaPortfolioRow[];
  /** md34 — Müşteri Tipi × Marka kırılımı (ciro + hacim), son 30g. */
  customerTypeBrand: KomutaCustomerTypeBrandSnapshot;
  brief?: string;
};

export async function getKomutaSnapshot(
  options: {
    refresh?: boolean;
    reelTL?: boolean;
    unit?: ValueUnit;
    bolge?: string | null;
    kanal?: string | null;
    urunGrup?: string | null;
    /** md1 — global periyot kodu ("30g"/"p3"/"p6"/"p12"/"ytd"); backend'de
     *  `periyotToPeriodDays` ile KPI şeridinin pencere uzunluğuna çevrilir. */
    periyot?: string | null;
  } = {},
): Promise<KomutaSnapshot> {
  const qp = new URLSearchParams();
  if (options.refresh) qp.set("refresh", "1");
  if (options.reelTL) qp.set("reel", "1");
  if (options.unit === "9le") qp.set("unit", "9le");
  if (options.bolge) qp.set("bolge", options.bolge);
  if (options.kanal) qp.set("kanal", options.kanal);
  if (options.urunGrup) qp.set("urunGrup", options.urunGrup);
  if (options.periyot) qp.set("periyot", options.periyot);
  const qs = qp.toString() ? `?${qp.toString()}` : "";
  return request<KomutaSnapshot>(`/api/komuta${qs}`);
}

// -- COCKPIT ÖNGÖRÜ (foresight) ---------------------------------------------
export type ForesightSilentCustomer = { id: number; unvan: string; sehir: string | null; sessizGun: number; monthlyVolume: number; oncekiCiro: number; distId: number | null };
export type ForesightSilentDist = { distId: number; distName: string; region: string | null; customerCount: number; monthlyVolumeLoss: number; paretoCount: number; customers: ForesightSilentCustomer[] };
export type ForesightStockSku = { skuId: number; skuName: string; brand: string | null; daysLeft: number | null; forecastDailyVolume: number; gapDays: number; lostVolume: number; turnoverDays: number | null; confidence: "high" | "medium" | "low" };
export type ForesightStockDist = { distId: number; distName: string; region: string | null; skuCount: number; lostVolume: number; lowConfidenceCount: number; skus: ForesightStockSku[] };
export type CockpitForesightSnapshot = {
  generatedAt: string;
  volumeUnit: string;
  horizonDays: 30;
  silent: { customerCount: number; monthlyVolumeLoss: number; paretoCount: number; dists: ForesightSilentDist[] };
  stockout: { distCount: number; skuCount: number; lostVolume: number; lowConfidenceShare: number; dists: ForesightStockDist[] };
  /** Beklenen aylık hacim (son 90 gün / 3), tenant biriminde; "toplam hacme oranı" paydası. */
  baseline: { monthlyVolume: number; byDist: { distId: number; distName: string; region: string | null; monthlyVolume: number }[] };
};

export async function getCockpitForesight(
  options: { refresh?: boolean } = {},
): Promise<CockpitForesightSnapshot> {
  const qs = options.refresh ? "?refresh=1" : "";
  return request<CockpitForesightSnapshot>(`/api/cockpit/foresight${qs}`);
}

// md2 — Cockpit filtre dropdown seçenekleri (Bölge / Kanal / Ürün Grubu).
export type KomutaFacets = {
  bolgeler: { kod: string; ad: string }[];
  kanallar: { kod: string; ad: string }[];
  urunGruplari: { kod: string; ad: string }[];
};
export async function getKomutaFacets(): Promise<KomutaFacets> {
  return request<KomutaFacets>("/api/komuta/facets");
}

// -- FINANS AGENTı ---------------------------------------------------------

export type FinanceFactor = {
  ad: string;
  buDonem: number;
  gecenYil: number;
  delta: number;
  yoyPct: number | null;
  contributionPct: number;
};

export type FinanceFacts = {
  region: string;
  /** Eğer analiz tek bir ürün grubuna fokuslandıysa onun adı. */
  productGroup?: string;
  buDonem: number;
  gecenYil: number;
  delta: number;
  yoyPct: number | null;
  distFactors: FinanceFactor[];
  channelFactors: FinanceFactor[];
  productFactors: FinanceFactor[];
  customers: { aktifBu: number; aktifGecen: number; kaybedilen: number };
};

export type FinanceAnalysis = {
  region: string;
  generatedAt: string;
  facts: FinanceFacts;
  markdown: string;
};

export async function getFinanceAnalysis(
  region: string,
  options: { refresh?: boolean; productGroup?: string } = {},
): Promise<FinanceAnalysis> {
  const qp = new URLSearchParams();
  if (options.refresh) qp.set("refresh", "1");
  if (options.productGroup) qp.set("productGroup", options.productGroup);
  const qs = qp.toString() ? `?${qp.toString()}` : "";
  return request<FinanceAnalysis>(
    `/api/komuta/finance/${encodeURIComponent(region)}${qs}`,
  );
}

export async function getCustomerForesight(
  id: number,
  label: string,
  windowDays = 14,
  options: { refresh?: boolean } = {},
): Promise<ForesightResult> {
  const qs = options.refresh ? "?refresh=1" : "";
  return request(`/api/map/customers/${id}/foresight${qs}`, {
    method: "POST",
    body: JSON.stringify({ label, windowDays, refresh: options.refresh ?? false }),
  });
}

export type MapFacets = {
  cities: string[];
  distributors: { lngKod: number; ad: string }[];
};

export async function getMapFacets(): Promise<MapFacets> {
  return request("/api/map/facets");
}

// md43: dist dropdown'u için izinli distribütör listesi — mevcut
// `/api/auth/distributors`'ı sarar (yeni endpoint eklenmedi). Birden fazla
// V3 sayfası (aktivasyon-risk, stok-tükenme, ticari-yatırım) aynı export'u
// paylaşır; burada TEK yerde tanımlı.
export type AllowedDistributor = { id: number; ad: string };
export async function getAllowedDistributors(): Promise<AllowedDistributor[]> {
  const res = await request<{ distributors: AllowedDistributor[] }>(
    "/api/auth/distributors",
  );
  return res.distributors ?? [];
}

export type MapSyncStatus = {
  lastSyncAt: string | null;
  durationMs: number;
  customerCount: number;
  cityCount: number;
  distCount: number;
};

export async function getMapSyncStatus(): Promise<MapSyncStatus> {
  return request("/api/map/sync-status");
}

export async function triggerMapSync(): Promise<MapSyncStatus> {
  return request("/api/map/sync", { method: "POST" });
}

export type RadarRun = {
  id: string;
  title: string;
  description: string;
  generatedAt: string;
  params: Record<string, string | number>;
  blocks: RadarBlockResult[];
  brief?: string;
};

export async function listRadars(): Promise<RadarSummary[]> {
  const data = await request<{ radars: RadarSummary[] }>("/api/radars");
  return data.radars;
}

export async function runRadarApi(
  id: string,
  params: Record<string, string | number> = {},
  options: { refresh?: boolean } = {},
): Promise<RadarRun> {
  const qs = options.refresh ? "?refresh=1" : "";
  return request<RadarRun>(`/api/radars/${encodeURIComponent(id)}/run${qs}`, {
    method: "POST",
    body: JSON.stringify(params),
  });
}

// -- WIETNAUER / V3 -----------------------------------------------------------
// V3 IA: her dashboard kendi sayfası. Wietnauer'ın 7-madde dashboard listesine
// karşılık gelen endpoint'ler. Tenant config'ten brandTable + strategicBrands
// okur, tenant başına farklı SQL çalışır.

export type WietnauerTopDistributor = {
  id: number;
  ad: string;
  bolge: string | null;
  ciro: number;
  /** Madde 8 — son 30g hacim (70cl eşdeğer). TL↔hacim toggle; backend payPct
   *  hacim karşılığını hesaplamaz, gerekirse FE portföy toplamına göre türetir. */
  hacim: number;
  faturaSayisi: number;
  /** md23: portföydeki aktif müşteri sayısı (BYTDURUM=0) */
  aktifMusteriSayi: number;
  /** md23: FKMS — son 30g fatura kesilen distinct müşteri */
  fkms: number;
  /** md23: FKMS / aktif müşteri (%) — 30g portföy kapsaması */
  kapsamPct: number;
  payPct: number;
  rank: number;
};

export type WietnauerBrandContribution = {
  marka: string;
  markaKod: string;
  ciro: number;
  /** Madde 8 — son 30g hacim (70cl eşdeğer), ciro ile AYNI detay satırından. */
  hacim: number;
  musteriSayi: number;
  payPct: number;
  /** Madde 8 — payPct'in hacim karşılığı: toplam hacim içindeki pay (%). */
  hacimPayPct: number;
  rank: number;
  isStratejik: boolean;
};

export type WietnauerDiscountKpi = {
  brut: number;
  iskonto: number;
  net: number;
  /** Madde 8 — son 30g hacim (70cl eşdeğer). TL↔hacim toggle'ında hero
   *  KPI'ın hacim karşılığı; brut/iskonto/net'ten BAĞIMSIZ ayrı join. */
  netHacim: number;
  iskontoOraniPct: number;
  faturaCount: number;
  aktifMusteriCount: number;
};

export type WietnauerYonetimSnapshot = {
  generatedAt: string;
  demoDate: string | null;
  topDistributors: WietnauerTopDistributor[];
  brands: WietnauerBrandContribution[];
  discount: WietnauerDiscountKpi;
};

// md2 — ortak dönem query (refresh + serbest aralık VEYA preset). Serbest
// aralık öncelikli; yoksa preset (donem) sunucuya iletilir (anchor'a göre çözer).
type DonemOpts = { refresh?: boolean; donem?: string | null; dateFrom?: string | null; dateTo?: string | null };
function donemQuery(o: DonemOpts): string {
  const p = new URLSearchParams();
  if (o.refresh) p.set("refresh", "1");
  if (o.dateFrom && o.dateTo) {
    p.set("from", o.dateFrom);
    p.set("to", o.dateTo);
  } else if (o.donem && o.donem !== "son30g") {
    p.set("donem", o.donem);
  }
  const qs = p.toString();
  return qs ? `?${qs}` : "";
}

export async function getWietnauerYonetim(
  options: DonemOpts = {},
): Promise<WietnauerYonetimSnapshot> {
  return request<WietnauerYonetimSnapshot>(`/api/wietnauer/yonetim${donemQuery(options)}`);
}

// V3 Dashboards — paralel agent'lar dolduruyor.
// Tip her sayfa kendi türünü declare etsin diye `unknown` döner;
// agent'lar page.tsx içinde kendi type guard'larını yazar.
async function fetchV3<T = unknown>(name: string, o: DonemOpts = {}): Promise<T> {
  return request<T>(`/api/wietnauer/${name}${donemQuery(o)}`);
}
export const getWietnauerMarka = <T = unknown>(o: DonemOpts = {}) =>
  fetchV3<T>("marka", o);
// md43: aktivasyon endpoint'i de stok gibi distId query param'ı destekler
// (backend makeV3Handler zaten geneldi — foundation). Belirtilmezse portföy
// toplamı, verilirse o distribütörün aktivasyon/risk kırılımı döner.
export const getWietnauerAktivasyon = <T = unknown>(
  o: { refresh?: boolean; distId?: number | null } = {},
) => {
  const params = new URLSearchParams();
  if (o.refresh) params.set("refresh", "1");
  if (o.distId != null) params.set("distId", String(o.distId));
  const qs = params.toString();
  return request<T>(`/api/wietnauer/aktivasyon${qs ? `?${qs}` : ""}`);
};
// md43: dist dropdown'u için izinli distribütör listesi — mevcut
// `getAllowedDistributors()` (yukarıda, /api/map/facets'in yanında tanımlı,
// /api/auth/distributors'ı sarar) kullanılır; yeni endpoint eklenmedi.
// İskonto endpoint'i distId (drill-down) + from/to (tarih aralığı) query
// param'ları destekler — UI'daki distribütör dropdown'u ve tarih aralığı
// seçicisinden gelir. Hiçbiri verilmezse portföy toplamı + son 30g/son 12 ay
// varsayılan pencereleri döner.
// md14 (Faz A4): `urunEkGrup` (Kategori, TBLURUNEKGRUP.TXTKOD) — facet
// dropdown'dan (bkz. `getIskontoUrunEkGrupFacets`) gelen kod; verilmezse
// ("Tümü") filtre yok.
export const getWietnauerIskonto = <T = unknown>(
  o: {
    refresh?: boolean;
    distId?: number | null;
    dateFrom?: string | null;
    dateTo?: string | null;
    donem?: string | null;
    urunEkGrup?: string | null;
  } = {},
) => {
  const params = new URLSearchParams();
  if (o.refresh) params.set("refresh", "1");
  if (o.distId != null) params.set("distId", String(o.distId));
  if (o.dateFrom) params.set("from", o.dateFrom);
  if (o.dateTo) params.set("to", o.dateTo);
  // Serbest aralık yoksa preset'i ilet — sunucu anchor'a göre çözer.
  else if (o.donem && o.donem !== "son30g") params.set("donem", o.donem);
  if (o.urunEkGrup) params.set("urunEkGrup", o.urunEkGrup);
  const qs = params.toString();
  return request<T>(`/api/wietnauer/iskonto${qs ? `?${qs}` : ""}`);
};

// md14 (Faz A4): İskonto ekranı Ürün Ek Grup (Kategori) filtre dropdown'u
// için seçenek listesi. Auth ister (oturum yoksa 401), dist-scope gerekmez —
// facet listesi tüm tenant için tektir (`getMapFacets` deseniyle aynı).
export type IskontoUrunEkGrupFacet = { kod: string; ad: string };
export async function getIskontoUrunEkGrupFacets(): Promise<IskontoUrunEkGrupFacet[]> {
  const res = await request<{ facets: IskontoUrunEkGrupFacet[] }>(
    "/api/wietnauer/iskonto/facets/urun-ek-grup",
  );
  return res.facets ?? [];
}
// Madde 10 — segment ekranı 4 kırılıma çıktı (`grupKirilim` yeni alan).
// Tam tip core'dan re-export edilir (bkz. yukarısı, import) — page.tsx artık
// kendi ad-hoc `SegmentSnapshot` tipini değil bunu kullanır.
export type WietnauerSegmentSnapshot = CoreWietnauerSegmentSnapshot;
export const getWietnauerSegment = <T = unknown>(o: DonemOpts = {}) =>
  fetchV3<T>("segment", o);
// `getWietnauerSaha` typed signature aşağıda; jenerik kalmasın diye burada
// kaldırılmıştır.
export const getWietnauerSatis = <T = unknown>(o: DonemOpts = {}) =>
  fetchV3<T>("satis", o);
// Stok endpoint'i distId query param'ı destekler — UI dropdown'undan gelir.
// distId verilmezse portföy toplamı, verilirse o distribütörün kırılımı döner.
// md42: `dateFrom`/`dateTo` (?from&to) — talep/satış hızı penceresi; ikisi de
// verilmezse API varsayılan pencereyi kullanır.
export const getWietnauerStok = <T = unknown>(
  o: {
    refresh?: boolean;
    distId?: number | null;
    dateFrom?: string | null;
    dateTo?: string | null;
    donem?: string | null;
  } = {},
) => {
  const params = new URLSearchParams();
  if (o.refresh) params.set("refresh", "1");
  if (o.distId != null) params.set("distId", String(o.distId));
  if (o.dateFrom) params.set("from", o.dateFrom);
  if (o.dateTo) params.set("to", o.dateTo);
  // Serbest aralık yoksa preset'i ilet — sunucu anchor'a göre çözer.
  else if (o.donem && o.donem !== "son30g") params.set("donem", o.donem);
  const qs = params.toString();
  return request<T>(`/api/wietnauer/stok${qs ? `?${qs}` : ""}`);
};

// -- WIETNAUER / V3 / Dashboard #2 — Satış Performansı -----------------------
// Tipler `packages/core/src/wietnauer-satis.ts` ile aynaya yansıtılır. Snapshot
// JSON üzerinden geldiği için Date alanı yok; tüm tarihler string.

export type SatisDistRow = {
  id: number;
  ad: string;
  region: string | null;
  ciro: number;
  /** md26: son 30g hacim (70cl eşdeğer) */
  hacim: number;
  musteriSayi: number;
  faturaSayi: number;
  ortSepet: number;
  prevCiro: number;
  deltaPct: number;
  rank: number;
};

export type SatisRepRow = {
  id: number;
  ad: string;
  distAd: string | null;
  region: string | null;
  ciro: number;
  /** md21 (faz A4 ek): temsilcinin 70cl hacmi — `ciro`'nun ikizi. */
  hacim: number;
  musteriSayi: number;
  faturaSayi: number;
  ortSepet: number;
  prevCiro: number;
  deltaPct: number;
  rank: number;
};

export type DropSizeRow = {
  id: number;
  ad: string;
  region: string | null;
  ciro: number;
  /** md21 (faz A4 ek): dist toplam hacmi (70cl) — `ciro`'nun ikizi. */
  hacim: number;
  musteriSayi: number;
  dropSize: number;
  /** md21 (faz A4 ek): nokta başına ort. drop hacmi — `dropSize`'ın ikizi. */
  dropSizeHacim: number;
  rank: number;
};

export type NewCustomerRow = {
  distId: number;
  distAd: string;
  region: string | null;
  yeniMusteriSayi: number;
  yeniMusteriCiro: number;
};

export type AvgOrderTrendPoint = {
  ay: string;
  ayBaslangic: string;
  ortSepet: number;
  faturaSayi: number;
  toplamCiro: number;
};

export type WietnauerSatisSnapshot = {
  generatedAt: string;
  demoDate: string | null;
  distLeaderboard: SatisDistRow[];
  repLeaderboard: SatisRepRow[];
  dropSize: DropSizeRow[];
  newCustomers: {
    items: NewCustomerRow[];
    totalYeniMusteri: number;
    totalYeniCiro: number;
  };
  avgOrderTrend: AvgOrderTrendPoint[];
};

// -- WIETNAUER / V3 / Dashboard #8 — Stok Tükenme ---------------------------

export type StockRiskTier = "critical" | "risk" | "watch" | "healthy" | "unknown";

export type DemandPattern = "smooth" | "intermittent" | "erratic" | "lumpy" | "unknown";

export type StockConfidence = "high" | "medium" | "low";

export type LeadTimeSource = "dist-table" | "default";

export type StockDataQuality =
  | "ok"
  | "no-demand"
  | "no-stock-signal"
  | "negative-stock"
  | "turnover-unreliable";

export type WietnauerStockSkuRow = {
  skuId: number;
  skuCode: string;
  skuName: string;
  brand: string | null;
  category: string | null;
  distId: number;
  distName: string;
  region: string | null;
  onHandQty: number;
  soldQty90d: number;
  avgDailyQty: number;
  soldQty180d: number;
  demandDays180: number;
  avgDemandInterval: number | null;
  demandCv2: number | null;
  demandPattern: DemandPattern;
  crostonDailyQty: number;
  trendFactor: number;
  seasonalityFactor: number;
  seasonalityReason: string | null;
  forecastDailyQty: number;
  daysLeft: number | null;
  estimatedStockoutDate: string | null;
  turnover90d: number | null;
  stockStartQty: number;
  stockEndQty: number;
  avgStockQty: number;
  openOrderQty: number;
  inventoryPositionQty: number;
  projectedDaysLeft: number | null;
  projectedStockoutDate: string | null;
  lastInboundDate: string | null;
  lastInboundDays: number | null;
  leadTimeDays: number;
  leadTimeSource: LeadTimeSource;
  safetyStockQty: number;
  reorderPointQty: number;
  reorderGapQty: number;
  stockConfidence: StockConfidence;
  stockConfidenceScore: number;
  netSignalPct: number | null;
  lowConfidence: boolean;
  riskTier: StockRiskTier;
  dataQuality: StockDataQuality;
};

export type WietnauerStockBrandSummary = {
  brand: string;
  skuCount: number;
  criticalCount: number;
  riskCount: number;
  watchCount: number;
  healthyCount: number;
  unknownCount: number;
  totalOnHandQty: number;
  totalSoldQty90d: number;
  avgDaysLeft: number | null;
};

export type WietnauerStockDistributorSummary = {
  distId: number;
  distName: string;
  region: string | null;
  skuCount: number;
  criticalCount: number;
  riskCount: number;
  watchCount: number;
  healthyCount: number;
  unknownCount: number;
  totalOnHandQty: number;
  totalSoldQty90d: number;
};

export type WietnauerStockSnapshot = {
  generatedAt: string;
  demoDate: string | null;
  windowDays: 90;
  /** md42 — uygulanan talep/satış hızı penceresi (`?from&to` verilirse custom). */
  demandRange: {
    custom: boolean;
    from: string | null;
    to: string | null;
    days: number;
  };
  distFilter: {
    distId: number;
    distName: string;
    region: string | null;
  } | null;
  distributors: WietnauerStockDistributorSummary[];
  totals: {
    activeSkuCount: number;
    soldSkuCount90d: number;
    positiveStockSkuCount: number;
    criticalSkuCount: number;
    riskSkuCount: number;
    watchSkuCount: number;
    healthySkuCount: number;
    unknownSkuCount: number;
    negativeStockSkuCount: number;
    noDemandSkuCount: number;
    turnoverComputableSkuCount: number;
    lowConfidenceSkuCount: number;
    lowConfidenceRatePct: number;
    incomingOrderSkuCount: number;
    totalIncomingQty: number;
    leadTimeConfiguredSkuCount: number;
  };
  critical: WietnauerStockSkuRow[];
  items: WietnauerStockSkuRow[];
  brandSummary: WietnauerStockBrandSummary[];
  quality: {
    stockSignalSkuCount: number;
    zeroStockSkuCount: number;
    negativeStockSkuCount: number;
    turnoverUnreliableSkuCount: number;
    incomingOrderSkuCount: number;
    leadTimeConfiguredSkuCount: number;
    snapshotTablesEmpty: boolean;
  };
};

// -- WIETNAUER / V3 / Dashboard #5 — Distribütör & Saha Operasyon -----------
// Tipler `packages/core/src/wietnauer-saha.ts` ile aynaya yansıtılır.

export type SahaVisitDailyRow = {
  gun: string;
  toplam: number;
  rutIci: number;
  rutDisi: number;
};

export type SahaCoverageSegment = {
  segment: string;
  ziyaretEdilen: number;
  aktif: number;
  kapsamaPct: number;
};

export type SahaRepRow = {
  repId: number;
  ad: string;
  distributor: string | null;
  ziyaret: number;
  uniqueMusteri: number;
  /** md41: son 30g fatura kesilen distinct müşteri (aktif müşteri) */
  aktifMusteri: number;
  siparisliZiyaret: number;
  donusumPct: number;
  rutDisiPct: number;
  rank: number;
};

export type SahaConversionRow = {
  tip: "Rut İçi" | "Rut Dışı";
  ziyaret: number;
  siparisli: number;
  faturali: number;
  irsaliyeli: number;
  donusumPct: number;
};

export type SahaDistributorRow = {
  distKod: number;
  distributor: string;
  bolge: string | null;
  aktifTemsilci: number;
  ziyaret: number;
  kapsananMusteri: number;
  donusumPct: number;
  rank: number;
};

export type SahaVisitKpi = {
  son7gZiyaret: number;
  son7gUniqueMusteri: number;
  son7gAktifTemsilci: number;
  son7gDonusumPct: number;
};

export type WietnauerSahaSnapshot = {
  generatedAt: string;
  demoDate: string | null;
  visitDaily: SahaVisitDailyRow[];
  kpi: SahaVisitKpi;
  coverage: {
    totalZiyaretEdilen: number;
    totalAktif: number;
    kapsamaPct: number;
    segments: SahaCoverageSegment[];
  };
  reps: SahaRepRow[];
  conversion: SahaConversionRow[];
  distributors: SahaDistributorRow[];
};

export async function getWietnauerSaha(
  options: DonemOpts = {},
): Promise<WietnauerSahaSnapshot> {
  return request<WietnauerSahaSnapshot>(`/api/wietnauer/saha${donemQuery(options)}`);
}
