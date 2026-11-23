import { Stack, useLocalSearchParams } from "expo-router";
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { RequireSession } from "@/components/RequireSession";
import { ErrorView, LoadingView } from "@/components/StateViews";
import { SuggestionBadge } from "@/components/SuggestionBadge";
import { api, type Customer360 } from "@/lib/api";
import { formatAgo, formatAmount, formatDate } from "@/lib/format";
import { colors, font, MIN_TOUCH, radius, space } from "@/lib/theme";
import { useApi } from "@/lib/use-api";

export default function CustomerRoute() {
  return (
    <RequireSession>
      <CustomerScreen />
    </RequireSession>
  );
}

function CustomerScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { state, reload } = useApi(() => api.customer(id), [id]);

  if (state.status === "loading") return <LoadingView label="Müşteri yükleniyor…" />;
  if (state.status === "error") return <ErrorView message={state.message} onRetry={reload} />;

  return <CustomerDetail customer={state.data} />;
}

function CustomerDetail({ customer: c }: { customer: Customer360 }) {
  const overdueCount = c.gecikmisUrunSayisi;
  const hasCoords = c.lat !== null && c.lng !== null;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Stack.Screen options={{ title: c.unvan }} />

      <Text style={styles.name} accessibilityRole="header">
        {c.unvan}
      </Text>
      {c.adres ? <Text style={styles.address}>{c.adres}</Text> : null}

      {hasCoords ? (
        <Pressable
          onPress={() =>
            void Linking.openURL(
              `https://www.google.com/maps/dir/?api=1&destination=${c.lat},${c.lng}`,
            )
          }
          accessibilityRole="link"
          accessibilityLabel="Yol tarifi al"
          style={({ pressed }) => [styles.button, pressed && { opacity: 0.85 }]}
        >
          <Text style={styles.buttonText}>Yol tarifi</Text>
        </Pressable>
      ) : null}

      <View style={styles.grid}>
        <Stat label="Yıllık ciro" value={formatAmount(c.ytdCiro)} />
        <Stat label="Bakiye" value={formatAmount(c.bakiye)} />
        <Stat
          label="Gecikmiş ürün"
          value={String(overdueCount)}
          tone={overdueCount > 0 ? "bad" : "default"}
        />
      </View>

      <Section title="Aktivite">
        <Row label="Son sipariş" value={`${formatDate(c.sonSiparis)} · ${formatAgo(c.sonSiparis)}`} />
        <Row label="Son ziyaret" value={`${formatDate(c.sonZiyaret)} · ${formatAgo(c.sonZiyaret)}`} />
      </Section>

      <Section title="Son siparişler">
        {c.sonSiparisler.length === 0 ? (
          <Text style={styles.suggestionBody}>Kayıtlı sipariş yok.</Text>
        ) : (
          c.sonSiparisler.map((o, i) => (
            <View key={`${o.tarih ?? "?"}-${i}`} style={styles.row} accessible
              accessibilityLabel={`${formatDate(o.tarih)}, ${o.kalemSayisi} kalem, ${formatAmount(o.tutar)}`}>
              <Text style={styles.rowLabel}>
                {formatDate(o.tarih)}
                {o.kalemSayisi > 0 ? ` · ${o.kalemSayisi} kalem` : ""}
              </Text>
              <Text style={styles.rowValue}>{formatAmount(o.tutar)}</Text>
            </View>
          ))
        )}
      </Section>

      <Section title="Öneriler">
        {c.oneriler.length === 0 ? (
          <Text style={styles.suggestionBody}>Şu an öneri yok.</Text>
        ) : (
          c.oneriler.map((s, i) => (
            <View key={`${s.tip}-${i}`} style={styles.suggestion}>
              <SuggestionBadge tip={s.tip} />
              {s.urunAd ? <Text style={styles.suggestionTitle}>{s.urunAd}</Text> : null}
              {s.detay ? <Text style={styles.suggestionBody}>{s.detay}</Text> : null}
            </View>
          ))
        )}
      </Section>

    </ScrollView>
  );
}

function Stat({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: string;
  tone?: "default" | "bad";
}) {
  return (
    <View style={styles.stat} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={[styles.statValue, tone === "bad" && { color: colors.bad }]}>{value}</Text>
    </View>
  );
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

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, gap: space.lg, paddingBottom: space.xl * 2 },
  name: { fontSize: font.heading, fontWeight: "800", color: colors.fg },
  address: { fontSize: font.body, color: colors.muted },
  button: {
    minHeight: MIN_TOUCH,
    borderRadius: radius.md,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: { color: colors.accentFg, fontSize: font.title, fontWeight: "700" },
  grid: { flexDirection: "row", gap: space.sm },
  stat: {
    flex: 1,
    padding: space.md,
    gap: space.xs,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  statLabel: { fontSize: font.caption, color: colors.muted },
  statValue: { fontSize: font.title, fontWeight: "700", color: colors.fg },
  section: {
    gap: space.sm,
    padding: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  sectionTitle: { fontSize: font.title, fontWeight: "700", color: colors.fg },
  row: { flexDirection: "row", justifyContent: "space-between", gap: space.md },
  rowLabel: { fontSize: font.body, color: colors.muted, flexShrink: 1 },
  rowValue: { fontSize: font.body, color: colors.fg, fontWeight: "600", textAlign: "right", flexShrink: 1 },
  suggestion: { gap: space.xs, paddingVertical: space.xs },
  suggestionTitle: { fontSize: font.body, fontWeight: "600", color: colors.fg },
  suggestionBody: { fontSize: font.body, color: colors.fg2 },
});
