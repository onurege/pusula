"use client";

import Link from "next/link";
import { LinkPendingBar } from "@/components/ui/pending-bar";
import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/components/ui/cn";
import { useTenant } from "@/components/tenant-provider";
import { t as translate, type Locale } from "@/lib/i18n";
import { trackInteraction } from "@/lib/telemetry";

/**
 * Komuta birim toggle'ı: TL ↔ <hacim birimi>.
 *
 * Hacim birimi tenant'a göre değişir:
 *   - Pernod: 9L (9-Litre-Equivalent — TBLURUNEKSAHA saha 26)
 *   - FMCG demo: gizli (sadece TL gösterilir)
 *
 * Snapshot tüm aggregation'larını (KPI, region, channel, matrix, heatmap,
 * portfolio, leaderboard) seçilen birim üzerinden hesaplar. Sayfa server
 * component'i `?unit=` URL param'ını okur ve `getKomutaSnapshot({ unit })`
 * çağırır → cache key'e dahil olduğu için iki birim için ayrı cache satırı
 * vardır, geçiş anında yeniden hesap-bekleme süresi yoktur.
 *
 * URL-state tercihi: localStorage yerine query param — server component
 * okur, bookmark/share korur, V1+V2'de aynı pattern.
 */
export function UnitToggle({ locale = "tr" }: { locale?: Locale } = {}) {
  const pathname = usePathname() ?? "/";
  const sp = useSearchParams();
  const tenant = useTenant();

  // FMCG demo / yeni tenant — 9LE benzeri ek birim yok, sadece TL.
  // Toggle hiç render edilmez; layout boşluğu da yok.
  if (!tenant.volume.showInToggle) return null;

  const volumeKey = tenant.volume.key; // "9le" Pernod'da; gelecek tenant'ta farklı
  const active = sp.get("unit") === volumeKey ? volumeKey : "tl";

  function buildHref(unit: "tl" | typeof volumeKey): string {
    const params = new URLSearchParams(sp.toString());
    if (unit === "tl") params.delete("unit");
    else params.set("unit", unit);
    const qs = params.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  }

  const options: { id: "tl" | typeof volumeKey; label: string; hint: string }[] = [
    {
      id: "tl",
      label: `${tenant.currencySymbol} TL`,
      hint: translate(locale, "komuta.unit.tl_hint", "Tüm değerler Türk Lirası bazında"),
    },
    {
      id: volumeKey,
      label: tenant.volume.short,
      hint: tenant.volume.hint,
    },
  ];

  return (
    <div
      role="tablist"
      aria-label={translate(locale, "unit.label", "Birim")}
      className="inline-flex items-center gap-1 p-1 rounded-lg bg-surface-2 border border-border"
      title={translate(
        locale,
        "komuta.unit.toggle_hint",
        "TL ↔ {unit} birim toggle'ı. Tüm Komuta hesaplamaları seçilen birim üzerinden yeniden çalışır.",
        { unit: tenant.volume.short },
      )}
    >
      <span className="px-2 text-[10.5px] text-muted font-semibold">
        {translate(locale, "unit.label", "Birim")}
      </span>
      {options.map((opt) => {
        const isActive = active === opt.id;
        return (
          <Link
            key={opt.id}
            href={buildHref(opt.id)}
            role="tab"
            onClick={() => {
              if (!isActive) trackInteraction("unit", `unit=${opt.id}`);
            }}
            aria-selected={isActive}
            title={opt.hint}
            className={cn(
              "inline-flex items-center gap-1.5 h-7 px-3 rounded-md text-[12px] font-semibold transition-colors",
              isActive
                ? "bg-surface text-fg shadow-xs border border-border"
                : "text-muted hover:text-fg hover:bg-surface",
            )}
          >
            {opt.label}
            <LinkPendingBar />
          </Link>
        );
      })}
    </div>
  );
}
