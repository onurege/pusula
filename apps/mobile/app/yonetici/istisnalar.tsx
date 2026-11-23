import { ScrollView, StyleSheet, Text, View } from "react-native";
import { ErrorView, LoadingView } from "@/components/StateViews";
import {
  api,
  type ForesightCustomer,
  type ForesightSku,
  type ManagerForesight,
  type StockConfidence,
} from "@/lib/api";
import { formatCompact } from "@/lib/format";
import { colors, font, radius, space } from "@/lib/theme";
import { useApi } from "@/lib/use-api";

export default function IstisnalarScreen() {
  const { state, reload } = useApi(() => api.managerForesight(), []);

  if (state.status === "loading") return <LoadingView label="İstisnalar yükleniyor…" />;
  if (state.status === "error") return <ErrorView message={state.message} onRetry={reload} />;
  return <Content data={state.data} />;
}

/** Hacim + birim ("12,3 Mn 9LE"); birim yoksa yalnız sayı. */
function vol(n: number, unit: string): string {
  const v = formatCompact(n);
  return unit ? `${v} ${unit}` : v;
}

function pct(n: number): string {
  return `%${Math.round(n * 100)}`;
}

function Content({ data }: { data: ManagerForesight }) {
  const silentShare =
    data.baselineMonthlyVolume > 0 ? data.silent.monthlyVolumeLoss / data.baselineMonthlyVolume : null;

  return (
    <ScrollView contentContainerStyle={styles.content} style={styles.screen}>
      <View style={styles.heroGrid}>
        <Hero
          label="Sessizleşen müşteri kaybı"
          value={vol(data.silent.monthlyVolumeLoss, data.volumeUnit)}
          unit="/ ay"
          sub={
            silentShare !== null
              ? `${data.silent.customerCount} müşteri · aylık hacmin ${pct(silentShare)}'i`
              : `${data.silent.customerCount} müşteri`
          }
          tone="bad"
        />
        <Hero
          label={`Stok-tükenme kaybı · ${data.horizonDays}g`}
          value={vol(data.stockout.lostVolume, data.volumeUnit)}
          unit={`/ ${data.horizonDays}g`}
          sub={
            data.stockout.lowConfidenceShare > 0
              ? `${data.stockout.skuCount} SKU · ${pct(data.stockout.lowConfidenceShare)} düşük güven`
              : `${data.stockout.skuCount} SKU`
          }
          tone="warn"
        />
      </View>

      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle} accessibilityRole="header">
            Sessizleşen müşteriler
          </Text>
          {data.silent.paretoCount > 0 ? (
            <Text style={styles.sectionNote}>kaybın %80'i {data.silent.paretoCount} müşteride</Text>
          ) : null}
        </View>
        {data.silent.topCustomers.length === 0 ? (
          <Text style={styles.empty}>Bu kapsamda sessizleşen müşteri yok.</Text>
        ) : (
          data.silent.topCustomers.map((c) => (
            <CustomerRow key={c.id} c={c} unit={data.volumeUnit} />
          ))
        )}
      </View>

      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle} accessibilityRole="header">
            Stok-tükenme riski
          </Text>
          <Text style={styles.sectionNote}>{data.horizonDays} günlük ufuk</Text>
        </View>
        {data.stockout.topSkus.length === 0 ? (
          <Text style={styles.empty}>Bu kapsamda tükenme riski taşıyan SKU yok.</Text>
        ) : (
          data.stockout.topSkus.map((s) => <SkuRow key={s.skuId} s={s} unit={data.volumeUnit} />)
        )}
      </View>
    </ScrollView>
  );
}

function CustomerRow({ c, unit }: { c: ForesightCustomer; unit: string }) {
  const yer = [c.sehir, c.bolge].filter(Boolean).join(" · ");
  return (
    <View
      style={styles.row}
      accessible
      accessibilityLabel={`${c.unvan}, ${c.sessizGun} gün sessiz, aylık ${vol(c.monthlyVolume, unit)} kayıp`}
    >
      <View style={styles.rowInfo}>
        <Text style={styles.rowName} numberOfLines={1}>
          {c.unvan}
        </Text>
        {yer ? (
          <Text style={styles.rowSub} numberOfLines={1}>
            {yer}
          </Text>
        ) : null}
        <Text style={styles.rowSilent}>{c.sessizGun} gün sessiz</Text>
      </View>
      <View style={styles.rowRight}>
        <Text style={styles.rowValue}>{vol(c.monthlyVolume, unit)}</Text>
        <Text style={styles.rowValueSub}>/ ay</Text>
      </View>
    </View>
  );
}

