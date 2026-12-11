import { Suspense } from "react";
import { GamesFilterBar, GamesHeader, GamesList } from "@/components/games-list";
import { GamesTableSkeleton } from "@/components/games-table";
import { Panel } from "@/components/ui";
import { SOURCE_NAMES } from "@/lib/format";
import { filtersHref, parseFilters } from "@/lib/games-filters";
import type { GameSource } from "@/lib/types";

const SOURCES = Object.keys(SOURCE_NAMES) as GameSource[];

export default function GamesPage({ searchParams }: PageProps<"/games">) {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-5 px-3 py-5 sm:px-6 sm:py-8">
      <GamesHeader />
      <Panel>
        <Suspense fallback={<GamesTableSkeleton />}>
          {searchParams.then((params) => {
            const filters = parseFilters(params, SOURCES);
            return (
              <div className="flex flex-col gap-4">
                <GamesFilterBar key={`bar${filtersHref(filters)}`} filters={filters} />
                <GamesList key={`list${filtersHref(filters)}`} filters={filters} />
              </div>
            );
          })}
        </Suspense>
      </Panel>
    </main>
  );
}
