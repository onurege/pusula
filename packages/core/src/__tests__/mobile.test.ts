import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `db.js` mock'lanır; gerçek `assertReadOnly` KORUNUR — üretilen SQL'in
 * read-only guard'dan geçtiği ve ST-scope kimliklerinin SQL'e girdiği doğrulanır.
 */
const { runReadOnlyMock, getCustomerReorderMock } = vi.hoisted(() => ({
  runReadOnlyMock: vi.fn(),
  getCustomerReorderMock: vi.fn(),
}));

vi.mock("../db.js", async () => {
  const actual = await vi.importActual<typeof import("../db.js")>("../db.js");
  return {
    runReadOnly: async (query: string, options?: unknown) => {
      actual.assertReadOnly(query);
      return runReadOnlyMock(query, options);
    },
  };
});
vi.mock("../reorder.js", () => ({ getCustomerReorder: getCustomerReorderMock }));

import { getCustomer360, getRepInfo, getTodayRoute, StScopeError } from "../mobile.js";

const REP_CODE = 33;

function routeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    LNGMUSTERIKOD: 501,
    ziyaretSira: 1,
    TXTUNVAN: "Örnek Market",
    TXTADRES1: " Cadde 1 ",
    DBLKOORDINATX: 41.01,
    DBLKOORDINATY: 28.97,
    sonSiparis: new Date("2026-07-01T10:00:00Z"),
    ytdCiro: 1250.5,
    sonZiyaret: new Date("2026-07-31T08:00:00Z"),
    bugunZiyaretEdildi: 1,
    ...overrides,
  };
}

function emptyReorder() {
  return { overdue: [], winBack: [], crossSell: [] };
}

beforeEach(() => {
  runReadOnlyMock.mockReset();
  getCustomerReorderMock.mockReset();
});

describe("getTodayRoute", () => {
  it("rep kodunu SQL'e bağlar, lat=KOORDINATX lng=KOORDINATY eşler ve özet çıkarır", async () => {
    runReadOnlyMock.mockResolvedValueOnce({
      rows: [routeRow(), routeRow({ LNGMUSTERIKOD: 502, bugunZiyaretEdildi: 0, DBLKOORDINATX: null, sonSiparis: null })],
    });

    const route = await getTodayRoute(REP_CODE);

    expect(runReadOnlyMock.mock.calls[0]![0]).toContain(`p.LNGSTKOD = ${REP_CODE}`);
    expect(route.planli).toBe(2);
    expect(route.tamamlanan).toBe(1);
    expect(route.musteriler[0]).toMatchObject({
      lngMusteriKod: 501,
      adres: "Cadde 1",
      lat: 41.01,
      lng: 28.97,
      ytdCiro: 1250.5,
      sonSiparis: "2026-07-01T10:00:00.000Z",
      bugunZiyaretEdildi: true,
    });
    expect(route.musteriler[1]).toMatchObject({ lat: null, sonSiparis: null });
  });

  it("serviceDay verilirse BYTSEVKGUNU filtresi eklenir, verilmezse eklenmez", async () => {
    runReadOnlyMock.mockResolvedValue({ rows: [] });

    await getTodayRoute(REP_CODE);
    await getTodayRoute(REP_CODE, { serviceDay: 3 });

    expect(runReadOnlyMock.mock.calls[0]![0]).not.toContain("BYTSEVKGUNU");
    expect(runReadOnlyMock.mock.calls[1]![0]).toContain("p.BYTSEVKGUNU = 3");
  });

  it.each([Number.NaN, 1.5, Number.POSITIVE_INFINITY])("tam sayı olmayan rep kodunu (%s) reddeder", async (bad) => {
    await expect(getTodayRoute(bad)).rejects.toThrow("Geçersiz lngStKod");
    expect(runReadOnlyMock).not.toHaveBeenCalled();
  });
});

