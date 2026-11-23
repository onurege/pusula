import { useState } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { colors, font, MIN_TOUCH } from "@/lib/theme";

/**
 * İlk bakışta görünen satır sayısı — çalışma belleğini (Cowan ~4-6 parça) aşmayan
 * odak kümesi; gerisi tek dokunuşla açılır (progressive disclosure). Sonsuz dikey
 * kaydırma yerine kontrollü genişletme.
 */
export const INITIAL_ROWS = 6;

/**
 * Önce ilk N satırı gösterir, kalanı "Tümünü gör · N" / "Daha az göster" ile açar.
 * Yönetici ekranlarında uzun listeleri (temsilci, müşteri, SKU) tutarlı biçimde
 * sınırlamak için paylaşılan bileşen. showAll durumunu sıfırlamak için çağıran
 * taraf `key` verir (ör. sekme değişince remount).
 */
export function ExpandableRows({
  rows,
  emptyLabel,
  initial = INITIAL_ROWS,
}: {
  rows: React.ReactNode[];
  emptyLabel: string;
  initial?: number;
}) {
  const [showAll, setShowAll] = useState(false);
  if (rows.length === 0) return <Text style={styles.empty}>{emptyLabel}</Text>;
  const visible = showAll ? rows : rows.slice(0, initial);
  return (
    <>
      {visible}
      {rows.length > initial ? (
        <Pressable
          onPress={() => setShowAll((v) => !v)}
          accessibilityRole="button"
          style={styles.moreBtn}
        >
          <Text style={styles.moreText}>
            {showAll ? "Daha az göster" : `Tümünü gör · ${rows.length}`}
          </Text>
        </Pressable>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  empty: { fontSize: font.body, color: colors.muted },
  moreBtn: {
    minHeight: MIN_TOUCH,
    alignItems: "center",
    justifyContent: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  moreText: { fontSize: font.body, color: colors.accent, fontWeight: "700" },
});
