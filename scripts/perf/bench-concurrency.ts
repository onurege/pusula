/**
 * Two contention probes on the shared MSSQL pool:
 *   dup   — N identical cold cockpit requests at once (cache stampede).
 *   warm  — one cold cockpit request while a background warm loop is running
 *           (forced V3 marka refreshes, as refreshAllSnapshots does per scope).
 * Same env contract as bench-komuta.ts. Prints JSON lines.
 */
import {
  cachedClear,
  getKomutaFacets,
  getKomutaSnapshot,
  getWietnauerMarkaSnapshot,
  getTenantConfig,
  listMerkezScopes,
  closePool,
  runInWarmLane,
} from "../../packages/core/src/index.js";

const mode = process.argv[2] ?? "dup";
const n = Number(process.argv[3] ?? 3);
// "lane" → the background warm loop runs in the warm pool lane (production setup).
const useWarmLane = process.argv[4] === "lane";

const scopes = (await listMerkezScopes()).sort((a, b) => b.length - a.length);
const scope = scopes[0] ?? [];
await getKomutaFacets();
const cockpit = () => getKomutaSnapshot({ allowedDistKods: scope, unit: "tl", periodDays: 365 });

if (mode === "dup") {
  cachedClear("komuta");
  await getKomutaFacets();
  const t0 = performance.now();
  const each = await Promise.all(
    Array.from({ length: n }, async () => {
      const s = performance.now();
      await cockpit();
      return Math.round(performance.now() - s);
    }),
  );
  console.log(JSON.stringify({ perf: "dup", n, wallMs: Math.round(performance.now() - t0), each }));
} else {
  // Baseline: cold cockpit alone.
  cachedClear("komuta");
  await getKomutaFacets();
  let s = performance.now();
  await cockpit();
  const alone = Math.round(performance.now() - s);
  // Same request while a warm loop forces V3 marka n times back-to-back.
  cachedClear("komuta");
  await getKomutaFacets();
  let warming = true;
  const runWarm = useWarmLane ? runInWarmLane : <T,>(fn: () => T) => fn();
  const warmLoop = runWarm(async () => {
    let runs = 0;
    while (warming && runs < n) {
      await getWietnauerMarkaSnapshot({
        forceRefresh: true,
        strategicBrands: getTenantConfig().strategicBrands ?? [],
        allowedDistKods: scope,
      });
      runs++;
    }
    return runs;
  });
  await new Promise((r) => setTimeout(r, 300));
  s = performance.now();
  await cockpit();
  const duringWarm = Math.round(performance.now() - s);
  warming = false;
  const warmRuns = await warmLoop;
  console.log(
    JSON.stringify({ perf: "warm-contention", lane: useWarmLane, aloneMs: alone, duringWarmMs: duringWarm, warmRuns }),
  );
}
await closePool();
