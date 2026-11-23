import { ScrollView, RefreshControl, StyleSheet, Text, View } from "react-native";
import { EmptyView, ErrorView, LoadingView } from "@/components/StateViews";
import { api, type RepPerformance } from "@/lib/api";
import { formatCompact } from "@/lib/format";
import { useSession } from "@/lib/session";
import { colors, font, radius, space } from "@/lib/theme";
import { useApi } from "@/lib/use-api";

/**
 * Performansım: temsilcinin kendi KPI'ları — günlük/aylık ciro (geçen ay aynı
 * döneme göre trend), bugünkü ziyaret (tamamlanan/planlanan), aylık ziyaret ve
 * kapsama. Salt-okunur, sunucu oturumdan gelen kendi koduyla scope'lar.
 */
export default function PerformansimScreen() {
  const { session } = useSession();
  const { state, refreshing, reload, refresh } = useApi(() => api.performance(), []);

  if (state.status === "loading") return <LoadingView label="Performans yükleniyor…" />;
  if (state.status === "error") return <ErrorView message={state.message} onRetry={reload} />;

  const { data } = state;
  const repName = session.status === "signedIn" && session.role === "st" ? session.rep.ad : "";
  const bosVeri =
    data.aylikCiro === 0 &&
    data.gunlukCiro === 0 &&
    data.bugunZiyaret.planlanan === 0 &&
    data.kapsama.aktifMusteri === 0;

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />
      }
    >
      {repName ? <Text style={styles.greeting}>{repName}</Text> : null}
      <Text style={styles.heading}>Performansım</Text>

      {bosVeri ? (
        <EmptyView
          title="Henüz veri yok"
          hint="Bu dönem için ciro veya ziyaret kaydı bulunmuyor."
        />
      ) : (
        <>
          <Text style={styles.sectionLabel}>Sipariş</Text>
          <View style={styles.row}>
            <SiparisCard
              label="Bugün"
              adet={data.gunlukSiparis.adet}
              tutar={data.gunlukSiparis.tutar}
              tone="accent"
            />
            <SiparisCard
              label="Bu ay"
              adet={data.aylikSiparis.adet}
              tutar={data.aylikSiparis.tutar}
            />
          </View>

          <Text style={styles.sectionLabel}>Ciro</Text>
          <View style={styles.row}>
            <KpiCard label="Bugün" value={formatCompact(data.gunlukCiro)} tone="accent" />
            <KpiCard
              label="Bu ay"
              value={formatCompact(data.aylikCiro)}
              tone="accent"
              trend={data.ciroTrendPct}
            />
          </View>

          <Text style={styles.sectionLabel}>Ziyaret</Text>
          <VisitCard
            tamamlanan={data.bugunZiyaret.tamamlanan}
            planlanan={data.bugunZiyaret.planlanan}
          />
          <View style={styles.row}>
            <KpiCard label="Bu ay ziyaret" value={String(data.aylikZiyaret)} />
            <CoverageCard kapsama={data.kapsama} />
          </View>
        </>
      )}
    </ScrollView>
  );
}

/** Ciro trendi için ok + yüzde rozeti. null → gizli (karşılaştırılacak dönem yok). */
function TrendBadge({ pct }: { pct: number | null }) {
  if (pct === null) return null;
  const up = pct >= 0;
  const tone = up ? colors.good : colors.bad;
  const bg = up ? colors.goodSoft : colors.badSoft;
  const label = `${up ? "▲" : "▼"} %${Math.abs(pct).toFixed(1).replace(".", ",")}`;
  return (
    <View
      style={[styles.trend, { backgroundColor: bg }]}
      accessibilityLabel={`Geçen aya göre ${up ? "artış" : "azalış"} yüzde ${Math.abs(pct)
        .toFixed(1)
        .replace(".", ",")}`}
    >
      <Text style={[styles.trendText, { color: tone }]}>{label}</Text>
    </View>
  );
}

function KpiCard({
  label,
  value,
  tone,
  trend,
}: {
  label: string;
  value: string;
  tone?: "accent";
  trend?: number | null;
}) {
  const a11y = [label, value, trend != null ? `geçen aya göre yüzde ${trend}` : null]
    .filter(Boolean)
    .join(", ");
  return (
    <View style={styles.card} accessible accessibilityLabel={a11y}>
      <Text style={styles.cardLabel}>{label}</Text>
      <View style={styles.cardValueRow}>
        <Text style={[styles.cardValue, tone === "accent" && styles.cardValueAccent]}>{value}</Text>
      </View>
      {trend !== undefined ? <TrendBadge pct={trend ?? null} /> : null}
    </View>
  );
}

