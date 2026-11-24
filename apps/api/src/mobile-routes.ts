/**
 * `/api/mobile/*` — Saha Asistanı uçları (salt-okunur, ST-scope).
 *
 * Kayıt sırası KRİTİK: `server.ts` bu alt-uygulamayı GLOBAL AUTH GUARD'dan
 * SONRA bağlar; böylece `login` + `demo-reps` dışındaki uçlar guard'dan
 * geçerli oturumla gelir (bkz. `PUBLIC_ROUTES`). Bu dosya yine de her uçta
 * `st` rolü + `lngStKod` zorunlu kılar (savunma derinliği, 401).
 *
 * ST-scope: `lngStKod` YALNIZ doğrulanmış JWT oturumundan gelir; hiçbir uç
 * client'tan temsilci kodu almaz (demo-login hariç, o da bayrak arkasında).
 * Başka repin müşterisi → `StScopeError` → 403 (`mobile.ts` içinde zorlanır).
 *
 * Bağımlılıklar (token çıkarma, IP, rate-limit) `server.ts`'ten ENJEKTE edilir:
 * `server.ts` import edilince TCP portu dinlemeye başlar, bu yüzden geri
 * import dairesel ve yan-etkili olurdu (bkz. `reorder-route.ts`).
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  authenticateStDemo,
  authenticateUser,
  authenticateUserST,
  getCustomer360,
  getManagerForesight,
  getManagerKomuta,
  getManagerMarka,
  getManagerSaha,
  getNearbyOffRoute,
  getRepInfo,
  getRepPerformance,
  getTenantConfig,
  getTodayRoute,
  isStDemoLoginAllowed,
  listSelectableDatabases,
  listStDemoReps,
  resolveTenantScope,
  runWithDbId,
  scopeSingleDistId,
  signSession,
  StScopeError,
  verifySession,
  type UserSession,
} from "@enroute/core";

export type MobileRouteDeps = {
  tokenFromRequest: (c: Context) => string | null;
  clientIp: (c: Context) => string;
  isRateLimited: (bucketPrefix: string, ip: string, maxRequests: number) => boolean;
  recordRateLimitHit: (bucketPrefix: string, ip: string, windowMs: number) => void;
  loginRateLimit: number;
  rateLimitWindowMs: number;
};

const LOGIN_BUCKET = "mobile-login";

const LoginBody = z.object({
  username: z.string().optional(),
  password: z.string().optional(),
  lngStKod: z.number().int().optional(),
  dbId: z.string().optional(),
});
type LoginBody = z.infer<typeof LoginBody>;

type StSession = UserSession & { lngStKod: number };

function isStSession(session: UserSession | null): session is StSession {
  return session !== null && session.role === "st" && Number.isInteger(session.lngStKod);
}

/** Geçerli temsilci oturumu; yoksa null (çağıran 401 döner). */
async function stSessionFromRequest(c: Context, deps: MobileRouteDeps): Promise<StSession | null> {
  const session = await verifySession(deps.tokenFromRequest(c));
  return isStSession(session) ? session : null;
}

/**
 * Çok-DB kurulumunda login'de seçilen DB'yi allowlist'e karşı çözer.
 * Tek-DB tenant'ta `dbId` yok sayılır. `null` = geçersiz/eksik seçim.
 */
function resolveLoginDbId(requestedDbId: string | undefined): { dbId: string | undefined } | null {
  const selectable = listSelectableDatabases();
  if (selectable.length === 0) return { dbId: undefined };
  const wanted = requestedDbId?.trim() ?? "";
  return selectable.some((database) => database.id === wanted) ? { dbId: wanted } : null;
}

function authenticateRep(body: LoginBody): Promise<UserSession | null> {
  const username = body.username?.trim() ?? "";
  if (username && body.password) return authenticateUserST(username, body.password);
  if (body.lngStKod !== undefined) return authenticateStDemo(body.lngStKod);
  return Promise.resolve(null);
}

function parseNonNegativeInteger(raw: string | undefined): number | null {
  return raw !== undefined && /^\d{1,12}$/.test(raw) ? Number(raw) : null;
}

