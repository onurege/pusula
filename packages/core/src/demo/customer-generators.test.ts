import { beforeAll, describe, expect, it, vi } from "vitest";

// Demo üreteçleri saf fonksiyonlar — MSSQL/LLM modülleri hiç çağrılmamalı;
// yine de import zincirindeki yan etkileri kesmek için mock'lanır.
vi.mock("../db.js", () => ({ runReadOnly: vi.fn(async () => { throw new Error("MSSQL çağrılmamalı"); }) }));
vi.mock("../gemini.js", () => ({ generate: vi.fn(async () => { throw new Error("LLM çağrılmamalı"); }) }));

import {
  buildDemoCustomerProfile,
  type DemoCustomerRow,
  isoDaysBefore,
} from "./customer-data.js";
import { buildDemoReorder } from "./customer-reorder.js";
import { buildDemoForesight } from "./customer-foresight.js";
import {
  buildDemoCustomerExplain,
  buildDemoPortfolioExplain,
  parseExplainCustomerId,
} from "./customer-explain.js";
import { classify } from "../reorder.js";
import { FORESIGHT_FLUFF_RX, type UpcomingEvent } from "../foresight.js";

beforeAll(() => {
  process.env.DEMO_DATE = "2026-07-31";
});

function row(over: Partial<DemoCustomerRow>): DemoCustomerRow {
  return {
    id: 1000000,
    unvan: "ANADOLU ŞARKÜTERİ",
    kisaAd: "ANADOLU",
    sehir: "Konya",
    ilce: "Merkez",
    bolge: "İç Anadolu",
    distributor: "ANADOLU TİCARET",
    distKod: 1004,
    ciro30: 4584,
    ciroPrev30: 4262,
    ciroT90: 9405,
    ciroYoy30: 3484,
    fatura30: 8,
    faturaPrev30: 12,
    urunGrup30: 4,
    urunGrupPrev30: 5,
    ziyaret90: 6,
    daysSinceLastSale: 4,
    daysSinceLastVisit: 9,
    riskTier: "healthy",
    riskScore: 12,
    ...over,
  };
}

const FIXTURES: DemoCustomerRow[] = [
  row({}),
  row({ id: 1000001, riskTier: "critical", riskScore: 81, ciro30: 10_334, ciroPrev30: 77_880, ciroT90: 626_932, daysSinceLastSale: 71, urunGrup30: 1, urunGrupPrev30: 5 }),
  row({ id: 1001808, riskTier: "critical", riskScore: 95, ciro30: 0, fatura30: 0, ciroT90: 7_021, daysSinceLastSale: 158, urunGrup30: 0, urunGrupPrev30: 0, ziyaret90: 0 }),
  row({ id: 1000606, riskTier: "watch", riskScore: 43, sehir: "Karabük", bolge: "Karadeniz", urunGrup30: 8, urunGrupPrev30: 8 }),
  row({ id: 1001234, riskTier: "risk", riskScore: 66, daysSinceLastSale: 38 }),
];

const EVENTS: UpcomingEvent[] = [
  { date: "2026-08-01", name: "Maaş günü (özel)", kind: "maas", daysAhead: 1, category_hints: [] },
];

describe("demo müşteri profili", () => {
  it("deterministik ve her zaman en az bir bırakılan + iki dokunulmamış marka içerir", () => {
    for (const r of FIXTURES) {
      const a = buildDemoCustomerProfile(r);
      const b = buildDemoCustomerProfile(r);
      expect(a).toEqual(b);
      expect(a.current.length).toBeGreaterThan(0);
      expect(a.dropped.length).toBeGreaterThan(0);
      expect(a.untouched.length).toBeGreaterThanOrEqual(2);
      const shareSum = a.current.reduce((s, h) => s + h.share, 0);
      expect(shareSum).toBeCloseTo(1, 5);
    }
  });

  it("farklı müşteriler farklı sepet üretir", () => {
    const sigs = new Set(FIXTURES.map((r) => buildDemoCustomerProfile(r).current.map((h) => h.brand.kod).join(",")));
    expect(sigs.size).toBeGreaterThan(1);
  });
});