/** Kesilen sipariş: adet büyük, net tutar alt satırda. */
function SiparisCard({
  label,
  adet,
  tutar,
  tone,
}: {
  label: string;
  adet: number;
  tutar: number;
  tone?: "accent";
}) {
  const tutarStr = formatCompact(tutar);
  const a11y = `${label}, ${adet} sipariş, ${tutarStr}`;
  return (
    <View style={styles.card} accessible accessibilityLabel={a11y}>
      <Text style={styles.cardLabel}>{label}</Text>
      <View style={styles.cardValueRow}>
        <Text style={[styles.cardValue, tone === "accent" && styles.cardValueAccent]}>{adet}</Text>
        <Text style={styles.cardUnit}> sipariş</Text>
      </View>
      <Text style={styles.cardSub}>{tutarStr}</Text>
    </View>
  );
}

/** Bugünkü ziyaret: tamamlanan/planlanan + ilerleme çubuğu. */
function VisitCard({ tamamlanan, planlanan }: { tamamlanan: number; planlanan: number }) {
  const oran = planlanan > 0 ? Math.min(tamamlanan / planlanan, 1) : 0;
  const a11y =
    planlanan > 0
      ? `Bugün ${planlanan} planlı ziyaretin ${tamamlanan} tanesi tamamlandı`
      : "Bugün planlı ziyaret yok";
  return (
    <View style={styles.wideCard} accessible accessibilityLabel={a11y}>
      <View style={styles.wideHeader}>
        <Text style={styles.cardLabel}>Bugünkü ziyaret</Text>
        <Text style={styles.wideValue}>
          {tamamlanan}
          <Text style={styles.wideValueMuted}> / {planlanan}</Text>
        </Text>
      </View>
      <View style={styles.track} importantForAccessibility="no-hide-descendants">
        <View style={[styles.fill, { width: `${Math.round(oran * 100)}%` }]} />
      </View>
      <Text style={styles.wideSub}>
        {planlanan > 0
          ? `${Math.max(planlanan - tamamlanan, 0)} ziyaret kaldı`
          : "Rotanıza atanmış ziyaret bulunmuyor"}
      </Text>
    </View>
  );
}

function CoverageCard({ kapsama }: { kapsama: RepPerformance["kapsama"] }) {
  const pct = kapsama.oranPct;
  const value = pct === null ? "—" : `%${pct.toFixed(1).replace(".", ",").replace(",0", "")}`;
  const a11y =
    pct === null
      ? "Kapsama hesaplanamadı, aktif müşteri yok"
      : `Kapsama yüzde ${pct}, ${kapsama.aktifMusteri} müşterinin ${kapsama.ziyaretEdilen} tanesi ziyaret edildi`;
  return (
    <View style={styles.card} accessible accessibilityLabel={a11y}>
      <Text style={styles.cardLabel}>Kapsama</Text>
      <Text style={styles.cardValue}>{value}</Text>
      <Text style={styles.cardSub}>
        {kapsama.ziyaretEdilen} / {kapsama.aktifMusteri} müşteri
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, paddingBottom: space.xl * 2, gap: space.md },
  greeting: { fontSize: font.body, color: colors.muted },
  heading: { fontSize: font.display, fontWeight: "800", color: colors.fg, marginBottom: space.sm },
  sectionLabel: {
    fontSize: font.caption,
    fontWeight: "700",
    color: colors.muted,
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginTop: space.sm,
  },
  row: { flexDirection: "row", gap: space.md },
  card: {
    flex: 1,
    padding: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    gap: space.xs,
  },
  cardLabel: { fontSize: font.caption, color: colors.muted },
  cardValueRow: { flexDirection: "row", alignItems: "baseline" },
  cardValue: { fontSize: font.heading, fontWeight: "800", color: colors.fg },
  cardValueAccent: { color: colors.accent },
  cardUnit: { fontSize: font.body, fontWeight: "600", color: colors.muted },
  cardSub: { fontSize: font.caption, color: colors.fg2 },
  wideCard: {
    padding: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    gap: space.sm,
  },
  wideHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  wideValue: { fontSize: font.heading, fontWeight: "800", color: colors.fg },
  wideValueMuted: { fontSize: font.title, fontWeight: "500", color: colors.muted },
  wideSub: { fontSize: font.caption, color: colors.fg2 },
  track: {
    height: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surface2,
    overflow: "hidden",
  },
  fill: { height: 8, borderRadius: radius.pill, backgroundColor: colors.accent },
  trend: {
    alignSelf: "flex-start",
    paddingHorizontal: space.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
    marginTop: space.xs,
  },
  trendText: { fontSize: font.caption, fontWeight: "700" },
});
