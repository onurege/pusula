/**
 * Kanonik hacim (70cl eşdeğer) SQL ifadesi — tek yerden (md7 + md26).
 *
 * Univera hiyerarşi tutmaz; hacim = fatura DETAY satırındaki miktarın
 * litre-eşdeğerine çevrilmesi. Öncelik sırası (md7'de doğrulandı):
 *   1. Ürün ek_saha_26 (`TBLURUNEKSAHA.TXTEKSAHAACIKLAMA`, LNGEKSAHAKODU=26)
 *      — birim başına önceden hesaplanmış litre-eşdeğer (701 üründe dolu).
 *   2. Fallback: `DBLLITRE / divisor` (divisor tenant config'ten; wietnauer=1,
 *      pernod=9 — 9L kasa geleneği).
 */
import { getTenantConfig } from "./tenant/index.js";

/** Hacim böleni — tenant config `volume.divisor` (varsayılan 9). */
export function volumeDivisor(): number {
  return getTenantConfig().volume.divisor ?? 9;
}

/**
 * Bir `TBLMSDBELGEDETAY` satırı için hacim (adet × litre-eşdeğer) ifadesi.
 * SUM() ve join'ler ÇAĞIRANA aittir. Çağıran şu join'leri sağlamalı:
 *   - `<detay>` = TBLMSDBELGEDETAY (DBLMIKTAR, LNGURUNKOD)
 *   - `<urun>`  = TBLURUN (LNGKOD, DBLLITRE)  ⨝ ON u.LNGKOD = d.LNGURUNKOD
 *   - `<eksaha>`= TBLURUNEKSAHA  LEFT JOIN ON ue.LNGURUNREF=u.LNGKOD AND ue.LNGEKSAHAKODU=26
 */
export function volumeUnitExpr(detay = "d", urun = "u", eksaha = "ue"): string {
  return `${detay}.DBLMIKTAR * ${volumePerUnitExpr(urun, eksaha)}`;
}

/**
 * Ürün başına (tek adet) hacim — `volumeUnitExpr`'in miktar çarpanı olmayan
 * hâli (SKU başına birim hacim sorguları için). Aynı join sözleşmesi:
 * `<urun>` = TBLURUN, `<eksaha>` = TBLURUNEKSAHA (LEFT, saha 26).
 */
export function volumePerUnitExpr(urun = "u", eksaha = "ue"): string {
  return `ISNULL(
    TRY_CONVERT(decimal(18,8), ${eksaha}.TXTEKSAHAACIKLAMA),
    ISNULL(${urun}.DBLLITRE, 0) / ${volumeDivisor()}
  )`;
}

/**
 * `VOLUME_DISABLED=1` — hacim (volume) hiç kullanılmayan kurulumlar için opt-in
 * kapatma. Açıkken YALNIZ hacim hesaplamak için var olan sorgular MSSQL'e
 * gönderilmez (sonuç boş/0). Varsayılan kapalı → SQL/davranış değişmez.
 * Çağrı anında okunur (testler env'i değiştirebilsin).
 */
export function isVolumeDisabled(): boolean {
  return process.env.VOLUME_DISABLED === "1";
}

/**
 * Hacim-only CTE gövdesi yerine geçen, detay tablosuna DOKUNMAYAN boş küme:
 * `<key>` anahtar kolonu + `hacim` (0). Tüketen LEFT JOIN + ISNULL → 0.
 */
export function emptyVolumeSelect(keyColumn: string): string {
  return `SELECT CAST(NULL AS int) AS ${keyColumn}, CAST(0 AS float) AS hacim WHERE 1=0`;
}
