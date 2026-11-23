/**
 * Saha satış temsilcisi (ST) kimlik doğrulama — mobil uygulama yolu.
 *
 * `auth.ts`'teki merkez akışına (`authenticateUser`) DOKUNMAZ; aynı
 * `TBLKULLANICI` şifre doğrulamasını yeniden kullanır, ardından kullanıcıyı
 * `TBLSATISTEMSILCISI.LNGKULLANICIKOD` üzerinden bir temsilciye (`LNGSTKOD`)
 * çözer. Oturum rolü `st`; `lngStKod` + `lngDistKod` JWT'ye gömülür ve mobil
 * uçların TEK scope anahtarıdır.
 *
 * Demo yolu (`ALLOW_ST_DEMO_LOGIN=1`): DEMO_SUNUM temsilcilerinin şifresi
 * olmadığından, verilen `lngStKod` ile şifresiz giriş. Bayrak kapalıyken
 * (varsayılan) bu yol HİÇ çalışmaz — fail-closed.
 *
 * Salt-okunur: yalnız SELECT. Tüm SQL değerleri tam sayıya zorlanır ya da
 * literal-escape edilir (bkz. `toSafeInteger`, `escapeSqlLiteral`).
 */
import { runReadOnly } from "./db.js";
import { getTenantConfig } from "./tenant/index.js";
import { verifyUniveraPassword, type UserSession } from "./auth.js";

const DEMO_REP_LIST_LIMIT = 200;

type RepIdentity = {
  lngStKod: number;
  lngDistKod: number;
  repName: string;
};

/** Girdiyi güvenli tam sayıya çevirir; değilse null (SQL'e asla ham değer girmez). */
function toSafeInteger(value: unknown): number | null {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isSafeInteger(parsed) ? parsed : null;
}

function escapeSqlLiteral(text: string): string {
  return text.replace(/'/g, "''");
}

/** ST demo girişi açık mı? Yalnız tam olarak "1" kabul edilir. */
export function isStDemoLoginAllowed(): boolean {
  return process.env.ALLOW_ST_DEMO_LOGIN?.trim() === "1";
}

function toRepIdentity(row: Record<string, unknown> | undefined): RepIdentity | null {
  if (!row) return null;
  const lngStKod = toSafeInteger(row.LNGSTKOD);
  const lngDistKod = toSafeInteger(row.LNGDISTKOD);
  if (lngStKod === null || lngDistKod === null) return null;
  return { lngStKod, lngDistKod, repName: String(row.TXTSTAD ?? "") };
}

function buildStSession(rep: RepIdentity, userId: number, username: string): UserSession {
  return {
    userId,
    username,
    displayName: rep.repName || null,
    role: "st",
    // Merkez/dist veri kapsamı YOK: ST oturumu `resolveTenantScope`'tan hiçbir
    // dist alamaz; veri erişimi yalnız `lngStKod`'a bağlı mobil sorgulardan.
    allowedDistKods: [],
    lngStKod: rep.lngStKod,
    lngDistKod: rep.lngDistKod,
  };
}

async function findRepByUserCode(userCode: number): Promise<RepIdentity | null> {
  const result = await runReadOnly(
    `SELECT TOP 1 LNGSTKOD, LNGDISTKOD, TXTSTAD
     FROM dbo.TBLSATISTEMSILCISI
     WHERE LNGKULLANICIKOD = ${userCode} AND BYTDURUM = 0
     ORDER BY LNGSTKOD`,
    { limit: 1 },
  );
  return toRepIdentity(result.rows[0]);
}

/**
 * Temsilci girişi: `TBLKULLANICI` kimliği + şifre → `LNGSTKOD`.
 * Kullanıcı yok / şifre yanlış / kullanıcı bir temsilciye bağlı değil → null.
 */
export async function authenticateUserST(
  username: string,
  password: string,
): Promise<UserSession | null> {
  if (getTenantConfig().demoData) return null;
  const trimmedName = username.trim();
  if (!trimmedName) return null;

  const userResult = await runReadOnly(
    `SELECT TOP 1 LNGKOD, TXTKULLANICIISIM, TXTPASSWORD
     FROM dbo.TBLKULLANICI
     WHERE TXTKULLANICIISIM = '${escapeSqlLiteral(trimmedName)}' AND BYTDURUM = 0`,
    { limit: 1 },
  );
  const user = userResult.rows[0];
  if (!user) return null;

  const storedCipher = user.TXTPASSWORD == null ? null : String(user.TXTPASSWORD);
  if (!verifyUniveraPassword(password, storedCipher)) return null;

  const userCode = toSafeInteger(user.LNGKOD);
  if (userCode === null) return null;
  const rep = await findRepByUserCode(userCode);
  if (!rep) return null;

  return buildStSession(rep, userCode, String(user.TXTKULLANICIISIM ?? trimmedName));
}

/**
 * Demo girişi: şifresiz, verilen `lngStKod`. `ALLOW_ST_DEMO_LOGIN=1` değilse
 * veya temsilci aktif değilse null.
 */
export async function authenticateStDemo(lngStKod: unknown): Promise<UserSession | null> {
  if (!isStDemoLoginAllowed() || getTenantConfig().demoData) return null;
  const repCode = toSafeInteger(lngStKod);
  if (repCode === null) return null;

  const result = await runReadOnly(
    `SELECT TOP 1 LNGSTKOD, LNGDISTKOD, TXTSTAD
     FROM dbo.TBLSATISTEMSILCISI
     WHERE LNGSTKOD = ${repCode} AND BYTDURUM = 0`,
    { limit: 1 },
  );
  const rep = toRepIdentity(result.rows[0]);
  return rep ? buildStSession(rep, 0, `st-${rep.lngStKod}`) : null;
}

export type DemoRepOption = { lngStKod: number; ad: string; lngDistKod: number };

/** Demo giriş ekranındaki temsilci seçici. Bayrak kapalıysa boş liste. */
export async function listStDemoReps(): Promise<DemoRepOption[]> {
  if (!isStDemoLoginAllowed() || getTenantConfig().demoData) return [];
  // Opsiyonel: ST_DEMO_DIST verilirse demo rep listesi o dist ile sınırlanır
  // (ör. dist 90 — zengin demo verisi). Tam sayıya zorlanır (injection yok).
  const demoDist = toSafeInteger(process.env.ST_DEMO_DIST);
  const distClause = demoDist !== null ? ` AND LNGDISTKOD = ${demoDist}` : "";
  const result = await runReadOnly(
    `SELECT LNGSTKOD, LNGDISTKOD, TXTSTAD
     FROM dbo.TBLSATISTEMSILCISI
     WHERE BYTDURUM = 0${distClause}
     ORDER BY LNGDISTKOD, TXTSTAD`,
    { limit: DEMO_REP_LIST_LIMIT },
  );
  return result.rows
    .map(toRepIdentity)
    .filter((rep): rep is RepIdentity => rep !== null)
    .map((rep) => ({ lngStKod: rep.lngStKod, ad: rep.repName, lngDistKod: rep.lngDistKod }));
}
