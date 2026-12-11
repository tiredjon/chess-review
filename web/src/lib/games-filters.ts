import type { GameSource } from "./types";

export type Outcome = "win" | "draw" | "loss";
export type ColorFilter = "white" | "black";

export type GamesFilters = {
  source: GameSource | null;
  outcome: Outcome | null;
  color: ColorFilter | null;
  q: string;
};

export const EMPTY_FILTERS: GamesFilters = { source: null, outcome: null, color: null, q: "" };

const pick = <T extends string>(value: string | string[] | undefined, allowed: readonly T[]): T | null =>
  allowed.find((item) => item === value) ?? null;

/** Фильтры списка партий из `?source=&outcome=&color=&q=`. */
export function parseFilters(
  params: Record<string, string | string[] | undefined>,
  sources: readonly GameSource[],
): GamesFilters {
  const q = params.q;
  return {
    source: pick(params.source, sources),
    outcome: pick(params.outcome, ["win", "draw", "loss"] as const),
    color: pick(params.color, ["white", "black"] as const),
    q: typeof q === "string" ? q.slice(0, 80) : "",
  };
}

/** Адрес списка партий с заданными фильтрами; пустые не попадают в URL. */
export function filtersHref(filters: GamesFilters): string {
  const query = new URLSearchParams();
  if (filters.source) query.set("source", filters.source);
  if (filters.outcome) query.set("outcome", filters.outcome);
  if (filters.color) query.set("color", filters.color);
  if (filters.q.trim()) query.set("q", filters.q.trim());
  const qs = query.toString();
  return qs ? `/games?${qs}` : "/games";
}

export const isFiltered = (filters: GamesFilters) =>
  Boolean(filters.source || filters.outcome || filters.color || filters.q.trim());
