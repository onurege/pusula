/**
 * Demo seed — Cockpit / Komuta (`/api/komuta`, `getKomutaSnapshot` in
 * `packages/core/src/komuta.ts`).
 *
 * The synthetic model and snapshot builder live in core
 * (`packages/core/src/demo/komuta-demo.ts`) so the API can compute ANY Cockpit
 * filter combination (bölge × kanal × ürün grubu × periyot × dil) at runtime
 * for `demoData` tenants. This module:
 *
 *   - persists the model input (`komuta-demo/model-input-v1`: map_customers
 *     subset + distributor names + 30-day net revenue target) — runtime builds
 *     the exact same model from it → seed and runtime numbers are identical;
 *   - pre-bakes the Cockpit's first-paint views for every period × locale:
 *       key = [CACHE_VERSION, "tl", scopeKey, locale, `pd${periodDays}`].join("-")
 *       scopeKey = "all-all" + one-filter variants "-b<bölge>" / "-k<kanal>" /
 *       "-g<ürün grubu>" (combined filters are computed on demand);
 *   - writes facets ("facets-v5") and the region→city map ("region-city-map-v1").
 *
 * The Finans Agentı (`analyzeRegionAnomaly`) uses the same persisted model.
 *
 * READ-ONLY rule: writes only to the SQLite cache via `cachedWrite`.
 */
import { DEMO_TOTAL_NET } from "./yonetim";
import {
  KOMUTA_DEMO_INPUT_DOMAIN,
  KOMUTA_DEMO_INPUT_KEY,
  KOMUTA_DEMO_PERIODS,
  KOMUTA_SNAPSHOT_CACHE_VERSION,
  buildKomutaDemoFacets,
  buildKomutaDemoModel,
  buildKomutaDemoSnapshot,
  cachedWrite,
  encodeKomutaDemoInput,
  komutaDemoScopeKey,
  komutaDemoSeedFilters,
  resolveKomutaDemoScope,
  type KomutaDemoCustomer,
  type KomutaDemoInput,
  type KomutaDemoScope,
  type KomutaLocale,
} from "@enroute/core";

const CACHE_DOMAIN = "komuta";
const FACETS_KEY = "facets-v5";
const REGION_CITY_MAP_KEY = "region-city-map-v1";
const LOCALES: readonly KomutaLocale[] = ["tr", "en"];

/** Subset of the seed's Customer shape this module needs (structural). */
export type KomutaSeedCustomer = KomutaDemoCustomer;

export type KomutaSeedSummary = {
  keys: string[];
  bytes: number;
  defaultTotal30d: number;
  /** Varsayılan Cockpit 30g hacim KPI'ı — Öngörü bandı bu tabana kalibre edilir. */
  defaultVolume30d: number;
};

function toInput(customers: readonly KomutaSeedCustomer[], distributorNames: readonly string[]): KomutaDemoInput {
  return {
    customers: customers.map((c) => ({
      sehir: c.sehir,
      daysSinceLastSale: c.daysSinceLastSale,
      ciro30d: c.ciro30d,
      ciroYoy30d: c.ciroYoy30d,
      fatura30d: c.fatura30d,
      faturaPrev30d: c.faturaPrev30d,
    })),
    distributorNames: [...distributorNames],
    totalNet: DEMO_TOTAL_NET,
  };
}

export function seedKomuta(
  customers: readonly KomutaSeedCustomer[],
  distributorNames: readonly string[],
): KomutaSeedSummary {
  const input = toInput(customers, distributorNames);
  const model = buildKomutaDemoModel(input);
  const { facets, regionCityMap } = buildKomutaDemoFacets(model);
  const generatedAt = new Date().toISOString();

  const keys: string[] = [];
  let bytes = 0;
  let defaultTotal30d = 0;
  let defaultVolume30d = 0;
  for (const filters of komutaDemoSeedFilters(model)) {
    const scope = resolveKomutaDemoScope(model, filters);
    const scopeKey = komutaDemoScopeKey(filters);
    for (const period of KOMUTA_DEMO_PERIODS) {
      for (const locale of LOCALES) {
        const snap = buildKomutaDemoSnapshot(model, scope, period.days, locale, generatedAt);
        const key = [KOMUTA_SNAPSHOT_CACHE_VERSION, "tl", scopeKey, locale, `pd${period.days}`].join("-");
        cachedWrite(CACHE_DOMAIN, key, snap, 850);
        keys.push(key);
        bytes += JSON.stringify(snap).length;
        if (scopeKey === "all-all" && period.days === 30 && locale === "tr") {
          defaultTotal30d = snap.kpis.find((k) => k.id === "ciro")?.value ?? 0;
          defaultVolume30d = snap.kpis.find((k) => k.id === "hacim")?.value ?? 0;
        }
      }
    }
  }
  cachedWrite(CACHE_DOMAIN, FACETS_KEY, facets, 200);
  cachedWrite(CACHE_DOMAIN, REGION_CITY_MAP_KEY, regionCityMap, 100);
  // Runtime (any filter combination + Finans Agentı) rebuilds the model from this.
  const payload = encodeKomutaDemoInput(input);
  cachedWrite(KOMUTA_DEMO_INPUT_DOMAIN, KOMUTA_DEMO_INPUT_KEY, payload, 50);
  bytes += JSON.stringify(payload).length;
  keys.push(FACETS_KEY, REGION_CITY_MAP_KEY, `${KOMUTA_DEMO_INPUT_DOMAIN}/${KOMUTA_DEMO_INPUT_KEY}`);
  return { keys, bytes, defaultTotal30d, defaultVolume30d };
}

/** Pure builder for inspection scripts (no cache writes). */
export function buildKomutaDemo(
  customers: readonly KomutaSeedCustomer[],
  distributorNames: readonly string[],
  opts: {
    filters?: { bolge?: string; kanal?: string; urunGrup?: string };
    scope?: Partial<KomutaDemoScope>;
    periodDays?: number;
    locale?: KomutaLocale;
  } = {},
) {
  const model = buildKomutaDemoModel(toInput(customers, distributorNames));
  const filters = opts.filters ?? {};
  const scope: KomutaDemoScope = { ...resolveKomutaDemoScope(model, filters), ...opts.scope };
  const periodDays = opts.periodDays ?? 365;
  const locale = opts.locale ?? "tr";
  const snap = buildKomutaDemoSnapshot(model, scope, periodDays, locale, new Date().toISOString());
  const key = [KOMUTA_SNAPSHOT_CACHE_VERSION, "tl", komutaDemoScopeKey(filters), locale, `pd${periodDays}`].join("-");
  return { snap, key, ...buildKomutaDemoFacets(model), periods: KOMUTA_DEMO_PERIODS };
}
