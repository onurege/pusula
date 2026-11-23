import { Ionicons } from "@expo/vector-icons";
import * as Location from "expo-location";
import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { EmptyView, ErrorView, LoadingView } from "@/components/StateViews";
import { api } from "@/lib/api";
import { buildMapHtml, MAP_BASE_URL, toMapPoints } from "@/lib/mapHtml";
import { colors, font, MIN_TOUCH, radius, space } from "@/lib/theme";
import { useApi } from "@/lib/use-api";

type UserPos = { lat: number; lng: number };
type LocationStatus = "pending" | "granted" | "denied";

/**
 * Harita sekmesi: bugünkü rotanın durakları, ziyaret sırasına göre numaralı
 * işaretçilerle. Expo Go yerel harita modülü içermediği için Leaflet, WebView
 * içinde çalışır. İşaretçiye dokununca müşteri 360 açılır (Bugün ile aynı rota).
 */
export default function HaritaScreen() {
  const { state, refreshing, reload, refresh } = useApi(() => api.routeToday(), []);
  const { userPos, locationStatus, locate } = useUserLocation();

  const stops = state.status === "success" ? state.data.stops : null;
  const points = useMemo(() => (stops ? toMapPoints(stops) : []), [stops]);
  // Aynı içerik → aynı string → WebView gereksiz yeniden yüklenmez.
  const html = useMemo(() => buildMapHtml(points), [points]);

  const onRefresh = useCallback(() => {
    void refresh();
    void locate();
  }, [refresh, locate]);

  if (state.status === "loading") return <LoadingView label="Harita yükleniyor…" />;
  if (state.status === "error") return <ErrorView message={state.message} onRetry={reload} />;

  const total = state.data.stops.length;

  if (points.length === 0) {
    return (
      <View style={styles.flex}>
        <EmptyView
          title="Bugün haritada gösterilecek müşteri yok"
          hint={
            total > 0 ? `${total} müşterinin konum bilgisi yok.` : "Rotanıza atanmış müşteri bulunmuyor."
          }
        />
        <RefreshButton refreshing={refreshing} onPress={onRefresh} />
      </View>
    );
  }

  const missing = total - points.length;
  const visited = points.filter((p) => p.visited).length;
  const notes = [
    missing > 0 ? `${missing} müşteri konumsuz (haritada yok)` : null,
    locationStatus === "denied" ? "Konum izni verilmedi, konumunuz gösterilmiyor" : null,
  ].filter((n): n is string => n !== null);

  return (
    <View style={styles.flex}>
      {notes.length > 0 ? (
        <View style={styles.notes} accessible>
          {notes.map((n) => (
            <Text key={n} style={styles.noteText}>
              {n}
            </Text>
          ))}
        </View>
      ) : null}

      <View style={styles.flex}>
        <MapView html={html} userPos={userPos} />
        <RefreshButton refreshing={refreshing} onPress={onRefresh} />
        <Legend pending={points.length - visited} visited={visited} showUser={userPos !== null} />
      </View>
    </View>
  );
}

/** İzin iste → konumu al. Reddedilirse harita yine çizilir, yalnızca kullanıcı noktası olmaz. */
function useUserLocation() {
  const [userPos, setUserPos] = useState<UserPos | null>(null);
  const [locationStatus, setLocationStatus] = useState<LocationStatus>("pending");
  const alive = useRef(true);

  const locate = useCallback(async () => {
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (!alive.current) return;
      if (perm.status !== "granted") {
        setLocationStatus("denied");
        setUserPos(null);
        return;
      }
      setLocationStatus("granted");
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      if (alive.current) setUserPos({ lat: pos.coords.latitude, lng: pos.coords.longitude });
    } catch {
      // Konum servisi kapalı / zaman aşımı → kullanıcı noktası olmadan devam.
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void locate();
    return () => {
      alive.current = false;
    };
  }, [locate]);

  return { userPos, locationStatus, locate };
}

