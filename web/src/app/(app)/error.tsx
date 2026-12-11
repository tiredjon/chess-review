"use client";

import Link from "next/link";
import { useI18n } from "@/lib/i18n/use-i18n";
import { Button } from "@/components/ui";

/** Граница ошибок экранов: не белый экран, а путь назад. */
export default function AppError({ reset }: { error: Error; reset: () => void }) {
  const { t } = useI18n();
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-4 px-6 py-20 text-center">
      <p className="text-xl font-bold">{t.common.errorBoundary.title}</p>
      <div className="flex gap-3">
        <Button onClick={reset}>{t.common.actions.retry}</Button>
        <Link href="/" className="inline-flex min-h-10 items-center font-bold text-green hover:underline">
          {t.common.errorBoundary.home}
        </Link>
      </div>
    </main>
  );
}
