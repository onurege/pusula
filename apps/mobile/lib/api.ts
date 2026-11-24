import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

/* ───────────── Yanıt tipleri (brief: API SÖZLEŞMESİ) ───────────── */

export type RepInfo = {
  lngStKod: number;
  ad: string;
  lngDistKod?: number | null;
  /** /login → `dist`, /me → `distAd` (sunucu iki biçimde de dönebilir). */
  dist?: string | null;
  distAd?: string | null;
};

export type UserRole = "st" | "merkez";

export type ManagerProfile = { ad: string };

export type LoginResponse = {
  token: string;
  role: UserRole;
  /** Yalnız ST girişinde. */
  rep?: RepInfo;
  /** Yalnız yönetici (merkez) girişinde. */
  manager?: ManagerProfile;
};

/** Komuta özeti KPI kartı (/api/mobile/manager/komuta). */
export type KpiCard = {
  id: string;
  label: string;
  value: number;
  format: "currency" | "count" | "percent" | "compact" | (string & {});
  unit?: string | null;
  delta?: number | null;
  deltaSub?: string | null;
};

export type ManagerRegion = { bolge: string; ciro: number; deltaPct: number | null; color: string };
export type ManagerTrendPoint = { ay: string; ciro: number };

export type ManagerKomuta = {
  generatedAt: string | null;
  unit: string;
  kpis: KpiCard[];
  bolgeler: ManagerRegion[];
  trend: ManagerTrendPoint[];
};

/** Saha ekibi (/api/mobile/manager/saha). */
export type ManagerSahaRep = {
  repId: number;
  ad: string;
  distributor: string | null;
  ziyaret: number;
  aktifMusteri: number;
  donusumPct: number;
  rutDisiPct: number;
  rank: number;
};

export type ManagerSaha = {
  generatedAt: string | null;
  son7gZiyaret: number;
  son7gAktifTemsilci: number;
  son7gDonusumPct: number;
  kapsamaPct: number;
  kapsananMusteri: number;
  aktifMusteri: number;
  reps: ManagerSahaRep[];
};

/** İstisnalar / öngörü (/api/mobile/manager/foresight). */
export type ForesightCustomer = {
  id: number;
  unvan: string;
  sehir: string | null;
  bolge: string | null;
  sessizGun: number;
  monthlyVolume: number;
};
export type StockConfidence = "high" | "medium" | "low";
export type ForesightSku = {
  skuId: number;
  skuName: string;
  brand: string | null;
  bolge: string | null;
  daysLeft: number | null;
  lostVolume: number;
  confidence: StockConfidence;
};
export type ManagerForesight = {
  generatedAt: string | null;
  volumeUnit: string;
  horizonDays: number;
  baselineMonthlyVolume: number;
  silent: {
    customerCount: number;
    monthlyVolumeLoss: number;
    paretoCount: number;
    topCustomers: ForesightCustomer[];
  };
  stockout: {
    skuCount: number;
    lostVolume: number;
    lowConfidenceShare: number;
    topSkus: ForesightSku[];
  };
};

/** Marka & kanal (/api/mobile/manager/marka). */
export type MarkaShareRow = {
  marka: string;
  ciro: number;
  payPct: number;
  musteriSayi: number;
  stratejik: boolean;
};
export type MarkaPenetrationRow = {
  marka: string;
  penetrasyonPct: number;
  musteriSayi: number;
  stratejik: boolean;
};
export type MarkaMomentumRow = {
  marka: string;
  ciro30: number;
  son30Pay90Pct: number;
  stratejik: boolean;
};
export type ManagerMarka = {
  generatedAt: string | null;
  toplamCiro30: number;
  aktifMusteriToplam: number;
  topMarka: string | null;
  topMarkaPayPct: number;
  stratejikPayPct: number;
  markaSayisi: number;
  share: MarkaShareRow[];
  penetration: MarkaPenetrationRow[];
  momentum: MarkaMomentumRow[];
};

