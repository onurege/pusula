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
  clearToken,
  loadToken,
  saveToken,
  setAuthToken,
  setUnauthorizedHandler,
  type LoginInput,
  type RepInfo,
} from "./api";

/** UI = f(state): oturum tek bir ayrık birleşimdir; geçersiz kombinasyon üretilemez. */
export type SessionState =
  | { status: "loading" }
  | { status: "signedOut" }
  | { status: "signedIn"; rep: RepInfo };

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
    setSession({ status: "signedOut" });
  }, []);

  // Açılışta saklı token'ı doğrula (/me); geçersizse çıkış.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const token = await loadToken().catch(() => null);
      if (!token) return !cancelled && setSession({ status: "signedOut" });
      setAuthToken(token);
      try {
        const rep = await api.me();
        if (!cancelled) setSession({ status: "signedIn", rep });
      } catch {
        setAuthToken(null);
        await clearToken();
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
    const { token, rep } = await api.login(input);
    setAuthToken(token);
    await saveToken(token);
    setSession({ status: "signedIn", rep });
  }, []);

  const value = useMemo(() => ({ session, signIn, signOut }), [session, signIn, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionApi {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession, SessionProvider içinde kullanılmalı.");
  return ctx;
}
