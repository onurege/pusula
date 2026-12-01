import { describe, expect, it } from "vitest";
import {
  KOMUTA_DEMO_BRANDS,
  KOMUTA_DEMO_PERIODS,
  KOMUTA_DEMO_SEGMENTS,
  buildKomutaDemoFacets,
  buildKomutaDemoModel,
  buildKomutaDemoSnapshot,
  decodeKomutaDemoInput,
  encodeKomutaDemoInput,
  resolveKomutaDemoScope,
  type KomutaDemoInput,
} from "../demo/komuta-demo.js";
import { buildFinanceDemoAnalysis } from "../demo/finance-demo.js";

// Deterministic synthetic map_customers (no SQLite needed).
const CITIES = [
  "İstanbul", "Bursa", "İzmir", "Manisa", "Antalya", "Adana", "Ankara", "Konya",
  "Trabzon", "Samsun", "Erzurum", "Van", "Gaziantep", "Diyarbakır",
];
function makeInput(): KomutaDemoInput {
  let s = 12345;
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const customers = Array.from({ length: 400 }, (_, i) => {
    const ciro30d = 5_000 + rnd() * 120_000;
    const active = rnd() > 0.15;
    return {
      sehir: CITIES[i % CITIES.length]!,
      daysSinceLastSale: active ? Math.floor(rnd() * 30) : 60 + Math.floor(rnd() * 90),
      ciro30d: active ? ciro30d : 0,
      ciroYoy30d: rnd() > 0.1 ? ciro30d * (0.7 + rnd() * 0.5) : 0,
      fatura30d: active ? 1 + Math.floor(rnd() * 6) : 0,
      faturaPrev30d: rnd() > 0.2 ? 1 + Math.floor(rnd() * 6) : 0,
    };
  });
  const distributorNames = Array.from({ length: 24 }, (_, i) => `DEMO DAĞITIM ${i + 1}`);
  return { customers, distributorNames, totalNet: customers.reduce((a, c) => a + c.ciro30d, 0) };
}

const input = makeInput();
const model = buildKomutaDemoModel(input);
const { facets } = buildKomutaDemoFacets(model);

