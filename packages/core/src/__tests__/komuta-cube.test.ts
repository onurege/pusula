import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Cockpit fact cube — end-to-end on synthetic data: sync (MSSQL mocked by SQL
 * shape) → SQLite → in-memory model → KomutaCubeQuery. Expected numbers are
 * hand-computed from the SQL semantics of each komuta.ts fetcher; the live
 * MSSQL ↔ cube comparison lives in scripts/perf/cube-parity.mts.
 */
const tmp = mkdtempSync(path.join(os.tmpdir(), "komuta-cube-"));
vi.mock("../local-db.js", async (orig) => {
  const m = await orig<typeof import("../local-db.js")>();
  return { ...m, getLocalDb: () => m.getLocalDb(tmp) };
});

const D = (iso: string) => new Date(`${iso}T00:00:00Z`);
// now = DEMO_DATE 2026-06-30 23:59:59 → 30g "son" window covers 06-01..07-01.
const INVOICES = [
  { y: 2026, b: 1, dist: 1, cust: 10, rep: 7, ts: D("2026-06-20"), net: 100 }, // son
  { y: 2026, b: 2, dist: 2, cust: 11, rep: 7, ts: D("2026-06-25"), net: 50 }, // son
  { y: 2025, b: 3, dist: 1, cust: 10, rep: 8, ts: D("2025-06-20"), net: 80 }, // yoy
  { y: 2026, b: 4, dist: 1, cust: 10, rep: 7, ts: D("2026-05-15"), net: 40 }, // önceki
];
const LINES = [
  { y: 2026, b: 1, dist: 1, prod: 100, net: 60, miktar: 2, n: 1 },
  { y: 2026, b: 1, dist: 1, prod: 101, net: 30, miktar: 3, n: 1 },
  { y: 2026, b: 2, dist: 2, prod: 101, net: 50, miktar: 5, n: 1 },
  { y: 2025, b: 3, dist: 1, prod: 100, net: 80, miktar: 4, n: 1 },
  { y: 2026, b: 4, dist: 1, prod: 100, net: 40, miktar: 1, n: 1 },
];

const PRODUCTS: Record<number, { grup: string; grup_cls: number; code: string; factor: number; marka: string; marka_cls: number }> = {
  100: { grup: "Viski", grup_cls: 2, code: "VSK", factor: 0.5, marka: "B1", marka_cls: 1 },
  101: { grup: "Votka", grup_cls: 3, code: "VTK", factor: 1, marka: "B2", marka_cls: 2 },
};
const FACET_CODES = ["VSK"];

/** Simulates the cube sync's aggregate SQL over the fixtures (same semantics). */
function simulate(sql: string) {
  const m = [...sql.matchAll(/CAST\('(\d{4}-\d{2}-\d{2})' AS DATE\)/g)].map((x) => x[1]!);
  const from = m[0] ? D(m[0]).getTime() : -Infinity;
  const to = m[1] ? D(m[1]).getTime() : Infinity;
  const invs = INVOICES.filter((i) => i.ts.getTime() >= from && i.ts.getTime() < to);
  const linesOf = (i: (typeof INVOICES)[number]) => LINES.filter((l) => l.y === i.y && l.b === i.b && l.dist === i.dist);
  const groupsOf = (i: (typeof INVOICES)[number]) =>
    [...new Set(linesOf(i).map((l) => PRODUCTS[l.prod]!.code).filter((c) => FACET_CODES.includes(c)))];
  const withG = sql.includes("ig AS");
  const expand = withG
    ? invs.flatMap((i) => groupsOf(i).map((g) => ({ i, g })))
    : invs.map((i) => ({ i, g: undefined as string | undefined }));
  const rows = new Map<string, Record<string, unknown>>();
  const add = (key: string, base: Record<string, unknown>, m: Record<string, number>) => {
    const r = rows.get(key) ?? { ...base, ...Object.fromEntries(Object.keys(m).map((k) => [k, 0])) };
    for (const [k, v] of Object.entries(m)) r[k] = (r[k] as number) + v;
    rows.set(key, r);
  };
  if (sql.includes("COUNT(*) cnt")) {
    for (const { i, g } of expand) {
      const ls = linesOf(i);
      const vol = ls.reduce((a, l) => a + l.miktar * PRODUCTS[l.prod]!.factor, 0);
      add(
        [g, i.ts.getTime(), i.dist, i.rep, i.cust].join("|"),
        { g, ts: i.ts, dist: i.dist, rep: i.rep, cust: i.cust },
        { cnt: 1, net: i.net, cntl: ls.length > 0 ? 1 : 0, det: ls.reduce((a, l) => a + l.net, 0), vol },
      );
    }
  } else {
    for (const { i, g } of expand) {
      for (const l of linesOf(i)) {
        const p = PRODUCTS[l.prod]!;
        add(
          [g, i.ts.getTime(), i.dist, i.cust, p.grup, p.code, p.marka].join("|"),
          { g, ts: i.ts, dist: i.dist, cust: i.cust, pmiss: 0, grup: p.grup, code: p.code, has_brand: 1, marka: p.marka },
          { net: l.net, miktar: l.miktar, vol: l.miktar * p.factor, n: l.n },
        );
      }
    }
  }
  return { rows: [...rows.values()] };
}