function MapView({ html, userPos }: { html: string; userPos: UserPos | null }) {
  const webRef = useRef<WebView<object>>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Kararlı source → WebView yalnızca HTML değişince yeniden yüklenir.
  const source = useMemo(() => ({ html, baseUrl: MAP_BASE_URL }), [html]);

  // Yeni HTML → sayfa yeniden yüklenecek; "hazır" bayrağını sıfırla.
  useEffect(() => {
    setLoaded(false);
    setFailed(false);
  }, [html]);

  // Harita hazır olunca (ve konum değiştikçe) kullanıcı noktasını içeri enjekte et.
  useEffect(() => {
    if (!loaded || !userPos) return;
    webRef.current?.injectJavaScript(
      `window.setUser && window.setUser(${userPos.lat}, ${userPos.lng}); true;`,
    );
  }, [loaded, userPos]);

  const onMessage = useCallback((e: WebViewMessageEvent) => {
    let msg: { type?: string; id?: unknown };
    try {
      msg = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (msg.type === "ready") {
      setLoaded(true);
    } else if (msg.type === "error") {
      setFailed(true);
    } else if (msg.type === "open" && typeof msg.id === "number" && Number.isFinite(msg.id)) {
      router.push({ pathname: "/musteri/[id]", params: { id: String(msg.id) } });
    }
  }, []);

  if (failed) {
    return (
      <ErrorView
        message="Harita yüklenemedi. İnternet bağlantınızı kontrol edin."
        onRetry={() => {
          setFailed(false);
          setAttempt((a) => a + 1);
        }}
      />
    );
  }

  return (
    <View style={styles.flex} accessibilityLabel="Bugünkü rota haritası">
      <WebView<object>
        key={attempt}
        ref={webRef}
        source={source}
        originWhitelist={["https://*", "about:*"]}
        // Harita dışına gezinmeyi (ör. atıf bağlantıları) engelle.
        onShouldStartLoadWithRequest={(req) =>
          req.url === MAP_BASE_URL ||
          req.url === `${MAP_BASE_URL}/` ||
          req.url.startsWith("about:")
        }
        onMessage={onMessage}
        onError={() => setFailed(true)}
        onHttpError={() => setFailed(true)}
        javaScriptEnabled
        domStorageEnabled
        bounces={false}
        overScrollMode="never"
        scrollEnabled={false}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        setSupportMultipleWindows={false}
        style={styles.web}
        startInLoadingState
        renderLoading={() => <View style={styles.skeleton} />}
      />
    </View>
  );
}

function RefreshButton({ refreshing, onPress }: { refreshing: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={refreshing}
      accessibilityRole="button"
      accessibilityLabel="Haritayı yenile"
      accessibilityState={{ disabled: refreshing, busy: refreshing }}
      style={({ pressed }) => [styles.fab, pressed && styles.pressed]}
    >
      {refreshing ? (
        <ActivityIndicator color={colors.accent} />
      ) : (
        <Ionicons name="refresh" size={22} color={colors.accent} />
      )}
    </Pressable>
  );
}

function Legend({
  pending,
  visited,
  showUser,
}: {
  pending: number;
  visited: number;
  showUser: boolean;
}) {
  return (
    <View
      style={styles.legend}
      accessible
      accessibilityLabel={`${pending} bekleyen, ${visited} ziyaret edilen durak${showUser ? ", konumunuz gösteriliyor" : ""}`}
      pointerEvents="none"
    >
      <LegendItem color={colors.accent} label={`Bekleyen ${pending}`} />
      <LegendItem color={colors.good} label={`Ziyaret edildi ${visited}`} />
      {showUser ? <LegendItem color={colors.info} label="Konumunuz" /> : null}
    </View>
  );
}

function LegendItem({ color, label }: { color: string; label: string }) {
  return (
    <View style={styles.legendRow}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Text style={styles.legendText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  web: { flex: 1, backgroundColor: colors.surface2 },
  skeleton: { ...StyleSheet.absoluteFill, backgroundColor: colors.surface2 },
  notes: {
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    backgroundColor: colors.warnSoft,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: 2,
  },
  noteText: { fontSize: font.caption, color: colors.warn, fontWeight: "600" },
  fab: {
    position: "absolute",
    top: space.md,
    right: space.md,
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  pressed: { backgroundColor: colors.surface2 },
  legend: {
    position: "absolute",
    left: space.md,
    bottom: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    gap: space.xs,
    borderRadius: radius.md,
    backgroundColor: "rgba(255,255,255,0.94)",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  legendRow: { flexDirection: "row", alignItems: "center", gap: space.sm },
  dot: { width: 10, height: 10, borderRadius: radius.pill },
  legendText: { fontSize: font.caption, fontWeight: "600", color: colors.fg2 },
});
