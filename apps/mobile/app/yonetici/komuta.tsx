import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { FreshnessTag } from "@/components/FreshnessTag";
import { ErrorView, LoadingView } from "@/components/StateViews";
import { api, type KpiCard, type ManagerKomuta } from "@/lib/api";
import { formatAmount, formatCompact } from "@/lib/format";
import { colors, font, radius, space } from "@/lib/theme";
import { useApi } from "@/lib/use-api";

type Unit = "tl" | "9le";
type Panel = "bolge" | "trend";

export default function KomutaScreen() {
  const [unit, setUnit] = useState<Unit>("tl");
  const { state, reload } = useApi(() => api.managerKomuta(undefined, unit), [unit]);

  return (
    <View style={styles.screen}>
      <UnitToggle unit={unit} onChange={setUnit} />
      {state.status === "loading" ? (
        <LoadingView label="Rapor yükleniyor…" />
      ) : state.status === "error" ? (
        <ErrorView message={state.message} onRetry={reload} />
      ) : (
        <Content data={state.data} />
      )}
    </View>
  );
}

function UnitToggle({ unit, onChange }: { unit: Unit; onChange: (u: Unit) => void }) {
  const items: { key: Unit; label: string }[] = [
    { key: "tl", label: "₺ Ciro" },
    { key: "9le", label: "Hacim (9LE)" },
  ];
  return (
    <View style={[styles.toggle, styles.unitToggle]} accessibilityRole="tablist">
      {items.map((it) => {
        const active = it.key === unit;
        return (
          <Pressable
            key={it.key}
            onPress={() => onChange(it.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={[styles.toggleItem, active && styles.toggleItemActive]}
          >
            <Text style={[styles.toggleText, active && styles.toggleTextActive]}>{it.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Content({ data }: { data: ManagerKomuta }) {
  const hasBolge = data.bolgeler.length > 0;
  const hasTrend = data.trend.length > 0;
  // İki listeyi üst üste yığmak yerine tek odak: segment seçicisiyle biri gösterilir.
  const [panel, setPanel] = useState<Panel>(hasBolge ? "bolge" : "trend");
  const maxCiro = data.trend.reduce((m, t) => Math.max(m, t.ciro), 0) || 1;
  // Yalnız bir veri varsa seçici gereksiz — doğrudan o paneli göster.
  const active: Panel = !hasBolge ? "trend" : !hasTrend ? "bolge" : panel;

  return (
    <View style={styles.body}>
      {/* Sabit çapa: KPI özeti + tazelik + odak seçici hep görünür. */}
      <View style={styles.anchor}>
        <View style={styles.kpiGrid}>
          {data.kpis.map((k) => (
            <KpiTile key={k.id} kpi={k} />
          ))}
        </View>
        <View style={styles.metaBar}>
          <FreshnessTag generatedAt={data.generatedAt} />
        </View>
        {hasBolge && hasTrend ? <PanelToggle panel={active} onChange={setPanel} /> : null}
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {!hasBolge && !hasTrend ? (
          <Text style={styles.empty}>Bu kapsamda bölge/trend verisi yok.</Text>
        ) : active === "bolge" ? (
          <Section title="Bölgeler">
            {data.bolgeler.map((b) => (
              <View
                key={b.bolge}
                style={styles.row}
                accessible
                accessibilityLabel={`${b.bolge}: ${formatAmount(b.ciro)}`}
              >
                <View style={styles.rowLeft}>
                  <View style={[styles.dot, { backgroundColor: b.color }]} />
                  <Text style={styles.rowLabel}>{b.bolge}</Text>
                </View>
                <View style={styles.rowRight}>
                  <Text style={styles.rowValue}>{formatCompact(b.ciro)}</Text>
                  <Delta pct={b.deltaPct} />
                </View>
              </View>
            ))}
          </Section>
        ) : (
          <Section title="Aylık ciro">
            {data.trend.map((t) => (
              <View
                key={t.ay}
                style={styles.trendRow}
                accessible
                accessibilityLabel={`${t.ay}: ${formatAmount(t.ciro)}`}
              >
                <Text style={styles.trendAy}>{t.ay}</Text>
                <View style={styles.barTrack}>
                  <View style={[styles.barFill, { width: `${Math.max(2, (t.ciro / maxCiro) * 100)}%` }]} />
                </View>
                <Text style={styles.trendValue}>{formatCompact(t.ciro)}</Text>
              </View>
            ))}
          </Section>
        )}
      </ScrollView>
    </View>
  );
}

function PanelToggle({ panel, onChange }: { panel: Panel; onChange: (p: Panel) => void }) {
  const items: { key: Panel; label: string }[] = [
    { key: "bolge", label: "Bölgeler" },
    { key: "trend", label: "Aylık trend" },
  ];
  return (
    <View style={styles.toggle} accessibilityRole="tablist">
      {items.map((it) => {
        const active = it.key === panel;
        return (
          <Pressable
            key={it.key}
            onPress={() => onChange(it.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={[styles.toggleItem, active && styles.toggleItemActive]}
          >
            <Text style={[styles.toggleText, active && styles.toggleTextActive]}>{it.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function formatKpi(k: KpiCard): string {
  const unit = k.unit ? ` ${k.unit}` : "";
  switch (k.format) {
    case "currency":
      return `${formatCompact(k.value)}${k.unit ? unit : " ₺"}`;
    case "percent":
      return `%${Math.round(k.value)}`;
    case "count":
      return `${formatAmount(k.value)}${unit}`;
    default:
      return `${formatCompact(k.value)}${unit}`;
  }
}

function KpiTile({ kpi }: { kpi: KpiCard }) {
  return (
    <View style={styles.kpi} accessible accessibilityLabel={`${kpi.label}: ${formatKpi(kpi)}`}>
      <Text style={styles.kpiLabel} numberOfLines={2}>
        {kpi.label}
      </Text>
      <Text style={styles.kpiValue}>{formatKpi(kpi)}</Text>
      <Delta pct={kpi.delta ?? null} />
    </View>
  );
}

function Delta({ pct }: { pct: number | null }) {
  if (pct === null || !Number.isFinite(pct)) return null;
  const up = pct >= 0;
  const txt = `${up ? "▲" : "▼"} %${Math.abs(pct).toFixed(1).replace(".", ",")}`;
  return <Text style={[styles.delta, { color: up ? colors.good : colors.bad }]}>{txt}</Text>;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  body: { flex: 1 },
  anchor: { paddingHorizontal: space.lg, gap: space.sm },
  toggle: {
    flexDirection: "row",
    backgroundColor: colors.surface2,
    borderRadius: radius.md,
    padding: space.xs,
  },
  unitToggle: { marginHorizontal: space.lg, marginTop: space.lg, marginBottom: space.sm },
  toggleItem: {
    flex: 1,
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.sm,
  },
  toggleItemActive: { backgroundColor: colors.surface },
  toggleText: { fontSize: font.body, color: colors.muted, fontWeight: "600" },
  toggleTextActive: { color: colors.fg },
  metaBar: { paddingBottom: space.xs },
  content: { paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: space.xl * 2, gap: space.lg },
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
  delta: { fontSize: font.caption, fontWeight: "700" },
  empty: { fontSize: font.body, color: colors.muted },
  section: {
    gap: space.sm,
    padding: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  sectionTitle: { fontSize: font.title, fontWeight: "700", color: colors.fg },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: space.xs },
  rowLeft: { flexDirection: "row", alignItems: "center", gap: space.sm, flexShrink: 1 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  rowLabel: { fontSize: font.body, color: colors.fg, flexShrink: 1 },
  rowRight: { alignItems: "flex-end", gap: 2 },
  rowValue: { fontSize: font.body, color: colors.fg, fontWeight: "700" },
  trendRow: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingVertical: space.xs },
  trendAy: { fontSize: font.caption, color: colors.muted, width: 34 },
  barTrack: { flex: 1, height: 8, borderRadius: 4, backgroundColor: colors.surface2, overflow: "hidden" },
  barFill: { height: 8, borderRadius: 4, backgroundColor: colors.accent },
  trendValue: { fontSize: font.caption, color: colors.fg2, fontWeight: "600", width: 60, textAlign: "right" },
});
