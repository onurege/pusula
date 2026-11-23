/** Cube load time, retained memory, transient RSS and per-table SQLite size (local only, no MSSQL). */
import { getUsableCube, getLocalDb } from "../../packages/core/src/index.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const gc = (globalThis as { gc?: () => void }).gc;
gc?.();
const before = process.memoryUsage();
let peakRss = before.rss;
const timer = setInterval(() => (peakRss = Math.max(peakRss, process.memoryUsage().rss)), 5);
const t0 = performance.now();
const cube = getUsableCube();
const loadMs = Math.round(performance.now() - t0);
peakRss = Math.max(peakRss, process.memoryUsage().rss);
clearInterval(timer);
gc?.();
const after = process.memoryUsage();
const db = getLocalDb(root);
let tables: Array<{ name: string; bytes: number }> = [];
try {
  tables = db.prepare(`SELECT name, SUM(pgsize) bytes FROM dbstat WHERE name LIKE 'cube3_%' GROUP BY name`).all() as typeof tables;
} catch {
  /* dbstat unavailable */
}
const rows = cube
  ? Object.fromEntries((["R", "P", "L", "B", "C"] as const).map((t) => [t, cube[t].n]).concat(
      (["GR", "GP", "GL", "GB", "GC"] as const).filter((t) => cube[t]).map((t) => [t, cube[t]!.table.n]),
    ))
  : null;
const mb = (b: number) => Math.round(b / 1048576);
console.log(JSON.stringify({
  loaded: cube != null,
  productFilter: cube?.productFilter,
  rows,
  loadMs,
  retainedHeapMB: mb(after.heapUsed - before.heapUsed),
  retainedArrayBuffersMB: mb(after.arrayBuffers - before.arrayBuffers),
  peakRssDeltaMB: mb(peakRss - before.rss),
  cubeTablesMB: mb(tables.reduce((a, t) => a + t.bytes, 0)),
  tables: Object.fromEntries(tables.map((t) => [t.name, mb(t.bytes)])),
}));
