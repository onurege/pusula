import { beforeEach, describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => {
  class StScopeError extends Error {}
  return {
    StScopeError,
    authenticateStDemo: vi.fn(),
    authenticateUser: vi.fn(),
    authenticateUserST: vi.fn(),
    getCustomer360: vi.fn(),
    getManagerForesight: vi.fn(),
    getManagerKomuta: vi.fn(),
    getManagerMarka: vi.fn(),
    getManagerSaha: vi.fn(),
    getRepInfo: vi.fn(),
    getTenantConfig: vi.fn((): { strategicBrands: string[] } => ({ strategicBrands: [] })),
    getTodayRoute: vi.fn(),
    isStDemoLoginAllowed: vi.fn(),
    listSelectableDatabases: vi.fn((): Array<{ id: string; label: string }> => []),
    listStDemoReps: vi.fn(),
    resolveTenantScope: vi.fn(() => ({ type: "merkez", distKods: null, cities: null })),
    runWithDbId: vi.fn((_dbId: unknown, fn: () => unknown) => fn()),
    scopeSingleDistId: vi.fn(() => null),
    signSession: vi.fn(async () => "signed-token"),
    verifySession: vi.fn(),
  };
});
vi.mock("@enroute/core", () => core);

import { createMobileRoutes, type MobileRouteDeps } from "../mobile-routes.js";

const REP = { lngStKod: 33, ad: "Ayşe", lngDistKod: 90, distAd: "Dist 90" };
const stSession = { userId: 0, username: "st-33", displayName: "Ayşe", role: "st", allowedDistKods: [], lngStKod: 33, lngDistKod: 90 };

function buildApp(overrides: Partial<MobileRouteDeps> = {}) {
  const deps: MobileRouteDeps = {
    tokenFromRequest: () => "any-token",
    clientIp: () => "1.2.3.4",
    isRateLimited: vi.fn(() => false),
    recordRateLimitHit: vi.fn(),
    loginRateLimit: 10,
    rateLimitWindowMs: 60_000,
    ...overrides,
  };
  return { app: createMobileRoutes(deps), deps };
}

function postJson(app: ReturnType<typeof buildApp>["app"], path: string, body: unknown) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  core.verifySession.mockResolvedValue(stSession);
  core.getRepInfo.mockResolvedValue(REP);
  core.listSelectableDatabases.mockReturnValue([]);
});

describe("oturum zorunluluğu", () => {
  it.each(["/me", "/route/today", "/customer/501"])("%s oturumsuz 401", async (path) => {
    core.verifySession.mockResolvedValue(null);
    const { app } = buildApp();
    expect((await app.request(path)).status).toBe(401);
  });

  it.each(["/me", "/route/today", "/customer/501"])("%s merkez token'ıyla 401 (ST olmayan oturum)", async (path) => {
    core.verifySession.mockResolvedValue({ ...stSession, role: "merkez", lngStKod: undefined });
    const { app } = buildApp();
    expect((await app.request(path)).status).toBe(401);
    expect(core.getTodayRoute).not.toHaveBeenCalled();
  });
});

