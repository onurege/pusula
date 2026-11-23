import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { RouteStop } from "@/lib/api";
import { formatAgo, formatCompact } from "@/lib/format";
import { colors, font, radius, space } from "@/lib/theme";
import { SuggestionBadge, suggestionTone } from "./SuggestionBadge";

type Props = { stop: RouteStop; onPress: (stop: RouteStop) => void };

/** Liste öğesi: memo'lu çünkü FlatList'te yüzlerce örnek var ve prop'ları kararlı (stop nesnesi + sabit callback). */
function StopCardBase({ stop, onPress }: Props) {
  const order = stop.ziyaretSira;
  const a11y = [
    order !== null ? `${order}. durak` : null,
    stop.unvan,
    stop.adres,
    `Yıllık ciro ${formatCompact(stop.ytdCiro)}`,
    `Son sipariş ${formatAgo(stop.sonSiparis)}`,
    stop.oneriTipi ? `Öneri: ${suggestionTone(stop.oneriTipi).label}` : null,
    stop.bugunZiyaretEdildi ? "Bugün ziyaret edildi" : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <Pressable
      onPress={() => onPress(stop)}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityHint="Müşteri detayını açar"
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.order} importantForAccessibility="no-hide-descendants">
        <Text style={styles.orderText}>{order ?? "–"}</Text>
      </View>

      <View style={styles.body}>
        <Text style={styles.name} numberOfLines={2}>
          {stop.unvan}
        </Text>
        {stop.adres ? (
          <Text style={styles.address} numberOfLines={2}>
            {stop.adres}
          </Text>
        ) : null}

        <View style={styles.metrics}>
          <Metric label="Yıllık ciro" value={formatCompact(stop.ytdCiro)} />
          <Metric label="Son sipariş" value={formatAgo(stop.sonSiparis)} />
        </View>

        {stop.bugunZiyaretEdildi || stop.oneriTipi ? (
          <View style={styles.badges}>
            {stop.bugunZiyaretEdildi ? <VisitedChip /> : null}
            {stop.oneriTipi ? <SuggestionBadge tip={stop.oneriTipi} /> : null}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

function VisitedChip() {
  return (
    <View style={styles.visited}>
      <Text style={styles.visitedText}>✓ Ziyaret edildi</Text>
    </View>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.metric}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={styles.metricValue}>{value}</Text>
    </View>
  );
}

export const StopCard = memo(StopCardBase);

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    gap: space.md,
    padding: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  pressed: { backgroundColor: colors.surface2 },
  order: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  orderText: { color: colors.accent, fontSize: font.body, fontWeight: "700" },
  body: { flex: 1, gap: space.sm },
  name: { fontSize: font.title, fontWeight: "600", color: colors.fg },
  address: { fontSize: font.body, color: colors.muted },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  visited: {
    alignSelf: "flex-start",
    paddingHorizontal: space.sm + 2,
    paddingVertical: space.xs,
    borderRadius: radius.pill,
    backgroundColor: colors.goodSoft,
  },
  visitedText: { fontSize: font.caption, fontWeight: "700", color: colors.good },
  metrics: { flexDirection: "row", gap: space.xl },
  metric: { gap: 2 },
  metricLabel: { fontSize: font.caption, color: colors.muted },
  metricValue: { fontSize: font.body, fontWeight: "600", color: colors.fg2 },
});
