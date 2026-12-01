/**
 * Demo "AI Analizi" — `/api/radars/:id/explain` cevabını (`{question, brief,
 * sql, rowCount, sampleRows, steps}`) LLM/MSSQL olmadan DETERMİNİSTİK üretir.
 * YALNIZ `demoData` tenant'ı.
 *
 * Müşteri kartı soruyu `TBLMUSTERI.LNGKOD = {id}` içerecek şekilde kurar
 * (customer-modal.tsx `runExplain`); id ayrıştırılabilir ve haritada varsa
 * müşteriye özel analiz, aksi halde portföy geneli analiz döner — hiçbir
 * durumda hata fırlatmaz.
 */
import { getLocalDb } from "../local-db.js";
import {
  type DemoCustomerProfile,
  type DemoLocale,
  buildDemoCustomerProfile,
  categoryLabel,
  demoRng,
  fmtInt,
  fmtPct,
  fmtTl,
  loadDemoCustomerContext,
  pctChange,
  resolveDemoRepoRoot,
  tierLabel,
} from "./customer-data.js";

export type DemoExplainResponse = {
  question: string;
  brief: string;
  sql: string;
  rowCount: number;
  sampleRows: Record<string, unknown>[];
  steps: unknown[];
};

/** Sorudan müşteri id'sini çıkarır (`LNGKOD = 1000123` / `LNGMUSTERIKOD = …`). */
export function parseExplainCustomerId(question: string): number | null {
  const m = question.match(/LNG(?:MUSTERI)?KOD\s*=\s*(\d{1,10})/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) ? n : null;
}

/** Ana giriş — server.ts demo dalı bunu çağırır. ASLA throw etmez. */
export function buildDemoExplainResponse(question: string, locale: DemoLocale = "tr"): DemoExplainResponse {
  try {
    const id = parseExplainCustomerId(question);
    if (id != null) {
      const ctx = loadDemoCustomerContext(id);
      if (ctx) return buildDemoCustomerExplain(buildDemoCustomerProfile(ctx.row, ctx.peers), question, locale);
    }
    return buildDemoPortfolioExplain(question, locale, loadPortfolioStats());
  } catch (err) {
    console.error("[demo explain] fallback:", err);
    return buildDemoPortfolioExplain(question, locale, null);
  }
}

// ---------------------------------------------------------------------------
// Müşteri analizi
// ---------------------------------------------------------------------------

