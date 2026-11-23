import { StyleSheet, Text } from "react-native";
import { formatAgo } from "@/lib/format";
import { colors, font } from "@/lib/theme";

/**
 * Salt-okunur veri tazeliği çapası. Manuel "yenile" YOK — sistem veriyi kendi
 * günceller (zamanlanmış snapshot); yenilemeyi kullanıcıya bırakmak DB'yi döver.
 * Bu etiket yalnızca verinin ne kadar taze olduğunu gösterir, hiçbir fetch tetiklemez.
 */
export function FreshnessTag({ generatedAt }: { generatedAt: string | null }) {
  return <Text style={styles.text}>Veri {formatAgo(generatedAt)}</Text>;
}

const styles = StyleSheet.create({
  text: { fontSize: font.caption, color: colors.muted },
});
