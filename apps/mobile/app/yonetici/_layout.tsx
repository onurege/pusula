import { Ionicons } from "@expo/vector-icons";
import { Redirect, Tabs } from "expo-router";
import { Pressable, Text } from "react-native";
import { RequireSession } from "@/components/RequireSession";
import { useSession } from "@/lib/session";
import { colors, MIN_TOUCH, space } from "@/lib/theme";

type IconName = React.ComponentProps<typeof Ionicons>["name"];

const TABS: { name: string; title: string; icon: IconName; iconActive: IconName }[] = [
  { name: "komuta", title: "Komuta", icon: "grid-outline", iconActive: "grid" },
  { name: "saha", title: "Saha ekibi", icon: "people-outline", iconActive: "people" },
  { name: "marka", title: "Marka", icon: "pricetags-outline", iconActive: "pricetags" },
  { name: "istisnalar", title: "İstisnalar", icon: "alert-circle-outline", iconActive: "alert-circle" },
];

export default function YoneticiLayout() {
  const { session, signOut } = useSession();
  // Saha temsilcisi (ST) yönetici kabuğuna düşerse kendi ekranına dön.
  if (session.status === "signedIn" && session.role !== "merkez") {
    return <Redirect href="/bugun" />;
  }
  return (
    <RequireSession>
      <Tabs
        screenOptions={{
          tabBarActiveTintColor: colors.accent,
          tabBarInactiveTintColor: colors.muted,
          tabBarLabelStyle: { fontSize: 12, fontWeight: "600" },
          headerStyle: { backgroundColor: colors.surface },
          headerTitleStyle: { color: colors.fg },
          sceneStyle: { backgroundColor: colors.bg },
          headerRight: () => (
            <Pressable
              onPress={() => void signOut()}
              accessibilityRole="button"
              accessibilityLabel="Çıkış yap"
              style={{ minHeight: MIN_TOUCH, justifyContent: "center", paddingHorizontal: space.lg }}
            >
              <Text style={{ color: colors.accent, fontSize: 15, fontWeight: "600" }}>Çıkış</Text>
            </Pressable>
          ),
        }}
      >
        {TABS.map((t) => (
          <Tabs.Screen
            key={t.name}
            name={t.name}
            options={{
              title: t.title,
              tabBarAccessibilityLabel: t.title,
              tabBarIcon: ({ color, size, focused }) => (
                <Ionicons name={focused ? t.iconActive : t.icon} size={size} color={String(color)} />
              ),
            }}
          />
        ))}
      </Tabs>
    </RequireSession>
  );
}