export function buildDemoCustomerExplain(
  profile: DemoCustomerProfile,
  question: string,
  locale: DemoLocale = "tr",
): DemoExplainResponse {
  const { row } = profile;
  const isEn = locale === "en";
  const rng = demoRng(row.id, 4);

  // Kırılım penceresi: son 30g ciro yoksa 90g'e genişlet (boş tablo yerine).
  const use90 = !(row.ciro30 > 0);
  const windowCiro = use90 ? Math.max(row.ciroT90, profile.monthlyBaseline * 3) : row.ciro30;
  const windowDays = use90 ? 90 : 30;
  const holdings = use90 ? [...profile.current, ...profile.dropped] : profile.current;
  const weights = holdings.map((h) => (h.share > 0 ? h.share : 0.15));
  const wSum = weights.reduce((a, b) => a + b, 0) || 1;
  const fatura = Math.max(1, use90 ? row.faturaPrev30 + row.fatura30 + 1 : row.fatura30);

  const sampleRows = holdings.map((h, i) => {
    const ciro = Math.round((windowCiro * weights[i]!) / wSum);
    const koli = Math.max(1, Math.round(ciro / (h.brand.skus[0]?.koliFiyat ?? 400)));
    return {
      URUN_GRUBU: categoryLabel(h.brand.kategori, locale),
      MARKA: h.brand.ad,
      CIRO_TL: ciro,
      MIKTAR_KOLI: koli,
      FATURA_SAYISI: Math.max(1, Math.min(fatura, Math.round(fatura * (0.4 + weights[i]! / wSum)))),
      PAY_YUZDE: Math.round((weights[i]! / wSum) * 1000) / 10,
    };
  });
  sampleRows.sort((a, b) => b.CIRO_TL - a.CIRO_TL);

  const momPct = pctChange(row.ciro30, row.ciroPrev30);
  const yoyPct = pctChange(row.ciro30, row.ciroYoy30);
  const basePct = pctChange(row.ciro30, profile.monthlyBaseline);
  const sinceSale = row.daysSinceLastSale;
  const sinceVisit = row.daysSinceLastVisit;
  const dropped = profile.dropped[0];
  const untouched = profile.untouched[0];
  const top = sampleRows[0];
  const second = sampleRows[1];

  const L: string[] = [];
  const loc = [row.sehir, row.ilce].filter(Boolean).join(" / ");
  const score = row.riskScore != null ? ` · ${row.riskScore}/100` : "";
  L.push(`${row.unvan} — ${loc}${row.distributor ? ` · ${row.distributor}` : ""}`);
  L.push(isEn ? `Risk level: ${tierLabel(row.riskTier, locale)}${score}` : `Risk seviyesi: ${tierLabel(row.riskTier, locale)}${score}`);
  L.push("");

  // Yönetici özeti
  if (isEn) {
    L.push(
      row.ciro30 > 0
        ? `Summary: ${fmtTl(row.ciro30, locale)} of revenue on ${fmtInt(row.fatura30, locale)} invoices in the last 30 days` +
            `${momPct != null ? `, ${fmtPct(momPct, locale)} vs the previous 30 days` : ""}` +
            `${yoyPct != null ? ` and ${fmtPct(yoyPct, locale)} vs the same period last year` : ""}. ` +
            `The 90-day monthly average is ${fmtTl(profile.monthlyBaseline, locale)}.`
        : `Summary: no sales in the last 30 days (last sale ${sinceSale ?? "?"} days ago). Over the last 90 days the account generated ${fmtTl(windowCiro, locale)}; the breakdown below uses that 90-day window.`,
    );
  } else {
    L.push(
      row.ciro30 > 0
        ? `Özet: Son 30 günde ${fmtInt(row.fatura30, locale)} faturada ${fmtTl(row.ciro30, locale)} ciro` +
            `${momPct != null ? `; önceki 30 güne göre ${fmtPct(momPct, locale)}` : ""}` +
            `${yoyPct != null ? `, geçen yılın aynı dönemine göre ${fmtPct(yoyPct, locale)}` : ""}. ` +
            `90 günlük aylık ortalama ${fmtTl(profile.monthlyBaseline, locale)}.`
        : `Özet: Son 30 günde satış yok (son satış ${sinceSale ?? "?"} gün önce). Son 90 günde ${fmtTl(windowCiro, locale)} ciro üretilmişti; aşağıdaki kırılım 90 günlük pencereden.`,
    );
  }
  L.push("");

  // Ürün grubu kırılımı
  L.push(isEn ? `Product group / brand breakdown (last ${windowDays} days):` : `Ürün grubu / marka kırılımı (son ${windowDays} gün):`);
  for (const r of sampleRows.slice(0, 4)) {
    L.push(
      isEn
        ? `• ${r.MARKA} (${r.URUN_GRUBU}) — ${fmtTl(r.CIRO_TL, locale)} · ${r.PAY_YUZDE}% share · ${fmtInt(r.MIKTAR_KOLI, locale)} ${r.MIKTAR_KOLI === 1 ? "case" : "cases"}`
        : `• ${r.MARKA} (${r.URUN_GRUBU}) — ${fmtTl(r.CIRO_TL, locale)} · pay %${r.PAY_YUZDE} · ${fmtInt(r.MIKTAR_KOLI, locale)} koli`,
    );
  }
  L.push("");

  // Teşhis
  L.push(isEn ? "Diagnosis:" : "Teşhis:");
  if (top) {
    const conc = second ? top.PAY_YUZDE + second.PAY_YUZDE : top.PAY_YUZDE;
    L.push(
      isEn
        ? `• ${top.MARKA}${second ? ` and ${second.MARKA}` : ""} make up ${Math.round(conc)}% of revenue — ${conc >= 70 ? "a concentrated basket; one brand slipping would hit the account hard" : "a reasonably balanced basket"}.`
        : `• ${top.MARKA}${second ? ` ve ${second.MARKA}` : ""} cironun %${Math.round(conc)} kadarını oluşturuyor — ${conc >= 70 ? "sepet yoğunlaşmış; tek markadaki düşüş hesabı ciddi etkiler" : "sepet görece dengeli"}.`,
    );
  }
  if (basePct != null) {
    L.push(
      isEn
        ? `• Revenue is ${fmtPct(basePct, locale)} against the 90-day monthly average — ${basePct <= -30 ? "a clear downward break" : basePct < 0 ? "a mild softening" : "momentum is positive"}.`
        : `• Ciro 90 günlük aylık ortalamaya göre ${fmtPct(basePct, locale)} — ${basePct <= -30 ? "belirgin bir aşağı kırılım" : basePct < 0 ? "hafif bir yumuşama" : "ivme pozitif"}.`,
    );
  }
  L.push(
    isEn
      ? `• Last sale ${sinceSale ?? "?"} days ago, last visit ${sinceVisit ?? "?"} days ago; ${fmtInt(row.ziyaret90, locale)} visits in 90 days (target rhythm ≈ every ${profile.orderCycleDays} days).`
      : `• Son satış ${sinceSale ?? "?"} gün, son ziyaret ${sinceVisit ?? "?"} gün önce; 90 günde ${fmtInt(row.ziyaret90, locale)} ziyaret (hedef ritim ≈ ${profile.orderCycleDays} günde bir).`,
  );
  if (dropped) {
    L.push(
      isEn
        ? `• ${dropped.brand.ad} (${categoryLabel(dropped.brand.kategori, locale)}) was in the basket during the past year but has not been ordered in the last 30 days.`
        : `• ${dropped.brand.ad} (${categoryLabel(dropped.brand.kategori, locale)}) geçen yıl sepette vardı, son 30 günde hiç sipariş edilmedi.`,
    );
  }
  L.push("");

  // Öneriler
  L.push(isEn ? "Recommendations:" : "Öneriler:");
  const recs: string[] = [];
  const stressed = row.riskTier === "critical" || row.riskTier === "risk";
  if (stressed) {
    recs.push(
      isEn
        ? `Schedule a visit within 48 hours; open with ${top?.MARKA ?? "the core brand"} and confirm whether a competitor or a payment issue is behind the slowdown.`
        : `48 saat içinde ziyaret planla; ${top?.MARKA ?? "ana marka"} ile aç ve yavaşlamanın arkasında rakip mi tahsilat sorunu mu olduğunu netleştir.`,
    );
  } else if (row.riskTier === "watch") {
    recs.push(
      isEn
        ? `Move the account to a weekly visit rhythm for the next 4 weeks and track ${top?.MARKA ?? "the core brand"} sell-out on every call.`
        : `Önümüzdeki 4 hafta hesabı haftalık ziyaret ritmine al ve her ziyarette ${top?.MARKA ?? "ana marka"} sell-out'unu takip et.`,
    );
  } else {
    recs.push(
      isEn
        ? `Protect the cadence: keep the ${profile.orderCycleDays}-day order rhythm and propose a family-size pack of ${top?.MARKA ?? "the core brand"} to lift basket value.`
        : `Ritmi koru: ${profile.orderCycleDays} günlük sipariş döngüsünü sürdür ve sepet değerini artırmak için ${top?.MARKA ?? "ana marka"} aile boyu paketini öner.`,
    );
  }
  if (dropped) {
    recs.push(
      isEn
        ? `Win back ${dropped.brand.ad}: offer a ${rng.int(2, 4)}-case restart order on ${dropped.skus[0]?.ad ?? dropped.brand.ad}.`
        : `${dropped.brand.ad} geri kazanımı: ${dropped.skus[0]?.ad ?? dropped.brand.ad} için ${rng.int(2, 4)} kolilik yeniden başlangıç siparişi teklif et.`,
    );
  }
  if (untouched) {
    recs.push(
      isEn
        ? `Cross-sell ${untouched.ad} (${categoryLabel(untouched.kategori, locale)}) — similar outlets in ${row.bolge ?? "the region"} already stock it; start with ${untouched.skus[0]?.ad ?? untouched.ad}.`
        : `${untouched.ad} (${categoryLabel(untouched.kategori, locale)}) çapraz satışı — ${row.bolge ?? "bölge"} genelinde benzer noktalar zaten listeliyor; ${untouched.skus[0]?.ad ?? untouched.ad} ile başla.`,
    );
  }
  recs.forEach((r, i) => L.push(`${i + 1}. ${r}`));

  const sql = [
    "SELECT TOP 10",
    "  g.TXTAD               AS URUN_GRUBU,",
    "  e.TXTAD               AS MARKA,",
    "  SUM(d.DBLNETFIYAT)    AS CIRO_TL,",
    "  SUM(d.DBLMIKTAR)      AS MIKTAR_KOLI,",
    "  COUNT(DISTINCT f.LNGBELGEKOD) AS FATURA_SAYISI",
    "FROM dbo.TBLMSDFATURA f",
    "INNER LOOP JOIN dbo.TBLMSDBELGEDETAY d",
    "  ON d.LNGYIL = f.LNGYIL AND d.LNGFATURAKOD = f.LNGBELGEKOD AND d.LNGDISTKOD = f.LNGDISTKOD",
    "INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD",
    "LEFT JOIN dbo.TBLURUNGRUP g ON g.TXTKOD = u.TXTURUNGRUPKOD AND g.LNGDISTKOD = u.LNGDISTKOD",
    "LEFT JOIN dbo.TBLURUNEKGRUP e ON e.TXTKOD = u.TXTURUNEKGRUPKOD",
    `WHERE f.LNGMUSTERIKOD = ${row.id}`,
    "  AND f.BYTTUR = 0 AND f.BYTDURUM = 0",
    `  AND f.TRHISLEMTARIHI >= DATEADD(day, -${windowDays}, CAST('${profile.today}' AS DATE))`,
    "GROUP BY g.TXTAD, e.TXTAD",
    "ORDER BY CIRO_TL DESC",
  ].join("\n");

  return {
    question,
    brief: L.join("\n"),
    sql,
    rowCount: sampleRows.length,
    sampleRows: sampleRows.slice(0, 8),
    steps: [],
  };
}

