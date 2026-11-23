import { Redirect } from "expo-router";
import type { ReactNode } from "react";
import { useSession } from "@/lib/session";
import { LoadingView } from "./StateViews";

/** Oturum yoksa girişe yönlendirir; açılışta saklı token doğrulanırken bekletir. */
export function RequireSession({ children }: { children: ReactNode }) {
  const { session } = useSession();
  if (session.status === "loading") return <LoadingView label="Oturum kontrol ediliyor…" />;
  if (session.status === "signedOut") return <Redirect href="/" />;
  return <>{children}</>;
}
