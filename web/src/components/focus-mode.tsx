"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useI18n } from "@/lib/i18n/use-i18n";

// Режим фокуса: только доска на весь экран. Флаг — атрибут `data-focus` на <html>,
// поэтому прятать и растягивать можно из любого компонента вариантом `zen:` (globals.css).

const listeners = new Set<() => void>();
let active = false;

function setFocus(next: boolean) {
  if (active === next) return;
  active = next;
  if (next) document.documentElement.dataset.focus = "";
  else delete document.documentElement.dataset.focus;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useFocusMode() {
  const on = useSyncExternalStore(subscribe, () => active, () => false);
  const toggle = useCallback(() => setFocus(!active), []);
  return { on, toggle };
}

function typing(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

/** Кнопка «Фокус» (F — включить/выключить, Esc — выйти). В режиме фокуса она висит в углу
 * экрана. Режим живёт, пока кнопка на странице: ушли со страницы — режим выключен. */
export function FocusToggle({ className = "" }: { className?: string }) {
  const { t } = useI18n();
  const { on, toggle } = useFocusMode();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      if (event.code === "KeyF") {
        event.preventDefault();
        toggle();
      } else if (event.key === "Escape" && active) {
        setFocus(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      setFocus(false);
    };
  }, [toggle]);

  const label = on ? t.common.focus.exit : t.common.focus.enter;
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={on}
      title={label}
      className={`inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-raised px-3 text-sm font-bold text-soft shadow-[0_3px_0_0_rgba(0,0,0,0.35)] hover:bg-raised-hover hover:text-ink active:translate-y-[2px] active:shadow-none ${
        on ? "fixed top-3 right-3 z-40 opacity-60 hover:opacity-100 focus-visible:opacity-100" : ""
      } ${className}`}
    >
      <svg aria-hidden viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        {on ? (
          <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
        ) : (
          <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
        )}
      </svg>
      <span className={on ? "max-sm:sr-only" : "max-lg:sr-only"}>{on ? t.common.focus.exitShort : t.common.focus.enterShort}</span>
    </button>
  );
}
