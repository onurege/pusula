"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { CockpitForesightSnapshot } from "@/lib/api";
import { formatCompact } from "@/components/komuta/format";
import type { Locale } from "@/lib/i18n";
import {
  NO_REGION,
  buildDirectiveLines,
  buildPlainText,
  buildRegionPlans,
  heroRisk,
  type Horizon,
  type RegionPlan,
  type TFn,
} from "@/components/komuta/foresight-directive";
import { displayName } from "@/lib/display-case";

const COLLAPSED_COUNT = 4;
const COUNT_UP_MS = 1200;

/** 0 → target ease-out sayımı; prefers-reduced-motion'da anında. `restartKey` değişince yeniden oynar. */
function useCountUp(target: number, restartKey: string): number {
  const [value, setValue] = useState(target);
  useEffect(() => {
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || target <= 0) {
      setValue(target);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / COUNT_UP_MS);
      setValue(target * (1 - Math.pow(1 - p, 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    setValue(0);
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, restartKey]);
  return value;
}

type CommonProps = { T: TFn; unit: string; locale: Locale; horizon: Horizon };

const volText = (v: number, unit: string) => `−${formatCompact(v)} ${unit}`;

export function ForesightHero({
  snap, T, unit, horizon,
}: Omit<CommonProps, "locale"> & { snap: CockpitForesightSnapshot }) {
  const r = heroRisk(snap, horizon);
  const shown = useCountUp(r.totalVol, String(horizon));
  const chip = (label: string, vol: number) => (
    <span className="fs-chip">
      {label} <strong>{volText(vol, unit)}</strong>
    </span>
  );
  return (
    <div className="fs-hero">
      <p className="fs-hero-line">
        <span className="fs-hero-lead">{T("foresight.hero.lead", "Bu gidişle")}</span>
        <span className="fs-hero-num">
          <span className="fs-sr">{volText(r.totalVol, unit)}</span>
          <span aria-hidden="true">{volText(shown, unit)}</span>
        </span>
        <span className="fs-hero-tail">{T("foresight.hero.tail", "hacim risk altında")}</span>
      </p>
      <p className="fs-hero-caption">
        {T("foresight.hero.caption", "sessizleşme {h} ay + stok-out 30 gün", { h: horizon })}
      </p>
      <div className="fs-chips">
        {chip(T("foresight.hero.chip.silent", "Sessizleşme"), r.silentVol)}
        {chip(T("foresight.hero.chip.stock", "Stok-out"), r.stockVol)}
      </div>
    </div>
  );
}

function Bold({ text }: { text: string }) {
  return (
    <>
      {text.split(/\*\*(.+?)\*\*/g).map((part, i) =>
        i % 2 === 1 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part}</Fragment>,
      )}
    </>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* aşağıdaki fallback'e düş */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function RegionCard({
  plan, T, unit, locale, horizon, onDetail,
}: CommonProps & { plan: RegionPlan; onDetail: (key: string) => void }) {
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const label = plan.region ? displayName(plan.region) : T("foresight.region_undefined", "Bölge tanımsız");
  const lines = buildDirectiveLines(plan, T, unit);
  const big = volText(plan.riskVol, unit);

  async function onCopy() {
    const ok = await copyText(buildPlainText(plan, label, horizon, lines, T, locale, unit));
    setState(ok ? "ok" : "fail");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  return (
    <article className="fs-dir" aria-label={label}>
      <header className="fs-dir-head">
        <h3 className="fs-dir-region">{label}</h3>
        <div className="fs-dir-risk">
          <span className="fs-dir-big">{T("foresight.dir.per", "{amount} / {h} ay", { amount: big, h: horizon })}</span>
        </div>
      </header>
      <ol className="fs-dir-list">
        {lines.map((l, i) => (
          <li key={i}><Bold text={l} /></li>
        ))}
      </ol>
      <div className="fs-dir-actions">
        <button type="button" className="fs-btn primary" onClick={onCopy}>
          {state === "ok"
            ? T("foresight.dir.copied", "Kopyalandı ✓")
            : state === "fail"
              ? T("foresight.dir.copy_fail", "Kopyalanamadı")
              : T("foresight.dir.copy", "Kopyala")}
        </button>
        <button type="button" className="fs-btn" onClick={() => onDetail(plan.key)}>
          {T("foresight.dir.detail", "Detay")}
        </button>
        <span className="fs-sr" role="status">
          {state === "ok" ? T("foresight.dir.copied", "Kopyalandı ✓") : ""}
        </span>
      </div>
    </article>
  );
}

export function ForesightRegionCards({
  snap, T, unit, locale, horizon, onDetail,
}: CommonProps & { snap: CockpitForesightSnapshot; onDetail: (key: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const plans = useMemo(() => buildRegionPlans(snap, horizon), [snap, horizon]);
  if (plans.length === 0) return null;
  const visible = expanded ? plans : plans.slice(0, COLLAPSED_COUNT);
  return (
    <div className="fs-dirs">
      <div className="fs-dir-grid">
        {visible.map((p) => (
          <RegionCard
            key={p.key} plan={p} T={T} unit={unit} locale={locale}
            horizon={horizon} onDetail={onDetail}
          />
        ))}
      </div>
      {plans.length > COLLAPSED_COUNT && (
        <button type="button" className="fs-btn fs-dir-more" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded
            ? T("foresight.dir.less", "Daha az göster")
            : T("foresight.dir.all", "Tüm bölgeler ({n})", { n: plans.length })}
        </button>
      )}
    </div>
  );
}

export { NO_REGION };
