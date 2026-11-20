# Insider — PERNOD Canlı Kurulum (IIS)

Pernod **kod-tanımlı** tenant'tır. 9LE (9-Litre-Eşdeğer) hacim ve OTV-net
kuralları koda gömülüdür (`pernod.ts` + `volume.ts`); `TENANT=pernod` ile
otomatik aktive olur. `/setup` sihirbazı **açılmaz**, `SETUP_TOKEN` gerekmez.

Paket kökünde (apps/, package.json ile aynı yer) şu dosyalar bulunmalı:
`ecosystem.pernod.live.config.cjs`, `.env.pernod.ornek`, `web.config`.

---

## 1. Aç & bağımlılıkları kur
```
# Zip'i örn. C:\apps\insider-pernod altına açın, o klasöre girin.
powershell -ExecutionPolicy Bypass -File .\kur.ps1
```
`kur.ps1` yalnız `npm install` yapar (dashboard zaten build'li geliyor).
Önkoşul: Node 18+ ve pm2 (`npm i -g pm2`).

## 2. .env oluştur
```
copy .env.pernod.ornek .env
```
`.env` içinde doldurun:
- **JWT_SECRET** — `-join ((48..57)+(65..90)+(97..122)|Get-Random -Count 40|%{[char]$_})`
- **CONFIG_ENC_KEY** — `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
- **MSSQL_SERVER / DATABASE / USER / PASSWORD** — Pernod canlı MSSQL
- **DASHBOARD_ALLOWED_ORIGINS** — dış domain (ör. `panorama.pernod.com.tr:9090`)
- **ADMIN_USERS** — admin kullanıcı adı (boşsa `ERCYONETICI`)

DB bağlantısı "self-signed / TLS / Failed to connect" verirse `.env`'de:
```
MSSQL_ENCRYPT=false
MSSQL_TRUST_SERVER_CERT=true
```

## 3. Başlat
```
pm2 start ecosystem.pernod.live.config.cjs
pm2 save
pm2 status      # insider-pernod-api + insider-pernod-dashboard = online olmalı
pm2 logs        # ilk açılışta DB bağlantısını doğrulayın
```
Hızlı test: `curl.exe http://127.0.0.1:4200/login`  → Pernod login HTML dönmeli.

## 4. IIS reverse proxy
Önkoşul (bir kez): **ARR** + **URL Rewrite** modülleri + IIS Manager → sunucu
düğümü → *Application Request Routing Cache* → *Server Proxy Settings* →
**Enable proxy**.

- IIS Manager → yeni **Site** ekle (ör. `InsiderPernod`), fiziksel yol paket
  kökü, **port 9090** (veya dış NAT'a uygun port).
- `web.config`'i site kök klasörüne kopyalayın (dashboard'u 127.0.0.1:4200'e
  proxy'ler).
- HTTPS kullanacaksanız: site binding'ine SSL sertifikası ekleyin ve `.env`'de
  **COOKIE_INSECURE=0** yapıp `pm2 restart ecosystem.pernod.live.config.cjs --update-env`.

## 5. Dışarı açma (NAT)
Dış domain → sunucu IP:9090 yönlendirmesini (perimeter NAT) ağ ekibinden
talep edin (ör. `dış-IP:9090 → sunucu-IP:9090`).

## 6. Giriş & doğrulama
- `http://panorama.pernod.com.tr:9090/login` → **gerçek Univera kullanıcısı**
  (TBLKULLANICI, merkez=BYTTIP 0) ile giriş.
- Komuta ekranında **9L / OTV net** toggle'larının geldiğini doğrulayın.
- Sağ üst **Verileri yenile** ile ilk senkronu çalıştırın.

## Yönetim
```
pm2 restart ecosystem.pernod.live.config.cjs --update-env   # .env değişince
pm2 stop ecosystem.pernod.live.config.cjs
pm2 logs insider-pernod-api
```
Sunucu reboot'unda otomatik başlaması için: `npm i -g pm2-windows-startup && pm2-startup install && pm2 save`.
