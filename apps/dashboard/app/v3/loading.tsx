import { PageSkeleton } from "@/components/ui/page-skeleton";
import { getLocale, t } from "@/lib/i18n";

export default async function Loading() {
  const locale = await getLocale();
  return <PageSkeleton label={t(locale, "common.loading", "Yükleniyor…")} cards={5} panels={2} />;
}
