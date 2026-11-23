/** Per-method timing of KomutaCubeQuery on the local cube (no MSSQL). Optional arg: ürün grubu kodu. */
import { getUsableCube, KomutaCubeQuery } from "../../packages/core/src/index.js";

const cube = getUsableCube();
if (!cube) throw new Error("no usable cube");
const urunGrup = process.argv[2] ?? null;
const w = (pd: number) => ({
  son: { lower: -pd, upper: 1 }, onceki: { lower: -2 * pd, upper: -pd },
  yoy: { lower: -(365 + pd), upper: -365 }, twoYr: { lower: -(730 + pd), upper: -730 }, outerScanDays: pd + 770,
});
const methods = ["kpis", "scales", "regions", "channels", "channelMonthly", "channelByType", "monthlyTrend", "matrix", "heatmap", "reps", "topDists", "portfolio", "customerTypeBrand"] as const;
for (const unit of ["tl", "9le"] as const) {
  for (let rep = 0; rep < 3; rep++) {
    const t0 = performance.now();
    const q = new KomutaCubeQuery(cube, { unit, distKods: null, bolge: null, kanal: null, urunGrup, windows: w(365) });
    const times: Record<string, number> = { ctor: performance.now() - t0 };
    for (const m of methods) {
      const s = performance.now();
      (q[m] as () => unknown).call(q);
      times[m] = performance.now() - s;
    }
    const total = Object.values(times).reduce((a, b) => a + b, 0);
    if (rep === 0 || rep === 2) console.log(unit, rep === 0 ? "first" : "warm ", "total", total.toFixed(1), Object.entries(times).map(([k, v]) => `${k}=${v.toFixed(1)}`).join(" "));
  }
}
