import type { RouteStop } from "./api";
import { colors } from "./theme";

/**
 * Expo Go yerel harita modülü içermez → Leaflet'i WebView içinde çalıştırırız.
 * Bu dosya WebView'a verilecek HTML'i üretir; WebView ↔ RN köprüsü:
 *  - WebView → RN: marker dokunuşu `{ type: "open", id }` mesajı gönderir.
 *  - RN → WebView: `window.setUser(lat, lng)` ile cihaz konumu noktası çizilir.
 */

export type MapPoint = {
  id: number;
  name: string;
  lat: number;
  lng: number;
  order: number | null;
  visited: boolean;
};

/** Geçerli koordinatı olan duraklar. (0,0) "Null Island" = konum yok sayılır. */
export function toMapPoints(stops: RouteStop[]): MapPoint[] {
  const points: MapPoint[] = [];
  for (const s of stops) {
    const { lat, lng } = s;
    if (lat === null || lng === null) continue;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    if (lat === 0 && lng === 0) continue;
    points.push({
      id: s.lngMusteriKod,
      name: s.unvan,
      lat,
      lng,
      order: s.ziyaretSira,
      visited: s.bugunZiyaretEdildi,
    });
  }
  return points;
}

/** JSON'u <script> içine güvenle gömmek için `<` ve satır ayırıcıları kaçırır. */
function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .split(String.fromCharCode(0x2028))
    .join("\\u2028")
    .split(String.fromCharCode(0x2029))
    .join("\\u2029");
}

/** WebView `baseUrl`: OSM karo sunucuları Referer ister; about:blank bunu göndermez. */
export const MAP_BASE_URL = "https://localhost";

const LEAFLET_VERSION = "1.9.4";

export function buildMapHtml(points: MapPoint[]): string {
  const data = safeJson(points);
  const theme = safeJson({
    pending: colors.accent,
    visited: colors.good,
    user: colors.info,
    bg: colors.surface2,
  });

  return `<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5, user-scalable=yes" />
<link rel="stylesheet" href="https://unpkg.com/leaflet@${LEAFLET_VERSION}/dist/leaflet.css" />
<style>
  html, body, #map { height: 100%; margin: 0; padding: 0; }
  body { -webkit-tap-highlight-color: transparent; font-family: -apple-system, system-ui, sans-serif; }
  .leaflet-container { background: ${colors.surface2}; }
  .leaflet-control-zoom a { width: 40px; height: 40px; line-height: 40px; font-size: 20px; }
  .pin { width: 36px; height: 36px; box-sizing: border-box; border-radius: 50%;
    border: 3px solid #fff; color: #fff; font-weight: 800; font-size: 14px;
    display: flex; align-items: center; justify-content: center;
    box-shadow: 0 2px 6px rgba(0,0,0,.35); transition: transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1); }
  .pin:active { transform: scale(1.12); }
  .pin.pending { background: var(--pending); }
  .pin.visited { background: var(--visited); }
  .me { position: relative; width: 20px; height: 20px; }
  .me i { position: absolute; inset: 0; border-radius: 50%; background: var(--user); opacity: .35;
    animation: pulse 2s ease-out infinite; }
  .me b { position: absolute; left: 0; top: 0; width: 14px; height: 14px; border-radius: 50%;
    background: var(--user); border: 3px solid #fff; box-shadow: 0 1px 4px rgba(0,0,0,.4); }
  @keyframes pulse { 0% { transform: scale(.6); opacity: .5; } 100% { transform: scale(2.4); opacity: 0; } }
  @media (prefers-reduced-motion: reduce) { .me i { animation: none; } .pin { transition: none; } }
</style>
</head>
<body>
<div id="map" role="application" aria-label="Bugünkü rota haritası"></div>
<script src="https://unpkg.com/leaflet@${LEAFLET_VERSION}/dist/leaflet.js"></script>
<script>
(function () {
  var points = ${data};
  var theme = ${theme};
  var root = document.documentElement.style;
  root.setProperty('--pending', theme.pending);
  root.setProperty('--visited', theme.visited);
  root.setProperty('--user', theme.user);

  function post(msg) {
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(msg));
  }

  if (typeof L === 'undefined') { post({ type: 'error', reason: 'leaflet' }); return; }

  var map = L.map('map', { zoomControl: true, attributionControl: true, preferCanvas: false });
  map.attributionControl.setPrefix(false);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    subdomains: 'abc',
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap'
  }).addTo(map);

  var latlngs = [];
  points.forEach(function (p) {
    var label = p.order === null ? '\\u2013' : String(p.order);
    var icon = L.divIcon({
      className: '',
      html: '<div class="pin ' + (p.visited ? 'visited' : 'pending') + '">' + label + '</div>',
      iconSize: [36, 36],
      iconAnchor: [18, 18]
    });
    var m = L.marker([p.lat, p.lng], {
      icon: icon,
      keyboard: true,
      // Ziyaret edilmemişler üstte: aynı noktadaki yığında bekleyen durak görünür kalır.
      zIndexOffset: p.visited ? 0 : 1000
    }).addTo(map);
    var el = m.getElement();
    if (el) {
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label',
        (p.order === null ? '' : p.order + '. durak, ') + p.name + (p.visited ? ', ziyaret edildi' : ''));
    }
    m.on('click', function () { post({ type: 'open', id: p.id }); });
    latlngs.push([p.lat, p.lng]);
  });

  function fit() {
    map.invalidateSize();
    if (latlngs.length === 0) { map.setView([39, 35], 5); return; }
    if (latlngs.length === 1) { map.setView(latlngs[0], 15); return; }
    map.fitBounds(L.latLngBounds(latlngs), { padding: [48, 48], maxZoom: 17, animate: false });
  }
  fit();
  window.addEventListener('resize', fit);

  var meMarker = null;
  window.setUser = function (lat, lng) {
    if (typeof lat !== 'number' || typeof lng !== 'number') return;
    if (meMarker) { meMarker.setLatLng([lat, lng]); return; }
    meMarker = L.marker([lat, lng], {
      icon: L.divIcon({
        className: '',
        html: '<div class="me" aria-label="Konumunuz"><i></i><b></b></div>',
        iconSize: [20, 20],
        iconAnchor: [10, 10]
      }),
      interactive: false,
      keyboard: false,
      zIndexOffset: 2000
    }).addTo(map);
  };

  post({ type: 'ready' });
})();
</script>
</body>
</html>`;
}
