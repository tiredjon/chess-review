"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { Dict } from "@/lib/i18n";
import { useI18n } from "@/lib/i18n/use-i18n";
import { SOURCE_NAMES } from "@/lib/format";
import { filtersHref, isFiltered, type ColorFilter, type GamesFilters, type Outcome } from "@/lib/games-filters";
import type { GameOut, GameSource } from "@/lib/types";
import { DocumentTitle } from "./document-title";
import { GamesTable, GamesTableSkeleton } from "./games-table";
import { Button, ErrorText, fieldClass } from "./ui";

const PAGE_SIZE = 30;

const errorText = (err: unknown, t: Dict) => (err instanceof ApiError ? err.message : t.home.gamesLoadFailed);

/** Список партий с курсорной пагинацией и серверными фильтрами. */
export function GamesList({ filters }: { filters: GamesFilters }) {
  const { t } = useI18n();
  const [games, setGames] = useState<GameOut[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const { source, outcome, color, q } = filters;

  // Язык не в зависимостях: смена языка не должна сбрасывать список и страницу.
  useEffect(() => {
    let cancelled = false;
    api
      .games({ source, outcome, color, q, limit: PAGE_SIZE })
      .then((page) => {
        if (cancelled) return;
        setGames(page.items);
        setCursor(page.next_cursor);
      })
      .catch((err) => !cancelled && setError(err))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [source, outcome, color, q, attempt]);

  async function loadMore() {
    setLoading(true);
    setError(null);
    try {
      const page = await api.games({ cursor, source, outcome, color, q, limit: PAGE_SIZE });
      setGames((current) => [...current, ...page.items]);
      setCursor(page.next_cursor);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }

  const message = error ? errorText(error, t) : null;
  if (loading && games.length === 0) return <GamesTableSkeleton />;
  if (message && games.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <ErrorText>{message}</ErrorText>
        <Button variant="raised" onClick={() => {
            setLoading(true);
            setError(null);
            setAttempt((n) => n + 1);
          }}>
          {t.common.actions.retry}
        </Button>
      </div>
    );
  }
  if (games.length === 0) return isFiltered(filters) ? <NoMatches /> : <EmptyGames />;

  return (
    <div className="flex flex-col gap-4">
      <p aria-live="polite" className="text-sm text-soft">
        {t.home.list.shown(games.length, cursor !== null)}
      </p>
      <GamesTable games={games} />
      <ErrorText>{message}</ErrorText>
      {cursor && (
        <div className="flex justify-center">
          <Button variant="raised" disabled={loading} onClick={loadMore}>
            {loading ? t.common.actions.loading : t.common.actions.more}
          </Button>
        </div>
      )}
    </div>
  );
}

function NoMatches() {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <p className="text-lg font-bold">{t.home.list.noMatches}</p>
      <Link href="/games" className="font-bold text-green hover:underline">
        {t.home.list.reset}
      </Link>
    </div>
  );
}

export function EmptyGames() {
  const { t } = useI18n();
  const copy = t.home.list;
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <p className="text-lg font-bold">{copy.empty}</p>
      <p className="text-soft">
        <Link href="/" className="font-bold text-green hover:underline">
          {copy.emptyLink}
        </Link>{" "}
        {copy.emptyRest}
      </p>
    </div>
  );
}

export function GamesHeader() {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <DocumentTitle page="games" />
      <h1 className="text-2xl font-extrabold sm:text-3xl">{t.home.historyTitle}</h1>
      <Link href="/" className="text-sm font-bold text-green hover:underline">
        {t.home.loadMore}
      </Link>
    </div>
  );
}

const chipClass = (active: boolean) =>
  `flex min-h-10 items-center rounded-lg px-4 text-sm font-semibold ${
    active ? "bg-raised text-ink ring-2 ring-green ring-inset" : "bg-raised/60 text-soft hover:bg-raised hover:text-ink"
  }`;

function ChipGroup<T extends string>({
  label,
  current,
  options,
  hrefFor,
}: {
  label: string;
  current: T | null;
  options: [T | null, string][];
  hrefFor: (value: T | null) => string;
}) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-2">
      {options.map(([value, text]) => (
        <Link
          key={value ?? "all"}
          href={hrefFor(value)}
          aria-current={current === value ? "page" : undefined}
          className={chipClass(current === value)}
        >
          {text}
        </Link>
      ))}
    </nav>
  );
}

/** Фильтры списка: источник, исход, цвет — ссылками; поиск — формой. Состояние в URL. */
export function GamesFilterBar({ filters }: { filters: GamesFilters }) {
  const { t } = useI18n();
  const copy = t.home.list;
  const router = useRouter();
  const [text, setText] = useState(filters.q);
  const sources = Object.keys(SOURCE_NAMES) as GameSource[];
  return (
    <div className="flex flex-col gap-3">
      <form
        role="search"
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          router.push(filtersHref({ ...filters, q: text }));
        }}
      >
        <input
          type="search"
          value={text}
          maxLength={80}
          onChange={(event) => setText(event.target.value)}
          placeholder={copy.searchPlaceholder}
          aria-label={copy.searchLabel}
          className={fieldClass}
        />
        <Button type="submit" variant="raised">
          {copy.searchButton}
        </Button>
      </form>
      <ChipGroup<GameSource>
        label={copy.filterLabel}
        current={filters.source}
        options={[[null, copy.all], ...sources.map((s): [GameSource, string] => [s, SOURCE_NAMES[s]])]}
        hrefFor={(source) => filtersHref({ ...filters, source })}
      />
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <ChipGroup<Outcome>
          label={copy.outcomeLabel}
          current={filters.outcome}
          options={[[null, copy.all], ["win", copy.win], ["draw", copy.draw], ["loss", copy.loss]]}
          hrefFor={(outcome) => filtersHref({ ...filters, outcome })}
        />
        <ChipGroup<ColorFilter>
          label={copy.colorLabel}
          current={filters.color}
          options={[[null, copy.all], ["white", copy.white], ["black", copy.black]]}
          hrefFor={(color) => filtersHref({ ...filters, color })}
        />
        {isFiltered(filters) && (
          <Link href="/games" className="flex min-h-10 items-center text-sm font-bold text-green hover:underline">
            {copy.reset}
          </Link>
        )}
      </div>
    </div>
  );
}
