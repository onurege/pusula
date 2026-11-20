// Dev-only fixture — Öngörü bandını backend hazır olmadan render etmek için.
import type { CockpitForesightSnapshot } from "@/lib/api";

export const FORESIGHT_FIXTURE: CockpitForesightSnapshot = {
  generatedAt: "2026-01-01T00:00:00.000Z",
  volumeUnit: "9L",
  horizonDays: 30,
  silent: {
    customerCount: 5,
    monthlyVolumeLoss: 120,
    paretoCount: 2,
    dists: [
      { distId: 1, distName: "Dist A", region: "Marmara", customerCount: 3, monthlyVolumeLoss: 90, paretoCount: 1, customers: [
        { id: 11, unvan: "Müşteri 1", sehir: "İstanbul", sessizGun: 45, monthlyVolume: 60, oncekiCiro: 9000, distId: 1 },
        { id: 12, unvan: "Müşteri 2", sehir: "Bursa", sessizGun: 38, monthlyVolume: 20, oncekiCiro: 3000, distId: 1 },
        { id: 13, unvan: "Müşteri 3", sehir: null, sessizGun: 33, monthlyVolume: 10, oncekiCiro: 1500, distId: 1 },
      ] },
      { distId: 2, distName: "Dist B", region: null, customerCount: 2, monthlyVolumeLoss: 30, paretoCount: 1, customers: [
        { id: 21, unvan: "Müşteri 4", sehir: "Ankara", sessizGun: 50, monthlyVolume: 20, oncekiCiro: 2000, distId: 2 },
        { id: 22, unvan: "Müşteri 5", sehir: "Ankara", sessizGun: 31, monthlyVolume: 10, oncekiCiro: 900, distId: 2 },
      ] },
    ],
  },
  stockout: {
    distCount: 2, skuCount: 3, lostVolume: 80, lowConfidenceShare: 0.4,
    dists: [
      { distId: 1, distName: "Dist A", region: "Marmara", skuCount: 2, lostVolume: 70, lowConfidenceCount: 1, skus: [
        { skuId: 101, skuName: "Ürün X", brand: "Marka 1", daysLeft: 4, forecastDailyVolume: 5, gapDays: 26, lostVolume: 50, turnoverDays: 12, confidence: "high" },
        { skuId: 102, skuName: "Ürün Y", brand: null, daysLeft: 12, forecastDailyVolume: 2, gapDays: 18, lostVolume: 20, turnoverDays: null, confidence: "low" },
      ] },
      { distId: 2, distName: "Dist B", region: null, skuCount: 1, lostVolume: 10, lowConfidenceCount: 0, skus: [
        { skuId: 201, skuName: "Ürün Z", brand: null, daysLeft: 20, forecastDailyVolume: 1, gapDays: 10, lostVolume: 10, turnoverDays: 30, confidence: "medium" },
      ] },
    ],
  },
  baseline: {
    monthlyVolume: 1200,
    byDist: [
      { distId: 1, distName: "Dist A", region: "Marmara", monthlyVolume: 800 },
      { distId: 2, distName: "Dist B", region: null, monthlyVolume: 400 },
    ],
  },
};