function SkuRow({ s, unit }: { s: ForesightSku; unit: string }) {
  const marka = [s.brand, s.bolge].filter(Boolean).join(" · ");
  return (
    <View
      style={styles.row}
      accessible
      accessibilityLabel={`${s.skuName}, ${s.daysLeft !== null ? `${s.daysLeft} gün stok` : "stok günü belirsiz"}, ${vol(s.lostVolume, unit)} kayıp`}
    >
      <View style={styles.rowInfo}>
        <Text style={styles.rowName} numberOfLines={1}>
          {s.skuName}
        </Text>
        {marka ? (
          <Text style={styles.rowSub} numberOfLines={1}>
            {marka}
          </Text>
        ) : null}
        <View style={styles.skuMeta}>
          <Text style={styles.rowSilent}>
            {s.daysLeft !== null ? `${s.daysLeft} gün stok` : "stok belirsiz"}
          </Text>
          <ConfidenceBadge confidence={s.confidence} />
        </View>
      </View>
      <View style={styles.rowRight}>
        <Text style={[styles.rowValue, { color: colors.warn }]}>{vol(s.lostVolume, unit)}</Text>
        <Text style={styles.rowValueSub}>kayıp</Text>
      </View>
    </View>
  );
}

function ConfidenceBadge({ confidence }: { confidence: StockConfidence }) {
  if (confidence === "high") return null;
  const label = confidence === "medium" ? "orta güven" : "düşük güven";
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeText}>{label}</Text>
    </View>
  );
}

function Hero({
  label,
  value,
  unit,
  sub,
  tone,
}: {
  label: string;
  value: string;
  unit: string;
  sub: string;
  tone: "bad" | "warn";
}) {
  const accent = tone === "bad" ? colors.bad : colors.warn;
  return (
    <View style={[styles.hero, { borderLeftColor: accent }]} accessible accessibilityLabel={`${label}: ${value} ${unit}. ${sub}`}>
      <Text style={styles.heroLabel} numberOfLines={2}>
        {label}
      </Text>
      <View style={styles.heroValueRow}>
        <Text style={[styles.heroValue, { color: accent }]}>{value}</Text>
        <Text style={styles.heroUnit}>{unit}</Text>
      </View>
      <Text style={styles.heroSub}>{sub}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.lg, paddingBottom: space.xl * 2 },
  heroGrid: { gap: space.sm },
  hero: {
    gap: space.xs,
    padding: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderLeftWidth: 4,
  },
  heroLabel: { fontSize: font.body, color: colors.fg2, fontWeight: "600" },
  heroValueRow: { flexDirection: "row", alignItems: "baseline", gap: space.xs },
  heroValue: { fontSize: font.display, fontWeight: "800" },
  heroUnit: { fontSize: font.body, color: colors.muted, fontWeight: "600" },
  heroSub: { fontSize: font.caption, color: colors.muted },
  section: {
    gap: space.sm,
    padding: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  sectionHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: space.sm },
  sectionTitle: { fontSize: font.title, fontWeight: "700", color: colors.fg, flexShrink: 1 },
  sectionNote: { fontSize: font.caption, color: colors.muted, flexShrink: 1, textAlign: "right" },
  empty: { fontSize: font.body, color: colors.muted },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  rowInfo: { flex: 1, gap: 2 },
  rowName: { fontSize: font.body, fontWeight: "700", color: colors.fg },
  rowSub: { fontSize: font.caption, color: colors.muted },
  rowSilent: { fontSize: font.caption, color: colors.fg2 },
  skuMeta: { flexDirection: "row", alignItems: "center", gap: space.sm, flexWrap: "wrap" },
  rowRight: { alignItems: "flex-end", minWidth: 72 },
  rowValue: { fontSize: font.title, fontWeight: "800", color: colors.fg },
  rowValueSub: { fontSize: font.caption, color: colors.muted },
  badge: {
    paddingHorizontal: space.sm,
    paddingVertical: 1,
    borderRadius: radius.pill,
    backgroundColor: colors.warnSoft,
  },
  badgeText: { fontSize: font.caption, color: colors.warn, fontWeight: "600" },
});
