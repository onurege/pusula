import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Demo yolları MSSQL'e ASLA gitmemeli — çağrılırsa test patlar.
vi.mock("../db.js", () => ({ runReadOnly: vi.fn(async () => { throw new Error("MSSQL çağrılmamalı"); }) }));
vi.mock("../gemini.js", () => ({ generate: vi.fn(async () => { throw new Error("LLM çağrılmamalı"); }) }));

import { getLocalDb } from "../local-db.js";
import { getCustomerDetail, listMapCityYoY } from "../map.js";
import { runForesight } from "../foresight.js";
import { getDemoCustomerReorder } from "../reorder-demo-bridge.js";
import { buildDemoExplainResponse } from "./customer-explain.js";

/**
 * Geçici bir "repo kökü" altında fmcg-demo SQLite'ı kurulur (gerçek data/
 * klasörüne dokunulmaz); demo yolları bu aynadan beslenir.
 */
let tmp: string;
let prevCwd: string;
const prevEnv = { TENANT: process.env.TENANT, DEMO_DATE: process.env.DEMO_DATE };

beforeAll(() => {
  process.env.TENANT = "fmcg-demo";
  process.env.DEMO_DATE = "2026-07-31";
  tmp = mkdtempSync(path.join(tmpdir(), "insider-demo-map-"));
  prevCwd = process.cwd();
  process.chdir(tmp);
  const db = getLocalDb(tmp);
  // Gerçek senkron ek kolonları (ALTER) local-db şemasında yoksa ekle.
  const cols = new Set((db.prepare("PRAGMA table_info(map_customers)").all() as { name: string }[]).map((c) => c.name));
  for (const [name, type] of [
    ["bolge", "TEXT"], ["ciro_30d", "REAL"], ["ciro_prev_30d", "REAL"], ["ciro_t90", "REAL"],
    ["ciro_yoy_30d", "REAL"], ["fatura_30d", "INTEGER"], ["fatura_prev_30d", "INTEGER"],
    ["urun_grup_30d", "INTEGER"], ["urun_grup_prev_30d", "INTEGER"], ["ziyaret_90d", "INTEGER"],
    ["days_since_last_sale", "INTEGER"], ["days_since_last_visit", "INTEGER"],
    ["risk_tier_v2", "TEXT"], ["risk_score", "INTEGER"],
  ] as const) {
    if (!cols.has(name)) db.exec(`ALTER TABLE map_customers ADD COLUMN ${name} ${type}`);
  }
  const ins = db.prepare(
    `INSERT INTO map_customers (id, dist_kod, unvan, sehir, bolge, distributor, lat, lng, has_sales,
       ciro_30d, ciro_prev_30d, ciro_t90, ciro_yoy_30d, fatura_30d, fatura_prev_30d,
       urun_grup_30d, urun_grup_prev_30d, ziyaret_90d, days_since_last_sale, days_since_last_visit,
       risk_tier_v2, risk_score)
     VALUES (@id, 1000, @unvan, @sehir, @bolge, 'TEST DAĞITIM', 41, 29, 1,
       @c30, 900, 3000, @yoy, 5, 6, 3, 4, 6, @dss, 7, @tier, 30)`,
  );
  const rows = [
    { id: 1000001, unvan: "A MARKET", sehir: "İstanbul", bolge: "Marmara", c30: 1000, yoy: 800, dss: 5, tier: "healthy" },
    { id: 1000002, unvan: "B BAKKAL", sehir: "İstanbul", bolge: "Marmara", c30: 500, yoy: 900, dss: 40, tier: "risk" },
    { id: 1000003, unvan: "C GIDA", sehir: "Bursa", bolge: "Marmara", c30: 700, yoy: 700, dss: 12, tier: "watch" },
    { id: 1000004, unvan: "D ŞARKÜTERİ", sehir: "İzmir", bolge: "Ege", c30: 300, yoy: 600, dss: 70, tier: "critical" },
  ];
  for (const r of rows) ins.run(r);
});

afterAll(() => {
  process.chdir(prevCwd);
  rmSync(tmp, { recursive: true, force: true });
  process.env.TENANT = prevEnv.TENANT;
  process.env.DEMO_DATE = prevEnv.DEMO_DATE;
});

describe("demo harita aynası (MSSQL yok)", () => {
  it("listMapCityYoY bölge filtresiyle SQLite'tan şehir YoY üretir", async () => {
    const marmara = await listMapCityYoY("Marmara");
    const ist = marmara.find((c) => c.sehirNorm === "ISTANBUL");
    expect(ist).toBeDefined();
    expect(ist!.ciro).toBe(1500);
    expect(ist!.ciroPrev).toBe(1700);
    expect(ist!.deltaPct).toBeCloseTo(((1500 - 1700) / 1700) * 100, 5);
    expect(marmara.map((c) => c.sehirNorm).sort()).toEqual(["BURSA", "ISTANBUL"]);
    expect((await listMapCityYoY("Ege")).map((c) => c.sehirNorm)).toEqual(["IZMIR"]);
    // Müşterisi olmayan bölge boş döner, hata değil.
    await expect(listMapCityYoY("Kıbrıs")).resolves.toEqual([]);
    // Dist-scope: başka dist → hiç satır.
    await expect(listMapCityYoY("Marmara", [999])).resolves.toEqual([]);
  });

  it("getCustomerDetail tarihleri DEMO_DATE'e göre geri sayar", async () => {
    const d = await getCustomerDetail(1000002);
    expect(d.sonFaturaTarihi).toBe("2026-06-21");
    expect(d.sonZiyaretTarihi).toBe("2026-07-24");
    expect(d.ciro30).toBe(500);
  });

  it("reorder / foresight / explain demo yolları dolu döner", async () => {
    const ro = await getDemoCustomerReorder({ musteriKod: 1000004, locale: "en" });
    expect(ro.overdue.length + ro.winBack.length).toBeGreaterThan(0);
    expect(ro.walletGap?.length).toBeGreaterThan(0);
    const fs = await runForesight(1000004, "D ŞARKÜTERİ", 14, { locale: "tr", forceRefresh: true });
    expect(fs.brief.length).toBeGreaterThan(50);
    expect(fs.actions.length).toBeGreaterThanOrEqual(2);
    expect(fs.events.length).toBeGreaterThan(0);
    const ex = buildDemoExplainResponse("Customer (TBLMUSTERI.LNGKOD = 1000004)", "en");
    expect(ex.brief).toContain("D ŞARKÜTERİ");
    const generic = buildDemoExplainResponse("radar anomaly?", "tr");
    expect(generic.brief).toContain("Portföy");
    expect(generic.sampleRows.length).toBe(2);
    const missing = await getDemoCustomerReorder({ musteriKod: 5 });
    expect(missing.ozet.toplamGecikmis).toBe(0);
  });
});
