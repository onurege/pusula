import { StyleSheet, Text, View } from "react-native";
import type { SuggestionType } from "@/lib/api";
import { colors, font, radius, space } from "@/lib/theme";

type Tone = { label: string; fg: string; bg: string };

// Renk tek başına anlam taşımaz: her rozette metin etiketi de var.
const TONES: Record<string, Tone> = {
  gecikmis: { label: "Sipariş gecikti", fg: colors.bad, bg: colors.badSoft },
  winback: { label: "Geri kazanım", fg: colors.warn, bg: colors.warnSoft },
  caprazSatis: { label: "Çapraz satış", fg: colors.info, bg: colors.infoSoft },
};

const FALLBACK: Tone = { label: "Öneri", fg: colors.accent, bg: colors.accentSoft };

export function suggestionTone(tip: SuggestionType): Tone {
  return TONES[tip] ?? { ...FALLBACK, label: tip && tip !== "oneri" ? tip : FALLBACK.label };
}

export function SuggestionBadge({ tip }: { tip: SuggestionType }) {
  const tone = suggestionTone(tip);
  return (
    <View style={[styles.badge, { backgroundColor: tone.bg }]}>
      <Text style={[styles.text, { color: tone.fg }]}>{tone.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: "flex-start",
    paddingHorizontal: space.sm + 2,
    paddingVertical: space.xs,
    borderRadius: radius.pill,
  },
  text: { fontSize: font.caption, fontWeight: "700" },
});
