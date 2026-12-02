/**
 * Demo Öngörü (Foresight) — `ForesightResult`'ı (takvim + geçen yıl aynı
 * hafta + düşmüş kategoriler + segment kıyası + risk bayrakları + brif +
 * aksiyonlar) müşterinin harita satırından DETERMİNİSTİK sentezler.
 * YALNIZ `demoData` tenant'ı; MSSQL'e ve LLM'e gitmez.
 *
 * Ürün grubu = marka (demo portföyünde her marka tek bir ürün grubunu temsil
 * eder; marka adları dil-bağımsız olduğu için TR/EN çıktıda aynı kalır).
 *
 * Aksiyonlar gerçek akıştaki kalite kapısından (foresight.ts
 * `FORESIGHT_FLUFF_RX` + "en az bir sinyal adı içerir") geçecek şekilde
 * kurulur — testte doğrulanır.
 */
import type {
  CohortPick,
  DroppedCategory,
  DroppedCategoryUrgency,
  ForesightLocale,
  ForesightResult,
  RiskFlag,
  UpcomingEvent,
  YoyPurchase,
} from "../foresight.js";
import {
  type DemoCustomerProfile,
  categoryLabel,
  demoGeneratedAt,
  demoRng,
  fmtInt,
  fmtTl,
} from "./customer-data.js";

/** Türkçe "da/de" bağlacı — son ünlüye göre (kalın: a ı o u → "da", ince → "de"). */
function trDaDe(word: string): string {
  const vowels = word.toLocaleLowerCase("tr").match(/[aıoueiöü]/g);
  const last = vowels?.[vowels.length - 1];
  return last && "aıou".includes(last) ? "da" : "de";
}


/** Takvim olay adlarının EN karşılıkları (data/calendar/tr-2026.json). */
const EVENT_NAME_EN: Record<string, string> = {
  "Yılbaşı": "New Year's Day",
  "Sevgililer Günü": "Valentine's Day",
  "Ramazan başlangıcı": "Start of Ramadan",
  "Ramazan Bayramı 1. gün": "Eid al-Fitr (day 1)",
  "Nevruz": "Nowruz",
  "23 Nisan Ulusal Egemenlik ve Çocuk Bayramı": "National Sovereignty and Children's Day",
  "Emek ve Dayanışma Günü": "Labour Day",
  "Anneler Günü": "Mother's Day",
  "19 Mayıs Atatürk'ü Anma, Gençlik ve Spor Bayramı": "Youth and Sports Day",
  "Kurban Bayramı 1. gün": "Eid al-Adha (day 1)",
  "Babalar Günü": "Father's Day",
  "15 Temmuz Demokrasi ve Milli Birlik Günü": "Democracy and National Unity Day",
  "30 Ağustos Zafer Bayramı": "Victory Day",
  "Okul açılışı": "Back to school",
  "29 Ekim Cumhuriyet Bayramı": "Republic Day",
  "Öğretmenler Günü": "Teachers' Day",
  "Maaş günü (kamu)": "Payday (public sector)",
  "Maaş günü (özel)": "Payday (private sector)",
};

function eventName(name: string, locale: ForesightLocale): string {
  return locale === "en" ? (EVENT_NAME_EN[name] ?? name) : name;
}

/** Demo ölçeğine kalibre aciliyet — sentetik cirolar gerçek tenant'tan küçük
 *  olduğu için risk kademesi de hesaba katılır (kritik/riskli müşteride en
 *  büyük düşmüş grup HER ZAMAN "high"). */
function urgencyFor(
  baselineCiro: number,
  daysSinceLast: number,
  tier: DemoCustomerProfile["row"]["riskTier"],
  isTop: boolean,
): DroppedCategoryUrgency {
  if (isTop && (tier === "critical" || tier === "risk")) return "high";
  if (baselineCiro >= 100_000 && daysSinceLast >= 30) return "high";
  if (isTop && tier === "watch") return "medium";
  if (baselineCiro >= 20_000 && daysSinceLast >= 30) return "medium";
  if (baselineCiro >= 50_000) return "medium";
  return "low";
}