/** Öneri motoru tipleri (reorder / reorder-v2). Bilinmeyen değer ham gösterilir. */
export type SuggestionType = "gecikmis" | "winback" | "caprazSatis" | (string & {});

export type RouteStop = {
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
  /** Rota ucu henüz dönmüyor (brief: opsiyonel). Gelirse kartta rozet olarak gösterilir. */
  oneriTipi?: SuggestionType | null;
};

export type RouteToday = {
  stops: RouteStop[];
  planli: number;
  tamamlanan: number | null;
};

export type Suggestion = {
  tip: SuggestionType;
  urunAd: string | null;
  detay: string | null;
};

export type RecentOrder = {
  tarih: string | null;
  tutar: number;
  kalemSayisi: number;
};

export type Customer360 = {
  lngMusteriKod: number | null;
  unvan: string;
  adres: string | null;
  lat: number | null;
  lng: number | null;
  ytdCiro: number;
  sonSiparis: string | null;
  sonZiyaret: string | null;
  bakiye: number | null;
  /** Son siparişten bu yana gün + gecikmiş ürün sayısı. */
  sonSiparisGun: number | null;
  gecikmisUrunSayisi: number;
  sonSiparisler: RecentOrder[];
  oneriler: Suggestion[];
};

/** Çok-DB kurulumunda giriş öncesi seçilebilir veritabanı (GET /api/auth/databases). */
export type DatabaseOption = { id: string; label: string };

/** Demo girişte temsilci listesi (sunucu ALLOW_ST_DEMO_LOGIN kapalıysa null döner). */
export type DemoRep = { lngStKod: number; ad: string; lngDistKod?: number | null };

/** Yakındaki rut-dışı müşteri (GET /api/mobile/nearby). */
export type NearbyOneriTipi = "yeni" | "winback" | null;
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
  oneriTipi: NearbyOneriTipi;
  oneriDetay: string | null;
};
export type NearbyResult = {
  merkez: { lat: number; lng: number };
  radiusKm: number;
  musteriler: NearbyCustomer[];
};

/** Performansım KPI'ları (GET /api/mobile/performance). */
export type RepPerformance = {
  gunlukCiro: number;
  /** Bugün / bu ay kesilen sipariş (adet + net tutar). */
  gunlukSiparis: { adet: number; tutar: number };
  aylikSiparis: { adet: number; tutar: number };
  aylikCiro: number;
  gecenAyAyniDonemCiro: number;
  /** Aylık ciro trendi (%); baz dönem yoksa null. */
  ciroTrendPct: number | null;
  bugunZiyaret: { planlanan: number; tamamlanan: number };
  aylikZiyaret: number;
  kapsama: { ziyaretEdilen: number; aktifMusteri: number; oranPct: number | null };
};

export type LoginInput = (
  | { username: string; password: string }
  | { lngStKod: number }
) & { dbId?: string };

/* ───────────── Yapılandırma ───────────── */

const DEFAULT_PORT = 8080;

/** EXPO_PUBLIC_API_URL > Metro ana makine IP'si (gerçek cihaz) > localhost. */
export function getApiBase(): string {
  const fromEnv = process.env.EXPO_PUBLIC_API_URL;
  if (fromEnv) return fromEnv.replace(/\/+$/, "");

  const hostUri = Constants.expoConfig?.hostUri; // "192.168.1.10:8081"
  const host = hostUri?.split(":")[0];
  if (host) return `http://${host}:${DEFAULT_PORT}`;

  return `http://localhost:${DEFAULT_PORT}`;
}

/* ───────────── Token saklama ───────────── */

const TOKEN_KEY = "insider.saha.token";
const ROLE_KEY = "insider.saha.role";

// SecureStore web'de yok → web önizlemede localStorage.
const isWeb = Platform.OS === "web";

export async function loadToken(): Promise<string | null> {
  if (isWeb) return globalThis.localStorage?.getItem(TOKEN_KEY) ?? null;
  return SecureStore.getItemAsync(TOKEN_KEY);
}

