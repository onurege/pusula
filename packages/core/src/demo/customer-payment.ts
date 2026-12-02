/**
 * Demo (fmcg-demo) müşteri tahsilat profili + ödeme bileşenli risk skoru.
 *
 * Harita müşteri modalı ödeme bileşenini tahsilat/ciro oranından display-time
 * hesaplar (customer-modal.tsx `computePaymentScore` + `enhanceRiskScoreWithPayment`).
 * Demo'da tahsilat `loadCustomerDetailFromMirror` (map.ts) içinde bu modülden
 * üretilir; seed (tools/seed-fmcg-demo.ts) de AYNI fonksiyonla saklanan risk
 * skorunu hesaplar → harita rengi, modal başlığı ve Risk Skoru paneli aynı
 * skoru gösterir. Kurallar customer-modal.tsx ile birebir tutulmalı.
 */

export type DemoPaymentMix = {
  tahsilatNakit: number;
  tahsilatCek: number;
  tahsilatSenet: number;
  tahsilatKK: number;
};

/** id'den deterministik [0,1) — FNV-1a + xorshift. */
function unit(id: number, salt: number): number {
  let h = 0x811c9dc5 ^ salt;
  const s = String(id);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/**
 * Son 30g tahsilat dağılımı. Tahsilat oranı satış ivmesine bağlı (düşen
 * müşteri daha az öder), çek+senet (vade) payı müşteriye göre değişir.
 */
export function demoCustomerPayment(id: number, ciro30: number, ciroPrev30: number): DemoPaymentMix {
  if (!(ciro30 > 0)) return { tahsilatNakit: 0, tahsilatCek: 0, tahsilatSenet: 0, tahsilatKK: 0 };
  const ratio = ciroPrev30 > 0 ? ciro30 / ciroPrev30 : 1;
  const u = unit(id, 17);
  const coverage =
    ratio < 0.5 ? 0.3 + u * 0.4 : ratio < 0.85 ? 0.6 + u * 0.35 : 0.86 + u * 0.18;
  const vadeShare = 0.15 + unit(id, 29) * 0.55;
  const kkShare = 0.04 + unit(id, 41) * 0.08;
  const toplam = ciro30 * coverage;
  const vade = toplam * vadeShare;
  const tahsilatCek = Math.round(vade * 0.7);
  const tahsilatSenet = Math.round(vade * 0.3);
  const tahsilatKK = Math.round(toplam * kkShare);
  const tahsilatNakit = Math.max(0, Math.round(toplam) - tahsilatCek - tahsilatSenet - tahsilatKK);
  return { tahsilatNakit, tahsilatCek, tahsilatSenet, tahsilatKK };
}

/** customer-modal.tsx `computePaymentScore` ile birebir. */
export function demoPaymentScore(ciro30: number, p: DemoPaymentMix): number | null {
  const toplam = p.tahsilatNakit + p.tahsilatCek + p.tahsilatSenet + p.tahsilatKK;
  if (ciro30 === 0 && toplam === 0) return null;
  if (ciro30 > 0 && toplam === 0) return 80;
  const coverage = ciro30 > 0 ? toplam / ciro30 : 1;
  const base =
    coverage >= 1.0 ? 10 : coverage >= 0.8 ? 25 : coverage >= 0.5 ? 50 : coverage >= 0.2 ? 75 : 90;
  const vadeShare = toplam > 0 ? (p.tahsilatCek + p.tahsilatSenet) / toplam : 0;
  const penalty = vadeShare > 0.8 ? 20 : vadeShare > 0.5 ? 10 : 0;
  return Math.min(100, base + penalty);
}

type Components = { momentum: number | null; behavioral: number | null; payment: number | null; engagement: number | null };
type Tier = "healthy" | "watch" | "risk" | "critical" | "unknown";

/** customer-modal.tsx `enhanceRiskScoreWithPayment` skor/tier kısmı ile birebir. */
export function blendRiskWithPayment<T extends { score: number | null; tier: Tier; components: Components }>(
  risk: T,
  payment: number | null,
): T {
  if (risk.tier === "unknown" || payment === null) return risk;
  const components = { ...risk.components, payment };
  const weights = { momentum: 0.4, behavioral: 0.3, payment: 0.2, engagement: 0.1 } as const;
  let wSum = 0;
  let weighted = 0;
  for (const [k, w] of Object.entries(weights) as [keyof typeof weights, number][]) {
    const v = components[k];
    if (v != null) {
      wSum += w;
      weighted += w * v;
    }
  }
  const score = wSum > 0 ? Math.round(weighted / wSum) : risk.score;
  const tier: Tier =
    score == null ? "unknown" : score < 30 ? "healthy" : score < 55 ? "watch" : score < 75 ? "risk" : "critical";
  return { ...risk, score, tier, components };
}
