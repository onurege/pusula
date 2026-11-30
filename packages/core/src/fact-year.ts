/**
 * Fatura (TBLMSDFATURA) tarih pencereleri için opt-in LNGYIL budama.
 *
 * Çok büyük kurulumlarda (ör. 33M fatura / 299M detay satırı) tarih-only
 * filtre, optimizer'ı TBLMSDBELGEDETAY üzerinde TAM index taramasına iter
 * (PK'nın baş anahtarı LNGYIL). `LNGYIL >= YEAR(lower)` eklemek Nested Loops +
 * Clustered Index Seek planını açar. Yalnız LNGYIL == YEAR(TRHISLEMTARIHI)
 * doğrulanmış kurulumlarda `FACT_YEAR_PRUNE=1` ile açılır; kapalıyken SQL
 * birebir değişmez.
 */

const ALIAS_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * ` AND <alias>.LNGYIL >= YEAR(lower)` [+ ` AND <alias>.LNGYIL <= YEAR(upper)`].
 * Tarih predikatıyla AYNI ifadeler verilmeli: YEAR monoton olduğundan klozlar
 * tarih predikatının mantıksal sonucudur, satır dışlamaz.
 * Bayrak kapalıysa "" (çağrı anında okunur).
 */
export function factYearClause(
  alias: string,
  lowerExpr: string,
  upperExpr?: string,
): string {
  if (!ALIAS_RE.test(alias)) {
    throw new Error(`factYearClause: invalid alias "${alias}"`);
  }
  if (process.env.FACT_YEAR_PRUNE !== "1") return "";
  let sql = ` AND ${alias}.LNGYIL >= YEAR(${lowerExpr})`;
  if (upperExpr) sql += ` AND ${alias}.LNGYIL <= YEAR(${upperExpr})`;
  return sql;
}
