"use client";

import { useState } from "react";
import { useI18n } from "@/lib/i18n/use-i18n";
import { Button } from "../ui";

/** Имя файла PGN: «Белые_Чёрные.pgn» без символов, недопустимых в именах файлов. */
export function pgnFileName(white: string, black: string): string {
  const clean = (name: string) => name.replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 30) || "player";
  return `${clean(white)}_vs_${clean(black)}.pgn`;
}

/** «Экспорт»: скопировать PGN партии или скачать файлом. */
export function ExportButton({ pgn, white, black }: { pgn: string; white: string; black: string }) {
  const { t } = useI18n();
  const copy = t.review.export;
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const copyPgn = async () => {
    try {
      await navigator.clipboard.writeText(pgn);
      setCopied(true);
    } catch {
      // Буфер недоступен — остаётся скачивание.
    }
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([pgn], { type: "application/x-chess-pgn" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = pgnFileName(white, black);
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setCopied(false);
        }}
        aria-expanded={open}
        aria-label={copy.button}
        title={copy.button}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-soft hover:bg-raised hover:text-ink"
      >
        <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19h14" />
        </svg>
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={copy.title}
          className="absolute top-11 -right-6 z-40 flex w-[min(16rem,calc(100vw-2rem))] flex-col gap-2.5 rounded-xl bg-raised p-3 shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
        >
          <p className="text-sm font-extrabold">{copy.title}</p>
          <div className="flex gap-2">
            <Button className="flex-1" onClick={copyPgn}>
              {copied ? copy.copied : copy.copy}
            </Button>
            <Button variant="raised" className="flex-1" onClick={download}>
              {copy.download}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
