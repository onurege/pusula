import * as Location from "expo-location";
import { router } from "expo-router";
import { memo, useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { EmptyView, ErrorView, LoadingView } from "@/components/StateViews";
import { ApiError, api, type NearbyCustomer, type NearbyResult } from "@/lib/api";
import { formatAgo, formatCompact } from "@/lib/format";
import { colors, font, MIN_TOUCH, radius, space } from "@/lib/theme";

/** Yakındaki rut-dışı müşteriler için varsayılan yarıçap (km). */
const RADIUS_KM = 2;

type Phase =
  | { status: "locating" }
  | { status: "loading" }
  | { status: "ready"; data: NearbyResult }
  | { status: "denied" }
  | { status: "error"; message: string };

/**
 * Rut dışı sekmesi: cihaz konumuna göre, temsilcinin bölgesinde ve rotasında
 * OLMAYAN yakın müşteriler — mesafeye sıralı, fırsat rozetleriyle (uzun süredir
 * sipariş yok / hiç sipariş yok). Dokununca 360 açılır (sunucu bölge kapsamıyla
 * izin verir).
 */
export default function RutDisiScreen() {
  const [phase, setPhase] = useState<Phase>({ status: "locating" });
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (mode: "initial" | "refresh") => {
    if (mode === "initial") setPhase({ status: "locating" });
    else setRefreshing(true);
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== "granted") {
        setPhase({ status: "denied" });
        return;
      }
      if (mode === "initial") setPhase({ status: "loading" });
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const data = await api.nearby(pos.coords.latitude, pos.coords.longitude, RADIUS_KM);
      setPhase({ status: "ready", data });
    } catch (e) {
      setPhase({
        status: "error",
        message: e instanceof ApiError ? e.message : "Konum alınamadı. Konum servislerini açın.",
      });
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load("initial");
  }, [load]);

  const openCustomer = useCallback((customer: NearbyCustomer) => {
    router.push({ pathname: "/musteri/[id]", params: { id: String(customer.lngMusteriKod) } });
  }, []);

  if (phase.status === "locating") return <LoadingView label="Konumunuz alınıyor…" />;
  if (phase.status === "loading") return <LoadingView label="Yakındaki müşteriler yükleniyor…" />;
  if (phase.status === "denied") {
    return (
      <View style={styles.center}>
        <EmptyView
          title="Konum izni gerekli"
          hint="Yakındaki rut-dışı müşterileri görmek için konum erişimine izin verin."
        />
        <Pressable
          onPress={() => void load("initial")}
          accessibilityRole="button"
          accessibilityLabel="Tekrar dene"
          style={({ pressed }) => [styles.retry, pressed && styles.pressed]}
        >
          <Text style={styles.retryText}>Tekrar dene</Text>
        </Pressable>
      </View>
    );
  }
  if (phase.status === "error") {
    return <ErrorView message={phase.message} onRetry={() => void load("initial")} />;
  }

  const { data } = phase;
  return (
    <FlatList
      data={data.musteriler}
      keyExtractor={(c) => String(c.lngMusteriKod)}
      renderItem={({ item }) => <NearbyCard customer={item} onPress={openCustomer} />}
      ItemSeparatorComponent={Separator}
      ListHeaderComponent={<Summary count={data.musteriler.length} radiusKm={data.radiusKm} />}
      ListEmptyComponent={
        <EmptyView
          title="Yakında rut-dışı müşteri yok"
          hint={`${data.radiusKm} km içinde rotanızda olmayan müşteri bulunamadı.`}
        />
      }
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void load("refresh")}
          tintColor={colors.accent}
        />
      }
      initialNumToRender={10}
      windowSize={7}
    />
  );
}

function Separator() {
  return <View style={{ height: space.md }} />;
}

function Summary({ count, radiusKm }: { count: number; radiusKm: number }) {
  return (
    <View style={styles.summary} accessible accessibilityRole="summary">
      <Text style={styles.count}>
        {count}
        <Text style={styles.countLabel}> yakın rut-dışı müşteri</Text>
      </Text>
      <Text style={styles.sub}>{radiusKm} km çevre · rotanızda olmayanlar</Text>
    </View>
  );
}

function kmLabel(km: number): string {
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1).replace(".", ",")} km`;
}

const NearbyCard = memo(function NearbyCard({
  customer,
  onPress,
}: {
  customer: NearbyCustomer;
  onPress: (customer: NearbyCustomer) => void;
}) {
  const tone =
    customer.oneriTipi === "winback"
      ? { fg: colors.warn, bg: colors.warnSoft }
      : customer.oneriTipi === "yeni"
        ? { fg: colors.info, bg: colors.infoSoft }
        : null;
  const a11y = [
    customer.unvan,
    customer.adres,
    `${kmLabel(customer.mesafeKm)} uzakta`,
    `Yıllık ciro ${formatCompact(customer.ytdCiro)}`,
    customer.oneriDetay,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <Pressable
      onPress={() => onPress(customer)}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityHint="Müşteri detayını açar"
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.dist} importantForAccessibility="no-hide-descendants">
        <Text style={styles.distText}>{kmLabel(customer.mesafeKm)}</Text>
      </View>

      <View style={styles.body}>
        <Text style={styles.name} numberOfLines={2}>
          {customer.unvan}
        </Text>
        {customer.adres ? (
          <Text style={styles.address} numberOfLines={2}>
            {customer.adres}
          </Text>
        ) : null}

        <View style={styles.metrics}>
          <Metric label="Yıllık ciro" value={formatCompact(customer.ytdCiro)} />
          <Metric label="Son sipariş" value={formatAgo(customer.sonSiparis)} />
        </View>

        {tone && customer.oneriDetay ? (
          <View style={[styles.badge, { backgroundColor: tone.bg }]}>
            <Text style={[styles.badgeText, { color: tone.fg }]}>{customer.oneriDetay}</Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
});

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.metric}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={styles.metricValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, paddingBottom: space.xl * 2, flexGrow: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: space.lg },
  summary: { marginBottom: space.lg, gap: space.xs },
  count: { fontSize: font.display, fontWeight: "800", color: colors.fg },
  countLabel: { fontSize: font.title, fontWeight: "500", color: colors.fg2 },
  sub: { fontSize: font.body, color: colors.fg2 },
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
  dist: {
    minWidth: 56,
    height: 36,
    paddingHorizontal: space.sm,
    borderRadius: radius.pill,
    backgroundColor: colors.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  distText: { color: colors.accent, fontSize: font.caption, fontWeight: "700" },
  body: { flex: 1, gap: space.sm },
  name: { fontSize: font.title, fontWeight: "600", color: colors.fg },
  address: { fontSize: font.body, color: colors.muted },
  metrics: { flexDirection: "row", gap: space.xl },
  metric: { gap: 2 },
  metricLabel: { fontSize: font.caption, color: colors.muted },
  metricValue: { fontSize: font.body, fontWeight: "600", color: colors.fg2 },
  badge: {
    alignSelf: "flex-start",
    paddingHorizontal: space.sm + 2,
    paddingVertical: space.xs,
    borderRadius: radius.pill,
  },
  badgeText: { fontSize: font.caption, fontWeight: "700" },
  retry: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: space.xl,
    borderRadius: radius.md,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  retryText: { color: colors.accentFg, fontSize: font.body, fontWeight: "600" },
});