// ---------------------------------------------------------------------------
// Portföy (genel) analizi — id yok / bulunamadı
// ---------------------------------------------------------------------------

export type DemoPortfolioStats = {
  musteri: number;
  ciro30: number;
  ciroPrev30: number;
  ciroYoy30: number;
  tiers: { healthy: number; watch: number; risk: number; critical: number };
  regions: { bolge: string; musteri: number; ciro30: number; ciroYoy30: number }[];
};

function loadPortfolioStats(): DemoPortfolioStats | null {
  const db = getLocalDb(resolveDemoRepoRoot());
  const t = db
    .prepare(
      `SELECT COUNT(*) AS musteri,
              SUM(COALESCE(ciro_30d,0)) AS ciro30,
              SUM(COALESCE(ciro_prev_30d,0)) AS ciroPrev30,
              SUM(COALESCE(ciro_yoy_30d,0)) AS ciroYoy30,
              SUM(CASE WHEN risk_tier_v2='healthy' THEN 1 ELSE 0 END) AS healthy,
              SUM(CASE WHEN risk_tier_v2='watch' THEN 1 ELSE 0 END) AS watch,
              SUM(CASE WHEN risk_tier_v2='risk' THEN 1 ELSE 0 END) AS risk,
              SUM(CASE WHEN risk_tier_v2='critical' THEN 1 ELSE 0 END) AS critical
       FROM map_customers`,
    )
    .get() as Record<string, number | null> | undefined;
  if (!t || !t.musteri) return null;
  const regions = db
    .prepare(
      `SELECT bolge, COUNT(*) AS musteri,
              SUM(COALESCE(ciro_30d,0)) AS ciro30,
              SUM(COALESCE(ciro_yoy_30d,0)) AS ciroYoy30
       FROM map_customers WHERE bolge IS NOT NULL AND bolge <> ''
       GROUP BY bolge ORDER BY ciro30 DESC`,
    )
    .all() as DemoPortfolioStats["regions"];
  return {
    musteri: Number(t.musteri ?? 0),
    ciro30: Number(t.ciro30 ?? 0),
    ciroPrev30: Number(t.ciroPrev30 ?? 0),
    ciroYoy30: Number(t.ciroYoy30 ?? 0),
    tiers: {
      healthy: Number(t.healthy ?? 0),
      watch: Number(t.watch ?? 0),
      risk: Number(t.risk ?? 0),
      critical: Number(t.critical ?? 0),
    },
    regions,
  };
}