export function buildDemoForesight(
  profile: DemoCustomerProfile,
  customerLabel: string,
  calendarEvents: UpcomingEvent[],
  windowDays = 14,
  locale: ForesightLocale = "tr",
): ForesightResult {
  const { row } = profile;
  const isEn = locale === "en";
  const rng = demoRng(row.id, 3);

  // --- events: takvim kaynağı + müşteriye özel kategori ipuçları ----------
  const ownCats = [...new Set(profile.current.map((h) => categoryLabel(h.brand.kategori, locale)))];
  const events: UpcomingEvent[] = calendarEvents.map((e) => ({
    ...e,
    name: eventName(e.name, locale),
    category_hints:
      e.category_hints && e.category_hints.length > 0 ? e.category_hints : ownCats.slice(0, 3),
  }));

  // --- yoy: geçen yıl aynı pencere (bugün alınan + sonradan bırakılan) ----
  const weekFactor = (windowDays + 3) / 30;
  const lastYearMonthly = row.ciroYoy30 > 0 ? row.ciroYoy30 : Math.max(profile.monthlyBaseline, row.ciro30);
  const yoyHoldings = [...profile.current.slice(0, 5), ...profile.dropped.slice(0, 2)];
  const yoyWeights = yoyHoldings.map((h) => (h.share > 0 ? h.share : 0.12) * rng.range(0.7, 1.3));
  const wTotal = yoyWeights.reduce((a, b) => a + b, 0) || 1;
  const yoy: YoyPurchase[] = yoyHoldings
    .map((h, i) => {
      const ciro = Math.max(150, Math.round((lastYearMonthly * weekFactor * yoyWeights[i]!) / wTotal));
      const koli = Math.max(1, Math.round(ciro / (h.brand.skus[0]?.koliFiyat ?? 400)));
      return { urunGrubu: h.brand.ad, ciro, miktar: koli * 12 };
    })
    .sort((a, b) => b.ciro - a.ciro);

  // --- dropped: bırakılan markalar ---------------------------------------
  const dropped: DroppedCategory[] = profile.dropped
    .map((h) => {
      const baselineCiro = Math.max(
        900,
        Math.round(profile.monthlyBaseline * 3 * h.brand.weight * 0.012 * rng.range(0.7, 1.4)),
      );
      return {
        h,
        baselineCiro,
        // Son satıştan beri hiçbir şey alınmadıysa grup da en az o kadar sessiz.
        daysSinceLast: Math.max(rng.int(34, 78), (row.daysSinceLastSale ?? 0) + rng.int(0, 12)),
      };
    })
    .sort((a, b) => b.baselineCiro - a.baselineCiro)
    .map(({ h, baselineCiro, daysSinceLast }, i) => ({
      urunGrubu: h.brand.ad,
      baselineCiro,
      baselineMiktar: Math.max(1, Math.round(baselineCiro / (h.brand.skus[0]?.koliFiyat ?? 400))) * 12,
      recentCiro: 0,
      daysSinceLast,
      urgency: urgencyFor(baselineCiro, daysSinceLast, row.riskTier, i === 0),
    }))
    .sort((a, b) => {
      const rank = { high: 0, medium: 1, low: 2 } as const;
      return rank[a.urgency] - rank[b.urgency] || b.baselineCiro - a.baselineCiro;
    });

  // --- cohort: aynı şehir/bölge, bu hafta alınan ama bu müşterinin almadığı
  // Şehirde yeterli akran yoksa (<8) bölgeye genişlet.
  const cityCohort = profile.peers.cityPeers >= 8;
  const cohortTotal = cityCohort ? profile.peers.cityPeers : Math.max(profile.peers.regionPeers, 12);
  const cohort: CohortPick[] = profile.untouched.slice(0, rng.int(2, 4)).map((b, i) => {
    const buyers = Math.max(1, Math.round(cohortTotal * rng.range(0.32, 0.68) * (1 - i * 0.08)));
    return {
      urunGrubu: b.ad,
      cohortBuyerCount: Math.max(buyers, Math.ceil(cohortTotal * 0.3)),
      cohortTotalBuyers: cohortTotal,
      cohortCiro: Math.round(buyers * rng.range(650, 2_400)),
    };
  });
  cohort.sort((a, b) => b.cohortBuyerCount - a.cohortBuyerCount || b.cohortCiro - a.cohortCiro);

  // --- riskFlags ----------------------------------------------------------
  const riskFlags: RiskFlag[] = dropped
    .filter((d) => d.urgency === "high")
    .map((d) => ({
      kind: "dropped-high-value" as const,
      urunGrubu: d.urunGrubu,
      baselineCiro: d.baselineCiro,
      daysSinceLast: d.daysSinceLast,
      message: isEn
        ? `Used to buy ${fmtTl(d.baselineCiro, locale)} of ${d.urunGrubu}, no order in ${d.daysSinceLast} days — customer may have shifted to another channel`
        : `${d.urunGrubu} kategorisinden eskiden ${fmtTl(d.baselineCiro, locale)} alıyordu, ${d.daysSinceLast} gündür hiç sipariş yok — müşteri başka kanala kaymış olabilir`,
    }));

  const cohortScope = (cityCohort ? row.sehir : row.bolge) ?? row.sehir ?? row.bolge ?? null;
  const brief = buildBrief(profile, customerLabel, { events, yoy, dropped, cohort, riskFlags }, locale, cohortScope);
  const actions = buildActions(profile, { events, yoy, dropped, cohort, riskFlags }, locale, rng);

  return {
    customerId: row.id,
    generatedAt: demoGeneratedAt(),
    events,
    yoy,
    dropped,
    cohort,
    riskFlags,
    brief,
    actions,
  };
}