export async function saveToken(token: string): Promise<void> {
  if (isWeb) return globalThis.localStorage?.setItem(TOKEN_KEY, token);
  await SecureStore.setItemAsync(TOKEN_KEY, token);
}

export async function clearToken(): Promise<void> {
  if (isWeb) return globalThis.localStorage?.removeItem(TOKEN_KEY);
  await SecureStore.deleteItemAsync(TOKEN_KEY);
}

/** Rol token'la birlikte saklanır → açılışta doğru /me ucu çağrılır. */
export async function loadRole(): Promise<UserRole | null> {
  const raw = isWeb
    ? (globalThis.localStorage?.getItem(ROLE_KEY) ?? null)
    : await SecureStore.getItemAsync(ROLE_KEY);
  return raw === "merkez" ? "merkez" : raw === "st" ? "st" : null;
}

export async function saveRole(role: UserRole): Promise<void> {
  if (isWeb) return globalThis.localStorage?.setItem(ROLE_KEY, role);
  await SecureStore.setItemAsync(ROLE_KEY, role);
}

export async function clearRole(): Promise<void> {
  if (isWeb) return globalThis.localStorage?.removeItem(ROLE_KEY);
  await SecureStore.deleteItemAsync(ROLE_KEY);
}

/* ───────────── Fetch yardımcısı ───────────── */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let authToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

/** 401 geldiğinde oturum katmanı çıkış yapsın diye. */
export function setUnauthorizedHandler(handler: (() => void) | null) {
  onUnauthorized = handler;
}

const REQUEST_TIMEOUT_MS = 20_000;

