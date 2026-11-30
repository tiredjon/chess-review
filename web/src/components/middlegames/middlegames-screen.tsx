"use client";

// Экран тренажёра миттельшпиля /play/middlegames: вкладки «Ход мастера» (партии из книг) и «Из
// моих партий» (ошибки в миттельшпиле разобранных партий). Состояние — в URL:
// `?tab=master|mine`, `&key=` — выбранная партия книги или позиция (id хода).
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/use-i18n";
import { middlegamesApi, type MasterExercise, type MiddlegamePosition, type MiddlegameProgress } from "@/lib/middlegames-api";
import { PositionThumb } from "../endgames/position-thumb";
import { Button } from "../ui";
import { MasterPlay } from "./master-play";
import { MinePlay } from "./mine-play";

export type MiddlegamesTab = "master" | "mine";
export type MiddlegamesQuery = { tab: MiddlegamesTab; key: string | null };

type Load<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: T };
type Mine = { playMoves: number; positions: MiddlegamePosition[] };

const MINE_LIMIT = 30;

function useLoad<T>(enabled: boolean, load: () => Promise<T>, fallback: string) {
  const [state, setState] = useState<Load<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    load()
      .then((data) => !cancelled && setState({ status: "ok", data }))
      .catch((error: unknown) => !cancelled && setState({ status: "error", message: error instanceof ApiError ? error.message : fallback }));
    return () => {
      cancelled = true;
    };
  }, [enabled, load, fallback, attempt]);
  const retry = () => {
    setState({ status: "loading" });
    setAttempt((n) => n + 1);
  };
  return { state, setState, retry };
}

const loadMaster = () => middlegamesApi.master().then((body) => body.exercises);
const loadMine = () => middlegamesApi.mine(MINE_LIMIT).then((body): Mine => ({ playMoves: body.play_moves, positions: body.positions }));

export function urlOf(query: Partial<MiddlegamesQuery>): string {
  const params = new URLSearchParams({ tab: query.tab ?? "master" });
  if (query.key) params.set("key", query.key);
  return `/play/middlegames?${params}`;
}