describe("buildDemoReorder", () => {
  it("tüm v1+v2 bölümleri dolu, deterministik ve ozet sayıları tutarlı", () => {
    for (const r of FIXTURES) {
      const p = buildDemoCustomerProfile(r);
      const res = buildDemoReorder(p, "tr");
      expect(buildDemoReorder(p, "tr")).toEqual(res);
      expect(res.musteriKod).toBe(r.id);
      expect(res.overdue.length).toBeGreaterThan(0);
      expect(res.winBack.length).toBeGreaterThan(0);
      expect(res.crossSell.length).toBeGreaterThan(0);
      expect(res.walletGap?.length).toBeGreaterThan(0);
      expect(res.peerCrossSell?.length).toBeGreaterThan(0);
      expect(res.ozet).toEqual({
        toplamGecikmis: res.overdue.length,
        toplamWinback: res.winBack.length,
        toplamCross: res.crossSell.length,
        gapSayi: res.walletGap!.length,
        peerCrossSayi: res.peerCrossSell!.length,
      });
    }
  });

  it("overdue/winBack gerçek motorun classify() sınırlarına uyar ve tarihler DEMO_DATE'e göre", () => {
    for (const r of FIXTURES) {
      const res = buildDemoReorder(buildDemoCustomerProfile(r), "tr");
      for (const o of res.overdue) {
        const gecikme = o.gunGecikti + o.ortAralikGun;
        const cls = classify({
          urunKod: o.urunKod,
          urunAd: o.urunAd,
          gun: 3,
          sonSiparis: o.sonSiparis,
          spanGun: o.ortAralikGun * 2,
          gecikmeGun: Math.round(gecikme),
        });
        expect(cls.kind).toBe("overdue");
        expect(o.sonSiparis <= "2026-07-31").toBe(true);
        expect(gecikme).toBeGreaterThanOrEqual(r.daysSinceLastSale ?? 0);
      }
      for (const w of res.winBack) {
        const cls = classify({
          urunKod: w.urunKod,
          urunAd: w.urunAd,
          gun: 3,
          sonSiparis: w.sonSiparis,
          spanGun: w.ortAralikGun * 2,
          gecikmeGun: w.gunGecti,
        });
        expect(cls.kind).toBe("winback");
        expect(w.sonSiparis).toBe(isoDaysBefore("2026-07-31", w.gunGecti));
      }
      for (const g of res.walletGap!) {
        expect(g.peerPenetrasyon).toBeGreaterThanOrEqual(30);
        expect(g.peerPenetrasyon).toBeLessThanOrEqual(100);
      }
    }
  });

  it("kategori adları dile göre yerelleşir", () => {
    const p = buildDemoCustomerProfile(FIXTURES[0]!);
    const tr = buildDemoReorder(p, "tr").walletGap!.map((g) => g.urunGrupAd);
    const en = buildDemoReorder(p, "en").walletGap!.map((g) => g.urunGrupAd);
    expect(tr).not.toEqual(en);
    expect(en.join(" ")).not.toMatch(/[çğışöü]/i);
  });
});