// --- Mirror of FinanceAgentModal.tsx renderMarkdown / sectionIcon / parseBullets ---
function sections(md: string) {
  const out: { heading: string; body: string }[] = [];
  let heading = "";
  let body: string[] = [];
  const flush = () => {
    if (heading || body.join("").trim().length > 0) out.push({ heading, body: body.join("\n").trim() });
    heading = "";
    body = [];
  };
  for (const raw of md.split("\n")) {
    if (raw.trim().startsWith("## ")) {
      flush();
      heading = raw.trim().slice(3).trim();
      continue;
    }
    body.push(raw);
  }
  flush();
  return out;
}
function sectionIcon(heading: string): string {
  const h = heading.toLocaleLowerCase("tr");
  if (h.includes("özet") || h.includes("ozet") || h.includes("summary")) return "📊";
  if (h.includes("kök") || h.includes("kok") || h.includes("neden") || h.includes("root") || h.includes("cause")) return "🔍";
  if (h.includes("aksiyon") || h.includes("öneri") || h.includes("oneri") || h.includes("action") || h.includes("recommendation"))
    return "🎯";
  return "·";
}
function parseBullets(body: string): string[] {
  const trimmed = body.trim();
  if (!trimmed) return [];
  const lines = trimmed.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length > 0 && lines.every((l) => l.startsWith("* ") || l.startsWith("- "))) {
    return lines.map((l) => l.slice(2).trim());
  }
  const flat = trimmed.replace(/\s+/g, " ");
  const inlineMatches = flat.match(/(?:^|\s)\* /g) ?? [];
  if (inlineMatches.length >= 2) {
    return flat.replace(/^\* /, "").split(/\s*\*\s+/).map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

describe("komuta demo model", () => {
  it("round-trips the persisted model input", () => {
    const again = buildKomutaDemoModel(decodeKomutaDemoInput(JSON.parse(JSON.stringify(encodeKomutaDemoInput(input)))));
    const a = buildKomutaDemoSnapshot(model, resolveKomutaDemoScope(model, { bolge: "Ege", urunGrup: "JELSTAR" }), 90, "tr", "t");
    const b = buildKomutaDemoSnapshot(again, resolveKomutaDemoScope(again, { bolge: "Ege", urunGrup: "JELSTAR" }), 90, "tr", "t");
    expect(b).toEqual(a);
  });

  it("returns a full snapshot for every filter combination, period and locale", () => {
    const B = [null, ...facets.bolgeler.map((x) => x.kod)];
    const K = [null, ...KOMUTA_DEMO_SEGMENTS.map((x) => x.kod)];
    const G = [null, ...KOMUTA_DEMO_BRANDS.map((x) => x.kod)];
    const periods = [...KOMUTA_DEMO_PERIODS.map((p) => p.days), 45];
    let n = 0;
    for (const bolge of B)
      for (const kanal of K)
        for (const urunGrup of G)
          for (const P of [30, 212])
            for (const locale of ["tr", "en"] as const) {
              const snap = buildKomutaDemoSnapshot(model, resolveKomutaDemoScope(model, { bolge, kanal, urunGrup }), P, locale, "t");
              expect(snap.kpis).toHaveLength(5);
              expect(snap.regions.length).toBeGreaterThanOrEqual(7);
              expect(snap.heatmap.length).toBeGreaterThan(0);
              expect(snap.matrix.length).toBeGreaterThan(0);
              expect((snap.brief ?? "").split("\n\n")).toHaveLength(3);
              expect(JSON.stringify(snap)).not.toMatch(/NaN|undefined/);
              n++;
            }
    expect(n).toBeGreaterThan(1000);
    for (const P of periods) {
      const snap = buildKomutaDemoSnapshot(model, resolveKomutaDemoScope(model, { bolge: "Marmara", kanal: "PRM" }), P, "en", "t");
      expect(snap.kpis[1]!.value).toBeGreaterThan(0);
      expect(snap.brief).toContain("<strong>Status:</strong>");
    }
  });

  it("keeps combined filters consistent with the unfiltered model", () => {
    const all = buildKomutaDemoSnapshot(model, resolveKomutaDemoScope(model, {}), 90, "tr", "t");
    const ciro = all.kpis.find((k) => k.id === "ciro")!.value;
    const regionSum = all.regions.reduce((a, r) => a + r.ciro, 0);
    expect(regionSum).toBeCloseTo(ciro, 2);
    // Region × customer group slices add up to the region.
    const ege = buildKomutaDemoSnapshot(model, resolveKomutaDemoScope(model, { bolge: "Ege" }), 90, "tr", "t");
    const egeCiro = ege.kpis.find((k) => k.id === "ciro")!.value;
    const bySeg = KOMUTA_DEMO_SEGMENTS.reduce((a, s) => {
      const x = buildKomutaDemoSnapshot(model, resolveKomutaDemoScope(model, { bolge: "Ege", kanal: s.kod }), 90, "tr", "t");
      return a + x.kpis.find((k) => k.id === "ciro")!.value;
    }, 0);
    expect(bySeg).toBeCloseTo(egeCiro, 2);
  });

  it("accepts display names and degrades unknown filter values to an empty (finite) snapshot", () => {
    const byName = resolveKomutaDemoScope(model, { urunGrup: "TEMİZ-YOL", kanal: "Premium Plus" });
    const byCode = resolveKomutaDemoScope(model, { urunGrup: "TEMIZYOL", kanal: "PRP" });
    expect(byName).toEqual(byCode);
    const snap = buildKomutaDemoSnapshot(model, resolveKomutaDemoScope(model, { bolge: "Atlantis" }), 30, "tr", "t");
    expect(snap.kpis.find((k) => k.id === "ciro")!.value).toBe(0);
    expect((snap.brief ?? "").length).toBeGreaterThan(50);
    expect(JSON.stringify(snap)).not.toMatch(/NaN/);
  });
});

describe("finance demo agent", () => {
  const snap30 = buildKomutaDemoSnapshot(model, resolveKomutaDemoScope(model, {}), 30, "tr", "t");
  const groups = (locale: "tr" | "en") => [
    undefined,
    ...KOMUTA_DEMO_BRANDS.map((b) => b.ad),
    locale === "tr" ? "DİĞER" : "OTHER",
  ];

  it("returns three modal-parsable sections for every region × group × locale", () => {
    for (const region of [...model.regions, "KIBRIS"])
      for (const locale of ["tr", "en"] as const)
        for (const pg of groups(locale)) {
          const a = buildFinanceDemoAnalysis(model, region, pg, locale, "t");
          const secs = sections(a.markdown);
          expect(secs.map((x) => sectionIcon(x.heading))).toEqual(["📊", "🔍", "🎯"]);
          expect(parseBullets(secs[0]!.body)).toEqual([]); // summary = paragraph
          expect(secs[0]!.body.length).toBeGreaterThan(80);
          const causes = parseBullets(secs[1]!.body);
          const actions = parseBullets(secs[2]!.body);
          expect(causes.length).toBeGreaterThanOrEqual(3);
          expect(causes.length).toBeLessThanOrEqual(5);
          expect(actions.length).toBeGreaterThanOrEqual(2);
          for (const c of causes) expect(c).toMatch(/^\*\*[^*]+\*\*: (?:[+-]?₺[\d.]+(?: [KMB]| Mr)?|₺0) \(.+ YoY\) — /);
          expect(a.markdown + JSON.stringify(a.facts)).not.toMatch(/NaN|undefined|Infinity/);
        }
  });

  it("matches the Cockpit numbers (30-day window vs same window last year)", () => {
    for (const row of snap30.regions.filter((r) => r.ciro > 0)) {
      const a = buildFinanceDemoAnalysis(model, row.bolge, undefined, "tr", "t");
      expect(a.facts.buDonem).toBeCloseTo(row.ciro, 2);
      expect(a.facts.gecenYil).toBeCloseTo(row.ciroPrev, 2);
      expect(a.facts.distFactors.length).toBeGreaterThan(0);
      expect(a.facts.channelFactors.map((c) => c.ad).sort()).toEqual(KOMUTA_DEMO_SEGMENTS.map((s) => s.ad).sort());
    }
    for (const h of snap30.heatmap)
      for (const cell of h.cells) {
        const a = buildFinanceDemoAnalysis(model, h.bolge, cell.grup, "tr", "t");
        expect(a.facts.yoyPct).toBeCloseTo(cell.yoyPct!, 6);
      }
  });

  it("explains an inactive region instead of returning blanks", () => {
    const a = buildFinanceDemoAnalysis(model, "Kıbrıs", undefined, "en", "t");
    expect(a.facts.buDonem).toBe(0);
    expect(a.markdown).toContain("## Summary");
    expect(a.markdown).toMatch(/not active|inactive/);
  });
});