export function MiddlegamesScreen({ query }: { query: MiddlegamesQuery }) {
  const { t, lang } = useI18n();
  const router = useRouter();
  const c = t.middlegames;
  const master = useLoad<MasterExercise[]>(query.tab === "master", loadMaster, c.loadError);
  const mine = useLoad<Mine>(query.tab === "mine", loadMine, c.loadError);

  const go = useCallback((next: Partial<MiddlegamesQuery>) => router.push(urlOf(next), { scroll: true }), [router]);

  // Прогресс после попытки — сразу в списке.
  const { setState: setMaster } = master;
  const { setState: setMine } = mine;
  const recordMaster = useCallback(
    (key: string, progress: MiddlegameProgress) =>
      setMaster((state) => (state.status === "ok" ? { ...state, data: state.data.map((e) => (e.key === key ? { ...e, ...progress } : e)) } : state)),
    [setMaster],
  );
  const recordMine = useCallback(
    (key: string, progress: MiddlegameProgress) =>
      setMine((state) =>
        state.status === "ok"
          ? { ...state, data: { ...state.data, positions: state.data.positions.map((p) => (p.key === key ? { ...p, ...progress } : p)) } }
          : state,
      ),
    [setMine],
  );

  if (query.tab === "master" && query.key && master.state.status === "ok") {
    const list = master.state.data;
    const index = list.findIndex((e) => e.key === query.key);
    if (index >= 0) {
      const exercise = list[index];
      const next = list[index + 1];
      return (
        <PlayFrame title={c.vs(exercise.white, exercise.black)} onBack={() => go({ tab: "master" })}>
          <MasterPlay
            key={exercise.key}
            exercise={exercise}
            onBack={() => go({ tab: "master" })}
            onNext={next ? () => go({ tab: "master", key: next.key }) : null}
            onRecorded={(progress) => recordMaster(exercise.key, progress)}
          />
        </PlayFrame>
      );
    }
  }
  if (query.tab === "mine" && query.key && mine.state.status === "ok") {
    const { positions, playMoves } = mine.state.data;
    const index = positions.findIndex((p) => p.key === query.key);
    if (index >= 0) {
      const position = positions[index];
      const next = positions[index + 1];
      return (
        <PlayFrame title={c.mine.title(position.opponent)} onBack={() => go({ tab: "mine" })}>
          <MinePlay
            key={position.key}
            position={position}
            playMoves={playMoves}
            onBack={() => go({ tab: "mine" })}
            onNext={next ? () => go({ tab: "mine", key: next.key }) : null}
            onRecorded={(progress) => recordMine(position.key, progress)}
          />
        </PlayFrame>
      );
    }
  }

  const tabs: MiddlegamesTab[] = ["master", "mine"];
  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-extrabold">{c.title}</h1>
        <p className="text-sm text-soft">{c.subtitle}</p>
      </header>
      <div role="tablist" aria-label={c.title} className="flex gap-1 border-b border-line">
        {tabs.map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={query.tab === tab}
            onClick={() => go({ tab })}
            className={`-mb-px min-h-11 border-b-2 px-4 text-[15px] font-bold ${
              query.tab === tab ? "border-green text-ink" : "border-transparent text-muted hover:text-ink"
            }`}
          >
            {c.tabs[tab]}
          </button>
        ))}
      </div>
      {query.tab === "master" ? (
        <>
          <p className="max-w-3xl text-sm text-soft">{c.tabHint.master}</p>
          <Loaded state={master.state} onRetry={master.retry}>
            {(data) => <MasterList exercises={data} onOpen={(key) => go({ tab: "master", key })} />}
          </Loaded>
        </>
      ) : (
        <Loaded state={mine.state} onRetry={mine.retry}>
          {(data) => (
            <>
              <p className="max-w-3xl text-sm text-soft">{c.tabHint.mine(data.playMoves)}</p>
              <MineList positions={data.positions} lang={lang} onOpen={(key) => go({ tab: "mine", key })} onMaster={() => go({ tab: "master" })} />
            </>
          )}
        </Loaded>
      )}
    </div>
  );
}

function PlayFrame({ title, onBack, children }: { title: string; onBack: () => void; children: React.ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          className="flex min-h-9 shrink-0 items-center gap-1 rounded-lg px-2 text-sm font-bold text-soft hover:bg-raised hover:text-ink"
        >
          <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="m15 18-6-6 6-6" />
          </svg>
          {t.middlegames.back}
        </button>
        <h1 className="min-w-0 truncate text-lg font-extrabold">{title}</h1>
      </div>
      {children}
    </div>
  );
}

function Loaded<T>({ state, onRetry, children }: { state: Load<T>; onRetry: () => void; children: (data: T) => React.ReactNode }) {
  const { t } = useI18n();
  if (state.status === "loading")
    return (
      <div aria-busy className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="aspect-[4/5] animate-pulse rounded-xl bg-panel" />
        ))}
      </div>
    );
  if (state.status === "error")
    return (
      <div role="alert" className="flex flex-col items-start gap-3 rounded-xl bg-panel p-4">
        <p className="text-sm font-semibold text-danger">{state.message}</p>
        <Button variant="raised" size="sm" onClick={onRetry}>
          {t.middlegames.retry}
        </Button>
      </div>
    );
  return <>{children(state.data)}</>;
}

function SolvedMark() {
  const { t } = useI18n();
  return (
    <span
      className="absolute top-1 right-1 flex h-6 w-6 items-center justify-center rounded-full bg-green text-white shadow"
      title={t.middlegames.solved}
      aria-label={t.middlegames.solved}
    >
      <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m5 12.5 4.5 4.5L19 7.5" />
      </svg>
    </span>
  );
}

const CARD =
  "group flex h-full w-full flex-col gap-2 rounded-xl bg-panel p-2.5 text-left hover:bg-raised/70 focus-visible:ring-2 focus-visible:ring-green focus-visible:outline-none";

