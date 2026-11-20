// =============================================================================
// Insider PERNOD — bağımsız HTTPS reverse proxy (IIS'e DOKUNMADAN).
// =============================================================================
// pr-go.app sertifikasıyla :8443'te TLS sonlandırır, isteği localhost:4200
// (Insider Next dashboard) üzerine proxy'ler. IIS/ARR gerekmez, Panorama'ya
// sıfır etki. Node core dışında bağımlılık YOK.
//
// Önkoşul: pr-go.pfx (sertifika+private key) bu klasörde olmalı (PowerShell
// Export-PfxCertificate ile üretilir). Parola PFX_PASS env'inden okunur.
//
// Çalıştırma:
//   $env:PFX_PASS="<pfx-parolası>"
//   pm2 start tls-proxy.cjs --name insider-pernod-tls
//   pm2 save
//
// Env (opsiyonel): TLS_PORT=8443, TARGET_PORT=4200, PFX_PATH=.\pr-go.pfx

const https = require("node:https");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const LISTEN_PORT = parseInt(process.env.TLS_PORT || "8443", 10);
const TARGET_HOST = process.env.TARGET_HOST || "127.0.0.1";
const TARGET_PORT = parseInt(process.env.TARGET_PORT || "4200", 10);
const PFX_PATH = process.env.PFX_PATH || path.join(__dirname, "pr-go.pfx");
const PFX_PASS = process.env.PFX_PASS || "";

if (!fs.existsSync(PFX_PATH)) {
  console.error(`[tls-proxy] HATA: PFX bulunamadı: ${PFX_PATH} — Export-PfxCertificate ile üretin.`);
  process.exit(1);
}

const tlsOptions = { pfx: fs.readFileSync(PFX_PATH), passphrase: PFX_PASS };

const server = https.createServer(tlsOptions, (req, res) => {
  const headers = { ...req.headers };
  headers["x-forwarded-proto"] = "https";
  headers["x-forwarded-host"] = req.headers.host || "";
  const upstream = http.request(
    { host: TARGET_HOST, port: TARGET_PORT, method: req.method, path: req.url, headers },
    (ures) => {
      res.writeHead(ures.statusCode || 502, ures.headers);
      ures.pipe(res);
    },
  );
  upstream.on("error", (err) => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end("proxy error: " + err.message);
  });
  req.pipe(upstream);
});

// WebSocket / HTTP upgrade geçişi (prod Next genelde gerekmez; güvenli taraf).
server.on("upgrade", (req, socket, head) => {
  const upstream = http.request({
    host: TARGET_HOST,
    port: TARGET_PORT,
    method: req.method,
    path: req.url,
    headers: { ...req.headers },
  });
  upstream.on("upgrade", (ures, usock, uhead) => {
    const statusLine = `HTTP/1.1 ${ures.statusCode} ${ures.statusMessage || "Switching Protocols"}\r\n`;
    const hdrs = Object.entries(ures.headers).map(([k, v]) => `${k}: ${v}`).join("\r\n");
    socket.write(statusLine + hdrs + "\r\n\r\n");
    if (uhead && uhead.length) usock.unshift(uhead);
    usock.pipe(socket);
    socket.pipe(usock);
  });
  upstream.on("error", () => socket.destroy());
  if (head && head.length) upstream.write(head);
  upstream.end();
});

server.on("clientError", (err, socket) => {
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
});

server.listen(LISTEN_PORT, () => {
  console.log(`[tls-proxy] https://0.0.0.0:${LISTEN_PORT} -> http://${TARGET_HOST}:${TARGET_PORT} (pfx: ${PFX_PATH})`);
});