describe("getCustomer360", () => {
  it("rota dışı/başkasının müşterisi için StScopeError fırlatır (IDOR) ve ikincil sorgu yapmaz", async () => {
    runReadOnlyMock.mockResolvedValueOnce({ rows: [] });

    await expect(getCustomer360(REP_CODE, 999)).rejects.toBeInstanceOf(StScopeError);

    expect(runReadOnlyMock).toHaveBeenCalledTimes(1);
    const sql = runReadOnlyMock.mock.calls[0]![0] as string;
    expect(sql).toContain(`p.LNGSTKOD = ${REP_CODE}`);
    expect(sql).toContain("d.LNGMUSTERIKOD = 999");
    expect(getCustomerReorderMock).not.toHaveBeenCalled();
  });

  /** SQL içeriğine göre cevap verir — Promise.all sırasına bağımlı olmaz. */
  function mockCustomerQueries(amounts: { balance: unknown; overdue: unknown }) {
    runReadOnlyMock.mockImplementation(async (sql: string) => {
      if (sql.includes("rep_customers")) return { rows: [routeRow({ LNGDISTKOD: 90, sonSiparisGun: 30 })] };
      if (sql.includes("BYTODENDI")) {
        if (amounts.overdue instanceof Error) throw amounts.overdue;
        return { rows: [{ amount: amounts.overdue }] };
      }
      // Stok: sorulan tüm ürünleri elde-var say (öneriler stok filtresinden geçsin).
      if (sql.includes("TBLMSDBELGEDETAY")) {
        const ids = sql.match(/LNGURUNKOD IN \(([^)]+)\)/)?.[1] ?? "";
        return { rows: ids.split(",").map((id) => ({ urunKod: Number(id.trim()) })) };
      }
      // Son siparişler (TBLMSDSIPARIS) — iki örnek satır.
      if (sql.includes("TBLMSDSIPARIS")) {
        return {
          rows: [
            { TRHISLEMTARIHI: new Date("2026-07-05T00:00:00Z"), DBLNETTUTAR: 1500, LNGURUNCESITSAYISI: 3 },
            { TRHISLEMTARIHI: new Date("2026-06-01T00:00:00Z"), DBLNETTUTAR: 900, LNGURUNCESITSAYISI: 1 },
          ],
        };
      }
      if (amounts.balance instanceof Error) throw amounts.balance;
      return { rows: [{ amount: amounts.balance }] };
    });
  }

  it("bakiye ve gecikmiş tutarı müşteri+dist bazlı hesaplar", async () => {
    mockCustomerQueries({ balance: "7100000.5", overdue: 1200 });
    getCustomerReorderMock.mockResolvedValueOnce(emptyReorder());

    const customer = await getCustomer360(REP_CODE, 501);

    expect(customer.bakiye).toBe(7100000.5);
    expect(customer.gecikme).toEqual({ sonSiparisGun: 30, gecikmisUrunSayisi: 0, gecikmisTutar: 1200 });
    expect(customer.sonSiparisler).toEqual([
      { tarih: "2026-07-05T00:00:00.000Z", tutar: 1500, kalemSayisi: 3 },
      { tarih: "2026-06-01T00:00:00.000Z", tutar: 900, kalemSayisi: 1 },
    ]);
    const sqls = runReadOnlyMock.mock.calls.map((call) => call[0] as string);
    const balanceSql = sqls.find((sql) => sql.includes("TBLMSDTAHSILAT") && !sql.includes("BYTODENDI"))!;
    expect(balanceSql).toContain("f.LNGMUSTERIKOD = 501 AND f.LNGDISTKOD = 90");
    expect(balanceSql).toContain("t.LNGMUSTERIKOD = 501 AND t.LNGDISTKOD = 90");
  });

  it("bakiye, gecikmiş tutar ve öneriler hata verirse 360 düşmez", async () => {
    mockCustomerQueries({ balance: new Error("Invalid column"), overdue: new Error("Invalid column") });
    getCustomerReorderMock.mockRejectedValueOnce(new Error("boom"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const customer = await getCustomer360(REP_CODE, 501);

    expect(customer).toMatchObject({
      lngMusteriKod: 501,
      lat: 41.01,
      lng: 28.97,
      bakiye: null,
      gecikme: { sonSiparisGun: 30, gecikmisUrunSayisi: 0, gecikmisTutar: null },
      oneriler: [],
    });
  });

  it("öneri motoruna müşterinin dist'iyle scope verir ve önerileri sınırlar", async () => {
    mockCustomerQueries({ balance: -120.5, overdue: 0 });
    getCustomerReorderMock.mockResolvedValueOnce({
      ...emptyReorder(),
      overdue: Array.from({ length: 12 }, (_, index) => ({
        urunKod: index,
        urunAd: `Ürün ${index}`,
        gunGecikti: 4,
        ortAralikGun: 7,
      })),
    });

    const customer = await getCustomer360(REP_CODE, 501);

    expect(getCustomerReorderMock).toHaveBeenCalledWith({ musteriKod: 501, allowedDistKods: [90] });
    expect(customer.bakiye).toBe(-120.5);
    expect(customer.oneriler).toHaveLength(10);
    expect(customer.gecikme.gecikmisUrunSayisi).toBe(12);
    expect(customer.oneriler[0]).toMatchObject({ tip: "gecikmis", urunKod: 0 });
  });
});

describe("getRepInfo", () => {
  it("aktif temsilciyi döner, yoksa null", async () => {
    runReadOnlyMock
      .mockResolvedValueOnce({ rows: [{ LNGSTKOD: 33, LNGDISTKOD: 90, TXTSTAD: "Ayşe", distAd: "Dist 90" }] })
      .mockResolvedValueOnce({ rows: [] });

    expect(await getRepInfo(33)).toEqual({ lngStKod: 33, ad: "Ayşe", lngDistKod: 90, distAd: "Dist 90" });
    expect(await getRepInfo(34)).toBeNull();
  });
});
