import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ExpandableRows } from "@/components/ExpandableRows";
import { FreshnessTag } from "@/components/FreshnessTag";
import { ErrorView, LoadingView } from "@/components/StateViews";
import {
  api,
  type ManagerMarka,
  type MarkaMomentumRow,
  type MarkaPenetrationRow,
  type MarkaShareRow,
} from "@/lib/api";
import { formatCompact } from "@/lib/format";
import { colors, font, radius, space } from "@/lib/theme";
import { useApi } from "@/lib/use-api";

type Focus = "pay" | "pod" | "ivme";

export default function MarkaScreen() {
  const { state, reload } = useApi(() => api.managerMarka(), []);

  if (state.status === "loading") return <LoadingView label="Marka verisi yükleniyor…" />;
  if (state.status === "error") return <ErrorView message={state.message} onRetry={reload} />;
  return <Content data={state.data} />;
}

function tl(n: number): string {
  return `${formatCompact(n)} ₺`;
}
function pct(n: number): string {
  return `%${Math.round(n)}`;
}

function Content({ data }: { data: ManagerMarka }) {
  // Tek ScrollView'da komple kayar (KPI + tazelik + segment + liste); sabit çapa yok.
  const [focus, setFocus] = useState<Focus>("pay");

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.kpiGrid}>
        <Kpi label="Toplam ciro · 30g" value={tl(data.toplamCiro30)} />
        <Kpi
          label="Top marka payı"
          value={pct(data.topMarkaPayPct)}
          sub={data.topMarka ?? "—"}
          tone="accent"
        />
        <Kpi label="Stratejik pay" value={pct(data.stratejikPayPct)} sub={`${data.markaSayisi} marka`} />
      </View>
      <FreshnessTag generatedAt={data.generatedAt} />
      <Segmented focus={focus} onChange={setFocus} />

      {focus === "pay" ? (
        <Section key="pay" title="Marka payı" note="son 30g ciro">
          <ExpandableRows
            emptyLabel="Bu kapsamda marka verisi yok."
            rows={data.share.map((r, i) => (
              <ShareRow key={`${r.marka}-${i}`} r={r} />
            ))}
          />
        </Section>
      ) : focus === "pod" ? (
        <Section key="pod" title="Penetrasyon" note="aktif müşteri içinde">
          <ExpandableRows
            emptyLabel="Bu kapsamda penetrasyon verisi yok."
            rows={data.penetration.map((r, i) => (
              <PenRow key={`${r.marka}-${i}`} r={r} />
            ))}
          />
        </Section>
      ) : (
        <Section key="ivme" title="İvme" note="90g içinde son 30g payı">
          <ExpandableRows
            emptyLabel="Bu kapsamda ivme verisi yok."
            rows={data.momentum.map((r, i) => (
              <MomRow key={`${r.marka}-${i}`} r={r} />
            ))}
          />
        </Section>
      )}
    </ScrollView>
  );
}

