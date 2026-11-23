import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ErrorView, LoadingView } from "@/components/StateViews";
import {
  api,
  type ForesightCustomer,
  type ForesightSku,
  type ManagerForesight,
  type StockConfidence,
} from "@/lib/api";
import { formatAgo, formatCompact } from "@/lib/format";
import { colors, font, MIN_TOUCH, radius, space } from "@/lib/theme";
import { useApi } from "@/lib/use-api";

type Focus = "silent" | "stock";

/** İlk bakışta görünen satır sayısı — çalışma belleğini aşmayan odak kümesi;
 * gerisi "Tümünü gör" ile bir dokunuş ötede (progressive disclosure). */
const INITIAL_ROWS = 6;

export default function IstisnalarScreen() {
  const { state, reload } = useApi(() => api.managerForesight(), []);

  if (state.status === "loading") return <LoadingView label="İstisnalar yükleniyor…" />;
  if (state.status === "error") return <ErrorView message={state.message} onRetry={reload} />;
  return <Content data={state.data} onRefresh={reload} />;
}

/** Hacim + birim ("12,3 Mn 9LE"); birim yoksa yalnız sayı. */
function vol(n: number, unit: string): string {
  const v = formatCompact(n);
  return unit ? `${v} ${unit}` : v;
}

function pct(n: number): string {
  return `%${Math.round(n * 100)}`;
}

function Content({ data, onRefresh }: { data: ManagerForesight; onRefresh: () => void }) {
  // Özet kartlar AYNI ZAMANDA seçici: dokunulan kartın listesi altta açılır.
  // İki uzun listeyi üst üste yığıp sonsuz kaydırma yaratmak yerine tek odak.
  const [focus, setFocus] = useState<Focus>("silent");
  const silentShare =
    data.baselineMonthlyVolume > 0 ? data.silent.monthlyVolumeLoss / data.baselineMonthlyVolume : null;

  return (
    <View style={styles.screen}>
      <View style={styles.heroGrid} accessibilityRole="tablist">
        <Hero
          selected={focus === "silent"}
          onPress={() => setFocus("silent")}
          label="Sessiz müşteri"
          value={vol(data.silent.monthlyVolumeLoss, data.volumeUnit)}
          caption="aylık kayıp"
          sub={
            silentShare !== null
              ? `${data.silent.customerCount} müşteri · hacmin ${pct(silentShare)}'i`
              : `${data.silent.customerCount} müşteri`
          }
          tone="bad"
        />
        <Hero
          selected={focus === "stock"}
          onPress={() => setFocus("stock")}
          label={`Stok-tükenme · ${data.horizonDays}g`}
          value={vol(data.stockout.lostVolume, data.volumeUnit)}
          caption={`${data.horizonDays}g kayıp`}
          sub={
            data.stockout.lowConfidenceShare > 0
              ? `${data.stockout.skuCount} SKU · ${pct(data.stockout.lowConfidenceShare)} düşük güven`
              : `${data.stockout.skuCount} SKU`
          }
          tone="warn"
        />
      </View>

      <MetaBar generatedAt={data.generatedAt} onRefresh={onRefresh} />

      {focus === "silent" ? (
        <FocusList
          key="silent"
          title="Sessizleşen müşteriler"
          note={data.silent.paretoCount > 0 ? `kaybın %80'i ${data.silent.paretoCount} müşteride` : undefined}
          empty="Bu kapsamda sessizleşen müşteri yok."
          rows={data.silent.topCustomers.map((c, i) => (
            <CustomerRow key={`${c.id}-${i}`} c={c} unit={data.volumeUnit} />
          ))}
        />
      ) : (
        <FocusList
          key="stock"
          title="Stok-tükenme riski"
          note={`${data.horizonDays} günlük ufuk`}
          empty="Bu kapsamda tükenme riski taşıyan SKU yok."
          rows={data.stockout.topSkus.map((s, i) => (
            <SkuRow key={`${s.skuId}-${i}`} s={s} unit={data.volumeUnit} />
          ))}
        />
      )}
    </View>
  );
}

/** Veri çapası: "ne zamandan" + yenile. Bayat veri sessizce kalmasın. */
function MetaBar({ generatedAt, onRefresh }: { generatedAt: string | null; onRefresh: () => void }) {
  return (
    <View style={styles.metaBar}>
      <Text style={styles.metaText}>Veri {formatAgo(generatedAt)}</Text>
      <Pressable
        onPress={onRefresh}
        accessibilityRole="button"
        accessibilityLabel="Veriyi yenile"
        hitSlop={8}
        style={styles.metaRefresh}
      >
        <Text style={styles.metaRefreshText}>↻ Yenile</Text>
      </Pressable>
    </View>
  );
}

function Hero({
  selected,
  onPress,
  label,
  value,
  caption,
  sub,
  tone,
}: {
  selected: boolean;
  onPress: () => void;
  label: string;
  value: string;
  caption: string;
  sub: string;
  tone: "bad" | "warn";
}) {
  const accent = tone === "bad" ? colors.bad : colors.warn;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      accessibilityLabel={`${label}: ${value} ${caption}. ${sub}`}
      style={[styles.hero, { borderLeftColor: accent }, selected ? styles.heroSelected : styles.heroDim]}
    >
      <Text style={styles.heroLabel} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.heroValue, { color: accent }]} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
      <Text style={styles.heroCaption}>{caption}</Text>
      <Text style={styles.heroSub} numberOfLines={2}>
        {sub}
      </Text>
      <View style={[styles.heroCaret, selected ? { backgroundColor: accent } : null]} />
    </Pressable>
  );
}

