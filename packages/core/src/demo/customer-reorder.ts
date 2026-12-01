/**
 * Demo Sipariş Önerisi — `ReorderResult`'ı (v1 overdue/winBack/crossSell +
 * v2 walletGap/peerCrossSell) müşterinin harita satırından DETERMİNİSTİK
 * sentezler. YALNIZ `demoData` tenant'ı; MSSQL'e gitmez.
 *
 * Tutarlılık kuralları (gerçek motorun `classify()` sözleşmesiyle aynı):
 *   - overdue: 1.2 × ortAralık < gecikme < 3 × ortAralık; gecikme ≥ son
 *     satıştan bu yana geçen gün (müşteri o günden beri hiç almadı).
 *   - winBack: gecikme > max(3 × ortAralık, 120 gün).
 *   - crossSell/peerCrossSell: müşterinin 365g'de hiç almadığı SKU'lar.
 */
import type {
  CrossSellItem,
  OverdueItem,
  ReorderResult,
  WinBackItem,
} from "../reorder.js";
import type { PeerCrossSellItem, WalletGapItem } from "../reorder-v2.js";
import {
  DEMO_CATEGORIES,
  type DemoCategoryId,
  type DemoCustomerProfile,
  type DemoLocale,
  type DemoSku,
  categoryLabel,
  demoGeneratedAt,
  demoRng,
  isoDaysBefore,
} from "./customer-data.js";

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function buildDemoReorder(profile: DemoCustomerProfile, locale: DemoLocale = "tr"): ReorderResult {
  const { row, today } = profile;
  const rng = demoRng(row.id, 2);
  const stressed = row.riskTier === "risk" || row.riskTier === "critical";
  const sinceSale = Math.max(0, row.daysSinceLastSale ?? 0);

  // --- overdue -------------------------------------------------------------
  const ownedSkus: DemoSku[] = profile.current.flatMap((h) => h.skus);
  const overdueN = Math.min(ownedSkus.length, stressed ? rng.int(3, 4) : rng.int(1, 3));
  const overdue: OverdueItem[] = ownedSkus.slice(0, overdueN).map((s) => {
    const gecikme = sinceSale + rng.int(2, 9);
    // ortAralık ∈ (gecikme/3, gecikme/1.2) → overdue bandı garanti.
    const ort = round1(gecikme / rng.range(1.45, 2.6));
    const siparisSayisi = Math.max(3, Math.round((365 / Math.max(ort, 1)) * rng.range(0.35, 0.75)));
    return {
      urunKod: s.kod,
      urunAd: s.ad,
      sonSiparis: isoDaysBefore(today, gecikme),
      ortAralikGun: ort,
      siparisSayisi,
      gunGecikti: Math.max(1, Math.round(gecikme - ort)),
    };
  });
  overdue.sort((a, b) => b.gunGecikti - a.gunGecikti);

  // --- winBack (bırakılan markaların SKU'ları) -----------------------------
  const droppedSkus = profile.dropped.flatMap((h) => h.skus);
  const winBack: WinBackItem[] = droppedSkus.slice(0, 3).map((s) => {
    const ort = round1(rng.range(12, 34));
    const gunGecti = Math.max(Math.round(3 * ort) + rng.int(6, 40), 121 + rng.int(0, 60));
    return {
      urunKod: s.kod,
      urunAd: s.ad,
      sonSiparis: isoDaysBefore(today, gunGecti),
      ortAralikGun: ort,
      siparisSayisi: rng.int(3, 9),
      gunGecti,
    };
  });
  winBack.sort((a, b) => b.gunGecti - a.gunGecti);

  // --- v1 crossSell (market-basket, çıpa ürünlü) ---------------------------
  const ownedAll = new Set<number>([
    ...ownedSkus.map((s) => s.kod),
    ...droppedSkus.map((s) => s.kod),
  ]);
  const anchors = ownedSkus.length > 0 ? ownedSkus : droppedSkus;
  const candidateSkus: DemoSku[] = [
    ...profile.untouched.flatMap((b) => b.skus.slice(0, 2)),
    ...profile.current.flatMap((h) => h.brand.skus.filter((s) => !ownedAll.has(s.kod)).slice(0, 1)),
  ];
  const crossSell: CrossSellItem[] = candidateSkus.slice(0, 5).map((s, i) => {
    const anchor = anchors[i % anchors.length]!;
    return {
      urunKod: s.kod,
      urunAd: s.ad,
      anchorUrunKod: anchor.kod,
      anchorUrunAd: anchor.ad,
      birlikteSayisi: Math.round(rng.range(60, 900) * (1 - i * 0.12)),
    };
  });
  crossSell.sort((a, b) => b.birlikteSayisi - a.birlikteSayisi);

  // --- v2 walletGap (kategori kapsam açığı) --------------------------------
  const peerN = Math.max(profile.peers.regionPeers, 40);
  const catShare = new Map<DemoCategoryId, number>();
  for (const h of profile.current) {
    catShare.set(h.brand.kategori, (catShare.get(h.brand.kategori) ?? 0) + h.share);
  }
  const walletGap: WalletGapItem[] = [];
  for (const cat of Object.keys(DEMO_CATEGORIES) as DemoCategoryId[]) {
    const share = catShare.get(cat);
    if (share == null) {
      const pen = Math.round(rng.range(34, 78));
      walletGap.push({
        urunGrupKod: cat.toUpperCase(),
        urunGrupAd: categoryLabel(cat, locale),
        tur: "hic-almadi",
        peerPenetrasyon: pen,
        peerMusteriSayi: Math.round((peerN * pen) / 100),
        oncelikSkoru: round1(pen * rng.range(0.9, 1.3)),
      });
    } else if (share < 0.22) {
      const pen = Math.round(rng.range(45, 85));
      walletGap.push({
        urunGrupKod: cat.toUpperCase(),
        urunGrupAd: categoryLabel(cat, locale),
        tur: "akran-alti",
        peerPenetrasyon: pen,
        peerMusteriSayi: Math.round((peerN * pen) / 100),
        oncelikSkoru: round1(pen * (1 - share) * rng.range(0.5, 0.8)),
      });
    }
  }
  if (walletGap.length === 0) {
    // Tüm kategorilerde güçlü müşteri — en düşük paylı kategoriyi "akran altı"
    // göster (panel hiçbir zaman boş kalmasın).
    const [cat, share] = [...catShare.entries()].sort((a, b) => a[1] - b[1])[0]!;
    const pen = Math.round(rng.range(55, 80));
    walletGap.push({
      urunGrupKod: cat.toUpperCase(),
      urunGrupAd: categoryLabel(cat, locale),
      tur: "akran-alti",
      peerPenetrasyon: pen,
      peerMusteriSayi: Math.round((peerN * pen) / 100),
      oncelikSkoru: round1(pen * (1 - share) * 0.6),
    });
  }
  walletGap.sort(
    (a, b) =>
      (a.tur === "hic-almadi" ? 0 : 1) - (b.tur === "hic-almadi" ? 0 : 1) || b.oncelikSkoru - a.oncelikSkoru,
  );

  // --- v2 peerCrossSell ------------------------------------------------------
  const peerCand: DemoSku[] = [
    ...profile.untouched.map((b) => b.skus[0]!),
    ...profile.current.flatMap((h) => h.brand.skus.filter((s) => !ownedAll.has(s.kod)).slice(0, 1)),
  ];
  const peerCrossSell: PeerCrossSellItem[] = peerCand.slice(0, 6).map((s, i) => {
    const pen = Math.round(rng.range(31, 74) * (1 - i * 0.05));
    const withAnchor = i % 2 === 0 && anchors.length > 0;
    return {
      urunKod: s.kod,
      urunAd: s.ad,
      peerPenetrasyon: Math.max(30, pen),
      peerMusteriSayi: Math.round((peerN * Math.max(30, pen)) / 100),
      ...(withAnchor ? { anchorUrunAd: anchors[i % anchors.length]!.ad } : {}),
      oncelikSkoru: round1(Math.max(30, pen) * rng.range(0.8, 1.2)),
    };
  });
  peerCrossSell.sort((a, b) => b.oncelikSkoru - a.oncelikSkoru);

  return {
    musteriKod: row.id,
    generatedAt: demoGeneratedAt(),
    overdue,
    winBack,
    crossSell,
    walletGap,
    peerCrossSell,
    ozet: {
      toplamGecikmis: overdue.length,
      toplamWinback: winBack.length,
      toplamCross: crossSell.length,
      gapSayi: walletGap.length,
      peerCrossSayi: peerCrossSell.length,
    },
  };
}
