import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  api,
  clearRole,
  clearToken,
  loadRole,
  loadToken,
  saveRole,
  saveToken,
  setAuthToken,
  setUnauthorizedHandler,
  type LoginInput,
  type ManagerProfile,
  type RepInfo,
} from "./api";

/** UI = f(state): oturum tek bir ayrık birleşimdir; geçersiz kombinasyon üretilemez. */
export type SessionState =
  | { status: "loading" }
  | { status: "signedOut" }
  | { status: "signedIn"; role: "st"; rep: RepInfo }
  | { status: "signedIn"; role: "merkez"; manager: ManagerProfile };

type SessionApi = {
  session: SessionState;
  signIn: (input: LoginInput) => Promise<void>;
  signOut: () => Promise<void>;
};

const SessionContext = createContext<SessionApi | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>({ status: "loading" });

  const signOut = useCallback(async () => {
    setAuthToken(null);
    await clearToken();
    await clearRole();
    setSession({ status: "signedOut" });
  }, []);

  // Açılışta saklı token'ı role göre doğrula (ST → /me, merkez → /manager/me);
  // geçersizse çıkış.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const token = await loadToken().catch(() => null);
      if (!token) return !cancelled && setSession({ status: "signedOut" });
      setAuthToken(token);
      const role = await loadRole().catch(() => null);
      try {
        if (role === "merkez") {
          const manager = await api.managerMe();
          if (!cancelled) setSession({ status: "signedIn", role: "merkez", manager });
        } else {
          const rep = await api.me();
          if (!cancelled) setSession({ status: "signedIn", role: "st", rep });
        }
      } catch {
        setAuthToken(null);
        await clearToken();
        await clearRole();
        if (!cancelled) setSession({ status: "signedOut" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Herhangi bir uçtan 401 → oturumu düşür.
  useEffect(() => {
    setUnauthorizedHandler(() => void signOut());
    return () => setUnauthorizedHandler(null);
  }, [signOut]);

  const signIn = useCallback(async (input: LoginInput) => {
    const res = await api.login(input);
    setAuthToken(res.token);
    await saveToken(res.token);
    await saveRole(res.role);
    if (res.role === "merkez") {
      setSession({ status: "signedIn", role: "merkez", manager: res.manager ?? { ad: "Yönetici" } });
    } else {
      setSession({ status: "signedIn", role: "st", rep: res.rep ?? { lngStKod: 0, ad: "" } });
    }
  }, []);

  const value = useMemo(() => ({ session, signIn, signOut }), [session, signIn, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionApi {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession, SessionProvider içinde kullanılmalı.");
  return ctx;
}
