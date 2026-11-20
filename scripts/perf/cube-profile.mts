/** Per-method timing of KomutaCubeQuery on the local cube (no MSSQL). */
import { getUsableCube, KomutaCubeQuery } from "../../packages/core/src/index.js";

const cube = getUsableCube();
if (!cube) throw new Error("no usable cube");
const w = (pd: number) => ({
  son: { lower: -pd, upper: 1 }, onceki: { lower: -2 * pd, upper: -pd },
  yoy: { lower: -(365 + pd), upper: -365 }, twoYr: { lower: -(730 + pd), upper: -730 }, outerScanDays: pd + 770,
});
for (const unit of ["tl", "9le"] as const) {
  for (let rep = 0; rep < 3; rep++) {
    const t0 = performance.now();
    const q = new KomutaCubeQuery(cube, { unit, distKods: null, bolge: null, kanal: null, urunGrup: null, windows: w(365) });
    const times: Record<string, number> = { ctor: performance.now() - t0 };
    for (const m of ["kpis", "scales", "regions", "channels", "channelMonthly", "channelByType", "monthlyTrend", "matrix", "heatmap", "reps", "topDists", "portfolio", "customerTypeBrand"] as const) {
      const s = performance.now();
      (q[m] as () => unknown).call(q);
      times[m] = performance.now() - s;
    }
    const total = Object.values(times).reduce((a, b) => a + b, 0);
    if (rep === 2) console.log(unit, "total", total.toFixed(1), Object.entries(times).map(([k, v]) => `${k}=${v.toFixed(1)}`).join(" "));
  }
}
