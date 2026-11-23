/**
 * Insider / Univera tonları — dashboard token'larıyla aynı paleti paylaşır.
 * Kontrast: accent (#b93042) beyaz üstünde ≈ 5.9:1 (WCAG AA), fg beyaz üstünde > 14:1.
 */
export const colors = {
  bg: "#f5f7f8",
  surface: "#ffffff",
  surface2: "#eef1f3",
  border: "#dde3e6",
  fg: "#1f2a30",
  fg2: "#34454f",
  muted: "#64748b",
  accent: "#b93042",
  accentSoft: "#f7e6e9",
  accentFg: "#ffffff",
  good: "#15803d",
  goodSoft: "#f0fdf4",
  warn: "#b45309",
  warnSoft: "#fffbeb",
  bad: "#b91c1c",
  badSoft: "#fef2f2",
  info: "#1d4ed8",
  infoSoft: "#eff6ff",
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;
export const radius = { sm: 8, md: 12, pill: 999 } as const;

export const font = {
  caption: 12,
  body: 15,
  title: 17,
  heading: 22,
  display: 28,
} as const;

/** Parmak hedefi alt sınırı (iOS HIG 44pt / Material 48dp). */
export const MIN_TOUCH = 48;
