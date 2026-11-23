/**
 * Rota seviyesi yükleme iskeleti (`loading.tsx`). Dinamik route'larda Next 16
 * `loading.tsx` yoksa prefetch'i atlar ve navigasyon sunucu render'ı bitene
 * kadar bloklanır; bu iskelet anında gösterilir ve prefetch'lenebilir.
 * Saf sunucu bileşeni — hook yok, veri yok.
 */
export function PageSkeleton({ label, cards = 4, panels = 2 }: { label: string; cards?: number; panels?: number }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="px-6 py-6 space-y-5">
      <span className="sr-only">{label}</span>
      <div className="space-y-2">
        <div className="h-3 w-24 rounded bg-surface-2 animate-pulse" />
        <div className="h-6 w-72 max-w-full rounded bg-surface-2 animate-pulse" />
        <div className="h-3 w-96 max-w-full rounded bg-surface-2 animate-pulse" />
      </div>
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: cards }, (_, i) => (
          <div key={i} className="h-24 rounded-lg border border-border bg-surface-2/60 animate-pulse" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {Array.from({ length: panels }, (_, i) => (
          <div key={i} className="h-72 rounded-lg border border-border bg-surface-2/60 animate-pulse" />
        ))}
      </div>
    </div>
  );
}