type Sig = {
  events: UpcomingEvent[];
  yoy: YoyPurchase[];
  dropped: DroppedCategory[];
  cohort: CohortPick[];
  riskFlags: RiskFlag[];
};

function buildBrief(
  profile: DemoCustomerProfile,
  label: string,
  s: Sig,
  locale: ForesightLocale,
  cohortScope: string | null,
): string {
  const isEn = locale === "en";
  const { row } = profile;
  const parts: string[] = [];
  const risk = s.riskFlags[0];
  const top = s.yoy[0];
  const ev = s.events[0];
  const lead = profile.current[0];

  if (risk) {
    parts.push(
      isEn
        ? `${label}: ${risk.urunGrubu} has gone quiet — the account used to buy ${fmtTl(risk.baselineCiro, locale)} in this group and has placed no order for ${risk.daysSinceLast} days, so the relationship is at risk this week.`
        : `${label}: ${risk.urunGrubu} grubunda ${fmtTl(risk.baselineCiro, locale)} alım yapan hesap ${risk.daysSinceLast} gündür hiç sipariş vermedi — bu hafta ilişki riski en öndeki konu.`,
    );
  } else if (!(row.ciro30 > 0)) {
    parts.push(
      isEn
        ? `${label} has placed no order in the last 30 days (last sale ${row.daysSinceLastSale ?? "?"} days ago) — this week's call should restart the order rhythm.`
        : `${label} son 30 günde sipariş vermedi (son satış ${row.daysSinceLastSale ?? "?"} gün önce) — bu haftaki ziyaretin hedefi sipariş ritmini yeniden başlatmak.`,
    );
  } else if (lead) {
    parts.push(
      isEn
        ? `${label} is buying steadily: ${lead.brand.ad} carries ${Math.round(lead.share * 100)}% of the last 30 days' ${fmtTl(row.ciro30, locale)} revenue.`
        : `${label} düzenli alım yapıyor: son 30 günün ${fmtTl(row.ciro30, locale)} cirosunda ${lead.brand.ad} payı %${Math.round(lead.share * 100)}.`,
    );
  }
  if (top) {
    parts.push(
      isEn
        ? `Same week last year ${top.urunGrubu} brought in ${fmtTl(top.ciro, locale)}${ev ? `, and ${ev.date} ${ev.name} falls within the next 14 days, so demand should repeat` : ""}.`
        : `Geçen yıl aynı hafta ${top.urunGrubu} ${fmtTl(top.ciro, locale)} ciro getirmişti${ev ? `; ${ev.date} ${ev.name} önümüzdeki 14 gün içinde olduğu için talep tekrar edecek` : ""}.`,
    );
  }
  const d = s.dropped.find((x) => x.urunGrubu !== risk?.urunGrubu);
  if (d) {
    parts.push(
      isEn
        ? `${d.urunGrubu} has also been dropped for ${d.daysSinceLast} days (previously ${fmtTl(d.baselineCiro, locale)}).`
        : `${d.urunGrubu} ${trDaDe(d.urunGrubu)} ${d.daysSinceLast} gündür alınmıyor (eskiden ${fmtTl(d.baselineCiro, locale)}).`,
    );
  }
  const c = s.cohort[0];
  if (c) {
    parts.push(
      isEn
        ? `${c.cohortBuyerCount}/${c.cohortTotalBuyers} similar customers in ${cohortScope ?? "the region"} bought ${c.urunGrubu} this week while this account did not — a ready cross-sell opening.`
        : `${cohortScope ?? "Bölge"} segmentinde ${c.cohortBuyerCount}/${c.cohortTotalBuyers} benzer müşteri bu hafta ${c.urunGrubu} aldı, bu hesap almadı — hazır bir çapraz satış fırsatı.`,
    );
  }
  return parts.join(" ");
}

