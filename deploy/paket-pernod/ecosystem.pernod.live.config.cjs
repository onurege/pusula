// PM2 — Insider PERNOD CANLI (gerçek MSSQL + gerçek Univera auth).
// =============================================================================
// Pernod KOD-TANIMLI bir tenant'tır (packages/core/src/tenant/configs/pernod.ts
// → REGISTRY). Bu yüzden:
//   - /setup sihirbazı AÇILMAZ, SETUP_TOKEN GEREKMEZ (tenant zaten "tam").
//   - TENANT burada SABİT "pernod" — .env'den configüre edilmez.
//   - 9LE (9-Litre-Eşdeğer) hacim ve OTV-net kuralları pernod.ts + volume.ts
//     içinde GÖMÜLÜ; bu config onları TENANT=pernod ile aktive eder.
//       · 9L çarpanı: TBLURUNEKSAHA saha 26 ("9 LT Değer"), fallback DBLLITRE/9
//       · OTV net toggle: vergi-arındırılmış ciro görünürlüğü
//
// Kullanım (paket KÖK klasöründe — apps/, package.json ile aynı yer):
//   pm2 start ecosystem.pernod.live.config.cjs   →   pm2 save
//
// Mimari (API dışarı KAPALI):
//   Tarayıcı → IIS (HTTPS/HTTP :9090) → Next dashboard (127.0.0.1:PORT)
//            → Hono API (127.0.0.1:API_PORT)
//
// Zorunlu .env alanları (yoksa fail-fast, pm2 başlamaz):
//   JWT_SECRET, CONFIG_ENC_KEY,
//   MSSQL_SERVER, MSSQL_DATABASE, MSSQL_USER, MSSQL_PASSWORD
//
// NOT (DB env öneki): Pernod KOD-TANIMLI, VARSAYILAN tenant'tır ve
// PERNOD_CONFIG `mssqlEnvPrefix` TANIMLAMAZ → db.ts öntanımlı ÖNEKSİZ "MSSQL_"
// öneki ile okur (orijinal/legacy Pernod davranışı). Bu yüzden DB değişkenleri
// MSSQL_SERVER/DATABASE/... biçimindedir, PERNOD_MSSQL_ DEĞİL.
//
// NOT: DB creds pm2 env bloğunda LİSTELENMEZ — apps/api/src/env.ts repo-kök
// .env'i kendi yükler (ilk import), bu yüzden MSSQL_* otomatik okunur.

const path = require("node:path");
const { config: loadDotenv } = require("dotenv");

const ROOT = __dirname;
loadDotenv({ path: path.join(ROOT, ".env") });

function required(name) {
  const v = process.env[name];
  if (v === undefined || v === "") {
    throw new Error(
      `[ecosystem.pernod.live] Zorunlu env eksik: "${name}" — "${path.join(ROOT, ".env")}" ` +
        `dosyasına ekleyin (bkz. .env.pernod.ornek). Kurulum tamamlanmadan pm2 başlatılmaz (fail-fast).`,
    );
  }
  return v;
}

function optional(name, fallback) {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}

// Kod-tanımlı tenant — SABİT. (.env'deki TENANT yok sayılır; yanlışlıkla başka
// bir id yazılsa bile Pernod kurulumu bozulmaz.)
const TENANT = "pernod";

const JWT_SECRET = required("JWT_SECRET");
const CONFIG_ENC_KEY = required("CONFIG_ENC_KEY");

// Erken fail-fast — DB creds .env'de eksikse pm2 ayağa kalkmadan uyar
// (api/src/env.ts bunları kendi okuyacak, burada yalnız VARLIK kontrolü).
// ÖNEKSİZ MSSQL_ — Pernod varsayılan tenant (yukarıdaki nota bak).
required("MSSQL_SERVER");
required("MSSQL_DATABASE");
required("MSSQL_USER");
required("MSSQL_PASSWORD");

const API_PORT = optional("API_PORT", "4300");
const API_HOST = optional("API_HOST", "127.0.0.1");
const PORT = optional("PORT", "4200");
const ENROUTE_API_URL = optional("ENROUTE_API_URL", `http://127.0.0.1:${API_PORT}`);
const COOKIE_INSECURE = optional("COOKIE_INSECURE", "1");
const DASHBOARD_ALLOWED_ORIGINS = optional("DASHBOARD_ALLOWED_ORIGINS", "");
const ADMIN_USERS = optional("ADMIN_USERS", "");
const SKIP_STARTUP_WARM = optional("SKIP_STARTUP_WARM", "");

module.exports = {
  apps: [
    {
      name: "insider-pernod-api",
      script: path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"),
      args: "apps/api/src/server.ts",
      interpreter: "node",
      cwd: ROOT,
      env: {
        NODE_ENV: "production",
        TENANT,
        API_PORT,
        API_HOST,
        JWT_SECRET,
        CONFIG_ENC_KEY,
        ADMIN_USERS,
        SKIP_STARTUP_WARM,
        // MSSQL_* → .env'den api/src/env.ts yükler (yukarıdaki nota bak).
        // SETUP_TOKEN / DEMO_LOGIN YOK — canlı, gerçek Univera auth.
      },
      max_memory_restart: "3072M",
      autorestart: true,
      time: true,
      kill_timeout: 8000,
    },
    {
      name: "insider-pernod-dashboard",
      script: path.join(ROOT, "node_modules", "next", "dist", "bin", "next"),
      args: "start",
      interpreter: "node",
      cwd: path.join(ROOT, "apps", "dashboard"),
      env: {
        NODE_ENV: "production",
        TENANT,
        ENROUTE_API_URL,
        PORT,
        COOKIE_INSECURE,
        DASHBOARD_ALLOWED_ORIGINS,
      },
      max_memory_restart: "1000M",
      autorestart: true,
      time: true,
    },
  ],
};
