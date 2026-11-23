import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./api";

export type AsyncState<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "success"; data: T };

/**
 * Tek seferlik GET + manuel yenileme. Eski yanıtın yeni isteği ezmesini engeller.
 * `refreshing` yalnızca pull-to-refresh sırasında true olur (liste ekranda kalır).
 */
export function useApi<T>(fetcher: () => Promise<T>, deps: readonly unknown[]) {
  const [state, setState] = useState<AsyncState<T>>({ status: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const requestId = useRef(0);

  const run = useCallback(
    async (mode: "initial" | "refresh") => {
      const id = ++requestId.current;
      if (mode === "initial") setState({ status: "loading" });
      else setRefreshing(true);
      try {
        const data = await fetcher();
        if (id === requestId.current) setState({ status: "success", data });
      } catch (e) {
        if (id === requestId.current) {
          setState({
            status: "error",
            message: e instanceof ApiError ? e.message : "Veri alınamadı.",
          });
        }
      } finally {
        if (id === requestId.current) setRefreshing(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    deps,
  );

  useEffect(() => {
    void run("initial");
    return () => {
      requestId.current++; // unmount → bekleyen yanıtı yok say
    };
  }, [run]);

  return {
    state,
    refreshing,
    reload: () => run("initial"),
    refresh: () => run("refresh"),
  };
}
