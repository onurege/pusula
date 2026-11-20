"use server";

import { getFinanceAnalysis, type FinanceAnalysis } from "@/lib/api";

export type FinanceAnalysisResult =
  | { ok: true; data: FinanceAnalysis }
  | { ok: false; error: string };

/**
 * Finans Agentı analizi — sunucu tarafında API'ye gider.
 *
 * `lib/api.ts` API adresini (`ENROUTE_API_URL`) ve oturum çerezini yalnız
 * sunucuda okuyabilir; istemci bileşeni onu doğrudan çağırınca tarayıcı
 * `localhost:8080`'e gidip "Failed to fetch" alıyordu. Hata, prod'da
 * maskelenmesin diye fırlatılmaz, sonuç nesnesinde döner.
 */
export async function fetchFinanceAnalysis(
  region: string,
  options: { refresh?: boolean; productGroup?: string } = {},
): Promise<FinanceAnalysisResult> {
  try {
    return { ok: true, data: await getFinanceAnalysis(region, options) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