vi.mock("../db.js", () => ({
  runReadOnly: vi.fn(async (sql: string) => {
    if (sql.includes("INFORMATION_SCHEMA")) return { rows: [{ t: "date" }] };
    if (sql.includes("now_db")) {
      return { rows: [{ now_db: new Date("2026-06-30T23:59:59Z"), getdate_db: new Date() }] };
    }
    if (sql.includes("COUNT_BIG(*) n FROM dbo.TBLMSDFATURA")) return { rows: [{ n: INVOICES.length }] };
    if (sql.includes("WITH fi AS")) return simulate(sql);
    if (sql.includes("FROM dbo.TBLURUN u WHERE")) return { rows: [{ id: 100 }] }; // ürün grubu "VSK"
    if (sql.includes("FROM dbo.TBLURUN u")) {
      return {
        rows: Object.entries(PRODUCTS).map(([id, p]) => ({
          id: Number(id), grup: p.grup, grup_cls: p.grup_cls, code: p.code, has_brand: 1, marka: p.marka, marka_cls: p.marka_cls,
        })),
      };
    }
    if (sql.includes("FROM dbo.TBLMUSTERI x")) return { rows: [{ id: 10 }] }; // kanal "HRC"
    if (sql.includes("LTRIM(RTRIM(TXTSEHIR)) IN")) return { rows: [{ id: 11 }] }; // bölge "İç Anadolu"
    if (sql.includes("FROM dbo.TBLMUSTERI m")) {
      return {
        rows: [
          { id: 10, durum: 0, sehir: "İSTANBUL", sehir_cls: 2, kanal: "HORECA", kanal_cls: 1, tip: "Prestige", tip_cls: 1 },
          { id: 11, durum: 0, sehir: "ANKARA", sehir_cls: 1, kanal: "OFF", kanal_cls: 2, tip: "Standart", tip_cls: 2 },
        ],
      };
    }
    if (sql.includes("FROM dbo.TBLDIST d")) {
      return {
        rows: [
          { id: 1, durum: 0, ad: "D1", grup: "G1", pair_cls: 1, has_region: 1, bolge_kod: "R1", bolge: "Bölge 1", kod_cls: 1, bolge_cls: 1 },
          { id: 2, durum: 0, ad: "D2", grup: "G2", pair_cls: 2, has_region: 1, bolge_kod: "R2", bolge: "Bölge 2", kod_cls: 2, bolge_cls: 2 },
        ],
      };
    }
    if (sql.includes("TBLSATISTEMSILCISI")) {
      return {
        rows: [
          { id: 7, ad: "Ali", dist_ad: "D1", pair_cls: 1 },
          { id: 8, ad: "Veli", dist_ad: "D1", pair_cls: 2 },
        ],
      };
    }
    throw new Error(`unexpected SQL in test: ${sql.slice(0, 80)}`);
  }),
}));

import { KomutaCubeQuery, cubeEnabled, cubeSupports, getUsableCube, resetCubeCacheForTests, syncKomutaCube, type CubeData } from "../komuta-cube.js";

const windows = (pd: number) => ({
  son: { lower: -pd, upper: 1 },
  onceki: { lower: -2 * pd, upper: -pd },
  yoy: { lower: -(365 + pd), upper: -365 },
  twoYr: { lower: -(730 + pd), upper: -730 },
  outerScanDays: pd + 770,
});

const ENV = {
  TENANT: process.env.TENANT,
  DEMO_DATE: process.env.DEMO_DATE,
  KOMUTA_CUBE: process.env.KOMUTA_CUBE,
  KOMUTA_CUBE_PRODUCT_FILTER: process.env.KOMUTA_CUBE_PRODUCT_FILTER,
};
let cube: CubeData;

