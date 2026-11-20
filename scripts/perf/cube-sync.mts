/** Rebuild the local cockpit cube once and print the sync result + peak RSS (reads MSSQL, writes local SQLite only). */
import { refreshKomutaCube, closePool } from "../../packages/core/src/index.js";

let peak = process.memoryUsage().rss;
const base = peak;
const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 20);
const t0 = performance.now();
const r = await refreshKomutaCube();
clearInterval(timer);
console.log(JSON.stringify({ wallMs: Math.round(performance.now() - t0), peakRssDeltaMB: Math.round((peak - base) / 1048576), ...r }));
await closePool();