function buildActions(
  profile: DemoCustomerProfile,
  s: Sig,
  locale: ForesightLocale,
  rng: ReturnType<typeof demoRng>,
): string[] {
  const isEn = locale === "en";
  const out: string[] = [];
  const risk = s.riskFlags[0];
  const ev = s.events[0];
  const top = s.yoy[0];

  if (risk) {
    out.push(
      isEn
        ? `Visit this week and ask why ${risk.urunGrubu} orders stopped — offer a 2-case restart order with a trial discount (${risk.daysSinceLast} days without an order, used to buy ${fmtTl(risk.baselineCiro, locale)})`
        : `Bu hafta ziyaret et ve ${risk.urunGrubu} siparişinin neden kesildiğini sor — deneme iskontolu 2 kolilik yeniden başlangıç siparişi teklif et (${risk.daysSinceLast} gündür sipariş yok, eskiden ${fmtTl(risk.baselineCiro, locale)} alıyordu)`,
    );
  }
  if (top) {
    const koli = Math.max(2, Math.round(top.miktar / 12));
    out.push(
      isEn
        ? `Load ${fmtInt(koli, locale)} cases of ${top.urunGrubu} ${ev ? `before ${ev.date} ${ev.name}` : "this week"} — same week last year it brought in ${fmtTl(top.ciro, locale)} (${top.urunGrubu}, same week last year)`
        : `${ev ? `${ev.date} ${ev.name} öncesi` : "Bu hafta"} ${top.urunGrubu} için ${fmtInt(koli, locale)} koli stok yükle — geçen yıl aynı hafta ${fmtTl(top.ciro, locale)} ciro buradan gelmişti (geçen yıl bu hafta ${top.urunGrubu})`,
    );
  }
  if (!risk) {
    const d = s.dropped[0];
    if (d) {
      out.push(
        isEn
          ? `Pitch ${d.urunGrubu} again with a mixed starter case — no order in ${d.daysSinceLast} days, used to buy ${fmtTl(d.baselineCiro, locale)} (dropped category: ${d.urunGrubu})`
          : `${d.urunGrubu} için karma başlangıç kolisiyle yeniden teklif sun — ${d.daysSinceLast} gündür almıyor, eskiden ${fmtTl(d.baselineCiro, locale)} alıyordu (düşmüş kategori: ${d.urunGrubu})`,
      );
    }
  }
  const c = s.cohort[0];
  if (c && out.length < 3) {
    const pen = c.cohortTotalBuyers > 0 ? Math.round((c.cohortBuyerCount / c.cohortTotalBuyers) * 100) : 0;
    const shelf = rng.int(1, 2);
    out.push(
      isEn
        ? `Offer ${c.urunGrubu} with ${shelf} shelf facing${shelf > 1 ? "s" : ""} next to the checkout (${pen}% of the segment bought it this week)`
        : `${c.urunGrubu} ürünlerini kasa önünde ${shelf} raf yüzüyle sun (segmentte bu haftaki alım oranı %${pen})`,
    );
  }
  return out.slice(0, 3);
}