beforeAll(async () => {
  process.env.TENANT = "wietnauer";
  process.env.DEMO_DATE = "2026-06-30";
  delete process.env.KOMUTA_CUBE;
  const r = await syncKomutaCube(
    { regionCityMap: new Map([["İç Anadolu", ["ANKARA"]], ["Boş", []]]), kanalCodes: ["HRC"], urunGrupCodes: ["VSK"] },
    { lookbackDays: 1141, chunkDays: 200 },
  );
  expect(r).toMatchObject({ invoices: 4, products: 2, customers: 2, productFilter: true });
  cube = getUsableCube()!;
  expect(cube).not.toBeNull();
});

afterAll(() => {
  for (const [k, v] of Object.entries(ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetCubeCacheForTests();
  rmSync(tmp, { recursive: true, force: true });
});

const q = (o: Partial<ConstructorParameters<typeof KomutaCubeQuery>[1]> = {}) =>
  new KomutaCubeQuery(cube, {
    unit: "tl",
    distKods: null,
    bolge: null,
    kanal: null,
    urunGrup: null,
    windows: windows(30),
    ...o,
  });

describe("KomutaCubeQuery — fetchKpis semantics", () => {
  it("invoice-level ciro/fatura/müşteri, line-level hacim/top grup", () => {
    expect(q().kpis()).toEqual({
      son_ciro: 150,
      onceki_ciro: 40,
      son_fatura: 2,
      son_musteri: 2,
      onceki_musteri: 1,
      son_adet: 2 * 0.5 + 3 * 1 + 5 * 1,
      onceki_adet: 0.5,
      detay_total_ciro: 140,
      top_grup_ad: "Votka",
      top_grup_ciro: 80,
    });
  });

  it("ürün grubu filtresinde KPI'lar line-level (yalnız eşleşen satırlar)", () => {
    expect(q({ urunGrup: "VSK" }).kpis()).toMatchObject({
      son_ciro: 60,
      son_fatura: 1,
      son_musteri: 1,
      son_adet: 1,
      detay_total_ciro: 60,
      top_grup_ad: "Viski",
    });
  });

  it("bölge / kanal / dist filtreleri müşteri ve dist kümesini daraltır", () => {
    expect(q({ bolge: "İç Anadolu" }).kpis()).toMatchObject({ son_ciro: 50, son_fatura: 1 });
    expect(q({ kanal: "HRC" }).kpis()).toMatchObject({ son_ciro: 100, onceki_ciro: 40 });
    expect(q({ distKods: [2] }).kpis()).toMatchObject({ son_ciro: 50 });
    expect(q({ distKods: [] }).kpis()).toMatchObject({ son_ciro: 0, son_fatura: 0 });
  });
});

describe("KomutaCubeQuery — panels", () => {
  it("regions: TL fatura toplamı; ürün grubu fatura-kapsamlı (EXISTS) uygulanır", () => {
    expect(q().regions()).toEqual([
      { sehir: "İSTANBUL", ciro: 100, ciroPrev: 80 },
      { sehir: "ANKARA", ciro: 50, ciroPrev: 0 },
    ]);
    // Invoice A contains Viski → whole invoice (100) counts; B has none.
    expect(q({ urunGrup: "VSK" }).regions()).toEqual([{ sehir: "İSTANBUL", ciro: 100, ciroPrev: 80 }]);
  });

  it("regions: 9LE satır hacmi (miktar × çarpan)", () => {
    expect(q({ unit: "9le" }).regions()).toEqual([
      { sehir: "ANKARA", ciro: 5, ciroPrev: 0 },
      { sehir: "İSTANBUL", ciro: 4, ciroPrev: 2 },
    ]);
  });

  it("scales: fatura ve detay pencere toplamları", () => {
    expect(q().scales()).toMatchObject({ bu_fat: 150, bu_det: 140, gecen_ay_fat: 40, gecen_ay_det: 40, gecen_yil_fat: 80, gecen_yil_det: 80 });
  });

  it("portfolio: grup bazında bu / geçen yıl, satır sayısı", () => {
    const rows = q().portfolio().sort((a, b) => String(a.grup).localeCompare(String(b.grup)));
    expect(rows).toEqual([
      { grup: "Viski", son_n: 1, sort_ciro: 60, bu: 60, one_y: 80, two_y: 0 },
      { grup: "Votka", son_n: 2, sort_ciro: 80, bu: 80, one_y: 0, two_y: 0 },
    ]);
  });

  it("reps / topDists: TL fatura sayımı, isim çiftine göre gruplama", () => {
    expect(q().reps()).toEqual([{ ad: "Ali", distributor: "D1", ciro: 150, fatura: 2 }]);
    expect(q().topDists()).toEqual([
      { ad: "D1", bolge: "G1", ciro: 100, fatura: 1 },
      { ad: "D2", bolge: "G2", ciro: 50, fatura: 1 },
    ]);
  });

  it("heatmap: top bölge × (top grup + Diğer), son vs geçen yıl", () => {
    const rows = q().heatmap();
    expect(rows.filter((r) => r.bolge === "Bölge 1")).toEqual([
      { bolge: "Bölge 1", distSayisi: 1, grup: "Votka", son: 30, onceki: 0 },
      { bolge: "Bölge 1", distSayisi: 1, grup: "Viski", son: 60, onceki: 80 },
      { bolge: "Bölge 1", distSayisi: 1, grup: "Diğer", son: 0, onceki: 0 },
    ]);
    expect(rows[0]!.bolge).toBe("Bölge 1"); // 90 > 50
  });

  it("customerTypeBrand: müşteri tipi × marka (ciro, miktar, hacim)", () => {
    expect(q().customerTypeBrand()).toEqual([
      { tip: "Prestige", marka: "B1", ciro: 60, miktar: 2, hacim: 1 },
      { tip: "Standart", marka: "B2", ciro: 50, miktar: 5, hacim: 5 },
      { tip: "Prestige", marka: "B2", ciro: 30, miktar: 3, hacim: 3 },
    ]);
  });

  it("channels: top 5 + toplam (aktif müşteri)", () => {
    expect(q().channels()).toEqual({
      rows: [
        { ad: "HORECA", ciro: 100 },
        { ad: "OFF", ciro: 50 },
      ],
      total: 150,
    });
  });
});

describe("getUsableCube", () => {
  it("'now' ifadesi değişince (ör. anchor ilerledi) küp kullanılmaz", () => {
    process.env.DEMO_DATE = "2026-07-01";
    expect(getUsableCube()).toBeNull();
    process.env.DEMO_DATE = "2026-06-30";
    expect(getUsableCube()).not.toBeNull();
  });

  it("KOMUTA_CUBE=0 kapatır", () => {
    process.env.KOMUTA_CUBE = "0";
    expect(getUsableCube()).toBeNull();
    delete process.env.KOMUTA_CUBE;
  });
});

describe("tenant / ürün filtresi bayrakları", () => {
  it("Pernod tenant config'i küpü kapalı tutar; KOMUTA_CUBE=1 açar", () => {
    process.env.TENANT = "pernod";
    expect(cubeEnabled()).toBe(false);
    process.env.KOMUTA_CUBE = "1";
    expect(cubeEnabled()).toBe(true);
    delete process.env.KOMUTA_CUBE;
    process.env.TENANT = "wietnauer";
    expect(cubeEnabled()).toBe(true);
  });

  it("ürün filtresi tabloları kapalıysa ürün grubu istekleri küpte desteklenmez, diğerleri aynı kalır", async () => {
    process.env.KOMUTA_CUBE_PRODUCT_FILTER = "0";
    const r = await syncKomutaCube(
      { regionCityMap: new Map([["İç Anadolu", ["ANKARA"]]]), kanalCodes: ["HRC"], urunGrupCodes: ["VSK"] },
      { lookbackDays: 1141, chunkDays: 200 },
    );
    delete process.env.KOMUTA_CUBE_PRODUCT_FILTER;
    expect(r.productFilter).toBe(false);
    expect(Object.keys(r.rows).some((k) => k.startsWith("G"))).toBe(false);
    const c2 = getUsableCube()!;
    expect(cubeSupports(c2, { bolge: null, kanal: null, urunGrup: "VSK" })).toBe(false);
    expect(cubeSupports(c2, { bolge: "İç Anadolu", kanal: "HRC", urunGrup: null })).toBe(true);
    const k = new KomutaCubeQuery(c2, { unit: "tl", distKods: null, bolge: null, kanal: null, urunGrup: null, windows: windows(30) }).kpis();
    expect(k).toMatchObject({ son_ciro: 150, son_fatura: 2, son_musteri: 2 });
  });
});
