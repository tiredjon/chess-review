import { Suspense } from "react";
import { DocumentTitle } from "@/components/document-title";
import { MiddlegamesScreen, type MiddlegamesQuery } from "@/components/middlegames/middlegames-screen";

// Тренажёр миттельшпиля: «Ход мастера» по партиям книг и свои ошибки против бота.
// `?tab=master|mine`, `&key=` — партия книги или позиция из партии (id хода).
export default function MiddlegamesPage({ searchParams }: PageProps<"/play/middlegames">) {
  return (
    <main className="mx-auto flex w-full max-w-[1320px] flex-1 flex-col px-3 py-3 sm:px-5 sm:py-4">
      <DocumentTitle page="middlegames" />
      <Suspense fallback={null}>
        {searchParams.then((params) => {
          const value = (name: string) => (typeof params[name] === "string" && params[name] ? (params[name] as string) : null);
          const query: MiddlegamesQuery = { tab: value("tab") === "mine" ? "mine" : "master", key: value("key") };
          return <MiddlegamesScreen key={`${query.tab}:${query.key ?? ""}`} query={query} />;
        })}
      </Suspense>
    </main>
  );
}
