"use client";

import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import type { AllowedDistributor, IskontoUrunEkGrupFacet } from "@/lib/api";
import { t, type Locale } from "@/lib/i18n";
import { PendingBar } from "@/components/ui/pending-bar";

type Props = {
  distributors: AllowedDistributor[];
  selectedDistId: number | null;
  dateFrom: string | null;
  dateTo: string | null;
  /** Tarih aralığı alanını göster. Dönem seçimi artık ortak GlobalDonemFilter'a
   *  devredildiğinde `false` verilir; yalnız distribütör seçici kalır. */
  showDateRange?: boolean;
  /** md14 — Ürün Ek Grup (Kategori) facet seçenekleri; boşsa dropdown gizlenir. */
  urunEkGruplar?: IskontoUrunEkGrupFacet[];
  selectedUrunEkGrup?: string | null;
  locale?: Locale;
};

/**
 * Ticari Yatırım & İskonto filtre çubuğu — tarih aralığı + distribütör +
 * (md14) ürün ek grup (Kategori). Seçimler URL'e (`?from&to&distId&urunEkGrup`)
 * yazılır, sayfa RSC olarak yeniden render olur; `getWietnauerIskontoSnapshot`
 * opts'una akar (stok-tukenme `StokDistSelect` deseniyle aynı: URL = tek
 * doğruluk kaynağı, sayfa yenilemesi RSC drill-down).
 *
 * Tarih inputları controlled local state'te tutulur (`fromDraft`/`toDraft`);
 * her tuş vuruşunda navigasyon tetiklenmez — yalnız "Uygula" ile. İkisi de
 * doluysa aralık uygulanır; biri eksikse görmezden gelinir (backend'in
 * `normalizeDateRange` davranışıyla tutarlı).
 */
