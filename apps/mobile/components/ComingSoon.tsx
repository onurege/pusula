import { StyleSheet, Text, View } from "react-native";
import { colors, font, space } from "@/lib/theme";

/** Wave 2 ekranları için iskelet. */
export function ComingSoon({ title, hint }: { title: string; hint: string }) {
  return (
    <View style={styles.wrap}>
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      <Text style={styles.hint}>{hint}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: "center", justifyContent: "center", padding: space.xl, gap: space.sm },
  title: { fontSize: font.heading, fontWeight: "700", color: colors.fg },
  hint: { fontSize: font.body, color: colors.muted, textAlign: "center" },
});