describe("ST-scope", () => {
  it("rota ve 360 daima oturumdaki lngStKod ile çağrılır; client kodu etkilemez", async () => {
    core.getTodayRoute.mockResolvedValue({ planli: 0, tamamlanan: 0, musteriler: [] });
    core.getCustomer360.mockResolvedValue({ lngMusteriKod: 501 });
    const { app } = buildApp();

    await app.request("/route/today?lngStKod=99");
    await app.request("/customer/501?lngStKod=99");

    expect(core.getTodayRoute).toHaveBeenCalledWith(33, { serviceDay: undefined });
    expect(core.getCustomer360).toHaveBeenCalledWith(33, 501, 90);
  });

  it("başka repin müşterisi 403", async () => {
    core.getCustomer360.mockRejectedValue(new core.StScopeError());
    const { app } = buildApp();
    expect((await app.request("/customer/777")).status).toBe(403);
  });

  it.each(["abc", "1;DROP", "-5", "1.5"])("geçersiz müşteri kodu %s 400", async (id) => {
    const { app } = buildApp();
    expect((await app.request(`/customer/${encodeURIComponent(id)}`)).status).toBe(400);
    expect(core.getCustomer360).not.toHaveBeenCalled();
  });

  it("beklenmeyen hata 500 ve iç mesajı sızdırmaz", async () => {
    core.getCustomer360.mockRejectedValue(new Error("secret sql detail"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { app } = buildApp();
    const response = await app.request("/customer/501");
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("secret");
  });
});

describe("POST /login", () => {
  it("demo girişi token + rep döner", async () => {
    core.authenticateStDemo.mockResolvedValue({ ...stSession });
    const { app } = buildApp();

    const response = await postJson(app, "/login", { lngStKod: 33 });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      token: "signed-token",
      role: "st",
      rep: { lngStKod: 33, ad: "Ayşe", lngDistKod: 90, dist: "Dist 90" },
    });
  });

  it("şifreli giriş authenticateUserST'i kullanır", async () => {
    core.authenticateUserST.mockResolvedValue({ ...stSession });
    const { app } = buildApp();

    await postJson(app, "/login", { username: " ayse ", password: "x" });

    expect(core.authenticateUserST).toHaveBeenCalledWith("ayse", "x");
  });

  it("ST çözülemezse merkez (authenticateUser) yolu denenir ve role=merkez döner", async () => {
    core.authenticateUserST.mockResolvedValue(null);
    core.authenticateUser.mockResolvedValue({
      userId: 1,
      username: "merkezci",
      displayName: "Merkez Kullanıcı",
      role: "merkez",
      allowedDistKods: [],
    });
    const { app } = buildApp();

    const response = await postJson(app, "/login", { username: "merkezci", password: "x" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      token: "signed-token",
      role: "merkez",
      manager: { ad: "Merkez Kullanıcı" },
    });
    expect(core.getRepInfo).not.toHaveBeenCalled();
  });

  it("merkez olmayan (dist) rol mobil raporlamaya giremez → 401", async () => {
    core.authenticateUserST.mockResolvedValue(null);
    core.authenticateUser.mockResolvedValue({
      userId: 2,
      username: "distci",
      displayName: "Dist",
      role: "dist",
      allowedDistKods: [5],
    });
    const { app } = buildApp();

    expect((await postJson(app, "/login", { username: "distci", password: "x" })).status).toBe(401);
  });

  it("başarısız giriş 401 ve rate-limit sayacını artırır", async () => {
    core.authenticateStDemo.mockResolvedValue(null);
    const { app, deps } = buildApp();

    const response = await postJson(app, "/login", { lngStKod: 33 });

    expect(response.status).toBe(401);
    expect(deps.recordRateLimitHit).toHaveBeenCalled();
  });

  it("rate-limit aşılınca 429, kimlik doğrulamaya gidilmez", async () => {
    const { app } = buildApp({ isRateLimited: () => true });
    expect((await postJson(app, "/login", { lngStKod: 33 })).status).toBe(429);
    expect(core.authenticateStDemo).not.toHaveBeenCalled();
  });

  it("kimlik bilgisiz gövde 401, bozuk gövde 400", async () => {
    const { app } = buildApp();
    expect((await postJson(app, "/login", {})).status).toBe(401);
    expect((await postJson(app, "/login", { lngStKod: "33" })).status).toBe(400);
  });

  it("çok-DB'de allowlist dışı dbId 400", async () => {
    core.listSelectableDatabases.mockReturnValue([{ id: "a", label: "A" }]);
    const { app } = buildApp();
    expect((await postJson(app, "/login", { lngStKod: 33, dbId: "evil" })).status).toBe(400);
  });
});

describe("GET /demo-reps", () => {
  it("bayrak kapalıyken 404", async () => {
    core.isStDemoLoginAllowed.mockReturnValue(false);
    const { app } = buildApp();
    expect((await app.request("/demo-reps")).status).toBe(404);
    expect(core.listStDemoReps).not.toHaveBeenCalled();
  });

  it("bayrak açıkken liste döner", async () => {
    core.isStDemoLoginAllowed.mockReturnValue(true);
    core.listStDemoReps.mockResolvedValue([{ lngStKod: 33, ad: "Ayşe", lngDistKod: 90 }]);
    const { app } = buildApp();
    const response = await app.request("/demo-reps");
    expect(await response.json()).toEqual({ reps: [{ lngStKod: 33, ad: "Ayşe", lngDistKod: 90 }] });
  });
});

