/**
 * Cockpit / V3 cold-vs-warm benchmark against a live (read-only) MSSQL.
 *
 * Usage (from repo root, creds only via --env-file):
 *   TENANT=wietnauer W_MSSQL_ENCRYPT=false DEMO_DATE= NOW_MODE= PERF_LOG_SQL=1 \
 *   MSSQL_POOL_MAX=4 npx tsx --env-file=<.env> scripts/perf/bench-komuta.ts [scenario,...]
 *
 * Writes only to this checkout's local SQLite cache (data/<tenant>.sqlite).
 * Never sets forceRefresh on komuta (that would trigger the LLM brief); cold
 * runs are produced by clearing the cache entry first.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  cachedClear,
  getKomutaFacets,
  getKomutaSnapshot,
  getWietnauerMarkaSnapshot,
  getTenantConfig,
  listMerkezScopes,
  periyotToPeriodDays,
  closePool,
} from "../../packages/core/src/index.js";

type Scenario = {
  name: string;
  run: (scope: number[]) => Promise<unknown>;
};

const now = () => performance.now();

async function timed(label: string, fn: () => Promise<unknown>): Promise<number> {
  const t0 = now();
  await fn();
  const ms = Math.round(now() - t0);
  console.log(JSON.stringify({ perf: "step", label, ms }));
  return ms;
}

async function main() {
  const only = (process.argv[2] ?? "").split(",").filter(Boolean);
  const scopes = await listMerkezScopes();
  scopes.sort((a, b) => b.length - a.length);
  const scope = scopes[0] ?? [];
  console.log(
    JSON.stringify({
      perf: "meta",
      merkezScopes: scopes.length,
      scopeSizes: scopes.map((s) => s.length),
      benchScopeSize: scope.length,
      poolMax: process.env.MSSQL_POOL_MAX ?? "4",
    }),
  );
  const facets = await getKomutaFacets();
  const bolge = facets.bolgeler[0]?.kod ?? null;
  const kanal = facets.kanallar[0]?.kod ?? null;
  const urunGrup = facets.urunGruplari[0]?.kod ?? null;

  const komuta = (o: Parameters<typeof getKomutaSnapshot>[0]) => (s: number[]) =>
    getKomutaSnapshot({ allowedDistKods: s, ...o });

  const scenarios: Scenario[] = [
    { name: "komuta-tl-pd30", run: komuta({ unit: "tl", periodDays: 30 }) },
    { name: "komuta-tl-pd365", run: komuta({ unit: "tl", periodDays: periyotToPeriodDays("p12") }) },
    { name: "komuta-9le-pd365", run: komuta({ unit: "9le", periodDays: 365 }) },
    { name: "komuta-tl-pd365-bolge", run: komuta({ unit: "tl", periodDays: 365, bolge }) },
    { name: "komuta-tl-pd365-kanal", run: komuta({ unit: "tl", periodDays: 365, kanal }) },
    { name: "komuta-tl-pd365-urunGrup", run: komuta({ unit: "tl", periodDays: 365, urunGrup }) },
    { name: "komuta-tl-pd365-reel", run: komuta({ unit: "tl", periodDays: 365, reelTL: true }) },
    {
      name: "v3-marka",
      run: (s) =>
        getWietnauerMarkaSnapshot({
          strategicBrands: getTenantConfig().strategicBrands ?? [],
          allowedDistKods: s,
        }),
    },
  ];

  for (const sc of scenarios) {
    if (only.length && !only.includes(sc.name)) continue;
    cachedClear(sc.name.startsWith("v3-") ? "wietnauer-marka" : "komuta");
    // Facets live in the komuta domain too; re-prime so it is not counted.
    if (!sc.name.startsWith("v3-")) await getKomutaFacets();
    let snapshot: unknown;
    const cold = await timed(`${sc.name} cold`, async () => {
      snapshot = await sc.run(scope);
    });
    // DUMP_DIR → write the cold snapshot so two code versions can be diffed.
    if (process.env.DUMP_DIR) {
      mkdirSync(process.env.DUMP_DIR, { recursive: true });
      writeFileSync(path.join(process.env.DUMP_DIR, `${sc.name}.json`), JSON.stringify(snapshot, null, 1));
    }
    const hit = await timed(`${sc.name} hit`, () => sc.run(scope));
    console.log(JSON.stringify({ perf: "scenario", name: sc.name, coldMs: cold, hitMs: hit }));
  }
  await closePool();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
