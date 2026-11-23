import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { getTenantConfig } from "./tenant/index.js";
import { getActiveDbId } from "./request-context.js";

// Açık SQLite mirror'lar mutlak dosya yoluna göre tutulur. Çok-DB (login'de DB
// seçimi) için dosya adı aktif dbId ile ayrılır (`<base>-<dbId>.sqlite`) —
// böylece Core ve ESSHOME cache'leri AYRI dosyalarda, verileri KARIŞMAZ (en
// kritik izolasyon şartı). Tek-DB'de dbId yok → tek dosya, bugünkü ad birebir.
const instances = new Map<string, Database.Database>();

/**
 * Aktif isteğin cache dosya adı: tek-DB'de `tenant.sqliteFileName`; çok-DB'de
 * uzantıdan önce `-<dbId>` eklenir (ör. `musteri-esshome.sqlite`).
 */
function effectiveSqliteFileName(base: string): string {
  const dbId = getActiveDbId();
  if (!dbId) return base;
  const dot = base.lastIndexOf(".");
  return dot === -1 ? `${base}-${dbId}` : `${base.slice(0, dot)}-${dbId}${base.slice(dot)}`;
}

/**
 * Open (or create) the tenant's local SQLite database next to the repo's
 * data folder. Cached for the process lifetime — better-sqlite3 is
 * synchronous and a single connection is the recommended pattern.
 *
 * Tenant config'inden `sqliteFileName` okunur:
 *   - Pernod: `data/local.sqlite` (default, legacy path)
 *   - FMCG demo: `data/fmcg-demo.sqlite`
 *
 * TENANT env var değiştirilirse cached instance kapatılıp yenisi açılır —
 * runtime switcher (Faz 3) için hazır.
 *
 * Schema is created idempotently on first open; safe to call from any
 * code path.
 */