describe("yönetici (merkez) uçları", () => {
  const merkezSession = {
    userId: 1,
    username: "merkezci",
    displayName: "Merkez",
    role: "merkez",
    allowedDistKods: [],
  };

  it("/manager/komuta merkez oturumuyla scope'u çözer ve getManagerKomuta döner", async () => {
    core.verifySession.mockResolvedValue(merkezSession);
    core.getManagerKomuta.mockResolvedValue({
      generatedAt: "2026-01-01",
      unit: "tl",
      kpis: [],
      bolgeler: [],
      trend: [],
    });
    const { app } = buildApp();

    const response = await app.request("/manager/komuta");

    expect(response.status).toBe(200);
    expect(core.resolveTenantScope).toHaveBeenCalledWith(merkezSession, null);
    expect(core.getManagerKomuta).toHaveBeenCalled();
  });

  it("/manager/komuta ST oturumuyla 403 (veri çekilmez)", async () => {
    core.verifySession.mockResolvedValue(stSession);
    const { app } = buildApp();
    expect((await app.request("/manager/komuta")).status).toBe(403);
    expect(core.getManagerKomuta).not.toHaveBeenCalled();
  });

  it("/manager/me merkez profili döner", async () => {
    core.verifySession.mockResolvedValue(merkezSession);
    const { app } = buildApp();
    const response = await app.request("/manager/me");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ manager: { ad: "Merkez", role: "merkez" } });
  });

  it("/manager/saha merkez oturumuyla getManagerSaha döner", async () => {
    core.verifySession.mockResolvedValue(merkezSession);
    core.getManagerSaha.mockResolvedValue({
      generatedAt: "2026-01-01",
      son7gZiyaret: 0,
      son7gAktifTemsilci: 0,
      son7gDonusumPct: 0,
      kapsamaPct: 0,
      kapsananMusteri: 0,
      aktifMusteri: 0,
      reps: [],
    });
    const { app } = buildApp();

    const response = await app.request("/manager/saha");

    expect(response.status).toBe(200);
    expect(core.resolveTenantScope).toHaveBeenCalledWith(merkezSession, null);
    expect(core.getManagerSaha).toHaveBeenCalled();
  });

  it("/manager/saha ST oturumuyla 403 (veri çekilmez)", async () => {
    core.verifySession.mockResolvedValue(stSession);
    const { app } = buildApp();
    expect((await app.request("/manager/saha")).status).toBe(403);
    expect(core.getManagerSaha).not.toHaveBeenCalled();
  });

  it("/manager/foresight merkez oturumuyla getManagerForesight döner", async () => {
    core.verifySession.mockResolvedValue(merkezSession);
    core.getManagerForesight.mockResolvedValue({
      generatedAt: "2026-01-01",
      volumeUnit: "9LE",
      horizonDays: 30,
      baselineMonthlyVolume: 0,
      silent: { customerCount: 0, monthlyVolumeLoss: 0, paretoCount: 0, topCustomers: [] },
      stockout: { skuCount: 0, lostVolume: 0, lowConfidenceShare: 0, topSkus: [] },
    });
    const { app } = buildApp();

    const response = await app.request("/manager/foresight");

    expect(response.status).toBe(200);
    expect(core.resolveTenantScope).toHaveBeenCalledWith(merkezSession, null);
    expect(core.getManagerForesight).toHaveBeenCalled();
  });

  it("/manager/foresight ST oturumuyla 403 (veri çekilmez)", async () => {
    core.verifySession.mockResolvedValue(stSession);
    const { app } = buildApp();
    expect((await app.request("/manager/foresight")).status).toBe(403);
    expect(core.getManagerForesight).not.toHaveBeenCalled();
  });

  it("/manager/marka merkez oturumuyla getManagerMarka döner (strategicBrands tenant config'ten)", async () => {
    core.verifySession.mockResolvedValue(merkezSession);
    core.getTenantConfig.mockReturnValue({ strategicBrands: ["Jagermeister"] });
    core.getManagerMarka.mockResolvedValue({
      generatedAt: "2026-01-01",
      toplamCiro30: 0,
      aktifMusteriToplam: 0,
      topMarka: null,
      topMarkaPayPct: 0,
      stratejikPayPct: 0,
      markaSayisi: 0,
      share: [],
      penetration: [],
      momentum: [],
    });
    const { app } = buildApp();

    const response = await app.request("/manager/marka");

    expect(response.status).toBe(200);
    expect(core.resolveTenantScope).toHaveBeenCalledWith(merkezSession, null);
    expect(core.getManagerMarka).toHaveBeenCalled();
    expect(core.getManagerMarka.mock.calls[0]?.[1]).toMatchObject({ strategicBrands: ["Jagermeister"] });
  });

  it("/manager/marka ST oturumuyla 403 (veri çekilmez)", async () => {
    core.verifySession.mockResolvedValue(stSession);
    const { app } = buildApp();
    expect((await app.request("/manager/marka")).status).toBe(403);
    expect(core.getManagerMarka).not.toHaveBeenCalled();
  });
});