function MasterList({ exercises, onOpen }: { exercises: MasterExercise[]; onOpen: (key: string) => void }) {
  const { t } = useI18n();
  const c = t.middlegames;
  const passed = exercises.filter((e) => e.successes > 0).length;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <span className="text-sm font-semibold text-muted">
          {passed} / {exercises.length}
        </span>
        <span aria-hidden className="h-1.5 min-w-12 flex-1 overflow-hidden rounded-full bg-raised sm:max-w-48">
          <span className="block h-full rounded-full bg-green" style={{ width: `${(passed / Math.max(1, exercises.length)) * 100}%` }} />
        </span>
      </div>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {exercises.map((exercise) => {
          const name = c.vs(exercise.white, exercise.black);
          return (
            <li key={exercise.key}>
              <button type="button" onClick={() => onOpen(exercise.key)} className={CARD}>
                <span className="relative block">
                  <PositionThumb fen={exercise.fen} orientation={exercise.color} label={name} />
                  {exercise.successes > 0 && <SolvedMark />}
                </span>
                <span className="line-clamp-2 min-h-[2.5em] text-sm leading-tight font-bold group-hover:text-ink">{name}</span>
                <span className="truncate text-xs text-muted">
                  {[exercise.year, exercise.opening].filter(Boolean).join(" · ")}
                </span>
                <span className="mt-auto flex items-center justify-between gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[11px] font-extrabold tracking-wide uppercase ${
                      exercise.color === "white" ? "bg-white text-[#2c2925]" : "bg-sunken text-soft"
                    }`}
                  >
                    {c.moves(exercise.guesses)}
                  </span>
                  {exercise.best !== null && <span className="text-[11px] font-semibold text-muted">{exercise.best}%</span>}
                </span>
                <span className="truncate text-xs text-muted">{c.progress(exercise.attempts, exercise.successes)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function MineList({
  positions,
  lang,
  onOpen,
  onMaster,
}: {
  positions: MiddlegamePosition[];
  lang: "ru" | "en";
  onOpen: (key: string) => void;
  onMaster: () => void;
}) {
  const { t } = useI18n();
  const c = t.middlegames;
  if (positions.length === 0)
    return (
      <div className="flex flex-col items-start gap-3 rounded-xl bg-panel p-5">
        <div>
          <p className="font-bold">{c.mine.empty}</p>
          <p className="mt-1 text-sm text-soft">{c.mine.emptyHint}</p>
        </div>
        <Button variant="raised" size="sm" onClick={onMaster}>
          {c.tabs.master}
        </Button>
      </div>
    );
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {positions.map((position) => {
        const color = position.fen.split(" ")[1] === "b" ? "black" : "white";
        const date = formatDate(position.played_at, lang);
        return (
          <li key={position.key}>
            <button type="button" onClick={() => onOpen(position.key)} className={CARD}>
              <span className="relative block">
                <PositionThumb fen={position.fen} orientation={color} label={c.mine.title(position.opponent)} />
                {position.successes > 0 && <SolvedMark />}
              </span>
              <span className="truncate text-sm font-bold">{c.mine.title(position.opponent)}</span>
              {date && <span className="truncate text-xs text-muted">{date}</span>}
              <span className="line-clamp-2 text-xs text-soft">
                {c.mine.played(position.san)}
                {position.best_san ? `, ${c.mine.better(position.best_san)}` : ""}
              </span>
              <span className="mt-auto flex items-center justify-between gap-2">
                <span
                  className={`rounded px-1.5 py-0.5 text-[11px] font-extrabold tracking-wide uppercase ${
                    position.goal === "win" ? "bg-green/20 text-green" : "bg-raised text-soft"
                  }`}
                >
                  {c.mine.goal[position.goal]}
                </span>
                <span className="text-[11px] font-semibold text-muted">{c.mine.win(position.win_before)}</span>
              </span>
              <span className="truncate text-xs text-muted">{c.progress(position.attempts, position.successes)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