/** Sonlu ondalık koordinat/yarıçap parametresi; değilse null. */
function parseFloatParam(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

const DEFAULT_NEARBY_RADIUS_KM = 2;

function serverError(c: Context, label: string, error: unknown) {
  console.error(`[${label}] failed:`, error);
  return c.json({ error: "İstek şu an işlenemiyor" }, 500);
}

export function createMobileRoutes(deps: MobileRouteDeps): Hono {
  const routes = new Hono();

  routes.post("/login", async (c) => {
    try {
      const ip = deps.clientIp(c);
      if (deps.isRateLimited(LOGIN_BUCKET, ip, deps.loginRateLimit)) {
        return c.json({ error: "Çok fazla başarısız deneme. Lütfen bir dakika sonra tekrar deneyin." }, 429);
      }
      const parsed = LoginBody.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "Geçersiz istek gövdesi" }, 400);

      const selection = resolveLoginDbId(parsed.data.dbId);
      if (!selection) return c.json({ error: "Geçersiz veya eksik veritabanı seçimi." }, 400);

      const outcome = await runWithDbId(selection.dbId, async () => {
        const stUser = await authenticateRep(parsed.data);
        if (isStSession(stUser)) {
          stUser.dbId = selection.dbId;
          const rep = await getRepInfo(stUser.lngStKod);
          return rep ? { kind: "st" as const, user: stUser, rep } : null;
        }
        // Yönetici (merkez) yolu — yalnız kullanıcı adı + şifre ile; ST/demo
        // çözülemezse denenir. Şimdilik yalnız merkez rolü mobil raporlamaya girer.
        const username = parsed.data.username?.trim() ?? "";
        if (username && parsed.data.password) {
          const manager = await authenticateUser(username, parsed.data.password);
          if (manager && manager.role === "merkez") {
            manager.dbId = selection.dbId;
            return { kind: "manager" as const, user: manager };
          }
        }
        return null;
      });
      if (!outcome) {
        deps.recordRateLimitHit(LOGIN_BUCKET, ip, deps.rateLimitWindowMs);
        return c.json({ error: "Geçersiz kullanıcı adı veya şifre" }, 401);
      }

      const token = await signSession(outcome.user);
      if (outcome.kind === "st") {
        const { rep } = outcome;
        return c.json({
          token,
          role: "st",
          rep: { lngStKod: rep.lngStKod, ad: rep.ad, lngDistKod: rep.lngDistKod, dist: rep.distAd },
        });
      }
      return c.json({
        token,
        role: "merkez",
        manager: { ad: outcome.user.displayName ?? outcome.user.username },
      });
    } catch (error) {
      return serverError(c, "/api/mobile/login", error);
    }
  });

  // Demo giriş ekranı için temsilci seçici — yalnız ALLOW_ST_DEMO_LOGIN=1 iken var.
  routes.get("/demo-reps", async (c) => {
    if (!isStDemoLoginAllowed()) return c.json({ error: "Bulunamadı" }, 404);
    try {
      const selection = resolveLoginDbId(c.req.query("dbId"));
      if (!selection) return c.json({ error: "Geçersiz veya eksik veritabanı seçimi." }, 400);
      return c.json({ reps: await runWithDbId(selection.dbId, () => listStDemoReps()) });
    } catch (error) {
      return serverError(c, "/api/mobile/demo-reps", error);
    }
  });

  routes.get("/me", async (c) => {
    const session = await stSessionFromRequest(c, deps);
    if (!session) return c.json({ error: "Oturum gerekli" }, 401);
    try {
      const rep = await getRepInfo(session.lngStKod);
      if (!rep) return c.json({ error: "Oturum gerekli" }, 401);
      return c.json({ rep });
    } catch (error) {
      return serverError(c, "/api/mobile/me", error);
    }
  });

  routes.get("/route/today", async (c) => {
    const session = await stSessionFromRequest(c, deps);
    if (!session) return c.json({ error: "Oturum gerekli" }, 401);

    const rawServiceDay = c.req.query("serviceDay");
    const serviceDay = parseNonNegativeInteger(rawServiceDay) ?? undefined;
    if (rawServiceDay !== undefined && serviceDay === undefined) {
      return c.json({ error: "serviceDay geçersiz" }, 400);
    }
    try {
      return c.json(await getTodayRoute(session.lngStKod, { serviceDay }));
    } catch (error) {
      return serverError(c, "/api/mobile/route/today", error);
    }
  });

  // Performansım — temsilcinin kendi KPI'ları (ciro / ziyaret / kapsama).
  routes.get("/performance", async (c) => {
    const session = await stSessionFromRequest(c, deps);
    if (!session) return c.json({ error: "Oturum gerekli" }, 401);
    try {
      return c.json(await getRepPerformance(session.lngStKod));
    } catch (error) {
      return serverError(c, "/api/mobile/performance", error);
    }
  });

  // Yakındaki rut-dışı müşteriler — temsilcinin bölgesinde, konuma yakın, rutta olmayan.
  routes.get("/nearby", async (c) => {
    const session = await stSessionFromRequest(c, deps);
    if (!session) return c.json({ error: "Oturum gerekli" }, 401);
    const distKod = session.lngDistKod;
    if (typeof distKod !== "number" || !Number.isInteger(distKod)) {
      return c.json({ error: "Bölge bilgisi yok" }, 403);
    }
    const lat = parseFloatParam(c.req.query("lat"));
    const lng = parseFloatParam(c.req.query("lng"));
    if (lat === null || lng === null || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return c.json({ error: "Geçerli konum (lat, lng) gerekli" }, 400);
    }
    const radiusKm = parseFloatParam(c.req.query("r")) ?? DEFAULT_NEARBY_RADIUS_KM;
    try {
      return c.json(await getNearbyOffRoute(session.lngStKod, distKod, lat, lng, radiusKm));
    } catch (error) {
      return serverError(c, "/api/mobile/nearby", error);
    }
  });

  routes.get("/customer/:id", async (c) => {
    const session = await stSessionFromRequest(c, deps);
    if (!session) return c.json({ error: "Oturum gerekli" }, 401);

    const customerCode = parseNonNegativeInteger(c.req.param("id"));
    if (customerCode === null) return c.json({ error: "Geçersiz müşteri kodu" }, 400);
    try {
      // repDistKod → "yakındaki rut-dışı" müşterilerin 360'ı da açılabilsin (bölge kapsamı).
      return c.json(await getCustomer360(session.lngStKod, customerCode, session.lngDistKod));
    } catch (error) {
      if (error instanceof StScopeError) {
        console.warn(`[audit] /api/mobile/customer 403 — lngStKod=${session.lngStKod} musteri=${customerCode}`);
        return c.json({ error: "Bu müşteriye erişim yetkiniz yok" }, 403);
      }
      return serverError(c, "/api/mobile/customer", error);
    }
  });

  // -------------------------------------------------------------------------
  // Yönetici (merkez) modu — bölge-scope'lu raporlama (dashboard'un mobil hali)
  // -------------------------------------------------------------------------

  /** Geçerli merkez oturumu; yoksa null (çağıran 403 döner). Erişim politikası
   *  şimdilik merkez-only (bkz. server.ts scopeFromRequest — aynı kural). */
  async function managerSessionFromRequest(c: Context): Promise<UserSession | null> {
    const session = await verifySession(deps.tokenFromRequest(c));
    return session && session.role === "merkez" ? session : null;
  }

  routes.get("/manager/me", async (c) => {
    const session = await managerSessionFromRequest(c);
    if (!session) return c.json({ error: "Yönetici oturumu gerekli" }, 403);
    return c.json({ manager: { ad: session.displayName ?? session.username, role: session.role } });
  });

  routes.get("/manager/komuta", async (c) => {
    const session = await managerSessionFromRequest(c);
    if (!session) return c.json({ error: "Yönetici oturumu gerekli" }, 403);
    try {
      const requestedDistId = parseNonNegativeInteger(c.req.query("distId"));
      const scope = resolveTenantScope(session, requestedDistId ?? null);
      const unit = c.req.query("unit") === "9le" ? ("9le" as const) : ("tl" as const);
      const data = await runWithDbId(session.dbId, () =>
        getManagerKomuta(
          { distKods: scope.distKods, cities: scope.cities },
          { unit, distId: scopeSingleDistId(scope) },
        ),
      );
      return c.json(data);
    } catch (error) {
      return serverError(c, "/api/mobile/manager/komuta", error);
    }
  });

  routes.get("/manager/saha", async (c) => {
    const session = await managerSessionFromRequest(c);
    if (!session) return c.json({ error: "Yönetici oturumu gerekli" }, 403);
    try {
      const requestedDistId = parseNonNegativeInteger(c.req.query("distId"));
      const scope = resolveTenantScope(session, requestedDistId ?? null);
      const data = await runWithDbId(session.dbId, () =>
        getManagerSaha(
          { distKods: scope.distKods, cities: scope.cities },
          { distId: scopeSingleDistId(scope) },
        ),
      );
      return c.json(data);
    } catch (error) {
      return serverError(c, "/api/mobile/manager/saha", error);
    }
  });

  routes.get("/manager/foresight", async (c) => {
    const session = await managerSessionFromRequest(c);
    if (!session) return c.json({ error: "Yönetici oturumu gerekli" }, 403);
    try {
      const requestedDistId = parseNonNegativeInteger(c.req.query("distId"));
      const scope = resolveTenantScope(session, requestedDistId ?? null);
      const data = await runWithDbId(session.dbId, () =>
        getManagerForesight(
          { distKods: scope.distKods, cities: scope.cities },
          { distId: scopeSingleDistId(scope) },
        ),
      );
      return c.json(data);
    } catch (error) {
      return serverError(c, "/api/mobile/manager/foresight", error);
    }
  });

  routes.get("/manager/marka", async (c) => {
    const session = await managerSessionFromRequest(c);
    if (!session) return c.json({ error: "Yönetici oturumu gerekli" }, 403);
    try {
      const requestedDistId = parseNonNegativeInteger(c.req.query("distId"));
      const scope = resolveTenantScope(session, requestedDistId ?? null);
      // Stratejik markalar tenant config'ten (süreç-global TENANT); dashboard'un
      // /api/wietnauer/marka handler'ıyla aynı kaynak.
      const strategicBrands = getTenantConfig().strategicBrands ?? [];
      const data = await runWithDbId(session.dbId, () =>
        getManagerMarka(
          { distKods: scope.distKods, cities: scope.cities },
          { distId: scopeSingleDistId(scope), strategicBrands },
        ),
      );
      return c.json(data);
    } catch (error) {
      return serverError(c, "/api/mobile/manager/marka", error);
    }
  });

  return routes;
}