export function IskontoFilterBar({
  distributors,
  selectedDistId,
  dateFrom,
  dateTo,
  showDateRange = true,
  urunEkGruplar = [],
  selectedUrunEkGrup = null,
  locale = "tr",
}: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const [fromDraft, setFromDraft] = useState(dateFrom ?? "");
  const [toDraft, setToDraft] = useState(dateTo ?? "");

  function navigate(mutate: (params: URLSearchParams) => void) {
    const params = new URLSearchParams(searchParams?.toString() ?? "");
    mutate(params);
    const qs = params.toString();
    startTransition(() => {
      router.push(`${pathname}${qs ? `?${qs}` : ""}`);
    });
  }

  function onDistChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const val = e.target.value;
    navigate((params) => {
      if (val === "" || val === "all") params.delete("distId");
      else params.set("distId", val);
    });
  }

  // md14 — Ürün Ek Grup (Kategori) dropdown. "Tümü" = filtre yok (param silinir).
  function onUrunEkGrupChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const val = e.target.value;
    navigate((params) => {
      if (val === "" || val === "all") params.delete("urunEkGrup");
      else params.set("urunEkGrup", val);
    });
  }

  function onApplyRange(e: React.FormEvent) {
    e.preventDefault();
    const f = fromDraft.trim();
    const toVal = toDraft.trim();
    navigate((params) => {
      if (f && toVal) {
        params.set("from", f);
        params.set("to", toVal);
      } else {
        params.delete("from");
        params.delete("to");
      }
    });
  }

  function onClearRange() {
    setFromDraft("");
    setToDraft("");
    navigate((params) => {
      params.delete("from");
      params.delete("to");
    });
  }

  const hasRange = Boolean(dateFrom && dateTo);
  const rangeValid = Boolean(fromDraft && toDraft && fromDraft <= toDraft);

  return (
    <div className="iskonto-filterbar">
      <PendingBar active={isPending} />
      <div className="iskonto-filter-field">
        <label htmlFor="iskonto-dist-select" className="lbl">
          {t(locale, "col.distributor", "Distribütör")}
        </label>
        <select
          id="iskonto-dist-select"
          value={selectedDistId ?? "all"}
          onChange={onDistChange}
          disabled={isPending}
          className="sel"
        >
          <option value="all">{locale === "en" ? "All — portfolio total" : "Tümü — portföy toplamı"}</option>
          {distributors.map((d) => (
            <option key={d.id} value={d.id}>
              {d.ad}
            </option>
          ))}
        </select>
      </div>

      {urunEkGruplar.length > 0 && (
        <div className="iskonto-filter-field">
          <label htmlFor="iskonto-urunekgrup-select" className="lbl">
            {t(locale, "col.kategori", "Kategori")}
          </label>
          <select
            id="iskonto-urunekgrup-select"
            value={selectedUrunEkGrup ?? "all"}
            onChange={onUrunEkGrupChange}
            disabled={isPending}
            className="sel"
          >
            <option value="all">{t(locale, "filter.kategori_all", "Tümü")}</option>
            {urunEkGruplar.map((g) => (
              <option key={g.kod} value={g.kod}>
                {g.ad}
              </option>
            ))}
          </select>
        </div>
      )}

      {showDateRange && (
      <form className="iskonto-filter-field iskonto-date-field" onSubmit={onApplyRange}>
        <label htmlFor="iskonto-from" className="lbl">
          {locale === "en" ? "Date Range" : "Tarih Aralığı"}
        </label>
        <div className="iskonto-date-row">
          <input
            id="iskonto-from"
            type="date"
            value={fromDraft}
            max={toDraft || undefined}
            onChange={(e) => setFromDraft(e.target.value)}
            className="date-input"
            aria-label={t(locale, "donem.from_aria", "Başlangıç tarihi")}
          />
          <span className="sep">–</span>
          <input
            id="iskonto-to"
            type="date"
            value={toDraft}
            min={fromDraft || undefined}
            onChange={(e) => setToDraft(e.target.value)}
            className="date-input"
            aria-label={t(locale, "donem.to_aria", "Bitiş tarihi")}
          />
          <button type="submit" className="btn-apply" disabled={isPending || !rangeValid}>
            {t(locale, "donem.apply", "Uygula")}
          </button>
          {hasRange && (
            <button type="button" className="btn-clear" onClick={onClearRange} disabled={isPending}>
              {locale === "en" ? "Reset to default" : "Varsayılana dön"}
            </button>
          )}
        </div>
      </form>
      )}

      {isPending && <span className="loading">{t(locale, "donem.loading", "yükleniyor…")}</span>}

      <style
        dangerouslySetInnerHTML={{
          __html: `
        .iskonto-filterbar {
          display: flex;
          align-items: flex-end;
          gap: 20px;
          flex-wrap: wrap;
          padding: 12px 14px;
          background: var(--color-surface);
          border: 1px solid var(--color-border);
          border-radius: 8px;
          margin-bottom: 16px;
        }
        .iskonto-filter-field {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .iskonto-filterbar .lbl {
          font-size: 10.5px;
          font-weight: 650;
          color: var(--color-muted);
        }
        .iskonto-filterbar .sel {
          min-width: 240px;
          padding: 7px 10px;
          font-size: 13px;
          background: var(--color-surface);
          border: 1px solid var(--color-border);
          border-radius: 6px;
          color: var(--color-fg);
          font-family: inherit;
          cursor: pointer;
        }
        .iskonto-date-row {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .iskonto-filterbar .date-input {
          padding: 6px 8px;
          font-size: 12.5px;
          background: var(--color-surface);
          border: 1px solid var(--color-border);
          border-radius: 6px;
          color: var(--color-fg);
          font-family: inherit;
        }
        .iskonto-filterbar .sep { color: var(--color-muted); font-size: 12px; }
        .iskonto-filterbar .btn-apply,
        .iskonto-filterbar .btn-clear {
          padding: 6px 12px;
          font-size: 12px;
          font-weight: 600;
          border-radius: 6px;
          cursor: pointer;
          font-family: inherit;
          white-space: nowrap;
        }
        .iskonto-filterbar .btn-apply {
          background: var(--color-accent);
          color: var(--color-on-accent, #fff);
          border: 1px solid var(--color-accent);
        }
        .iskonto-filterbar .btn-apply:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }
        .iskonto-filterbar .btn-clear {
          background: var(--color-surface);
          color: var(--color-muted);
          border: 1px solid var(--color-border);
        }
        .iskonto-filterbar .sel:disabled,
        .iskonto-filterbar .date-input:disabled {
          opacity: 0.6;
          cursor: wait;
        }
        .iskonto-filterbar .sel:focus,
        .iskonto-filterbar .date-input:focus {
          outline: 2px solid var(--color-accent);
          outline-offset: 2px;
        }
        .iskonto-filterbar .loading {
          font-size: 11px;
          color: var(--color-muted);
          font-style: italic;
        }
      `,
        }}
      />
    </div>
  );
}