function Segmented({ focus, onChange }: { focus: Focus; onChange: (f: Focus) => void }) {
  const items: { key: Focus; label: string }[] = [
    { key: "pay", label: "Pay" },
    { key: "pod", label: "Penetrasyon" },
    { key: "ivme", label: "İvme" },
  ];
  return (
    <View style={styles.toggle} accessibilityRole="tablist">
      {items.map((it) => {
        const active = it.key === focus;
        return (
          <Pressable
            key={it.key}
            onPress={() => onChange(it.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={[styles.toggleItem, active && styles.toggleItemActive]}
          >
            <Text style={[styles.toggleText, active && styles.toggleTextActive]} numberOfLines={1}>
              {it.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <Text style={styles.sectionTitle} accessibilityRole="header">
          {title}
        </Text>
        {note ? <Text style={styles.sectionNote}>{note}</Text> : null}
      </View>
      {children}
    </View>
  );
}

function StratBadge() {
  return (
    <View style={styles.stratBadge}>
      <Text style={styles.stratBadgeText}>stratejik</Text>
    </View>
  );
}

function ShareRow({ r }: { r: MarkaShareRow }) {
  return (
    <View style={styles.row} accessible accessibilityLabel={`${r.marka}, pay ${pct(r.payPct)}, ${tl(r.ciro)}`}>
      <View style={styles.rowInfo}>
        <Text style={styles.rowName} numberOfLines={1}>
          {r.marka}
        </Text>
        <View style={styles.rowMeta}>
          <Text style={styles.rowSub}>{formatCompact(r.musteriSayi)} müşteri</Text>
          {r.stratejik ? <StratBadge /> : null}
        </View>
      </View>
      <View style={styles.rowRight}>
        <Text style={styles.rowValue}>{pct(r.payPct)}</Text>
        <Text style={styles.rowValueSub}>{tl(r.ciro)}</Text>
      </View>
    </View>
  );
}

function PenRow({ r }: { r: MarkaPenetrationRow }) {
  return (
    <View
      style={styles.row}
      accessible
      accessibilityLabel={`${r.marka}, penetrasyon ${pct(r.penetrasyonPct)}, ${r.musteriSayi} müşteri`}
    >
      <View style={styles.rowInfo}>
        <Text style={styles.rowName} numberOfLines={1}>
          {r.marka}
        </Text>
        <View style={styles.rowMeta}>
          <Text style={styles.rowSub}>{formatCompact(r.musteriSayi)} müşteri</Text>
          {r.stratejik ? <StratBadge /> : null}
        </View>
      </View>
      <View style={styles.rowRight}>
        <Text style={styles.rowValue}>{pct(r.penetrasyonPct)}</Text>
        <Text style={styles.rowValueSub}>penetrasyon</Text>
      </View>
    </View>
  );
}

/** İvme göstergesi: 90g penceresinde son 30g payı (~%33 nötr). */
function ivme(pay: number): { label: string; color: string; arrow: string } {
  if (pay >= 40) return { label: "hızlanıyor", color: colors.good, arrow: "▲" };
  if (pay <= 27) return { label: "yavaşlıyor", color: colors.bad, arrow: "▼" };
  return { label: "sabit", color: colors.muted, arrow: "•" };
}

function MomRow({ r }: { r: MarkaMomentumRow }) {
  const iv = ivme(r.son30Pay90Pct);
  return (
    <View
      style={styles.row}
      accessible
      accessibilityLabel={`${r.marka}, ${iv.label}, son 30g ${tl(r.ciro30)}`}
    >
      <View style={styles.rowInfo}>
        <Text style={styles.rowName} numberOfLines={1}>
          {r.marka}
        </Text>
        <View style={styles.rowMeta}>
          <Text style={[styles.ivmeLabel, { color: iv.color }]}>
            {iv.arrow} {iv.label}
          </Text>
          {r.stratejik ? <StratBadge /> : null}
        </View>
      </View>
      <View style={styles.rowRight}>
        <Text style={styles.rowValue}>{tl(r.ciro30)}</Text>
        <Text style={styles.rowValueSub}>{pct(r.son30Pay90Pct)} · son 30g</Text>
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
    <View style={styles.kpi} accessible accessibilityLabel={`${label}: ${value}${sub ? `, ${sub}` : ""}`}>
      <Text style={styles.kpiLabel} numberOfLines={2}>
        {label}
      </Text>
      <Text
        style={[styles.kpiValue, tone === "accent" && { color: colors.accent }]}
        numberOfLines={1}
        adjustsFontSizeToFit
      >
        {value}
      </Text>
      {sub ? (
        <Text style={styles.kpiSub} numberOfLines={1}>
          {sub}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.xl * 2, gap: space.sm },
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
  toggle: {
    flexDirection: "row",
    backgroundColor: colors.surface2,
    borderRadius: radius.md,
    padding: space.xs,
  },
  toggleItem: {
    flex: 1,
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.sm,
    paddingHorizontal: space.xs,
  },
  toggleItemActive: { backgroundColor: colors.surface },
  toggleText: { fontSize: font.body, color: colors.muted, fontWeight: "600" },
  toggleTextActive: { color: colors.fg },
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
  rowMeta: { flexDirection: "row", alignItems: "center", gap: space.sm, flexWrap: "wrap" },
  rowSub: { fontSize: font.caption, color: colors.muted },
  ivmeLabel: { fontSize: font.caption, fontWeight: "600" },
  rowRight: { alignItems: "flex-end", minWidth: 84 },
  rowValue: { fontSize: font.title, fontWeight: "800", color: colors.fg },
  rowValueSub: { fontSize: font.caption, color: colors.muted },
  stratBadge: {
    paddingHorizontal: space.sm,
    paddingVertical: 1,
    borderRadius: radius.pill,
    backgroundColor: colors.accentSoft,
  },
  stratBadgeText: { fontSize: font.caption, color: colors.accent, fontWeight: "600" },
});
