import { router } from "expo-router";
import { useCallback } from "react";
import { FlatList, RefreshControl, StyleSheet, Text, View } from "react-native";
import { EmptyView, ErrorView, LoadingView } from "@/components/StateViews";
import { StopCard } from "@/components/StopCard";
import { api, type RouteStop, type RouteToday } from "@/lib/api";
import { useSession } from "@/lib/session";
import { colors, font, space } from "@/lib/theme";
import { useApi } from "@/lib/use-api";

export default function BugunScreen() {
  const { session } = useSession();
  const { state, refreshing, reload, refresh } = useApi(() => api.routeToday(), []);

  // Kararlı referans → memo'lu StopCard gereksiz yeniden çizilmez.
  const openCustomer = useCallback((stop: RouteStop) => {
    router.push({ pathname: "/musteri/[id]", params: { id: String(stop.lngMusteriKod) } });
  }, []);

  if (state.status === "loading") return <LoadingView label="Bugünkü rota yükleniyor…" />;
  if (state.status === "error") return <ErrorView message={state.message} onRetry={reload} />;

  const { data } = state;
  const repName = session.status === "signedIn" && session.role === "st" ? session.rep.ad : "";

  return (
    <FlatList
      data={data.stops}
      keyExtractor={(s) => String(s.lngMusteriKod)}
      renderItem={({ item }) => <StopCard stop={item} onPress={openCustomer} />}
      ItemSeparatorComponent={Separator}
      ListHeaderComponent={<Summary route={data} repName={repName} />}
      ListEmptyComponent={
        <EmptyView title="Bugün planlı ziyaret yok" hint="Rotanıza atanmış müşteri bulunmuyor." />
      }
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />
      }
      initialNumToRender={8}
      windowSize={7}
    />
  );
}

function Separator() {
  return <View style={{ height: space.md }} />;
}

function Summary({ route, repName }: { route: RouteToday; repName: string }) {
  const done = route.tamamlanan;
  return (
    <View style={styles.summary} accessible accessibilityRole="summary">
      {repName ? <Text style={styles.greeting}>{repName}</Text> : null}
      <Text style={styles.count}>
        {route.planli}
        <Text style={styles.countLabel}> planlı ziyaret</Text>
      </Text>
      {done !== null ? (
        <Text style={styles.sub}>
          {done} tamamlandı · {Math.max(route.planli - done, 0)} kaldı
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, paddingBottom: space.xl * 2, flexGrow: 1 },
  summary: { marginBottom: space.lg, gap: space.xs },
  greeting: { fontSize: font.body, color: colors.muted },
  count: { fontSize: font.display, fontWeight: "800", color: colors.fg },
  countLabel: { fontSize: font.title, fontWeight: "500", color: colors.fg2 },
  sub: { fontSize: font.body, color: colors.fg2 },
});
