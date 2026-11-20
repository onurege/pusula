import { describe, expect, it, vi } from "vitest";

// DB / cache / stok modülleri yüklenmesin — yalnız saf fonksiyonlar test edilir.
vi.mock("../db.js", () => ({ runReadOnly: vi.fn() }));
vi.mock("../cache.js", () => ({ withCache: vi.fn() }));
vi.mock("../wietnauer-stok.js", () => ({ getWietnauerStokSnapshot: vi.fn() }));

import {
  buildBaseline,
  buildSilentSection,
  buildStockSection,
  computeStockGap,
  paretoCount,
  type SilentRow,
} from "../cockpit-foresight.js";

const stockRow = (o: Record<string, unknown> = {}) => ({
  distId: 1, distName: "D1", region: "R1", skuId: 10, skuName: "S", brand: "B",
  forecastDailyQty: 2, daysLeft: 10, projectedDaysLeft: null, stockConfidence: "high" as const,
  riskTier: "critical" as const, lowConfidence: false, turnover90d: 3, ...o,
});

describe("computeStockGap", () => {
  it("gap = 30 - available, kayıp = günlük hacim x gap", () => {
    const g = computeStockGap(stockRow({ daysLeft: 10 }), 0.5)!;
    expect(g.gapDays).toBe(20);
    expect(g.forecastDailyVolume).toBe(1);
    expect(g.lostVolume).toBe(20);
  });
  it("projectedDaysLeft önceliklidir", () => {
    expect(computeStockGap(stockRow({ daysLeft: 25, projectedDaysLeft: 5 }), 1)!.gapDays).toBe(25);
  });
  it("0..30 aralığına kırpar", () => {
    expect(computeStockGap(stockRow({ daysLeft: 45 }), 1)!.gapDays).toBe(0);
    expect(computeStockGap(stockRow({ daysLeft: -4 }), 1)!.gapDays).toBe(30);
  });
  it("unknown tier veya gün yoksa null", () => {
    expect(computeStockGap(stockRow({ riskTier: "unknown" }), 1)).toBeNull();
    expect(computeStockGap(stockRow({ daysLeft: null }), 1)).toBeNull();
  });
});

describe("paretoCount", () => {
  it("toplamın >= %80'i için minimum kayıt", () => {
    expect(paretoCount([50, 30, 10, 5, 5])).toBe(2); // 80/100
    expect(paretoCount([40, 30, 20, 10])).toBe(3); // 70 < 80 -> 90
  });
  it("boş / sıfır -> 0; sırasız girdi", () => {
    expect(paretoCount([])).toBe(0);
    expect(paretoCount([0, 0])).toBe(0);
    expect(paretoCount([5, 90, 5])).toBe(1);
  });
});

const sRow = (id: number, distId: number, vol: number): SilentRow => ({
  id, unvan: `C${id}`, sehir: null, sessizGun: 100, monthlyVolume: vol, oncekiCiro: vol * 10, distId,
});
const meta = new Map([[1, { distName: "D1", region: "R1" }], [2, { distName: "D2", region: null }]]);

describe("buildSilentSection", () => {
  const rows = [sRow(1, 1, 10), sRow(2, 1, 90), sRow(3, 2, 50), sRow(4, 2, 50)];
  it("tüm kapsam: toplamlar, sıralama, pareto", () => {
    const s = buildSilentSection(rows, meta, {});
    expect(s.customerCount).toBe(4);
    expect(s.monthlyVolumeLoss).toBe(200);
    expect(s.dists.map((d) => d.distId)).toEqual([1, 2]); // eşit kayıp: kararlı sıra
    expect(s.dists[0]!.customers.map((c) => c.id)).toEqual([2, 1]);
    expect(s.dists[0]!.paretoCount).toBe(1);
    expect(s.paretoCount).toBe(3); // 90+50+50=190 >= 160 -> 3'te; 90+50=140 < 160
  });
  it("kapsam: toplamlar yeniden hesaplanır", () => {
    const s = buildSilentSection(rows, meta, { allowedDistKods: [2] });
    expect(s.customerCount).toBe(2);
    expect(s.monthlyVolumeLoss).toBe(100);
    expect(s.dists).toHaveLength(1);
    expect(s.dists[0]!.region).toBeNull();
  });
  it("boş izin listesi -> boş; distId kapsam dışıysa boş", () => {
    expect(buildSilentSection(rows, meta, { allowedDistKods: [] }).dists).toEqual([]);
    expect(buildSilentSection(rows, meta, { allowedDistKods: [1], distId: 2 }).customerCount).toBe(0);
  });
  it("müşteri listesi 200 ile sınırlı, sayı değil", () => {
    const many = Array.from({ length: 250 }, (_, i) => sRow(i, 1, i + 1));
    const d = buildSilentSection(many, meta, {}).dists[0]!;
    expect(d.customers).toHaveLength(200);
    expect(d.customerCount).toBe(250);
  });
});

describe("buildStockSection", () => {
  const uv = new Map([[10, 0.5], [11, 1]]);
  const rows = [
    stockRow({ skuId: 10, daysLeft: 10 }), // 20 x 1 = 20
    stockRow({ skuId: 11, daysLeft: 20, forecastDailyQty: 1, lowConfidence: true, stockConfidence: "low" }), // 10
    stockRow({ skuId: 10, distId: 2, distName: "D2", daysLeft: 40 }), // gap 0 -> dışlanır
    stockRow({ skuId: 99, daysLeft: 0 }), // birim hacim yok -> dışlanır
  ];
  it("yalnız lostVolume>0, toplamlar + lowConfidenceShare", () => {
    const s = buildStockSection(rows, uv, {});
    expect(s.distCount).toBe(1);
    expect(s.skuCount).toBe(2);
    expect(s.lostVolume).toBe(30);
    expect(s.lowConfidenceShare).toBe(0.5);
    expect(s.dists[0]!.skus.map((k) => k.skuId)).toEqual([10, 11]);
    expect(s.dists[0]!.skus[0]!.turnoverDays).toBe(30);
  });
  it("kapsam dışı dist toplamdan çıkar", () => {
    const s = buildStockSection(rows, uv, { allowedDistKods: [2] });
    expect(s.skuCount).toBe(0);
    expect(s.lowConfidenceShare).toBe(0);
  });
});

describe("buildBaseline", () => {
  const rows: Array<[number, number]> = [[1, 100], [2, 300], [3, 0], [4, 50]];
  it("tüm kapsam: >0 dist, azalan sıra, toplam", () => {
    const b = buildBaseline(rows, meta, {});
    expect(b.byDist.map((d) => d.distId)).toEqual([2, 1, 4]);
    expect(b.monthlyVolume).toBe(450);
    expect(b.byDist[0]).toEqual({ distId: 2, distName: "D2", region: null, monthlyVolume: 300 });
    expect(b.byDist[2]!.distName).toBe("#4"); // meta yok
  });
  it("kapsam: süzülür, toplam yeniden hesaplanır", () => {
    const b = buildBaseline(rows, meta, { allowedDistKods: [1, 2], distId: 1 });
    expect(b.byDist.map((d) => d.distId)).toEqual([1]);
    expect(b.monthlyVolume).toBe(100);
    expect(buildBaseline(rows, meta, { allowedDistKods: [] })).toEqual({ monthlyVolume: 0, byDist: [] });
  });
});
