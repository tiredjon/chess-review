"use client";

import { useState } from "react";
import { useI18n } from "@/lib/i18n/use-i18n";

/** «?» — список клавиш экрана разбора. */
export function ShortcutsHelp() {
  const { t } = useI18n();
  const copy = t.review.shortcuts;
  const [open, setOpen] = useState(false);
  const rows: [string, string][] = [
    ["← →", copy.step],
    ["↑ Home / ↓ End", copy.edges],
    ["F", copy.flip],
    ["M", copy.sound],
    ["Esc", copy.back],
  ];
  return (
    <div className="relative hidden lg:block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(event) => event.key === "Escape" && setOpen(false)}
        aria-expanded={open}
        aria-label={copy.title}
        title={copy.title}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-lg font-extrabold text-soft hover:bg-raised hover:text-ink"
      >
        ?
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={copy.title}
          className="absolute top-11 -right-6 z-40 w-64 rounded-xl bg-raised p-3 shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
        >
          <p className="mb-2 text-sm font-extrabold">{copy.title}</p>
          <dl className="flex flex-col gap-1.5 text-sm">
            {rows.map(([keys, text]) => (
              <div key={keys} className="flex items-center justify-between gap-3">
                <dt>
                  <kbd className="rounded bg-sunken px-1.5 py-0.5 text-xs font-bold text-ink">{keys}</kbd>
                </dt>
                <dd className="text-right text-soft">{text}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}
