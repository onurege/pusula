const MONTHS = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];

const MS_PER_DAY = 86_400_000;

/** "2026-03-14T..." → "14 Mar 2026"; geçersiz/boş → "—". Intl'e bağımlı değil (Hermes uyumlu). */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** Göreli kısa ifade: "bugün", "3 gün önce", "5 hf önce", "4 ay önce". */
export function formatAgo(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const days = Math.floor((now.getTime() - d.getTime()) / MS_PER_DAY);
  if (days <= 0) return "bugün";
  if (days < 14) return `${days} gün önce`;
  if (days < 60) return `${Math.floor(days / 7)} hf önce`;
  if (days < 730) return `${Math.floor(days / 30)} ay önce`;
  return `${Math.floor(days / 365)} yıl önce`;
}

function groupThousands(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** Tutar: 1.234.567 (tam) — para birimi simgesi bilinçli olarak yok (tenant-nötr). */
export function formatAmount(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return `${n < 0 ? "-" : ""}${groupThousands(Math.abs(n))}`;
}

/** Kart içi kısa tutar: 1,2 Mn · 345 bin · 980 */
export function formatCompact(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  const one = (v: number) => v.toFixed(1).replace(".", ",").replace(/,0$/, "");
  if (abs >= 1_000_000) return `${sign}${one(abs / 1_000_000)} Mn`;
  if (abs >= 10_000) return `${sign}${Math.round(abs / 1000)} bin`;
  if (abs >= 1000) return `${sign}${one(abs / 1000)} bin`;
  return `${sign}${Math.round(abs)}`;
}
