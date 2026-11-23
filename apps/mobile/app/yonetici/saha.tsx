import { ScrollView, StyleSheet, Text, View } from "react-native";
import { ExpandableRows } from "@/components/ExpandableRows";
import { FreshnessTag } from "@/components/FreshnessTag";
import { ErrorView, LoadingView } from "@/components/StateViews";
import { api, type ManagerSaha, type ManagerSahaRep } from "@/lib/api";
import { formatAmount } from "@/lib/format";
import { colors, font, radius, space } from "@/lib/theme";
import { useApi } from "@/lib/use-api";

export default function SahaScreen() {
  const { state, reload } = useApi(() => api.managerSaha(), []);

  if (state.status === "loading") return <LoadingView label="Saha ekibi yükleniyor…" />;
  if (state.status === "error") return <ErrorView message={state.message} onRetry={reload} />;
  return <Content data={state.data} />;
}

function pct(n: number): string {
  return `%${Math.round(n)}`;
}

function Content({ data }: { data: ManagerSaha }) {
  return (
    <View style={styles.screen}>
      {/* Karar özeti (7g KPI) + tazelik = sabit çapa; temsilci sıralaması ayrı
       * kayar. Önceden tüm liste KPI'larla birlikte kayıyordu → çapa kaybı. */}
      <View style={styles.anchor}>
        <View style={styles.kpiGrid}>
          <Kpi label="Ziyaret · 7g" value={formatAmount(data.son7gZiyaret)} />
          <Kpi label="Aktif temsilci · 7g" value={formatAmount(data.son7gAktifTemsilci)} />
          <Kpi label="Strike rate · 7g" value={pct(data.son7gDonusumPct)} tone="accent" />
          <Kpi
            label="Kapsama"
            value={pct(data.kapsamaPct)}
            sub={`${formatAmount(data.kapsananMusteri)} / ${formatAmount(data.aktifMusteri)} müşteri`}
          />
        </View>
        <View style={styles.metaBar}>
          <FreshnessTag generatedAt={data.generatedAt} />
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.listContent}
        style={styles.list}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.section}>
          <Text style={styles.sectionTitle} accessibilityRole="header">
            Temsilci sıralaması
          </Text>
          <ExpandableRows
            emptyLabel="Bu kapsamda temsilci verisi yok."
            rows={data.reps.map((r) => (
              <RepRow key={r.repId} rep={r} />
            ))}
          />
        </View>
      </ScrollView>
    </View>
  );
}

function RepRow({ rep }: { rep: ManagerSahaRep }) {
  const strikeTone = rep.donusumPct >= 60 ? colors.good : rep.donusumPct >= 35 ? colors.fg : colors.bad;
  return (
    <View
      style={styles.repRow}
      accessible
      accessibilityLabel={`${rep.rank}. ${rep.ad}, strike rate ${pct(rep.donusumPct)}, ${rep.ziyaret} ziyaret`}
    >
      <View style={styles.rankBadge}>
        <Text style={styles.rankText}>{rep.rank}</Text>
      </View>
      <View style={styles.repInfo}>
        <Text style={styles.repName} numberOfLines={1}>
          {rep.ad}
        </Text>
        {rep.distributor ? (
          <Text style={styles.repDist} numberOfLines={1}>
            {rep.distributor}
          </Text>
        ) : null}
        <Text style={styles.repMeta}>
          {formatAmount(rep.ziyaret)} ziyaret · {formatAmount(rep.aktifMusteri)} aktif · rut dışı {pct(rep.rutDisiPct)}
        </Text>
      </View>
      <View style={styles.repStrike}>
        <Text style={[styles.strikeValue, { color: strikeTone }]}>{pct(rep.donusumPct)}</Text>
        <Text style={styles.strikeLabel}>strike</Text>
      </View>
    </View>
  );
}

function Kpi({
  label,
  value,
  sub,
  tone = "default",
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "default" | "accent";
}) {
  return (
    <View style={styles.kpi} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={styles.kpiLabel} numberOfLines={2}>
        {label}
      </Text>
      <Text style={[styles.kpiValue, tone === "accent" && { color: colors.accent }]}>{value}</Text>
      {sub ? <Text style={styles.kpiSub}>{sub}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  anchor: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.sm },
  kpiGrid: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  kpi: {
    flexBasis: "47%",
    flexGrow: 1,
    gap: space.xs,
    padding: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  kpiLabel: { fontSize: font.caption, color: colors.muted, minHeight: 32 },
  kpiValue: { fontSize: font.heading, fontWeight: "800", color: colors.fg },
  kpiSub: { fontSize: font.caption, color: colors.fg2 },
  metaBar: { paddingBottom: space.xs },
  list: { flex: 1 },
  listContent: { paddingHorizontal: space.lg, paddingBottom: space.xl * 2 },
  section: {
    gap: space.sm,
    padding: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  sectionTitle: { fontSize: font.title, fontWeight: "700", color: colors.fg },
  repRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  rankBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.surface2,
    alignItems: "center",
    justifyContent: "center",
  },
  rankText: { fontSize: font.caption, fontWeight: "700", color: colors.fg2 },
  repInfo: { flex: 1, gap: 2 },
  repName: { fontSize: font.body, fontWeight: "700", color: colors.fg },
  repDist: { fontSize: font.caption, color: colors.muted },
  repMeta: { fontSize: font.caption, color: colors.fg2 },
  repStrike: { alignItems: "flex-end", minWidth: 56 },
  strikeValue: { fontSize: font.title, fontWeight: "800" },
  strikeLabel: { fontSize: font.caption, color: colors.muted },
});
