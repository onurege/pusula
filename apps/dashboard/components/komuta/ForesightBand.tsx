import type { CockpitForesightSnapshot } from "@/lib/api";
import { getCockpitForesight } from "@/lib/api";
import { panelTitle } from "@/lib/content";
import { t as translate, localizeVolumeUnit, type Locale } from "@/lib/i18n";
import { ForesightDrill } from "@/components/komuta/ForesightDrill";

/**
 * Cockpit "Öngörü" bandı — kendi async server component'i. page.tsx bunu
 * <Suspense fallback={<ForesightSkeleton/>}> içinde mount eder; böylece yavaş
 * /api/cockpit/foresight çağrısı sayfanın geri kalanını bloklamaz (stream).
 * Hata → bant sessizce düşer (Cockpit'in geri kalanı etkilenmez).
 */
export async function ForesightBand({ locale, refresh = false }: { locale: Locale; refresh?: boolean }) {
  let snap: CockpitForesightSnapshot;
  try {
    snap = await getCockpitForesight({ refresh });
  } catch {
    return (
      <div className="empty-note">{translate(locale, "foresight.unavailable", "Öngörü verisi alınamadı.")}</div>
    );
  }
  const title = panelTitle("panel.cockpit.foresight", translate(locale, "panel.cockpit.foresight", "Öngörü"));
  return (
    <ForesightDrill
      snap={snap}
      title={title}
      unit={localizeVolumeUnit(snap.volumeUnit, locale)}
      locale={locale}
    />
  );
}

export function ForesightSkeleton() {
  return (
    <div className="fs-band" aria-busy="true" aria-live="polite">
      <div className="fs-head">
        <div className="fs-skel" style={{ width: 80, height: 12 }} />
        <div className="fs-skel" style={{ width: 120, height: 24 }} />
      </div>
      <div className="fs-cards">
        {[0, 1].map((i) => (
          <div key={i} className="fs-card" style={{ cursor: "default" }}>
            <div className="fs-skel" style={{ width: "40%", height: 10, marginBottom: 12 }} />
            <div className="fs-skel" style={{ width: "55%", height: 24, marginBottom: 10 }} />
            <div className="fs-skel" style={{ width: "80%", height: 11 }} />
          </div>
        ))}
      </div>
    </div>
  );
}