describe("buildDemoForesight", () => {
  it("tüm sinyal kanalları + brif + ≥2 aksiyon dolu, TR/EN", () => {
    for (const r of FIXTURES) {
      for (const loc of ["tr", "en"] as const) {
        const p = buildDemoCustomerProfile(r);
        const f = buildDemoForesight(p, r.unvan, EVENTS, 14, loc);
        expect(buildDemoForesight(p, r.unvan, EVENTS, 14, loc)).toEqual(f);
        expect(f.customerId).toBe(r.id);
        expect(f.events.length).toBe(1);
        expect(f.events[0]!.category_hints!.length).toBeGreaterThan(0);
        expect(f.yoy.length).toBeGreaterThan(0);
        expect(f.dropped.length).toBeGreaterThan(0);
        expect(f.cohort.length).toBeGreaterThan(0);
        expect(f.brief.length).toBeGreaterThan(80);
        expect(f.actions.length).toBeGreaterThanOrEqual(2);
        expect(f.actions.length).toBeLessThanOrEqual(3);
        if (loc === "en") expect(f.events[0]!.name).toBe("Payday (private sector)");
      }
    }
  });

  it("kritik/riskli müşteride risk bayrağı var, sağlıklıda HIGH bayrak yalnız eşikle gelir", () => {
    const crit = buildDemoForesight(buildDemoCustomerProfile(FIXTURES[1]!), "X", EVENTS, 14, "tr");
    expect(crit.riskFlags.length).toBeGreaterThan(0);
    expect(crit.dropped[0]!.urgency).toBe("high");
    const risk = buildDemoForesight(buildDemoCustomerProfile(FIXTURES[4]!), "X", EVENTS, 14, "tr");
    expect(risk.riskFlags.length).toBeGreaterThan(0);
  });

  it("aksiyonlar gerçek kalite kapısından geçer (fluff yok + sinyal adı içerir + sayı içerir)", () => {
    for (const r of FIXTURES) {
      for (const loc of ["tr", "en"] as const) {
        const f = buildDemoForesight(buildDemoCustomerProfile(r), r.unvan, EVENTS, 14, loc);
        const names = new Set<string>();
        for (const e of f.events) {
          names.add(e.name.toLocaleLowerCase("tr"));
          for (const h of e.category_hints ?? []) names.add(h.toLocaleLowerCase("tr"));
        }
        for (const y of f.yoy) if (y.urunGrubu) names.add(y.urunGrubu.toLocaleLowerCase("tr"));
        for (const d of f.dropped) names.add(d.urunGrubu.toLocaleLowerCase("tr"));
        for (const c of f.cohort) names.add(c.urunGrubu.toLocaleLowerCase("tr"));
        for (const a of f.actions) {
          expect(FORESIGHT_FLUFF_RX.test(a)).toBe(false);
          const lower = a.toLocaleLowerCase("tr");
          expect([...names].some((n) => n.length > 2 && lower.includes(n))).toBe(true);
        }
        expect(f.actions.some((a) => /\d/.test(a))).toBe(true);
        expect(FORESIGHT_FLUFF_RX.test(f.brief)).toBe(false);
      }
    }
  });
});

describe("demo AI analizi (explain)", () => {
  it("müşteri kartı sorusundan id ayrıştırır", () => {
    expect(parseExplainCustomerId('Müşteri "X" (TBLMUSTERI.LNGKOD = 1000123, dist…)')).toBe(1000123);
    expect(parseExplainCustomerId("TBLMSDFATURA.LNGMUSTERIKOD = 1000777 AND BYTTUR=0")).toBe(1000777);
    expect(parseExplainCustomerId("Bu radar neden düştü?")).toBeNull();
  });

  it("müşteriye özel, dolu ve deterministik analiz üretir (TR/EN)", () => {
    for (const r of FIXTURES) {
      const p = buildDemoCustomerProfile(r);
      const tr = buildDemoCustomerExplain(p, "q", "tr");
      const en = buildDemoCustomerExplain(p, "q", "en");
      expect(buildDemoCustomerExplain(p, "q", "tr")).toEqual(tr);
      for (const res of [tr, en]) {
        expect(res.question).toBe("q");
        expect(res.brief).toContain(r.unvan);
        expect(res.sql).toContain(`LNGMUSTERIKOD = ${r.id}`);
        expect(res.sampleRows.length).toBeGreaterThan(0);
        expect(res.rowCount).toBe(res.sampleRows.length);
        expect(res.steps).toEqual([]);
      }
      expect(tr.brief).toContain("Öneriler:");
      expect(en.brief).toContain("Recommendations:");
    }
  });

  it("portföy analizi istatistik olmadan da dolu döner", () => {
    for (const loc of ["tr", "en"] as const) {
      const res = buildDemoPortfolioExplain("neden?", loc, null);
      expect(res.brief.length).toBeGreaterThan(100);
      expect(res.sql.length).toBeGreaterThan(0);
    }
    const withStats = buildDemoPortfolioExplain("why", "en", {
      musteri: 10,
      ciro30: 100,
      ciroPrev30: 90,
      ciroYoy30: 120,
      tiers: { healthy: 5, watch: 3, risk: 1, critical: 1 },
      regions: [
        { bolge: "Marmara", musteri: 6, ciro30: 70, ciroYoy30: 80 },
        { bolge: "Ege", musteri: 4, ciro30: 30, ciroYoy30: 40 },
      ],
    });
    expect(withStats.sampleRows).toHaveLength(2);
    expect(withStats.brief).toContain("Marmara");
  });
});
