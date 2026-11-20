/**
 * Warm planı — gece/açılış ısıtmasında HANGİ cache anahtarlarının, HANGİ
 * sırayla ısıtılacağını belirleyen saf fonksiyonlar (I/O yok, test edilebilir).
 * Yürütme `apps/api/src/server.ts refreshAllSnapshots` içinde.
 *
 * İlke: önce kullanıcının sabah açtığı VARSAYILAN görünümler (her merkez scope
 * için cockpit varsayılan periyodu × birimler), sonra bütçe kaldıkça ek
 * periyotlar — kullanıcı sayısına göre sıralı ilk N scope için.
 */
import { periyotToPeriodDays, type KomutaPeriyotKodu } from "./komuta.js";
import type { ValueUnit } from "./komuta.js";

/** Cockpit periyot seçenekleri — dashboard `components/komuta/periyot-options.ts`
 *  `PERIYOT_KEYS` ile AYNI sırada/kodlarla tutulmalı. */
export const COCKPIT_PERIYOTLAR: readonly KomutaPeriyotKodu[] = ["30g", "p3", "p6", "p12", "ytd"];

/** Dashboard'un `?periyot` yokken kullandığı varsayılan (komuta/page.tsx). */
export const COCKPIT_DEFAULT_PERIYOT: KomutaPeriyotKodu = "p12";

export type KomutaWarmTarget = {
  scope: number[] | null;
  unit: ValueUnit;
  periyot: KomutaPeriyotKodu;
  periodDays: number;
  /** LLM brief üretilsin mi (maliyet: yalnız varsayılan + 30g). */
  brief: boolean;
  /** "default" her scope için; "extra" bütçe/scope limitine tabi. */
  tier: "default" | "extra";
};

export function planKomutaWarm(
  scopes: Array<number[] | null>,
  opts: {
    units: readonly ValueUnit[];
    /** Ek periyotların ısıtılacağı scope sayısı (sıralı listenin başından). */
    allPeriodsScopeLimit: number;
    periyotlar?: readonly KomutaPeriyotKodu[];
    defaultPeriyot?: KomutaPeriyotKodu;
    briefPeriyotlar?: readonly KomutaPeriyotKodu[];
  },
): KomutaWarmTarget[] {
  const periyotlar = opts.periyotlar ?? COCKPIT_PERIYOTLAR;
  const def = opts.defaultPeriyot ?? COCKPIT_DEFAULT_PERIYOT;
  const briefSet = new Set(opts.briefPeriyotlar ?? [def, "30g"]);
  const target = (
    scope: number[] | null,
    unit: ValueUnit,
    periyot: KomutaPeriyotKodu,
    tier: KomutaWarmTarget["tier"],
  ): KomutaWarmTarget => ({
    scope,
    unit,
    periyot,
    periodDays: periyotToPeriodDays(periyot),
    brief: briefSet.has(periyot),
    tier,
  });

  const out: KomutaWarmTarget[] = [];
  for (const scope of scopes) {
    for (const unit of opts.units) out.push(target(scope, unit, def, "default"));
  }
  const extraScopes = scopes.slice(0, Math.max(0, opts.allPeriodsScopeLimit));
  for (const scope of extraScopes) {
    for (const periyot of periyotlar) {
      if (periyot === def) continue;
      for (const unit of opts.units) out.push(target(scope, unit, periyot, "extra"));
    }
  }
  return out;
}

/** V3 dönem preset'leri (dashboard `GlobalDonemFilter`; "son30g" = varsayılan). */
export const V3_DONEM_PRESETLER = ["mtd", "ytd", "q1", "q2", "q3"] as const;
