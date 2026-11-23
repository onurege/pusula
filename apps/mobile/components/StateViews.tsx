import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { colors, font, MIN_TOUCH, radius, space } from "@/lib/theme";

export function LoadingView({ label = "Yükleniyor…" }: { label?: string }) {
  return (
    <View style={styles.center} accessibilityRole="progressbar" accessibilityLabel={label}>
      <ActivityIndicator size="large" color={colors.accent} />
      <Text style={styles.muted}>{label}</Text>
    </View>
  );
}

export function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View style={styles.center} accessibilityRole="alert">
      <Text style={styles.title}>Bir sorun oluştu</Text>
      <Text style={styles.muted}>{message}</Text>
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel="Tekrar dene"
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <Text style={styles.buttonText}>Tekrar dene</Text>
      </Pressable>
    </View>
  );
}

export function EmptyView({ title, hint }: { title: string; hint?: string }) {
  return (
    <View style={styles.center}>
      <Text style={styles.title}>{title}</Text>
      {hint ? <Text style={styles.muted}>{hint}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: space.xl,
    gap: space.md,
  },
  title: { fontSize: font.title, fontWeight: "600", color: colors.fg, textAlign: "center" },
  muted: { fontSize: font.body, color: colors.muted, textAlign: "center" },
  button: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: space.xl,
    borderRadius: radius.md,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: { color: colors.accentFg, fontSize: font.body, fontWeight: "600" },
  pressed: { opacity: 0.85 },
});