export function buildDemoPortfolioExplain(
  question: string,
  locale: DemoLocale = "tr",
  stats: DemoPortfolioStats | null,
): DemoExplainResponse {
  const isEn = locale === "en";
  const s: DemoPortfolioStats = stats ?? {
    musteri: 2000,
    ciro30: 38_200_000,
    ciroPrev30: 36_900_000,
    ciroYoy30: 57_200_000,
    tiers: { healthy: 1129, watch: 515, risk: 137, critical: 219 },
    regions: [],
  };
  const mom = pctChange(s.ciro30, s.ciroPrev30);
  const yoy = pctChange(s.ciro30, s.ciroYoy30);
  const regs = s.regions.map((r) => ({ ...r, yoy: pctChange(r.ciro30, r.ciroYoy30) }));
  const lead = regs[0];
  const worst = [...regs].filter((r) => r.yoy != null).sort((a, b) => a.yoy! - b.yoy!)[0];
  const best = [...regs].filter((r) => r.yoy != null).sort((a, b) => b.yoy! - a.yoy!)[0];
  const riskShare = s.musteri > 0 ? Math.round(((s.tiers.risk + s.tiers.critical) / s.musteri) * 100) : 0;

  const L: string[] = [];
  if (isEn) {
    L.push(`Portfolio view — ${fmtInt(s.musteri, locale)} active outlets`);
    L.push("");
    L.push(
      `Summary: ${fmtTl(s.ciro30, locale)} of revenue in the last 30 days` +
        `${mom != null ? ` (${fmtPct(mom, locale)} vs the previous 30 days` : " ("}` +
        `${yoy != null ? `, ${fmtPct(yoy, locale)} vs the same period last year)` : ")"}.`,
    );
    if (lead) L.push(`• ${lead.bolge} is the largest region with ${fmtTl(lead.ciro30, locale)} (${fmtInt(lead.musteri, locale)} outlets).`);
    if (best && best.yoy != null) L.push(`• Best year-on-year trend: ${best.bolge} (${fmtPct(best.yoy, locale)}).`);
    if (worst && worst.yoy != null) L.push(`• Weakest year-on-year trend: ${worst.bolge} (${fmtPct(worst.yoy, locale)}) — the first place to look.`);
    L.push(`• ${fmtInt(s.tiers.critical, locale)} critical and ${fmtInt(s.tiers.risk, locale)} at-risk outlets (${riskShare}% of the portfolio) need a visit plan this week.`);
    L.push("");
    L.push("Recommendations:");
    L.push(`1. Start the week with the critical outlets${worst ? ` in ${worst.bolge}` : ""}; open each call with the account's top brand.`);
    L.push("2. Put the 'watch' outlets on a weekly visit rhythm for 4 weeks to stop them sliding into the risk band.");
    L.push("3. Use the customer cards' order suggestions to rebuild dropped brands before pushing new listings.");
  } else {
    L.push(`Portföy görünümü — ${fmtInt(s.musteri, locale)} aktif nokta`);
    L.push("");
    L.push(
      `Özet: Son 30 günde ${fmtTl(s.ciro30, locale)} ciro` +
        `${mom != null ? ` (önceki 30 güne göre ${fmtPct(mom, locale)}` : " ("}` +
        `${yoy != null ? `, geçen yılın aynı dönemine göre ${fmtPct(yoy, locale)})` : ")"}.`,
    );
    if (lead) L.push(`• En büyük bölge ${lead.bolge}: ${fmtTl(lead.ciro30, locale)} (${fmtInt(lead.musteri, locale)} nokta).`);
    if (best && best.yoy != null) L.push(`• Yıllık bazda en iyi trend: ${best.bolge} (${fmtPct(best.yoy, locale)}).`);
    if (worst && worst.yoy != null) L.push(`• Yıllık bazda en zayıf trend: ${worst.bolge} (${fmtPct(worst.yoy, locale)}) — ilk bakılacak yer.`);
    L.push(`• ${fmtInt(s.tiers.critical, locale)} kritik ve ${fmtInt(s.tiers.risk, locale)} riskli nokta (portföyün %${riskShare} kadarı) bu hafta ziyaret planı bekliyor.`);
    L.push("");
    L.push("Öneriler:");
    L.push(`1. Haftaya${worst ? ` ${worst.bolge} bölgesindeki` : ""} kritik noktalarla başla; her ziyareti hesabın ana markasıyla aç.`);
    L.push("2. 'İzlemede' noktaları 4 hafta boyunca haftalık ziyaret ritmine al ki risk bandına kaymasınlar.");
    L.push("3. Yeni listeleme zorlamadan önce müşteri kartlarındaki sipariş önerileriyle bırakılan markaları geri kazan.");
  }

  const sampleRows = regs.slice(0, 8).map((r) => ({
    BOLGE: r.bolge,
    MUSTERI_SAYISI: r.musteri,
    CIRO_30G: Math.round(r.ciro30),
    CIRO_GECEN_YIL: Math.round(r.ciroYoy30),
    DEGISIM_YUZDE: r.yoy != null ? Math.round(r.yoy * 10) / 10 : null,
  }));

  const sql = [
    "SELECT b.TXTAD AS BOLGE,",
    "       COUNT(DISTINCT m.LNGKOD) AS MUSTERI_SAYISI,",
    "       SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, -30, GETDATE()) THEN f.DBLNETTUTAR ELSE 0 END) AS CIRO_30G,",
    "       SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, -395, GETDATE())",
    "                 AND f.TRHISLEMTARIHI <  DATEADD(day, -365, GETDATE()) THEN f.DBLNETTUTAR ELSE 0 END) AS CIRO_GECEN_YIL",
    "FROM dbo.TBLMSDFATURA f",
    "INNER JOIN dbo.TBLMUSTERI m ON m.LNGKOD = f.LNGMUSTERIKOD",
    "LEFT JOIN dbo.TBLBOLGE b ON b.TXTKOD = m.TXTBOLGEKOD",
    "WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0",
    "  AND f.TRHISLEMTARIHI >= DATEADD(day, -395, GETDATE())",
    "GROUP BY b.TXTAD",
    "ORDER BY CIRO_30G DESC",
  ].join("\n");

  return { question, brief: L.join("\n"), sql, rowCount: sampleRows.length, sampleRows, steps: [] };
}