export function getLocalDb(repoRoot: string): Database.Database {
  const tenant = getTenantConfig();
  const dataDir = path.join(repoRoot, "data");
  const dbPath = path.join(dataDir, effectiveSqliteFileName(tenant.sqliteFileName));

  const cached = instances.get(dbPath);
  if (cached) return cached;

  mkdirSync(dataDir, { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");

  // Mirror table for the map customer set. Stays small (a few thousand rows
  // in pilot scale) so a full DELETE+INSERT on each sync is fine.
  db.exec(`
    CREATE TABLE IF NOT EXISTS map_customers (
      id           INTEGER PRIMARY KEY,
      dist_kod     INTEGER,
      unvan        TEXT NOT NULL,
      kisa_ad      TEXT,
      adres        TEXT,
      sehir        TEXT,
      ilce         TEXT,
      distributor  TEXT,
      lat          REAL NOT NULL,
      lng          REAL NOT NULL,
      has_sales    INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_map_customers_sehir ON map_customers(sehir);
    CREATE INDEX IF NOT EXISTS idx_map_customers_dist  ON map_customers(dist_kod);
    CREATE INDEX IF NOT EXISTS idx_map_customers_sales ON map_customers(has_sales);

    CREATE TABLE IF NOT EXISTS map_cities (
      sehir TEXT PRIMARY KEY
    );

    CREATE TABLE IF NOT EXISTS map_distributors (
      lng_kod INTEGER PRIMARY KEY,
      ad      TEXT NOT NULL
    );

    -- One-row table; key is hardcoded "map" so we can extend with other
    -- sync targets later without changing schema.
    CREATE TABLE IF NOT EXISTS sync_state (
      domain         TEXT PRIMARY KEY,
      last_sync_at   TEXT NOT NULL,
      duration_ms    INTEGER NOT NULL,
      customer_count INTEGER NOT NULL,
      city_count     INTEGER NOT NULL,
      dist_count     INTEGER NOT NULL
    );

    -- Generic key-value cache. Every expensive read path can stash its
    -- result here keyed by (domain, key). Reads are O(log n) via the PK
    -- index; writes are upserts. Entries are permanent unless expires_at is
    -- set (degraded snapshots only); otherwise invalidation is manual via the
    -- "Yenile" affordance in the UI, mirroring the map-sync pattern.
    CREATE TABLE IF NOT EXISTS cache_entries (
      domain       TEXT NOT NULL,
      key          TEXT NOT NULL,
      payload      TEXT NOT NULL,
      generated_at TEXT NOT NULL,
      duration_ms  INTEGER,
      PRIMARY KEY (domain, key)
    );
    CREATE INDEX IF NOT EXISTS idx_cache_entries_domain
      ON cache_entries(domain);

    -- Pasif kullanım analitiği (usage-telemetry.ts). Yalnız yerel SQLite;
    -- MSSQL'e ASLA yazılmaz. ts = sunucu epoch ms (authoritative).
    CREATE TABLE IF NOT EXISTS usage_events (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      ts                 INTEGER NOT NULL,
      client_ts          INTEGER,
      user_id            INTEGER,
      username           TEXT,
      session_id         TEXT,
      event_type         TEXT NOT NULL,
      screen             TEXT,
      dwell_ms           INTEGER,
      interaction_kind   TEXT,
      interaction_detail TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_usage_ts     ON usage_events(ts);
    CREATE INDEX IF NOT EXISTS idx_usage_user   ON usage_events(user_id);
    CREATE INDEX IF NOT EXISTS idx_usage_type   ON usage_events(event_type);
    CREATE INDEX IF NOT EXISTS idx_usage_screen ON usage_events(screen);
  `);

  // Idempotent column migrations. SQLite's CREATE TABLE IF NOT EXISTS won't
  // touch an existing table, so columns added after the initial schema must
  // be applied via ALTER TABLE guarded by pragma_table_info().
  // Optional expiry (ISO). NULL = permanent (historic behaviour); set only for
  // degraded snapshots so a partial result is retried instead of pinned.
  ensureColumn(db, "cache_entries", "expires_at", "TEXT");
  ensureColumn(db, "map_customers", "kisa_ad", "TEXT");
  // md9: harita aramasında ünvan yanında müşteri kodu (TXTKOD) ve takip kodu
  // (TXTERPKOD) ile de eşleşme yapılabilsin diye sync sırasında doldurulur.
  ensureColumn(db, "map_customers", "musteri_kodu", "TEXT");
  ensureColumn(db, "map_customers", "takip_kodu", "TEXT");
  // Risk / activity recency fields, populated during sync. Letting these be
  // NULL is intentional — a customer with no recorded sale/visit yet should
  // show as "?" instead of "0 gün ago" (which would imply today).
  ensureColumn(db, "map_customers", "days_since_last_sale", "INTEGER");
  ensureColumn(db, "map_customers", "days_since_last_visit", "INTEGER");
  ensureColumn(db, "map_customers", "ciro_30d", "REAL");
  ensureColumn(db, "map_customers", "ciro_prev_30d", "REAL");
  ensureColumn(db, "map_customers", "risk_tier", "TEXT");
  // Bölge: TBLDIST.TXTGRUP (kod) → TBLDISTGRUP.TXTAD (okunabilir ad). Sync
  // sırasında doldurulur. Bölge-bazlı harita görünümü ve filtreleri kullanır.
  ensureColumn(db, "map_customers", "bolge", "TEXT");

  // Bölge filtresi için index — region görünümünde aggregate + drill-down
  // sırasında kullanılır.
  db.exec(`CREATE INDEX IF NOT EXISTS idx_map_customers_bolge ON map_customers(bolge);`);

  // -- Composite Risk Score modeli (0..100, 4 bileşenli) -----------------------
  // Önceki tek-tier `risk_tier` kolonu legacy olarak kalır; yeni model paralelde
  // doldurulur. UI cutover'ı (Faz 3) sonrası eski kolon kaldırılabilir.
  //
  // Yeni veri alanları — `syncMapData` her sync'te doldurur. Hepsi nullable;
  // veri yoksa skor `risk_score = NULL` + `risk_tier_v2 = 'unknown'` döner.
  ensureColumn(db, "map_customers", "ciro_t90", "REAL");
  ensureColumn(db, "map_customers", "ciro_yoy_30d", "REAL");
  ensureColumn(db, "map_customers", "fatura_30d", "INTEGER");
  ensureColumn(db, "map_customers", "fatura_prev_30d", "INTEGER");
  ensureColumn(db, "map_customers", "fatura_t90", "INTEGER");
  ensureColumn(db, "map_customers", "urun_grup_30d", "INTEGER");
  ensureColumn(db, "map_customers", "urun_grup_prev_30d", "INTEGER");
  ensureColumn(db, "map_customers", "ziyaret_90d", "INTEGER");
  // Composite + components + reasons. components ve reasons JSON-encoded
  // (SQLite native JSON yok ama TEXT'te tutmak yeterli; okurken parse edilir).
  ensureColumn(db, "map_customers", "risk_score", "INTEGER");
  ensureColumn(db, "map_customers", "risk_tier_v2", "TEXT");
  ensureColumn(db, "map_customers", "risk_components", "TEXT");
  ensureColumn(db, "map_customers", "risk_reasons", "TEXT");

  // Yeni tier üzerinden filtreleme/sıralama için index.
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_map_customers_tier_v2 ON map_customers(risk_tier_v2);`,
  );

  // -- Faz A2 madde 7/13: harita hacim + "visit-order" risk modeli girdisi ---
  // Hacim (Σ miktar × DBLLITRE) — `ciro_30d`/`ciro_prev_30d`/`ciro_t90`'ın
  // BİREBİR ikizi (aynı 3-pencere deseni). `days_since_last_order` ise
  // `days_since_last_visit`'in ikizi — "visit-order" risk modelinin
  // (`computeVisitOrderRisk`, map.ts) ikinci sinyali. Composite tenant'larda
  // (Pernod/fmcg-demo) bu kolonlar dolar ama okunmaz — zararsız.
  ensureColumn(db, "map_customers", "hacim_30d", "REAL");
  ensureColumn(db, "map_customers", "hacim_prev_30d", "REAL");
  ensureColumn(db, "map_customers", "hacim_t90", "REAL");
  ensureColumn(db, "map_customers", "days_since_last_order", "INTEGER");

  instances.set(dbPath, db);
  return db;
}

function ensureColumn(
  db: Database.Database,
  table: string,
  column: string,
  type: string,
): void {
  const exists = db
    .prepare(
      `SELECT 1 FROM pragma_table_info(?) WHERE name = ?`,
    )
    .get(table, column);
  if (!exists) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

export function closeLocalDb(): void {
  for (const db of instances.values()) {
    try {
      db.close();
    } catch {
      /* yok say */
    }
  }
  instances.clear();
}
