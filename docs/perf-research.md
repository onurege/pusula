# Insider Dashboard — Performans Araştırması (filtre değişimi & ekran geçişleri)

> Tarih: 2026-11-20 · Branch: `claude/perf-research-0a3431` (merge edilmez)
> Ölçüm ortamı: yerel makine → **canlı Weitnauer MSSQL** (`insider/.env` W_MSSQL_*, salt-okuma),
> izole worktree SQLite cache'i. Pernod prod DB'sine erişilmedi; Pernod rakamları görev tanımındaki
> gözlemler + ölçeklenme modelidir. Ölçüm sırasında başka bir oturum da aynı DB'ye sorgu atıyordu,
> bu yüzden tek koşularda ±%20 gürültü var. A/B karşılaştırmaları iki tekrarlı, sıralı ve dönüşümlü.

## 0. Yönetici özeti

> **2. tur (uygulama) sonuçları için §6'ya bakın.** Hızlı kazançlar (Q2–Q9, M2-reel, portfolio
> yeniden yazımı) `feat/mobile-saha-asistani @ 31ac3e9` üzerine uygulandı ve canlı Weitnauer'da
> öncesi/sonrası ölçüldü.

1. **Cache'teyken her şey hızlı. Yavaşlığın kaynağı cache-miss.** API cache hit'i süreç içinde
   1–4 ms, HTTP üzerinden 1–3 ms. Cockpit'te RSC soft-navigation 7–26 ms sürüyor (31 KB gzip).
   Soğuk bir cockpit yüklemesi Weitnauer'da **5–25 sn**, Pernod'da 26–90 sn. Her filtre
   kombinasyonu ayrı bir soğuk MSSQL fan-out'u (14 sorgu) demek.
2. **Warm, cockpit'in varsayılan görünümünü hiç ısıtmıyor.** UI varsayılanı `periyot=p12`,
   cache anahtarına `pd365` olarak giriyor. Warm ise `periodDays` geçirmiyor ve `pd30` ısıtıyor.
   Sonuç: gece warm'ından sonra her merkez kullanıcısının ilk cockpit açılışı soğuk. AI brief
   yalnız warm'da (`forceRefresh`) üretildiği için varsayılan görünümde **brief hiç görünmüyor**.
   Kanıt: yerel cache'te 57 komuta anahtarının hepsi `pd30`, tek bir `pd365` yok.
3. **Warm'ın büyük kısmı boşa gidiyor ve gündüz trafiğini boğuyor.** 8 V3 snapshot'ının cache
   anahtarı scope'tan bağımsız (tek "all" bundle, scope JS'te filtreleniyor). Buna rağmen warm her
   merkez scope'u ve her dist için `forceRefresh:true` ile aynı bundle'ı baştan hesaplıyor.
   Pernod'da (82 scope + 25 dist) × 8 = **856 zorunlu koşu yapılıyor, gereken 8**. Görevdeki
   "v3 marka dist başına 54–90 sn" gözlemi tam olarak bu tekrar. Dist-scope komuta warm'ının ise
   hiç okuyucusu yok: dashboard `distId` göndermiyor, dist kullanıcıları da login olamıyor.
4. **MSSQL havuzu 4 bağlantı.** Cockpit 14 sorguyu `Promise.all` ile atıyor, ama aynı anda en fazla
   4'ü çalışıyor. Warm ile kullanıcı istekleri de aynı havuzu paylaşıyor. Ölçülenler: warm sırasında
   soğuk cockpit +%30 yavaşlıyor. Aynı anda 3 özdeş soğuk istek 15.7 sn sürüyor ve 46 sorgu atıyor
   (stampede).
5. **Sorgular gereğinden fazla tarama yapıyor.** SQL Server CTE'leri materialize etmiyor. Bir CTE'ye
   iki yerden referans verildiğinde aynı 3 yıllık detay iki kez taranıyor. `fetchPortfolio`'yu tek
   geçişe indiren prototip, cockpit soğuk yüklemesini **10.1 sn → 5.0 sn** düşürdü (TL, 12 ay,
   pool 4). Çıktı birebir aynı kaldı.

Sıralı plan §3'te. En büyük kazancı, en az eforla server.ts warm'ındaki 3 küçük değişiklik getiriyor
(Q1–Q3). Bunlar paralel oturumun dosyasında olduğu için yalnız öneri olarak verildi.

---

## 1. Ölçülen darboğazlar

### 1.1 Cockpit (`/komuta`) soğuk vs sıcak — süreç içi, `getKomutaSnapshot`
Scope: en geniş merkez kümesi (20 dist). Weitnauer'da 11 farklı merkez scope var (boyutlar
20,19,9,6,4,3,2,2,2,1,1). Pool 4, baseline kod (`scripts/perf/bench-komuta.ts`).

