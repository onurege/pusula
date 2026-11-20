"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useLinkStatus } from "next/link";

/**
 * Sayfa üstünde ince, sabit konumlu "yükleniyor" çubuğu. Her zaman render
 * edilir, yalnız opaklığı değişir (layout kayması yok). Hızlı (cache hit)
 * geçişlerde yanıp sönmesin diye görünürlük ~150 ms gecikmeli açılır.
 * `document.body`'ye portal'lanır: transform/backdrop-filter'lı bir ata
 * (ör. harita filtre paneli) `position: fixed`'i kendine hapsetmesin.
 *
 * Filtreler (router.push + useTransition) `active={isPending}` geçirir;
 * <Link> içindeki kullanım için `LinkPendingBar`.
 */
export function PendingBar({ active }: { active: boolean }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  return createPortal(
    <span aria-hidden className={`nav-pending-bar${active ? " is-active" : ""}`} />,
    document.body,
  );
}

/** <Link> çocuğu olarak kullanılır — o linkin navigasyonu sürerken görünür. */
export function LinkPendingBar() {
  const { pending } = useLinkStatus();
  return <PendingBar active={pending} />;
}