async function request<T>(
  path: string,
  init: { method?: "GET" | "POST"; body?: unknown; auth?: boolean } = {},
): Promise<T> {
  const { method = "GET", body, auth = true } = init;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(`${getApiBase()}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(auth && authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    if (!res.ok) {
      if (res.status === 401 && auth) onUnauthorized?.();
      throw new ApiError(await readErrorMessage(res), res.status);
    }
    return (await res.json()) as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof Error && e.name === "AbortError") {
      throw new ApiError("Sunucu zamanında yanıt vermedi.", 0);
    }
    throw new ApiError("Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.", 0);
  } finally {
    clearTimeout(timer);
  }
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown; message?: unknown };
    const msg = data.error ?? data.message;
    if (typeof msg === "string" && msg) return msg;
  } catch {
    /* gövde JSON değil */
  }
  if (res.status === 401) return "Oturum geçersiz veya kullanıcı bilgileri hatalı.";
  if (res.status === 403) return "Bu işlem için yetkiniz yok.";
  return `Beklenmeyen hata (${res.status}).`;
}

/* ───────────── Uç noktalar ───────────── */

function normalizeRepFromLogin(raw: unknown): RepInfo {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    lngStKod: num(o.lngStKod),
    ad: strOrNull(o.ad) ?? "",
    lngDistKod: numOrNull(o.lngDistKod),
    dist: strOrNull(o.dist),
  };
}

function normalizeLogin(raw: unknown): LoginResponse {
  const o = (raw ?? {}) as Record<string, unknown>;
  const token = strOrNull(o.token) ?? "";
  const role: UserRole = o.role === "merkez" ? "merkez" : "st";
  const manager = o.manager
    ? { ad: strOrNull((o.manager as Record<string, unknown>).ad) ?? "Yönetici" }
    : undefined;
  const rep = o.rep ? normalizeRepFromLogin(o.rep) : undefined;
  return { token, role, rep, manager };
}

function normalizeKpi(raw: unknown): KpiCard {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    id: strOrNull(o.id) ?? "",
    label: strOrNull(o.label) ?? "",
    value: num(o.value),
    format: (strOrNull(o.format) ?? "compact") as KpiCard["format"],
    unit: strOrNull(o.unit),
    delta: numOrNull(o.delta),
    deltaSub: strOrNull(o.deltaSub),
  };
}

function normalizeManagerKomuta(raw: unknown): ManagerKomuta {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    generatedAt: strOrNull(o.generatedAt),
    unit: strOrNull(o.unit) ?? "tl",
    kpis: Array.isArray(o.kpis) ? o.kpis.map(normalizeKpi) : [],
    bolgeler: Array.isArray(o.bolgeler)
      ? o.bolgeler.map((b) => {
          const r = (b ?? {}) as Record<string, unknown>;
          return {
            bolge: strOrNull(r.bolge) ?? "",
            ciro: num(r.ciro),
            deltaPct: numOrNull(r.deltaPct),
            color: strOrNull(r.color) ?? "#888888",
          };
        })
      : [],
    trend: Array.isArray(o.trend)
      ? o.trend.map((t) => {
          const r = (t ?? {}) as Record<string, unknown>;
          return { ay: strOrNull(r.ay) ?? "", ciro: num(r.ciro) };
        })
      : [],
  };
}

function normalizeManagerSaha(raw: unknown): ManagerSaha {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    generatedAt: strOrNull(o.generatedAt),
    son7gZiyaret: num(o.son7gZiyaret),
    son7gAktifTemsilci: num(o.son7gAktifTemsilci),
    son7gDonusumPct: num(o.son7gDonusumPct),
    kapsamaPct: num(o.kapsamaPct),
    kapsananMusteri: num(o.kapsananMusteri),
    aktifMusteri: num(o.aktifMusteri),
    reps: Array.isArray(o.reps)
      ? o.reps.map((rep) => {
          const r = (rep ?? {}) as Record<string, unknown>;
          return {
            repId: num(r.repId),
            ad: strOrNull(r.ad) ?? "—",
            distributor: strOrNull(r.distributor),
            ziyaret: num(r.ziyaret),
            aktifMusteri: num(r.aktifMusteri),
            donusumPct: num(r.donusumPct),
            rutDisiPct: num(r.rutDisiPct),
            rank: num(r.rank),
          };
        })
      : [],
  };
}

function normalizeManagerForesight(raw: unknown): ManagerForesight {
  const o = (raw ?? {}) as Record<string, unknown>;
  const silent = (o.silent ?? {}) as Record<string, unknown>;
  const stockout = (o.stockout ?? {}) as Record<string, unknown>;
  const conf = (v: unknown): StockConfidence =>
    v === "high" || v === "medium" || v === "low" ? v : "low";
  return {
    generatedAt: strOrNull(o.generatedAt),
    volumeUnit: strOrNull(o.volumeUnit) ?? "",
    horizonDays: num(o.horizonDays),
    baselineMonthlyVolume: num(o.baselineMonthlyVolume),
    silent: {
      customerCount: num(silent.customerCount),
      monthlyVolumeLoss: num(silent.monthlyVolumeLoss),
      paretoCount: num(silent.paretoCount),
      topCustomers: Array.isArray(silent.topCustomers)
        ? silent.topCustomers.map((c) => {
            const r = (c ?? {}) as Record<string, unknown>;
            return {
              id: num(r.id),
              unvan: strOrNull(r.unvan) ?? "(İsimsiz müşteri)",
              sehir: strOrNull(r.sehir),
              bolge: strOrNull(r.bolge),
              sessizGun: num(r.sessizGun),
              monthlyVolume: num(r.monthlyVolume),
            };
          })
        : [],
    },
    stockout: {
      skuCount: num(stockout.skuCount),
      lostVolume: num(stockout.lostVolume),
      lowConfidenceShare: num(stockout.lowConfidenceShare),
      topSkus: Array.isArray(stockout.topSkus)
        ? stockout.topSkus.map((s) => {
            const r = (s ?? {}) as Record<string, unknown>;
            return {
              skuId: num(r.skuId),
              skuName: strOrNull(r.skuName) ?? "—",
              brand: strOrNull(r.brand),
              bolge: strOrNull(r.bolge),
              daysLeft: numOrNull(r.daysLeft),
              lostVolume: num(r.lostVolume),
              confidence: conf(r.confidence),
            };
          })
        : [],
    },
  };
}

function normalizeManagerMarka(raw: unknown): ManagerMarka {
  const o = (raw ?? {}) as Record<string, unknown>;
  const share = Array.isArray(o.share)
    ? o.share.map((s) => {
        const r = (s ?? {}) as Record<string, unknown>;
        return {
          marka: strOrNull(r.marka) ?? "—",
          ciro: num(r.ciro),
          payPct: num(r.payPct),
          musteriSayi: num(r.musteriSayi),
          stratejik: r.stratejik === true,
        };
      })
    : [];
  const penetration = Array.isArray(o.penetration)
    ? o.penetration.map((p) => {
        const r = (p ?? {}) as Record<string, unknown>;
        return {
          marka: strOrNull(r.marka) ?? "—",
          penetrasyonPct: num(r.penetrasyonPct),
          musteriSayi: num(r.musteriSayi),
          stratejik: r.stratejik === true,
        };
      })
    : [];
  const momentum = Array.isArray(o.momentum)
    ? o.momentum.map((m) => {
        const r = (m ?? {}) as Record<string, unknown>;
        return {
          marka: strOrNull(r.marka) ?? "—",
          ciro30: num(r.ciro30),
          son30Pay90Pct: num(r.son30Pay90Pct),
          stratejik: r.stratejik === true,
        };
      })
    : [];
  return {
    generatedAt: strOrNull(o.generatedAt),
    toplamCiro30: num(o.toplamCiro30),
    aktifMusteriToplam: num(o.aktifMusteriToplam),
    topMarka: strOrNull(o.topMarka),
    topMarkaPayPct: num(o.topMarkaPayPct),
    stratejikPayPct: num(o.stratejikPayPct),
    markaSayisi: num(o.markaSayisi),
    share,
    penetration,
    momentum,
  };
}

export const api = {
  login: (input: LoginInput) =>
    request<unknown>("/api/mobile/login", { method: "POST", body: input, auth: false }).then(
      normalizeLogin,
    ),

  me: () => request<RepInfo | { rep: RepInfo }>("/api/mobile/me").then(unwrapRep),

  /** Yönetici (merkez) profili — açılışta saklı merkez token'ı doğrular. */
  managerMe: () =>
    request<{ manager: ManagerProfile }>("/api/mobile/manager/me").then((r) => r.manager),

  /** Komuta özeti (merkez). `distId` → bölgeye drill-down; `unit` → tl|9le. */
  managerKomuta: (distId?: number, unit?: "tl" | "9le") => {
    const qs = [
      distId !== undefined ? `distId=${encodeURIComponent(distId)}` : "",
      unit ? `unit=${encodeURIComponent(unit)}` : "",
    ]
      .filter(Boolean)
      .join("&");
    return request<unknown>(`/api/mobile/manager/komuta${qs ? `?${qs}` : ""}`).then(
      normalizeManagerKomuta,
    );
  },

  /** Saha ekibi performansı (merkez). `distId` → bölgeye drill-down. */
  managerSaha: (distId?: number) =>
    request<unknown>(
      `/api/mobile/manager/saha${distId !== undefined ? `?distId=${encodeURIComponent(distId)}` : ""}`,
    ).then(normalizeManagerSaha),

  /** İstisnalar / öngörü (merkez): sessiz müşteri + stok-tükenme riski. `distId` → drill-down. */
  managerForesight: (distId?: number) =>
    request<unknown>(
      `/api/mobile/manager/foresight${distId !== undefined ? `?distId=${encodeURIComponent(distId)}` : ""}`,
    ).then(normalizeManagerForesight),

  /** Marka & kanal (merkez): portföy payı + penetrasyon + ivme. `distId` → drill-down. */
  managerMarka: (distId?: number) =>
    request<unknown>(
      `/api/mobile/manager/marka${distId !== undefined ? `?distId=${encodeURIComponent(distId)}` : ""}`,
    ).then(normalizeManagerMarka),

  routeToday: () => request<unknown>("/api/mobile/route/today").then(normalizeRoute),

  customer: (id: number | string) =>
    request<unknown>(`/api/mobile/customer/${encodeURIComponent(String(id))}`).then(
      normalizeCustomer,
    ),

  /** Yakındaki rut-dışı müşteriler (GPS). `r` = yarıçap (km, varsayılan sunucuda 2). */
  nearby: (lat: number, lng: number, r?: number) =>
    request<unknown>(
      `/api/mobile/nearby?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}` +
        (r !== undefined ? `&r=${encodeURIComponent(r)}` : ""),
    ).then(normalizeNearby),

  /** Temsilcinin kendi performans KPI'ları. */
  performance: () => request<unknown>("/api/mobile/performance").then(normalizePerformance),

  /** Sunucuda kapalıysa (404) null döner; giriş ekranı elle koda düşer. */
  demoReps: (dbId?: string) =>
    request<DemoRep[] | { reps: DemoRep[] }>(
      `/api/mobile/demo-reps${dbId ? `?dbId=${encodeURIComponent(dbId)}` : ""}`,
      { auth: false },
    )
      .then((r) => (Array.isArray(r) ? r : r.reps))
      .catch(() => null),

  /** Tek-DB kurulumda boş dizi → giriş ekranı seçiciyi gizler. */
  databases: () =>
    request<{ databases: DatabaseOption[] }>("/api/auth/databases", { auth: false })
      .then((r) => r.databases)
      .catch(() => [] as DatabaseOption[]),
};

/* ───────────── Savunmacı normalizasyon ─────────────
 * Sözleşme brief'te gevşek tanımlı (dizi + özet). Hem {stops|items|rota, planli}
 * hem de çıplak dizi kabul edilir; eksik alanlar güvenli varsayılana düşer. */

function unwrapRep(r: RepInfo | { rep: RepInfo }): RepInfo {
  return "rep" in r ? r.rep : r;
}

function num(v: unknown): number {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function normalizeStop(raw: Record<string, unknown>): RouteStop {
  return {
    lngMusteriKod: num(raw.lngMusteriKod),
    unvan: strOrNull(raw.unvan) ?? "(İsimsiz müşteri)",
    adres: strOrNull(raw.adres),
    lat: numOrNull(raw.lat),
    lng: numOrNull(raw.lng),
    ziyaretSira: numOrNull(raw.ziyaretSira),
    sonSiparis: strOrNull(raw.sonSiparis),
    sonZiyaret: strOrNull(raw.sonZiyaret),
    ytdCiro: num(raw.ytdCiro),
    bugunZiyaretEdildi: raw.bugunZiyaretEdildi === true,
    oneriTipi: strOrNull(raw.oneriTipi),
  };
}

function normalizeRoute(raw: unknown): RouteToday {
  const obj = (Array.isArray(raw) ? { stops: raw } : (raw ?? {})) as Record<string, unknown>;
  const list = [obj.stops, obj.items, obj.rota, obj.musteriler].find(Array.isArray) as
    | Record<string, unknown>[]
    | undefined;
  const stops = (list ?? []).map(normalizeStop);
  return {
    stops,
    planli: obj.planli === undefined ? stops.length : num(obj.planli),
    tamamlanan: numOrNull(obj.tamamlanan),
  };
}

function normalizeSuggestion(raw: unknown): Suggestion {
  if (typeof raw === "string") return { tip: raw, urunAd: null, detay: null };
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    tip: strOrNull(o.tip) ?? "oneri",
    urunAd: strOrNull(o.urunAd),
    detay: strOrNull(o.detay),
  };
}

function normalizeRecentOrder(raw: unknown): RecentOrder {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    tarih: strOrNull(o.tarih),
    tutar: num(o.tutar),
    kalemSayisi: num(o.kalemSayisi),
  };
}

function normalizeCustomer(raw: unknown): Customer360 {
  const o = (raw ?? {}) as Record<string, unknown>;
  const gecikme = (o.gecikme ?? {}) as Record<string, unknown>;
  return {
    lngMusteriKod: numOrNull(o.lngMusteriKod),
    unvan: strOrNull(o.unvan) ?? "(İsimsiz müşteri)",
    adres: strOrNull(o.adres),
    lat: numOrNull(o.lat),
    lng: numOrNull(o.lng),
    ytdCiro: num(o.ytdCiro),
    sonSiparis: strOrNull(o.sonSiparis),
    sonZiyaret: strOrNull(o.sonZiyaret),
    bakiye: numOrNull(o.bakiye),
    sonSiparisGun: numOrNull(gecikme.sonSiparisGun),
    gecikmisUrunSayisi: num(gecikme.gecikmisUrunSayisi),
    sonSiparisler: Array.isArray(o.sonSiparisler) ? o.sonSiparisler.map(normalizeRecentOrder) : [],
    oneriler: Array.isArray(o.oneriler) ? o.oneriler.map(normalizeSuggestion) : [],
  };
}

function normalizeNearbyCustomer(raw: Record<string, unknown>): NearbyCustomer {
  const tip = strOrNull(raw.oneriTipi);
  return {
    lngMusteriKod: num(raw.lngMusteriKod),
    unvan: strOrNull(raw.unvan) ?? "(İsimsiz müşteri)",
    adres: strOrNull(raw.adres),
    lat: numOrNull(raw.lat),
    lng: numOrNull(raw.lng),
    mesafeKm: num(raw.mesafeKm),
    sonSiparis: strOrNull(raw.sonSiparis),
    sonZiyaret: strOrNull(raw.sonZiyaret),
    ytdCiro: num(raw.ytdCiro),
    oneriTipi: tip === "yeni" || tip === "winback" ? tip : null,
    oneriDetay: strOrNull(raw.oneriDetay),
  };
}

function normalizeNearby(raw: unknown): NearbyResult {
  const o = (raw ?? {}) as Record<string, unknown>;
  const merkez = (o.merkez ?? {}) as Record<string, unknown>;
  const list = Array.isArray(o.musteriler) ? o.musteriler : [];
  return {
    merkez: { lat: num(merkez.lat), lng: num(merkez.lng) },
    radiusKm: num(o.radiusKm),
    musteriler: list.map((x) => normalizeNearbyCustomer((x ?? {}) as Record<string, unknown>)),
  };
}

function normalizePerformance(raw: unknown): RepPerformance {
  const o = (raw ?? {}) as Record<string, unknown>;
  const ziyaret = (o.bugunZiyaret ?? {}) as Record<string, unknown>;
  const kapsama = (o.kapsama ?? {}) as Record<string, unknown>;
  const gunSip = (o.gunlukSiparis ?? {}) as Record<string, unknown>;
  const aySip = (o.aylikSiparis ?? {}) as Record<string, unknown>;
  return {
    gunlukCiro: num(o.gunlukCiro),
    gunlukSiparis: { adet: num(gunSip.adet), tutar: num(gunSip.tutar) },
    aylikSiparis: { adet: num(aySip.adet), tutar: num(aySip.tutar) },
    aylikCiro: num(o.aylikCiro),
    gecenAyAyniDonemCiro: num(o.gecenAyAyniDonemCiro),
    ciroTrendPct: numOrNull(o.ciroTrendPct),
    bugunZiyaret: { planlanan: num(ziyaret.planlanan), tamamlanan: num(ziyaret.tamamlanan) },
    aylikZiyaret: num(o.aylikZiyaret),
    kapsama: {
      ziyaretEdilen: num(kapsama.ziyaretEdilen),
      aktifMusteri: num(kapsama.aktifMusteri),
      oranPct: numOrNull(kapsama.oranPct),
    },
  };
}
