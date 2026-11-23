// Monorepo (npm workspaces) Metro yapılandırması.
//
// Neden gerekli: bu paket (`@enroute/mobile`) kök `node_modules/@enroute/mobile`
// altında kendine bir symlink olarak da görünür. Varsayılan config'te Metro,
// aynı kaynak dosyayı HEM gerçek yol (`apps/mobile/...`) HEM symlink yolu
// (`node_modules/@enroute/mobile/...`) üzerinden çözebilir → `lib/api.ts` gibi
// modüllerin İKİ KOPYASI yüklenir. Bu, modül-düzeyi singleton'ları (ör.
// `authToken`) ikiye böler: bir ekran token'ı set eder, diğeri null görür →
// kimi sekmelerde "Oturum gerekli" 401. (Expo monorepo önerisi.)
const { getDefaultConfig } = require("expo/metro-config");
const path = require("node:path");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "../..");

const config = getDefaultConfig(projectRoot);

// Monorepo kökünü izle (paketler arası değişiklikler yansısın).
config.watchFolders = [workspaceRoot];

// Çözümleme sırası: ÖNCE uygulamanın kendi node_modules'ı, SONRA kök. Böylece
// react/react-native/react-native-webview tek bir kopyaya (uygulamanınki)
// sabitlenir ve hiyerarşik yukarı-yürüme ile oluşan kopyalar engellenir.
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(workspaceRoot, "node_modules"),
];
config.resolver.disableHierarchicalLookup = true;

module.exports = config;
