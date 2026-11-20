/**
 * Claude (Anthropic) metin üretimi — tüm AI analizlerinin sağlayıcısı.
 *
 * `gemini.ts:generate` (Finans Agentı, radar, müşteri öngörüsü, zenginleştirme,
 * soru-cevap ajanı özetleri) `AI_PROVIDER=gemini` verilmedikçe buraya yönlenir;
 * Komuta "günün AI yorumu" (brief) doğrudan `generateClaude` çağırır.
 *
 * Model: `CLAUDE_MODEL` (varsayılan claude-opus-5-5); brief için
 * `CLAUDE_BRIEF_MODEL` ayrıca ezilebilir. Anahtar: ANTHROPIC_API_KEY.
 * Claude Opus 5.5'te düşünme her zaman açık ve `temperature` kabul edilmez —
 * bu yüzden ikisi de gönderilmez; `max_tokens` düşünmeyi de kapsayacak kadar
 * geniş tutulur (yanıt uzunluğunu prompt belirler, bu yalnız bir tavan).
 */
import Anthropic from "@anthropic-ai/sdk";

const DEFAULT_MODEL = "claude-opus-5-5";
/** Düşünme + yanıt için tavan; non-streaming isteklerde SDK zaman aşımı altında kalır. */
const MAX_TOKENS = 16000;

let client: Anthropic | null = null;

export function getClaudeClient(): Anthropic {
  if (!client) {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error("Missing ANTHROPIC_API_KEY");
    }
    client = new Anthropic(); // anahtarı ANTHROPIC_API_KEY env'inden okur
  }
  return client;
}

export function claudeModel(): string {
  return process.env.CLAUDE_MODEL?.trim() || DEFAULT_MODEL;
}

/** Varsayılan sağlayıcı Claude; yalnız `AI_PROVIDER=gemini` eski Gemini yolunu açar. */
export function useClaude(): boolean {
  return process.env.AI_PROVIDER?.trim().toLowerCase() !== "gemini";
}

export const CLAUDE_MAX_TOKENS = MAX_TOKENS;

/** Yanıttaki metin bloklarını birleştirir; ret (refusal) durumunda hata fırlatır. */
export function claudeText(res: Anthropic.Message): string {
  if ((res.stop_reason as string) === "refusal") {
    throw new Error("Claude isteği yanıtlamadı (refusal)");
  }
  return res.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

/**
 * Sistem talimatı + kullanıcı prompt'undan düz metin üretir.
 * `gemini.ts:generate` ile aynı çağrı imzası; `temperature` ve
 * `maxOutputTokens` geriye uyum için kabul edilir ama gönderilmez.
 */
export async function generateClaude(
  systemInstruction: string,
  userPrompt: string,
  options: { temperature?: number; maxOutputTokens?: number; model?: string } = {},
): Promise<string> {
  const res = await getClaudeClient().messages.create({
    model: options.model ?? (process.env.CLAUDE_BRIEF_MODEL?.trim() || claudeModel()),
    max_tokens: MAX_TOKENS,
    system: systemInstruction,
    messages: [{ role: "user", content: userPrompt }],
  });
  return claudeText(res);
}
