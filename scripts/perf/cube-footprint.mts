/** Cube load time, process memory delta and per-table SQLite size (local only, no MSSQL). */
import { getUsableCube, getLocalDb } from "../../packages/core/src/index.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
globalThis.gc?.();
const before = process.memoryUsage();
const t0 = performance.now();
const cube = getUsableCube();
const loadMs = Math.round(performance.now() - t0);
globalThis.gc?.();
const after = process.memoryUsage();
const db = getLocalDb(root);
let tables: unknown = null;
try {
  tables = db.prepare(`SELECT name, SUM(pgsize) bytes FROM dbstat WHERE name LIKE 'cube_%' GROUP BY name`).all();
} catch {
  tables = "dbstat unavailable";
}
console.log(JSON.stringify({
  loaded: cube != null,
  invoices: cube?.n,
  lines: cube?.lineNet.length,
  loadMs,
  heapMB: Math.round((after.heapUsed - before.heapUsed) / 1048576),
  arrayBuffersMB: Math.round((after.arrayBuffers - before.arrayBuffers) / 1048576),
  rssMB: Math.round((after.rss - before.rss) / 1048576),
  tables,
}));