| Senaryo (UI karşılığı) | Soğuk (ms) | Hit (ms) | Σ sorgu süresi (ms) |
|---|---:|---:|---:|
| TL · 30g (**warm'ın ısıttığı**) | 7 809 | 1 | 34 177 |
| TL · 12 ay (**UI varsayılanı**, pd365) | 11 561 | 1 | 44 922 |
| 9L · 12 ay (birim toggle) | 15 454 | 2 | 94 981 |
| TL · 12 ay · Bölge filtresi | 9 640 | 1 | 43 650 |
| TL · 12 ay · Grup Kırılımı (kanal) filtresi | 24 263 | 1 | 122 037 |
| TL · 12 ay · Ürün Grubu filtresi | 17 707 | 1 | 60 643 |
| TL · 12 ay · Reel TL toggle | 11 793 | 1 | 42 175 |
| V3 Marka (scope-free bundle) | 4 491 | 4 | 8 976 |

Σ sorgu süresinin duvar saatinin 4–5 katı olması 4 bağlantılı havuzdaki kuyruğu gösteriyor.
Soğuk 12 ay TL yüklemesinde en pahalı fetcher'lar (pool 4): `fetchPortfolio` 9.7 sn,
`fetchCustomerTypeBrand` 6.5, `fetchHeatmap` 6.5, `fetchChannels` 3.9 (2 seri sorgu),
`fetchMatrix` 3.7, `fetchKpis` 3.5, `fetchPeriodScales` 1.9 (diğerlerinden **önce seri** koşuyor).

**9L (hacim) maliyeti:** Σ sorgu süresi TL'nin 2.1 katı (95 sn / 45 sn). Sebebi `volumeUnitExpr`:
her detay satırında `TRY_CONVERT(decimal, TBLURUNEKSAHA.TXTEKSAHAACIKLAMA)` ve LEFT JOIN
TBLURUNEKSAHA yapılıyor.
**Kanal filtresi:** Σ 122 sn. Her sorguya `f.LNGMUSTERIKOD IN (SELECT … TBLMUSTERI WHERE
LTRIM(RTRIM(col)) = N'…')` semi-join'i ekleniyor (sargable değil), en pahalı filtre bu.

### 1.2 Uçtan uca (dashboard `next start` + API, HTTP)
Baseline kod, prebuilt `.next`, oturumlu istek.

| İstek | Süre | Boyut |
|---|---:|---:|
| `/api/komuta?periyot=p12` (hit) | 1–3 ms | 42 KB JSON |
| `/komuta` HTML (API hit) | 8–12 ms | 246 KB |
| `/komuta` RSC soft-nav (API hit) | 7–26 ms | 31 KB gz |
| `/komuta?periyot=p6` RSC (**soğuk**) | **9 785 ms** | 31 KB gz |
| aynı istek tekrar | 9 ms | |
| `…&unit=9le` (soğuk) | **13 274 ms** | |
| `…&unit=9le&reel=1` (9L nominal hazırken) | **9 431 ms** (saf JS dönüşümü, MSSQL'den baştan hesaplandı) | |
| `/v3/ticari-yatirim` HTML (hit) | 103–151 ms | 143 KB |
| `/v3/aktivasyon-risk` HTML (hit) | 138–175 ms | 139 KB |
| `/api/auth/distributors` (cache yok, canlı MSSQL) | 208–656 ms | 0.8 KB |
| `/v3/stok-tukenme` HTML | 62–69 ms | **3.5 MB** (RSC 3.2 MB ham / 245 KB gz) |

Görev tanımındaki "cache'ten 100–160 ms" rakamı ticari-yatırım ve aktivasyon ekranlarındaki
**seri `getAllowedDistributors()` çağrısından** geliyor. Bu çağrı cache'siz, her render'da canlı
MSSQL'e gidiyor. Cockpit hit'te ~10 ms.

### 1.3 Eşzamanlılık (`scripts/perf/bench-concurrency.ts`, pool 4)

| Prob | Sonuç |
|---|---|
| Aynı anahtar için 3 eşzamanlı soğuk cockpit isteği (bugün) | duvar **15 723 ms**, istek başı 11.9 / 13.5 / 15.7 sn, **46 SQL** |
| aynısı, single-flight prototipi ile | duvar **4 996 ms**, üçü de 5.0 sn, **18 SQL** |
| Soğuk cockpit, tek başına / arkada 1 warm döngüsü (V3 marka force) varken | 4 825 → **6 291 ms (+%30)** |

### 1.4 Warm maliyeti
- Weitnauer'ın son yerel startup warm'ı (2026-11-16 07:30–07:41) 39 komuta girdisi üretti, toplam
  286 sn komuta hesabı yaptı. Hepsi `pd30`. V3 her scope ve dist için yeniden zorlandı ama sonunda
  domain başına 1 girdi kaldı. Bu, anahtarın scope'tan bağımsız olduğunun kanıtı.
- **Pernod modeli** (82 merkez scope, `WARM_DIST_LIMIT=25`):
  - V3: (82 + 25) × 8 = **856 zorunlu koşu**, gereken 8. Yalnız marka için 107 × 54–90 sn
    = **1.6–2.7 saat**.
  - Komuta: 82 × 2 birim + 25 dist = 189 koşu × 26–60 sn = **1.4–3.2 saat**. Bunların hiçbiri
    varsayılan cockpit görünümüne denk gelmiyor.
  - Toplamda 03:00'te başlayan iş mesai saatine taşar. Her `pm2 restart`/deploy aynı işi baştan
    başlatır. Bu sürede 4 bağlantılı havuz doludur ve kullanıcı cache-miss'leri kuyrukta bekler.
- `warmStep` 90 sn timeout'u yalnız `Promise.race` ile bekliyor, MSSQL isteğini iptal etmiyor.
  Zaman aşımına düşen adımın sorguları arkada bağlantı tutmaya devam ederken warm bir sonraki
  adıma geçiyor ve yük üst üste biniyor.

### 1.5 Dashboard / Next.js 16 bulguları
- **Next Data Cache oturumlu kullanıcıda hiç çalışmıyor.** `lib/api.ts` `request()` token varsa
  `cache: "no-store"` uyguluyor. Middleware her sayfada session cookie zorunlu tuttuğu için bu her
  istek için geçerli. Bu yüzden `revalidateTag(...)` çağrıları (`actions/refresh.ts`) oturumlu
  akışta etkisiz. Aynı dosyadaki "5 dk RAM'de, sayfa geçişi <1 sn" yorumu gerçeği yansıtmıyor.
  API hit'i zaten 1–3 ms olduğundan bu büyük bir kayıp değil, ama yorum yanıltıcı.
- **Hiç `loading.tsx` / Suspense yok.** Next 16 dokümanına göre (`01-getting-started/04-linking-and-navigating.md`)
  dinamik route'larda `loading.tsx` yoksa prefetch atlanıyor ve navigation sunucu render'ı
  bitene kadar bekliyor. Soğuk cache'te kullanıcı 10–90 sn donmuş bir ekran görüyor. Filtre
  dropdown'ları yalnız `disabled`, global bir gösterge yok.
- **Seri `await` zincirleri:** `komuta/page.tsx` (facets → snapshot), `v3/ticari-yatirim`
  (snapshot → distributors → facets, 3 seri), `v3/aktivasyon-risk` (2 seri).
- **Bundle:** `/komuta` ilk yüklemede eager olarak **380 KB gz** JS indiriyor: maplibre-gl 204 KB gz
  (`TurkeyMapPolygon` statik import) ve recharts 137 KB gz. V3 sayfaları 38–46 KB gz. Bu yalnız
  ilk/sert yüklemeyi etkiliyor, filtre değişimini etkilemiyor.
- `/v3/stok-tukenme` 3.5 MB HTML gönderiyor (stok cache girdisi 4.4 MB). IIS proxy arkasında,
  gerçek ağda bu tek başına saniyeler sürer.

---

## 2. Kök nedenler

| # | Kök neden | Kanıt |
|---|---|---|
| K1 | **Cache anahtarı çok boyutlu, warm yanlış/az anahtarı ısıtıyor.** Komuta anahtarı `reel × unit × scope(dist listesi) × şehir × bölge × kanal × ürünGrubu × locale × periodDays`. Warm yalnız `nominal × {tl,9le} × merkezScope × tr × pd30` ısıtıyor. UI'nin okuduğu `pd365` ısıtılmıyor. | `server.ts:2354` warm çağrısı periodDays'siz; `komuta/page.tsx:68` varsayılan `p12`; `komuta.ts:2438` cacheKey; yerel cache'te 0 adet `pd365` |
| K2 | **Scope-free V3 anahtarları scope başına yeniden zorlanıyor.** | 8 V3 dosyasının hepsinde cacheKey scope içermiyor (`wietnauer-marka.ts:916` vb.); warm `server.ts:2373-2380`, `2400-2413` |
| K3 | **Paylaşılan 4 bağlantılı havuz, öncelik yok, stampede koruması yok.** | `db.ts` `pool.max: 4`; `withCache` in-flight birleştirmesi yok (§1.3) |
| K4 | **Sorgu şekli: CTE'ye çoklu referans = çoklu tarama.** Ayrıca satır başına `TRY_CONVERT`, sargable olmayan `LTRIM(RTRIM())` semi-join'leri ve 12 ay görünümünde 3.1 yıllık (365+770 gün) detay taraması. | Portfolio prototipi (§4); `fetchKpis` 6 ayrı tarama; `fetchHeatmap` ~5 tarama |
| K5 | **Saf istemci/JS dönüşümleri sunucu round-trip'i ve soğuk SQL tetikliyor.** Reel TL = nominal üstünde JS çarpanı, TL↔9L = aynı satırların iki toplamı. İkisi de ayrı anahtar ve ayrı tam hesap. | §1.2 reel 9.4 sn; `fetchCustomerTypeBrand` zaten ciro+hacmi birlikte döndürüyor ama birim başına iki kez hesaplanıyor |
| K6 | **Navigation geri bildirimi yok, waterfall var.** | `loading.tsx` yok, seri `await`'ler, cache'siz distributors |
| K7 | **Hata/boşluk kalıcı cache'leniyor (TTL yok).** Fetcher'lar `.catch(() => [])` ile boş döndüğünde kısmi snapshot süresiz cache'leniyor. Tamamen boş snapshot okunduğunda kullanıcı isteğinde `forceRefresh` tetikleniyor: LLM brief + tam yeniden sorgu. Bu retry **bölge/kanal/ürün/şehir filtrelerini düşürüyordu** ve filtreli isteğe filtresiz veri dönüyordu (doğruluk hatası). | Yerel cache'te 48–75 dk süren, boş `…-all-all-…` girdileri; `komuta.ts` eski retry bloğu |

---

## 3. Sıralı öneriler (etki / efor)

Efor: S < 1 gün, M 1–3 gün, L > 1 hafta. "Dosya" sütunu paralel oturumla çakışmayı gösterir.

### Hızlı kazançlar

| # | Öneri | Beklenen etki | Efor | Dosya |
|---|---|---|---|---|
| **Q1** | Warm, UI'nin okuduğu anahtarı ısıtsın: komuta warm'ına `periodDays: periyotToPeriodDays("p12")` ekle (gerekirse `pd30` ile birlikte). Alternatif: UI varsayılanını `30g` yap. | Varsayılan cockpit ilk açılışı soğuktan (Weitnauer 10 sn, Pernod 26–60 sn) **~10 ms**'ye iner. AI brief varsayılan görünümde görünür. | S | `server.ts` (öneri) |
| **Q2** | V3'ü anahtar başına **bir kez** ısıt: scope döngüsünü ve dist döngüsünü V3 için kaldır. Kazanılan bütçeyle V3 dönem preset'lerini (`mtd, ytd, q1–q3`) ısıt. | Pernod'da 856 → 8 (+30 preset) koşu. Warm süresi saatlerden dakikalara iner, gündüz havuz baskısı kalkar. | S | `server.ts` (öneri) |
| **Q3** | Dist-scope komuta warm'ını kaldır. Okuyucusu yok: dashboard `distId` göndermiyor, dist rolü login olamıyor. | Pernod'da 25 × 26–60 sn kazanç | S | `server.ts` (öneri) |
| **Q4** | `withCache` single-flight (**prototip yapıldı**) | Stampede: 15.7 → 5.0 sn, 46 → 18 SQL | S | `cache.ts` ✔ |
| **Q5** | Pool genişliği env ile (`MSSQL_POOL_MAX`, **prototip**). Önerilen ayar: kullanıcı havuzu 12–16, warm için ayrı 2 bağlantılı havuz (warm kullanıcıyı boğmasın). DBA ile eşzamanlı oturum limiti teyit edilmeli. | Soğuk yüklemede %5–30 (Weitnauer). Warm sırasındaki +%30 cezayı kaldırır. | S/M | `db.ts` ✔ (ayrı havuz: M) |
| **Q6** | `fetchPeriodScales`'i fan-out'la paralel başlat (**prototip**) | Soğuk yüklemede ~1.5–2 sn seri adım ortadan kalkar | S | `komuta.ts` ✔ |
| **Q7** | `isEmptySnapshot` retry'ı tüm opsiyonları korusun (**prototip, doğruluk düzeltmesi**). Ayrıca bir fetcher hata verdiğinde snapshot'ı kalıcı yazma ya da kısa TTL ile yaz (`withCache`'e `ttlMs`/`cacheable(value)` opsiyonu). | Filtreli isteğe filtresiz veri dönmez. Boş/kısmi veri gece işine kadar kilitli kalmaz. | S | `komuta.ts` ✔ / `cache.ts` |
| **Q8** | `app/komuta/loading.tsx` + `app/v3/loading.tsx` (iskelet), navbar'da `useLinkStatus` göstergesi | Algılanan hız: anında geri bildirim. Next 16 dinamik route için kısmi prefetch'i açar. | S | yeni dosyalar (komuta klasörü paralel oturumda, koordineli) |
| **Q9** | Waterfall'ları `Promise.all` yap: komuta facets+snapshot, ticari-yatırım 3'lü, aktivasyon 2'li. `listAllowedDistributors`'ı cache'le (session dist listesine göre withCache, ya da JWT'deki listeyle TBLDIST adlarını SQLite aynasından oku). | Bu ekranlarda her navigation'da 100–650 ms kazanç | S | `komuta/page.tsx` (öneri), `v3/*/page.tsx`, `auth.ts` |

### Orta vadeli

| # | Öneri | Beklenen etki | Efor |
|---|---|---|---|
| **M1** | **Sorgu yeniden yazımı: tek geçiş + top-N'i JS'te yap.** Portfolio yapıldı (§4). Sırada: `fetchHeatmap` (~5 tarama), `fetchKpis` (6 → 2–3 tarama: fatura seviyesi son+önceki tek CASE'li geçiş, detay seviyesi hacim+detay_total tek geçiş), `fetchMatrix`, `fetchChannels` (2 seri sorgu → 1). | Portfolio tek başına 9.4 → 3.7 sn (kuyruk dahil). Toplamda soğuk cockpit'i bir yarı daha düşürmek gerçekçi. | M |
| **M2** | **Birim ve reel toggle'ları istemci tarafı.** Her fetcher tek geçişte hem `SUM(DBLNETFIYAT)` hem hacim toplamını döndürsün, snapshot iki birimi taşısın, TL↔9L toggle round-trip'siz olsun. Reel TL nominal cache'ten `applyReelTL` ile türetilsin, ayrı anahtar olmasın. | Bugün ölçülen toggle maliyeti 9–13 sn soğuk → ~0. Cache anahtarı uzayı 4× küçülür. | M |
| **M3** | **Hacim ifadesini satır başından çıkar.** Detayı `LNGURUNKOD` bazında grupla, ürün başı hacim çarpanını (TBLURUNEKSAHA saha 26 / DBLLITRE) tek seferde çekip JS'te uygula. Ya da çarpan tablosunu SQLite aynasında tut. | 9L sorgu maliyeti ~2.1× → ~1× | M |
| **M4** | **Komuta'yı V3 desenine geçir: dist-bazlı agregat + JS'te scope birleştirme.** `GROUP BY LNGDISTKOD` ile bir kez hesapla, 82 scope'u JS'te topla. Uyarı: `COUNT(DISTINCT müşteri)` dist'ler arasında toplanamaz (müşteri tek dist'e aitse toplanabilir, doğrulanmalı). Bu metrikler için müşteri-seviyesi agregat gerekir (bkz. L1). | Pernod'da 82 scope × hesap → 1 hesap. Warm ve kullanıcı cache-miss'leri dramatik düşer. | M/L |

### Büyük (yapısal)

| # | Öneri | Beklenen etki | Efor |
|---|---|---|---|
| **L1** | **SQLite'ta gece önceden hesaplanmış fact küpü.** Grain: `gün × dist × müşteri × ürün grubu`. Ölçüler: ciro (detay), hacim, miktar, fatura sayısı; boyutlar müşteri aynasından (şehir/bölge/kanal). Bütün cockpit panelleri, filtreler, scope'lar ve periyotlar yerelde `GROUP BY` ile ms'ler içinde çözülür, MSSQL'e gecede bir kez gidilir. **Ölçülen boyut (Weitnauer, 3.1 yıl):** 446 573 detay satırı, 188 971 fatura, gün×dist×müşteri×grup 258 926 satır, ay grain'inde 218 377 satır. Her COUNT 0.9–1.3 sn'de döndü. Pernod için aynı probu (`scripts/perf/probe-cube.ts`) prod'da DBA çalıştırmalı. 10–50× büyüse bile ay grain'i SQLite için rahat. | Filtre değişimi her kombinasyonda **< 100 ms**, warm tek sorgu ailesi | L |
| **L2** | `TurkeyMapPolygon` için maplibre'yi `next/dynamic` (ssr:false) ile ayrı chunk yap, recharts panellerini lazy yükle. | `/komuta` ilk yükleme 380 → ~40 KB gz | S/M |
| **L3** | Stok payload'unu daralt: sunucuda özetle, satır detayını sayfala ya da ayrı endpoint'ten iste. | 3.5 MB HTML → <300 KB | M |

### DBA'dan istenecek index'ler (öneri. Oluşturulmaz, execution plan ile doğrulanmalı)

Execution plan alınamadı (db_datareader, SHOWPLAN yetkisi test edilmedi). Liste, tüm cockpit/V3
sorgularında tekrar eden predikat ve join kalıplarından çıkarıldı. DBA'nın mevcut index'lerle
karşılaştırması gerekiyor.

1. `dbo.TBLMSDFATURA (TRHISLEMTARIHI, LNGDISTKOD) INCLUDE (BYTTUR, BYTDURUM, LNGMUSTERIKOD, LNGYIL, LNGBELGEKOD, DBLNETTUTAR)`.
   Mümkünse filtered: `WHERE BYTTUR = 0 AND BYTDURUM = 0`. Her sorgu tarih aralığı + dist IN listesi
   + bu iki bayrakla filtreleniyor.
2. `dbo.TBLMSDBELGEDETAY (LNGYIL, LNGFATURAKOD, LNGDISTKOD) INCLUDE (LNGURUNKOD, DBLMIKTAR, DBLNETFIYAT)`.
   Fatura→detay join anahtarı. PK zaten buysa yalnız INCLUDE kontrolü yeterli.
3. `dbo.TBLURUNEKSAHA (LNGURUNREF, LNGEKSAHAKODU) INCLUDE (TXTEKSAHAACIKLAMA)`. Hacim çarpanı join'i.
4. `dbo.TBLMUSTERI (BYTDURUM) INCLUDE (LNGKOD, TXTSEHIR, <kanal/grup kırılım kolonu>)`. Bölge/kanal
   semi-join'i. `LTRIM(RTRIM())` yüzünden seek mümkün değil, en azından dar bir tarama sağlar.
5. `dbo.TBLMUSTERIEKSAHA (LNGEKSAHAKODU, LNGMUSTERIREF) INCLUDE (değer kolonu)`. Ek-saha "Müşteri
   Tipi" join'i (Pernod `eksaha-two-hop` modu).
6. Kalıcı çözüm index değil: `LTRIM(RTRIM(kolon)) = N'…'` predikatları DDL gerektirmeden JS'te
   ID listesine çevrilebilir (ürün grubu → `LNGURUNKOD IN (…)`, küçük) ya da L1 küpüyle tamamen
   ortadan kalkar.

### Önerilen `server.ts` warm diff'i (paralel oturumun dosyası, uygulanmadı)

```diff
     for (const scope of warmScopes) {
       const label = scope ? `d${scope.length}` : "all";
       for (const unit of ["tl", "9le"] as const) {
-        await warmStep(tag, `komuta ${unit} [${label}]`, () =>
-          getKomutaSnapshot({ forceRefresh: true, unit, allowedDistKods: scope }),
-        );
+        // UI default periyot=p12 → pd365; this is the key the cockpit reads.
+        await warmStep(tag, `komuta ${unit} [${label}]`, () =>
+          getKomutaSnapshot({
+            forceRefresh: true, unit, allowedDistKods: scope,
+            periodDays: periyotToPeriodDays("p12"),
+          }),
+        );
       }
     }
-    for (const scope of warmScopes) {
-      const label = scope ? `d${scope.length}` : "all";
-      for (const [name, fn] of v3) {
-        await warmStep(tag, `v3 ${name} [${label}]`, () =>
-          fn({ ...merkezOpts, allowedDistKods: scope }),
-        );
-      }
-    }
+    // V3 cache keys are scope-free (scope is applied in JS after the read):
+    // one forced run per key warms every merkez scope and every dist.
+    for (const [name, fn] of v3) {
+      await warmStep(tag, `v3 ${name}`, () => fn(merkezOpts));
+    }
+    for (const donem of ["mtd", "ytd", "q1", "q2", "q3"]) {
+      const r = resolveDonem(donem);
+      if (!r) continue;
+      for (const [name, fn] of v3) {
+        await warmStep(tag, `v3 ${name} ${donem}`, () =>
+          fn({ ...merkezOpts, dateFrom: r.from, dateTo: r.to }),
+        );
+      }
+    }
-    if (opts.warmDistScopes !== false && process.env.WARM_DIST_SCOPES !== "0") {
-      … dist döngüsü (komuta d<X> + 8 V3) …
-    }
+    // Dist-scope warm removed: no dashboard caller sends distId to /api/komuta,
+    // dist-role tokens are rejected at login, and V3 keys are scope-free.
```
Not: V3 preset ısıtması yalnız `dateFrom/dateTo` kabul eden snapshot'lara uygulanmalı
(aktivasyon/stok sabit 90g). Kod tarafında `iskonto` ayrı handler.

---

## 4. Prototipler (bu branch, merge yok) ve öncesi/sonrası

Değişen dosyalar: yalnız `packages/core/src/{db,cache,komuta}.ts` ve yeni `scripts/perf/*`.
Paralel oturumun dosyalarına (`cockpit-foresight.ts`, `server.ts`, `komuta/page.tsx`,
`ForesightBand.tsx`, `lib/api.ts`) dokunulmadı.

| Değişiklik | Dosya |
|---|---|
| `MSSQL_POOL_MAX` env (varsayılan 4, davranış değişmez); `PERF_LOG_SQL=1` → sorgu başına JSON log (çağıran fetcher, ms, havuz durumu) | `db.ts` |
| `withCache` single-flight: aynı (domain,key) için eşzamanlı miss'ler tek loader'ı paylaşır | `cache.ts` |
| `fetchPeriodScales` fan-out ile paralel (yalnız Matrix/Portfolio bekliyor) | `komuta.ts` |
| `fetchPortfolio`: 3 detay taraması → 1 (`GROUP BY grup` + koşullu SUM'lar). Top 8 ve "Diğer" JS'te. | `komuta.ts` |
| Boş-snapshot retry'ı tüm opsiyonları (bölge/kanal/ürün/şehir) korur | `komuta.ts` |
| Ölçüm araçları: `bench-komuta.ts`, `bench-concurrency.ts`, `probe-cube.ts`, `mint-token.ts` | `scripts/perf/` |

**A/B (soğuk yükleme, ms, iki tekrar ortalaması, canlı Weitnauer):**

| Senaryo | Baseline pool 4 | Prototip pool 4 | Baseline pool 16 | Prototip pool 16 |
|---|---:|---:|---:|---:|
| TL · 12 ay (varsayılan) | 10 126 | **5 019 (−50%)** | 7 559 | **5 532** |
| 9L · 12 ay | 11 528 | **8 719 (−24%)** | 10 817 | **6 664 (−42%)** |
| TL · 12 ay · kanal filtresi | 21 610 | **16 316 (−25%)** | 16 590 | **12 655 (−41%)** |

**Doğruluk:** Üç senaryoda baseline ve prototip snapshot'ları alan alan karşılaştırıldı
(`generatedAt` hariç, sayısal tolerans 1e-9). **0 fark** çıktı, portfolio 9/9 satır aynı.
`tsc -p packages/core` ve `scripts` temiz, `vitest packages/core` 302/302 geçti.

**Single-flight:** §1.3. 3 eşzamanlı özdeş soğuk istek 15.7 sn / 46 SQL'den 5.0 sn / 18 SQL'e indi.

### Ölçümleri yeniden üretme
```bash
TENANT=wietnauer W_MSSQL_ENCRYPT=false DEMO_DATE= NOW_MODE= PERF_LOG_SQL=1 MSSQL_POOL_MAX=4 \
  npx tsx --env-file=/Users/egeusluer/Documents/insider/.env scripts/perf/bench-komuta.ts komuta-tl-pd365,komuta-9le-pd365
```
Bench script'leri core'u göreli yoldan import ediyor ve yalnız bu checkout'un `data/<tenant>.sqlite`
dosyasına yazıyor. Komuta'da `forceRefresh` kullanmıyorlar (LLM brief tetiklenmesin diye), soğuk
koşu cache girdisini silerek üretiliyor.

---

## 5. Açık noktalar / doğrulanmadı
- **Pernod rakamları ölçülmedi.** Q1'in prod'daki etkisini doğrulamak için prod SQLite'ta
  `SELECT key FROM cache_entries WHERE domain='komuta' AND key LIKE '%pd365%'` çalıştırılabilir:
  boş dönmesi beklenir. `probe-cube.ts` de prod'da çalıştırılırsa L1 boyutlaması netleşir.
- Execution plan'lar alınmadı. Index listesi kalıp analizine dayanıyor.
- Kullanıcıların gerçekte hangi filtre kombinasyonlarına tıkladığı ölçülmedi. Yerel `usage_events`
  boş, yeni pasif analitik (`/admin/kullanim`) prod'da birkaç gün veri topladıktan sonra warm
  listesi (bölge/kanal/periyot) buna göre seçilebilir.
- HTTP ölçümleri ana checkout'un prebuilt `.next`'i ve `@enroute/core` paket çözümlemesi nedeniyle
  **baseline** kodla yapıldı (prototip değil). Bu süreç ana checkout'un yerel
  `data/wietnauer.sqlite` dosyasına 4 geçerli cache girdisi yazdı: komuta `pd180` tl / 9le / reel-9le
  (20-dist scope) ve iskonto facet. Hepsi canlı DB'den master koduyla hesaplanmış doğru veri,
  silinmedi. `usage_events`'e kayıt düşmedi.

---

## 6. Uygulananlar (2. tur) — `claude/perf-research-0a3431` @ `31ac3e9` üzeri

Merge, push ve PR yok. Q1 (`p12` warm'ı) `8092998`'de zaten vardı.

### 6.1 Ne değişti

| # | Değişiklik | Dosya(lar) |
|---|---|---|
| Q2 | V3'ün 8 snapshot'ı **anahtar başına bir kez** ısıtılıyor (önceden scope × dist başına). Altı dönem-duyarlı V3 için `mtd/ytd/q1/q2/q3` preset'leri ekleniyor (300 sn timeout). | `apps/api/src/server.ts` |
| Q3 | Dist-scope komuta/V3 warm'ı kaldırıldı. `listTopActiveDistIds` warm'da artık kullanılmıyor. | `server.ts` |
| Ek | Komuta warm planı (`packages/core/src/warm-plan.ts`, saf ve testli). (1) Her merkez scope için varsayılan `p12` × birimler, brief'li. (2) Ardından **kullanıcı sayısına göre ilk `WARM_ALL_PERIODS_SCOPES` (vars. 10) scope** için kalan 4 periyot (`30g, p3, p6, ytd`) × birimler. Bu ek kademe `WARM_EXTRA_BUDGET_MIN` (vars. 90 dk) ile sınırlı. LLM brief yalnız `p12` ve `30g` için üretiliyor. Scope sıralaması `listMerkezScopesRanked` / `rankScopes`. | `warm-plan.ts`, `auth.ts`, `server.ts` |
| Q4 | `withCache` single-flight | `cache.ts` |
| Q5 | Ayrı havuz şeritleri: kullanıcı `MSSQL_POOL_MAX` (vars. **12**), warm `MSSQL_WARM_POOL_MAX` (vars. **4**). Bütün warm `runInWarmLane` içinde koşuyor (AsyncLocalStorage); `runWithDbId` şeridi koruyor. | `db.ts`, `request-context.ts` |
| Q6 | `fetchPeriodScales` fan-out ile paralel | `komuta.ts` |
| Q7 | Boş-snapshot `forceRefresh` retry'ı kaldırıldı. Hata veren fetcher varsa snapshot **10 dk TTL** ile yazılıyor ve brief üretilmiyor. `cache_entries.expires_at` için idempotent kolon migrasyonu eklendi, `ttlMsFor` opsiyonu var. `CACHE_VERSION v15` eski kalıcı boş/kısmi girdileri de düşürüyor. | `komuta.ts`, `cache.ts`, `local-db.ts` |
| Q8 | `app/komuta/loading.tsx` ve `app/v3/loading.tsx` iskeletleri. Sayfa üstü ince bekleme çubuğu (`PendingBar`): 9 filtre bileşeni `isPending` ile bağlandı, navbar ve birim linkleri `useLinkStatus` ile. Çubuk 150 ms gecikmeli açılıyor (cache hit'te yanıp sönmesin diye) ve body'ye portal'lanıyor. | `components/ui/pending-bar.tsx`, `page-skeleton.tsx`, filtreler |
| Q9 | `Promise.all`'a çevrilen sayfalar: komuta (facets + snapshot), ticari-yatırım (3 çağrı), aktivasyon-risk (3 çağrı). `listAllowedDistributors` 1 saat cache'leniyor. | `page.tsx`'ler, `auth.ts` |
| M2 (kısmi) | **Reel TL** artık nominal cache girdisinden JS ile türetiliyor; anahtarda reel/nominal boyutu yok. | `komuta.ts` |
| M1 (kısmi) | `fetchPortfolio` tek geçiş + `foldPortfolioTop8` (saf, testli). Çıktı 1. turda birebir doğrulandı. | `komuta.ts` |
| Düzeltme | `anchorToday()` `??` yüzünden boş `DEMO_DATE`'i geçerli sayıyordu. Bu, dönem preset'lerini sessizce 30g'ye düşürüyordu; `||` ile düzeltildi. | `server.ts` |

**Yapılmayan: M2'nin TL↔9L kısmı.** 13 fetcher'ın her birinin tek geçişte iki toplam (ciro + hacim)
döndürmesi, snapshot şeklinin değişmesi ve `snap.unit` okuyan ~6 UI bileşeninin güncellenmesi
gerekiyor. Ayrıca her panel için çıktı eşitliği doğrulanmalı. Efor M (1–2 gün), ayrı iş olarak
öneriyorum. Pratik etkisi azaldı: warm varsayılan görünümü ve ilk 10 scope'un tüm periyotlarını
**iki birimde** ısıttığı için yaygın yolda 9L toggle zaten cache hit.

### 6.2 Doğrulama
- `tsc --noEmit`: `packages/core`, `apps/mcp`, `apps/api`, `scripts`, `apps/dashboard` hepsi temiz.
  `next build` (Turbopack) worktree'de başarılı.
- Akış: worktree build'i ile soğuk bir filtre kombinasyonunda (`/komuta?periyot=p6&kanal=…`)
  HTML ilk byte **14 ms** (iskelet), toplam 3.6 sn; RSC navigasyonu ilk byte 3 ms, toplam 5.1 sn.
  Önceden ilk byte = toplam süreydi. Tarayıcıda görsel kontrol yapılmadı.
- `vitest`: **35 dosya / 357 test geçti**. Yeni testler:
  - `cache.test.ts`: single-flight, hata cache'lenmez, TTL 0/null, süresi dolmuş girdi, forceRefresh.
  - `warm-plan.test.ts`: varsayılan önce, ek periyot yalnız ilk N, brief yalnız p12/30g, tek birim, `rankScopes`.
  - `komuta-portfolio.test.ts`: Top 8 sırası, Diğer toplamı, son pencerede satışı olmayan grup.
  - `db-pool.test.ts`: şerit genişlikleri 12/4, env override, `runWithDbId` şeridi koruyor.

### 6.3 Öncesi / sonrası — canlı Weitnauer

Kurulum: baseline = `31ac3e9` ayrı worktree'de, yeni = bu branch. İkisi de boş SQLite cache ile
açılış warm'ını tamamladı. LLM anahtarları boşaltıldı (brief süresi hariç), ölçüm HTTP üzerinden,
en geniş merkez scope (20 dist) ile. "İlk istek" = warm bittikten sonra kullanıcının ilk tıklaması.

**Warm (11 merkez scope)**

| | Baseline | Yeni |
|---|---:|---:|
| Adım sayısı | 305 | 142 |
| Toplam süre | **647 sn** (10 dk 47 sn) | **826 sn** (13 dk 46 sn) |
| V3 | 240 koşu, 353 sn (88 merkez + 152 dist) | **8 koşu, 16.5 sn** + 30 preset, 357 sn |
| Komuta varsayılan (p12 × 2 birim × 11 scope) | 22 koşu (bunun dışında 22 `pd30` + 19 dist koşusu, 289 sn) | 22 koşu, 98 sn |
| Komuta ek periyotlar (10 scope × 4 periyot × 2 birim) | — | 80 koşu, 350 sn |
| Isıtılan komuta anahtarı | 44 (yarısı `pd30`) | 102 |

Yeni warm aynı sürede çok daha fazla kullanıcı anahtarı ısıtıyor. Süredeki artış, önceden hiç
ısıtılmayan V3 preset'lerinden geliyor: yalnız `v3 marka ytd` **190 sn** ve `v3 marka q1` 89 sn.
Boşa giden koşular (V3 tekrarı, dist-scope) **~620 sn**'den 0'a indi.

**Kullanıcı senaryoları (warm sonrası ilk istek)**

| Senaryo | Baseline | Yeni |
|---|---:|---:|
| Cockpit varsayılan (TL, p12) | 8 ms | 3 ms |
| Periyot → Son 30 gün | 2 ms | 2 ms |
| Periyot → Son 3 ay | **7 981 ms** | **1 ms** |
| Periyot → Son 6 ay | **8 500 ms** | **1 ms** |
| Periyot → Bu yıl | **10 248 ms** | **1 ms** |
| 9L toggle (p12) | 5 ms | 1 ms |
| 9L + Son 3 ay | **9 994 ms** | **1 ms** |
| Reel TL toggle | **11 054 ms** | **1 ms** |
| Grup kırılımı filtresi, TL (ısıtılmıyor) | 28 918 ms | **14 558 ms** |
| Grup kırılımı filtresi, 9L (ısıtılmıyor) | 40 297 ms | **18 232 ms** |
| V3 Marka · Bu yıl | **122 946 ms** | **5 ms** |
| V3 Segment · Q3 | 2 178 ms | 8 ms |
| V3 Satış · bu ay | 808 ms | 2 ms |
| `/api/auth/distributors` (V3 render başına) | 95–165 ms | 94 ms ilk, sonra **1 ms** |

**Eşzamanlılık**
- Single-flight: aynı anahtar için 3 eşzamanlı soğuk istek 15.7 sn / 46 SQL'den **5.0 sn / 18 SQL**'e indi.
- Warm sürerken soğuk cockpit (2 tekrar ortalaması):
  - Eski tek 4'lü havuz: tek başına 6.8 sn, warm varken **7.95 sn**.
  - Yeni şeritler (12 + 4): tek başına 4.8 sn, warm varken **6.5 sn**.

  Mutlak süre düştü, ama warm'ın yarattığı yük (+%36) kalkmadı. Darboğazın bir kısmı istemci
  havuzunda değil, DB sunucusunun CPU/IO'sunda. Şerit ayrımı istemci tarafındaki kuyruğu kaldırıyor;
  sunucu yükü için çözüm warm'ı kısaltmak (yapıldı) ve gece penceresinde tutmak.

### 6.4 Pernod için beklenti ve izlenecekler
- **V3:** 856 → 8 + 30 preset koşusu.
- **Komuta varsayılan kademe:** 164 koşu (82 scope × 2 birim). Prototip kazancıyla koşu başına
  ~15–40 sn → **~40 dk – 1.8 saat**. Önceki kod 82 × 4 + 25 = 353 koşu yapıyordu.
- **Ek kademe:** ilk 10 scope × 8 = 80 koşu, 90 dk bütçeyle sınırlı. Bütçe dolarsa log
  `ek periyot bütçesi doldu — N adım atlandı` der.
  Neden ilk 10: 82 scope'un hepsine tüm periyotlar 820 koşu × 15–40 sn = 3.5–9 saat demek, gece
  penceresine sığmaz. Kullanıcı sayısına göre sıralamada ilk kümeler kullanıcıların büyük kısmını
  kapsıyor. Prod'da `/admin/kullanim` verisiyle ayarlanmalı.
- **Risk:** V3 marka `ytd` Weitnauer'da 190 sn. Pernod'da 300 sn timeout'u aşabilir. Timeout aşan
  adım arka planda sorguyu sürdürür ve yalnız warm havuzunu meşgul eder. İlk prod gecesinde
  `v3 marka ytd` satırı izlenmeli. Kalıcı çözüm `fetchStrategicBrandsDetailRaw` yeniden yazımı
  (M1 sonraki tur) ya da L1.
- **Toplam bağlantı:** 12 + 4 = 16 oturum. DBA'nın login başına limitiyle teyit edilmeli (env ile ayarlanabilir).

### 6.5 Commit listesi
```
8db5f96 feat(core): ayrı MSSQL havuz şeritleri (kullanıcı 12 / warm 4) + PERF_LOG_SQL
c414210 feat(core): withCache single-flight + opsiyonel TTL
123e743 perf(komuta): soğuk snapshot'ı hızlandır, kısmi sonuçları kalıcı yazma
b0eff01 perf(core): warm planı + kullanıcı sayısına göre sıralı merkez scope'lar
c0bc3b9 perf(api): warm'ı yeniden düzenle — V3 anahtar başına bir kez, dist warm'ı yok
f609be3 feat(dashboard): rota yükleme iskeletleri + navigasyon bekleme çubuğu
5335e90 perf(dashboard): sayfa veri çağrılarını paralel yap
5cfb8f3 chore(perf): ölçüm araçları (bench-komuta, bench-concurrency, probe-cube, mint-token)
921971d fix(api): boş DEMO_DATE dönem preset'lerini 30g'ye düşürmesin
7219597 perf(api): V3 dönem preset warm adımlarına 300 sn timeout
2fdb2e0 refactor(komuta): kullanılmayan top10Sum kaldırıldı
(+ chore(perf) bench-concurrency warm şeridi, docs)
```

### 6.6 L1 (SQLite fact küpü) — özet (bu turda yapılmadı)
1. **Ölçülen boyut (Weitnauer, 1 135 gün = p12 görünümünün tarama penceresi):** 446 573 detay satırı, 188 971 fatura.
2. Aday grain'ler: gün×dist×müşteri×ürün grubu **258 926** satır; ay×dist×müşteri×grup 218 377; gün×dist×müşteri 180 839. Her COUNT ~1 sn.
3. Önerilen tablo `fact_sales_daily(gun DATE, dist INT, musteri INT, urun_grup TEXT, ciro REAL, ciro_fatura REAL, hacim REAL, miktar REAL, fatura_n INT)`. PK (gun, dist, musteri, urun_grup).
4. Boyut tabloları SQLite aynasından: `map_customers` (şehir → bölge, kanal/grup kırılımı, müşteri tipi), `dim_urun_grup` (marka/kategori, tier), `dim_dist`.
5. Temsilci panelleri için ayrıca `fact_rep_daily(gun, dist, temsilci, musteri, ciro, hacim)`.
6. Tüm cockpit panelleri (KPI, bölge, kanal mix, matris, ısı haritası, portföy, müşteri tipi × marka) ve scope/filtre/periyot kombinasyonları yerelde tek `GROUP BY` ile hesaplanır. Distinct müşteri ham grain'de korunduğu için doğru sayılır.
7. Gece yükleme: 3 yıl tam çekim yerine son 40 günü sil-yaz (geç kesilen/iptal faturalar için). Tam yeniden yükleme haftada bir.
8. `TBLURUNEKSAHA` hacim çarpanı yükleme anında uygulanır, satır başı `TRY_CONVERT` sorgu yolundan çıkar.
9. Beklenti: bugün ısıtılamayan filtre kombinasyonları (grup kırılımı 14–18 sn, bölge, ürün grubu) dahil hepsi **< 100 ms**. MSSQL'e gecede tek sorgu ailesi gider.
10. Pernod boyutu için `scripts/perf/probe-cube.ts` prod'da (DBA onayıyla, salt-okuma) çalıştırılmalı. 10–50× büyüse bile ay grain'i ve son 13 ay gün grain'i SQLite'a rahat sığar.

---

## 7. L1 — Cockpit fact küpü (3. tur, uygulandı)

Hedef: Cockpit'te periyot, bölge, grup kırılımı, ürün grubu, birim (TL/9L) ve reel TL değişimi
MSSQL'e hiç gitmeden **< 300 ms** sürmeli. Sonuç: canlı Weitnauer'da warm sonrası her
kombinasyon ilk istekte **12–68 ms**, tekrarında 2–4 ms. Dashboard RSC navigasyonu uçtan uca
34–82 ms.

### 7.1 Tasarım
- **Yer:** Insider'ın kendi SQLite'ı (`local-db.ts` deseni). MSSQL'e yalnız SELECT gidiyor. Küp
  gece/açılış warm'ında ve "Veriyi yenile"de `refreshKomutaCube()` ile **full rebuild** ediliyor.
  Çekim 31 günlük parçalar halinde yapılıyor ve `cube_*_new` staging tablolarına yazılıyor; atomik
  rename ile değiştiriliyor. Incremental (son N gün) sonraki adım.
- **Fact tabloları** (mevcut fetcher'ların kullandığı iki seviye):
  - `cube_inv`: fatura seviyesi. iid, dist, müşteri, temsilci, tarih, `DBLNETTUTAR`. Ciro, fatura
    sayısı, sepet ve distinct müşteri buradan.
  - `cube_line`: fatura × ürün. `SUM(DBLNETFIYAT)`, `SUM(DBLMIKTAR)`, satır sayısı. Hacim
    = miktar × ürün çarpanı (`volumeUnitExpr` ile aynı ifade, SQL'de hesaplanıyor).
- **Boyutlar:** `cube_prod` (grup = `COALESCE(g.TXTAD,u.TXTAD)`, hacim çarpanı, marka),
  `cube_cust` (şehir, durum, TBLMUSTERIGRUP kanalı, tenant kırılım etiketi), `cube_dist`
  (ad/TXTGRUP, bölge kırılımı), `cube_rep`.
  - Etiket ve kırılım ifadeleri **tenant config'inin SQL üreticilerinden** geliyor
    (`customerBreakdownLabelExpr/Join`, `productBreakdownJoin`, `regionBreakdownJoin`); hardcode yok.
    Pernod (tek-hop) ve Wietnauer (ek-saha iki-hop) aynı kodla çalışır.
  - Gruplama anahtarları `DENSE_RANK() OVER (ORDER BY <etiket>)` sınıfları. Böylece JS'teki
    gruplama SQL Server collation'ının GROUP BY/JOIN eşitliğiyle (büyük/küçük harf, sondaki
    boşluk) aynı.
- **Filtre eşlemeleri:** her facet değeri için (bölge → müşteri, kanal → müşteri, ürün grubu →
  ürün) **canlı fetcher'ın aynı SQL predikatı** sync'te çalıştırılıyor. Ürün grubu filtresinin
  "faturada bu gruptan ürün var" (EXISTS) semantiği ile KPI'daki satır-seviyesi semantik birebir korunuyor.
- **Motor:** küp bellekte sütun bazlı tutuluyor (typed array; faturalar tarihe göre sıralı, satırlar
  faturaya bitişik). `KomutaCubeQuery` her fetcher için SQL'in döndürdüğü **aynı kolonlarda**
  satır üretiyor; post-processing `komuta.ts`'te ortak kaldı. Pencereler `sqlNow()` ile aynı "naive"
  saniye ekseninde hesaplanıyor (DATE / GETDATE / anchor modları; `DATEADD(month)` ay sonu kırpması dahil).
- **Güvenlik ağı:**
  - `KOMUTA_CUBE=0` küpü tamamen kapatır.
  - `KOMUTA_CUBE_SQL_FETCHERS=…` belirtilen fetcher'ları SQL'e düşürür.
  - Kodda `CUBE_PARITY_FAILED` listesi var (şu an boş).
  - Küp şu durumlarda kullanılmaz ve istek sessizce MSSQL'e düşer: küp yok, başka tenant'a ait,
    eski formatta, 36 saatten bayat, `sqlNow()` değişmiş (anchor ilerlemiş), şehir kısıtlı
    kullanıcı, ya da küpte eşlemesi olmayan bir filtre değeri.
  - Sync'te join çoğalması tespit edilirse küp kurulmaz.
- **Cache:** snapshot anahtarına `cube<buildId>` ekleniyor; rebuild sonrası eski sayılar servis edilmez.
  Sync biter bitmez küp belleğe ön-yükleniyor.
- **Warm:** küp hazırsa komuta'nın ek periyot kademesi atlanıyor (2. turdaki "tüm periyotları
  ısıt" genişletmesi küple gereksizleşti).

### 7.2 Parite (canlı Weitnauer, MSSQL ↔ küp, aynı opsiyonlar)

`scripts/perf/cube-parity.mts --extended` iki kez koşturuldu: optimizasyondan önce ve sonra
(sonraki koşu temel 13 senaryo). Tolerans göreli 1e-6.

| Senaryo | kpis | regions | channels | chMonthly | chByType | monthly | matrix | heatmap | reps | topDists | portfolio | custTypeBrand | SQL ms | Küp ms |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---:|---:|
| p12 TL (varsayılan) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 4 558 | 109 |
| 30g TL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 3 864 | 58 |
| p3 TL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 3 873 | 61 |
| p6 TL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 4 443 | 77 |
| ytd TL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 4 472 | 122 |
| p12 9L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 4 654 | 111 |
| p3 9L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 5 016 | 61 |
| p12 bölge | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 3 402 | 51 |
| p12 9L bölge | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 5 752 | 69 |
| p12 grup kırılımı | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 15 837 | 87 |
| p12 9L grup kırılımı | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 20 361 | 84 |
| 30g başka grup kırılımı | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | SQL timeout¹ | ✓ | ✓ | ✓ | ✓ | 120 344 | 54 |
| p12 ürün grubu | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 6 212 | 50 |
| p6 9L ürün grubu | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 5 244 | 37 |
| p12 ürün grubu + reel | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 13 095 | 133 |
| p3 bölge + kırılım + ürün | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | SQL timeout¹ | ✓ | ✓ | ✓ | ✓ | 120 108 | 26 |
| p12 reel TL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 4 825 | 107 |
| p12 dar merkez kümesi (2 dist) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 3 277 | 35 |
| p6 9L dar küme + bölge | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 1 666 | 38 |
| 30g tek dist (distId) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 2 034 | 18 |
| p12 EN locale | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 5 421 | 138 |

¹ Uyumsuzluk küpten değil: **canlı SQL ısı haritası sorgusu 120 sn timeout'a takılıp boş
döndü** (`[komuta heatmap] Timeout`). Küp aynı paneli 26–54 ms'de üretti. Bu iki kombinasyonda
ısı haritası SQL ile karşılaştırılamadı; aynı fetcher diğer 19 senaryoda birebir eşleşti. Yani
eskiden bu filtre kombinasyonlarında ısı haritası **hiç gelmiyordu**.

İlk koşuda bir senaryoda görülen ~600 TL'lik sabit fark, koşu sırasında canlı DB'de değişen bir
faturadan kaynaklandı; tekrar koşularda kayboldu.

Hiçbir fetcher eski yolda bırakılmadı (`CUBE_PARITY_FAILED` boş).

Ek olarak `komuta-cube.test.ts`: sentetik veriyle sync → SQLite → motor arası uçtan uca 13 test.
Beklenen değerler fetcher SQL semantiğinden elle hesaplandı.

### 7.3 Filtre değişimi öncesi / sonrası (HTTP, ilk istek, warm sonrası)

| Senaryo | Baseline `31ac3e9` | Hızlı kazançlar (2. tur) | **Küp** |
|---|---:|---:|---:|
| Varsayılan Cockpit | 8 ms | 3 ms | 4 ms |
| Periyot → Son 30 gün / Son 3 ay / Son 6 ay / Bu yıl | 2 / 7 981 / 8 500 / 10 248 ms | 2 / 1 / 1 / 1 ms (ısıtılmış) | 43 / 38 / 50 / 68 ms |
| 9L + Son 3 ay | 9 994 ms | 1 ms (ısıtılmış) | 59 ms |
| Reel TL | 11 054 ms | 1 ms | 3 ms |
| Grup kırılımı (p12) | 28 918 ms | 14 558 ms | **50 ms** |
| Grup kırılımı 9L (p12) | 40 297 ms | 18 232 ms | **< 100 ms** (parite: 84 ms) |
| Bu yıl + 9L + bölge | — | 5 552 ms | **15 ms** |
| 30g + ürün grubu + 9L | — | 12 819 ms | **27 ms** |
| Son 3 ay + bölge + grup kırılımı | — | **120 176 ms** (ısı haritası timeout) | **12 ms** |
| p12 + bölge | — | 4 654 ms | 17 ms |
| Dashboard RSC navigasyonu (hiç hesaplanmamış kombinasyon) | — | — | 34–82 ms |

Not: 2. turdaki "1 ms" değerleri yalnız önceden ısıtılmış ~100 anahtar içindi. Küple bu sınır
kalktı: **bütün** kombinasyonlar (her scope, her filtre, her periyot) MSSQL'siz.

### 7.4 Sync süresi, boyut, bellek (Weitnauer)

| | Değer |
|---|---|
| Kaynak (1 141 gün) | 188 982 fatura, 446 550 fatura×ürün satırı, 320 ürün, 41 714 müşteri |
| Sync (full rebuild) | **26–27 sn** (ilk sürüm 35 sn) |
| SQLite (küp tabloları) | ~26 MB (`cube_line` 11.3 + index 5.3, `cube_inv` 5.8, `cube_cust` 2.7, filtre 0.9 MB) |
| Belleğe yükleme | 423 ms. Kalıcı ~21 MB (typed array). Yükleme anında RSS ~+170 MB (geçici). |
| Hesap (p12, tüm paneller, cache'siz) | 69 ms TL / 78 ms 9L (optimizasyon öncesi 103 / 112 ms) |
| Tam warm | **303 sn**. Baseline 647 sn, 2. tur 826 sn. Küp 26.5 sn, 22 cockpit snapshot'ı 0.6 sn; kalanı V3 dönem preset'leri, bunun 190 sn'si marka ytd. |

### 7.5 Pernod tahmini ve probe

Pernod'a yerelden sayım probu (`.env.pernod.local`) **çalıştırılamadı**: komut Claude Code'un
otomatik izin denetimi tarafından reddedildi ve atlatılmadı. Kullanıcı isterse kendisi koşabilir;
probe salt-okuma ve yalnız `COUNT`/tip/tekillik sorgusu:

```bash
MSSQL_ENCRYPT=false DEMO_DATE= NOW_MODE= npx tsx --env-file=/Users/egeusluer/Documents/insider/.env.pernod.local scripts/perf/probe-cube-assumptions.mts
```

Probe şunları ölçer: fatura ve satır sayısı, fatura × ürün sayısı, tarih kolon tipi, join
çoğalması (ürün ek-saha 26, temsilci, ürün grubu, müşteri grubu, kırılım) ve DB saati.
**Çoğalma sayılarından biri 0 değilse küp o tenant'ta kurulmaz** ve Cockpit MSSQL'de kalır (sync bilinçli olarak hata verir).

Tahmin (182K+ fatura/yıl, 3.1 yıl pencere; satır/fatura Pernod'da bilinmiyor, 3–6 varsayıldı):

| | Weitnauer (ölçülen) | Pernod (tahmin) |
|---|---:|---:|
| Fatura | 189 K | ~570 K |
| Fatura × ürün | 447 K | ~1.7–3.4 M |
| Sync | 27 sn | **~3–15 dk** (satır sayısı × Pernod DB'nin ~5× daha yavaş sorgu süresi) |
| SQLite (küp) | 26 MB | ~100–200 MB |
| Kalıcı bellek | 21 MB | ~70–160 MB |
| Yükleme anı RSS | +170 MB | +0.5–1.2 GB (**risk:** pm2 `max_memory_restart: 800M`) |
| Snapshot hesabı (cache'siz) | 70–110 ms | ~250–800 ms ilk istekte, sonra cache'ten 2–4 ms |

**Pernod öncesi yapılmalı:**
1. Probe'u koşturup sayıları doğrulamak.
2. API için `max_memory_restart` değerini 1.5G'ye çıkarmak ya da yüklemeyi parçalamak (sonraki iş).
3. 300 ms hedefi için p12 hesabını tek geçişe birleştirmek (scales + matrix + portfolio aynı 3 yıllık taramayı ayrı ayrı yapıyor).
4. Incremental sync (son 40 gün sil-yaz) ile gece sync süresini kısaltmak.

### 7.6 Yapılmayanlar / sonraki adımlar
- **Incremental sync:** henüz yok, her seferinde full rebuild.
- **Gün içi tazelik:** gün içinde girilen faturalar küpe bir sonraki warm'a ya da "Veriyi
  yenile"ye kadar yansımaz. Önceki snapshot cache'i de aynı davranıştaydı; regresyon değil.
- **Şehir kısıtlı kullanıcılar** (`perms.cities`) bilinçli olarak MSSQL'de kalıyor. Küpe almak
  için şehir → müşteri eşlemesinin SQL collation'ıyla çıkarılması gerekiyor.
- **V3 ekranları küpte değil.** Marka ytd hâlâ warm'da 190 sn sürüyor.
- **SQLite dosyası** her rebuild'de büyüyebilir (82–85 MB, boş sayfalar yeniden kullanılıyor). Ara sıra `VACUUM` önerilir.

---

## 8. Küp format 3 — Pernod ölçeği (4. tur)

**Tetikleyen:** Pernod probu (ana oturum, salt-okuma) 2 612 877 fatura ve 14 778 170 satır
gösterdi. Bu, Weitnauer'ın 14× faturası ve 33× satırı demek. Format 2'nin fatura×ürün grain'i
Pernod'da ~0.8 GB SQLite ve yükleme sırasında GB'larca geçici bellek anlamına geliyordu.

### 8.1 Grain kararı (fetcher ihtiyacına göre)

Gözlem: müşteri kimliği **yalnız** KPI'daki distinct müşteri sayımında gerekiyor. Diğer bütün
paneller müşterinin ya özelliğini (şehir, TBLMUSTERIGRUP kanalı, kırılım, aktiflik) ya da
yalnız filtre üyeliğini (bölge, kanal) kullanıyor. Bu yüzden müşteri yerine iki profil var:

- **prof** = (TBLMUSTERI'de var mı, BYTDURUM, şehir sınıfı, kanal sınıfı, kırılım sınıfı, fprof). Weitnauer'da 739 adet.
- **fprof** = (bölge filtre anahtarı, kanal filtre anahtarı). Weitnauer'da 46 adet. Değerler canlı filtre predikatıyla SQL'de hesaplanıyor.

| Tablo | Grain | Ölçüler | Saklama | Kullanan fetcher'lar |
|---|---|---|---|---|
| R | gün × dist × temsilci × fprof | fatura sayısı, ürünlü fatura sayısı, DBLNETTUTAR, Σ DBLNETFIYAT, hacim | 1 141 g | KPI ciro/fatura/sepet, scales, monthlyTrend, reps, topDists |
| P | gün × dist × prof | DBLNETTUTAR, hacim, ürünlü fatura | 735 g | regions, channels, channelMonthly, channelByType |
| L | gün × dist × fprof × grup × ürün grubu kodu | DBLNETFIYAT, hacim, satır sayısı | 1 141 g | KPI hacim/top grup/detay toplamı, matrix, portfolio, heatmap |
| B | gün × dist × fprof × kırılım × marka (yalnız aktif müşteri + markalı ürün) | DBLNETFIYAT, miktar, hacim | 370 g | customerTypeBrand |
| C | (gün, dist, müşteri) varlığı | — | 735 g | KPI distinct müşteri (aktif satış noktası) |

Saklama süresi her tablonun en geniş penceresi artı tampon. Örnek: customerTypeBrand yalnız
seçili dönemi (≤ 366 g) okuyor, regions geçen yılın aynı dönemini (≤ 731 g), matrix/portfolio
2 yıl önceyi (≤ 1 136 g).

- **Fatura seviyesi ölçüler** (fatura sayısı, DBLNETTUTAR, sepet) fatura seviyesinde kalıyor. Satır
  seviyesi ölçüler (DBLNETFIYAT, `volumeUnitExpr` hacmi, miktar) satır seviyesinde.
  Fetcher'ların karıştırdığı iki taban (ör. scales: fatura ↔ detay oranı) ayrı tutulduğu için
  parite korunuyor.
- **9L'de "ürünlü fatura sayısı":** `COUNT(DISTINCT fatura)` (INNER JOIN TBLURUN) ile birebir aynı;
  ayrıca hangi satırların 9L toplamlarına gireceğini belirliyor.
- **Ürün grubu filtresi istisnası:** semantik fatura kapsamlı ("o gruptan ürün içeren faturaların
  TÜM satırları"). Bu, G anahtarlı kopyalar (GR/GP/GL/GB/GC) gerektiriyor ve bunlar doğası gereği
  ham veri boyutunda: Weitnauer'da 1.09 M satır, oysa ham fatura + satır 0.64 M. Bu yüzden
  **opsiyonel**:
  - Tenant ayarı ya da `KOMUTA_CUBE_PRODUCT_FILTER` ile açılıp kapanır.
  - Ayar yoksa küp penceresindeki fatura sayısı ≤ 1 M ise kendiliğinden açık.
  - Weitnauer'da açık. Pernod'da kendiliğinden kapalı; orada ürün grubu filtreli Cockpit istekleri MSSQL'e düşer.

### 8.2 Weitnauer: format 2 → format 3

| | Format 2 (fatura × ürün) | Format 3, ürün filtresi açık | **Format 3, ürün filtresi kapalı (Pernod modu)** |
|---|---:|---:|---:|
| Küp satırı | 636 K | 1.34 M | **437 K** |
| SQLite (küp tabloları) | 26 MB | 38 MB | **12 MB** |
| Kalıcı bellek | 21 MB | 36 MB | **10 MB** |
| Yükleme süresi / tepe RSS | 423 ms / +167 MB | 511 ms / +124 MB | **124 ms / +42 MB** |
| Sync | 27 sn | 138–190 sn | 57 sn (tepe RSS +270 MB) |
| p12 hesabı (tüm paneller, cache'siz) | 69 ms | 18–35 ms | 18–35 ms |
| Ürün grubu filtreli istek | küpten | küpten (16–40 ms) | MSSQL |

Format 3'te sync daha yavaş: SQL tarafı artık her parçada fatura başı detay toplamını ve
ürün-özelliği gruplamasını yapıyor; açık modda bir de fatura ∋ G eşlemesi kuruyor. Gece
warm'ında ve ayrı havuz şeridinde çalıştığı için kullanıcıyı etkilemiyor. Incremental sync ile
düşürülebilir.

### 8.3 Pernod ölçeğine ölçekleme (ölçülerek)

Weitnauer format 3 küpü SQLite içinde Pernod'un **üst sınır** tahminine göre çoğaltıldı:
fatura tabloları (R/P/C) ×14, satır tabloları (L/B) ×33. Satır tablolarının gerçek oranı
muhtemelen ×14–33 arasında, çünkü Pernod'un fatura başına 5.7 satırı aynı grupta birleşiyor.
Ardından gerçek yükleme ve hesap ölçüldü:

| Pernod üst sınır (sentetik, 9.1 M satır) | Ölçülen | Hedef |
|---|---:|---:|
| SQLite (küp tabloları) | 262 MB | — |
| Kalıcı bellek | **241 MB** | < 400 MB ✓ |
| Yükleme anında tepe RSS | **+281 MB** | < 1 GB ✓ |
| Yükleme süresi | 2.4 sn (sync sonrası ön-yükleme, kullanıcı beklemez) | — |
| İlk hesap (p12, tüm paneller) | **~200 ms** (ısı haritası/KPI/matrix dizi tabanlı optimizasyondan önce 340 ms) | < 500 ms ✓ |

Seçilen yaklaşım bellek içi sütun motoru: akışlı (`iterate`) yükleme ve typed array.
Alternatif olarak SQLite'ta indeksli agregasyon düşünüldü. p12 matrix/portfolio 3 yıllık
pencereyi taradığı için Pernod'da bu tarama sorgu başına saniyeler sürerdi; bu yüzden
seçilmedi.

**Pernod sync tahmini:** Weitnauer'ın 57 sn'si satır oranıyla (×14–33) ve Pernod DB'nin ~5×
yavaşlığıyla çarpılırsa **~15–60 dk** eder. Sync'teki tepe bellek parça başına satırla orantılı;
`KOMUTA_CUBE_CHUNK_DAYS` (varsayılan 14) düşürülerek sınırlanabilir. Kesin sayı için Pernod'da
ilk sync sırasında `[refresh:…] komuta cube ok (…ms)` satırına bakılmalı.

### 8.4 Pernod probe (ana oturum koşacak)

```bash
MSSQL_ENCRYPT=false DEMO_DATE= NOW_MODE= npx tsx --env-file=/Users/egeusluer/Documents/insider/.env.pernod.local scripts/perf/probe-cube-grain.mts
```

- `scripts/perf/probe-cube-grain.mts` yalnız `COUNT_BIG(*) FROM (SELECT 1 … GROUP BY <grain>)`
  sorgusu yapar.
- Grain ve saklama süreleri format 3 ile birebir aynı. Weitnauer'da ürettiği sayılar gerçek
  küple eşleşti: R 56 418, P 41 624, L 109 345, C 180 854 aynı; B ±%0.6.
- Çıktının `summary` satırı taban satır sayısını, ürün filtresi tablolarının satır sayısını ve
  ölçülen bayt/satır ile kalıcı bellek ve SQLite tahminini verir.
- G sorguları en pahalısı; Pernod'da dakikalar sürebilir (timeout 15 dk).

### 8.5 Parite (format 3, canlı Weitnauer)

- 21 senaryo × 12 panel. Taze küple: **19 senaryoda tüm paneller birebir aynı**.
- Kalan 2 senaryoda yalnız ısı haritası karşılaştırılamadı: SQL 120 sn timeout'la boş döndü.
- Sıcak döngü optimizasyonundan sonra 20 senaryo tekrar doğrulandı.
- Arada görülen sabit farklar **canlı veri kaymasıydı**. Kanıt: kaynak fatura sayısı koşular
  arasında 188 983 → 188 986 arttı ve küp yeniden kurulunca farklar kayboldu.
- `CUBE_PARITY_FAILED` boş.
- Birim testleri: `komuta-cube.test.ts` 15 test. Mock, fixture'lardan format 3 agregat SQL'ini simüle ediyor; ayrıca tenant bayrağı ve ürün filtresi kapalı mod test ediliyor.

### 8.6 Tenant bayrağı

- `TenantConfig.cockpitCube = { enabled?, productFilter? }` alanı eklendi.
- **Pernod (`configs/pernod.ts`) bu turda kapalı** (`enabled: false`). Probe sayıları ve ilk prod
  sync'i doğrulanınca `KOMUTA_CUBE=1` ile ya da config'ten açılabilir.
- Demo tenant'larda küp daima kapalı.
- Öncelik sırası: env, sonra tenant config, sonra varsayılan.
