// Veritabanından BÜYÜK HARF gelen adları (bölge, distribütör, ünvan, ürün)
// ekranda Türkçe başlık biçimine çevirir. Saf fonksiyon; veri/sıralama/anahtar
// için KULLANILMAZ, yalnızca gösterim noktasında uygulanır.

const WORD_BREAK = /[\s.\-/(&]/;

/** Hacim/ağırlık birimleri başlık biçimine değil küçük harfe çevrilir ("12/50 CL" → "12/50 cl"). */
const UNIT_TOKENS = new Set(["CL", "ML", "LT", "KG", "GR"]);

/**
 * Metinde hiç küçük harf yoksa (tamamı büyük harf) → "Akdeniz", "İç Anadolu",
 * "İşl.İnş.San.Tic.A.Ş.". Karışık/küçük harfli girdi aynen döner. Rakam içeren
 * parçalar ("70CL", "9L") kod/birim sayılıp olduğu gibi bırakılır.
 */
export function displayName(s: string | null | undefined): string {
  if (!s) return s ?? "";
  if (/\p{Ll}/u.test(s)) return s;
  // Büyük "I" Türkçe metinde "ı", yabancı adda (CHIVAS, GIN, WHISKY) "i"dir.
  // Metinde Türkçe'ye özgü harf varsa Türkçe kural (I→ı, İ→i); yoksa ad
  // yabancı kabul edilir (I→i). Not: Türkçe harfsiz Türkçe adlar ("KIRIKKALE")
  // bu kuralla "Kirikkale" olur — veride nadir, kabul edilen sınır.
  const loc = /[ÇĞİÖŞÜ]/.test(s) ? "tr" : "en";
  let out = "";
  let token = "";
  const flush = () => {
    if (!token) return;
    if (/\d/.test(token)) {
      out += token;
    } else if (UNIT_TOKENS.has(token)) {
      out += token.toLocaleLowerCase(loc);
    } else {
      const lower = token.toLocaleLowerCase(loc);
      out += lower.charAt(0).toLocaleUpperCase(loc) + lower.slice(1);
    }
    token = "";
  };
  for (const ch of s) {
    if (WORD_BREAK.test(ch)) {
      flush();
      out += ch;
    } else {
      token += ch;
    }
  }
  flush();
  return out;
}