function FocusList({
  title,
  note,
  empty,
  rows,
}: {
  title: string;
  note?: string;
  empty: string;
  rows: React.ReactNode[];
}) {
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? rows : rows.slice(0, INITIAL_ROWS);
  const hidden = rows.length - visible.length;

  return (
    <ScrollView
      contentContainerStyle={styles.listContent}
      style={styles.list}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle} accessibilityRole="header">
            {title}
          </Text>
          {note ? <Text style={styles.sectionNote}>{note}</Text> : null}
        </View>
        {rows.length === 0 ? <Text style={styles.empty}>{empty}</Text> : visible}
        {rows.length > INITIAL_ROWS ? (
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
      </View>
    </ScrollView>
  );
}

function CustomerRow({ c, unit }: { c: ForesightCustomer; unit: string }) {
  const yer = [c.sehir, c.bolge].filter(Boolean).join(" · ");
  return (
    <View
      style={styles.row}
      accessible
      accessibilityLabel={`${c.unvan}, ${c.sessizGun} gün sessiz, aylık ${vol(c.monthlyVolume, unit)} kayıp`}
    >
      <View style={styles.rowInfo}>
        <Text style={styles.rowName} numberOfLines={1}>
          {c.unvan}
        </Text>
        {yer ? (
          <Text style={styles.rowSub} numberOfLines={1}>
            {yer}
          </Text>
        ) : null}
        <Text style={styles.rowSilent}>{c.sessizGun} gün sessiz</Text>
      </View>
      <View style={styles.rowRight}>
        <Text style={styles.rowValue}>{vol(c.monthlyVolume, unit)}</Text>
        <Text style={styles.rowValueSub}>/ ay</Text>
      </View>
    </View>
  );
}

function SkuRow({ s, unit }: { s: ForesightSku; unit: string }) {
  const marka = [s.brand, s.bolge].filter(Boolean).join(" · ");
  return (
    <View
      style={styles.row}
      accessible
      accessibilityLabel={`${s.skuName}, ${s.daysLeft !== null ? `${s.daysLeft} gün stok` : "stok günü belirsiz"}, ${vol(s.lostVolume, unit)} kayıp`}
    >
      <View style={styles.rowInfo}>
        <Text style={styles.rowName} numberOfLines={1}>
          {s.skuName}
        </Text>
        {marka ? (
          <Text style={styles.rowSub} numberOfLines={1}>
            {marka}
          </Text>
        ) : null}
        <View style={styles.skuMeta}>
          <Text style={styles.rowSilent}>
            {s.daysLeft !== null ? `${s.daysLeft} gün stok` : "stok belirsiz"}
          </Text>
          <ConfidenceBadge confidence={s.confidence} />
        </View>
      </View>
      <View style={styles.rowRight}>
        <Text style={[styles.rowValue, { color: colors.warn }]}>{vol(s.lostVolume, unit)}</Text>
        <Text style={styles.rowValueSub}>kayıp</Text>
      </View>
    </View>
  );
}

function ConfidenceBadge({ confidence }: { confidence: StockConfidence }) {
  if (confidence === "high") return null;
  const label = confidence === "medium" ? "orta güven" : "düşük güven";
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  heroGrid: { flexDirection: "row", gap: space.sm, padding: space.lg, paddingBottom: space.sm },
  hero: {
    flex: 1,
    gap: 2,
    padding: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderLeftWidth: 4,
  },
  // Seçili kart tam opak + vurgulu; seçili olmayan sönük → odak nerede, bir bakışta belli.
  heroSelected: { opacity: 1 },
  heroDim: { opacity: 0.55 },
  heroLabel: { fontSize: font.caption, color: colors.fg2, fontWeight: "700" },
  heroValue: { fontSize: font.heading, fontWeight: "800" },
  heroCaption: { fontSize: font.caption, color: colors.muted },
  heroSub: { fontSize: font.caption, color: colors.muted, marginTop: 2 },
  heroCaret: { height: 3, borderRadius: 2, marginTop: space.xs, backgroundColor: "transparent" },
  metaBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space.lg,
    paddingBottom: space.sm,
  },
  metaText: { fontSize: font.caption, color: colors.muted },
  metaRefresh: { minHeight: 32, justifyContent: "center", paddingHorizontal: space.sm },
  metaRefreshText: { fontSize: font.caption, color: colors.accent, fontWeight: "700" },
  list: { flex: 1 },
  listContent: { paddingHorizontal: space.lg, paddingBottom: space.xl * 2 },
  section: {
    gap: space.sm,
    padding: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  sectionHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: space.sm },
  sectionTitle: { fontSize: font.title, fontWeight: "700", color: colors.fg, flexShrink: 1 },
  sectionNote: { fontSize: font.caption, color: colors.muted, flexShrink: 1, textAlign: "right" },
  empty: { fontSize: font.body, color: colors.muted },
  moreBtn: {
    minHeight: MIN_TOUCH,
    alignItems: "center",
    justifyContent: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  moreText: { fontSize: font.body, color: colors.accent, fontWeight: "700" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  rowInfo: { flex: 1, gap: 2 },
  rowName: { fontSize: font.body, fontWeight: "700", color: colors.fg },
  rowSub: { fontSize: font.caption, color: colors.muted },
  rowSilent: { fontSize: font.caption, color: colors.fg2 },
  skuMeta: { flexDirection: "row", alignItems: "center", gap: space.sm, flexWrap: "wrap" },
  rowRight: { alignItems: "flex-end", minWidth: 72 },
  rowValue: { fontSize: font.title, fontWeight: "800", color: colors.fg },
  rowValueSub: { fontSize: font.caption, color: colors.muted },
  badge: {
    paddingHorizontal: space.sm,
    paddingVertical: 1,
    borderRadius: radius.pill,
    backgroundColor: colors.warnSoft,
  },
  badgeText: { fontSize: font.caption, color: colors.warn, fontWeight: "600" },
});
