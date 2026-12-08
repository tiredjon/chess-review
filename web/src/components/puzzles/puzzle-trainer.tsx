"use client";

import Link from "next/link";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { applyUci, boardMoveUci, pieceOn, sideToMove, uciSan, uciSquares } from "@/lib/chess";
import { CLASS_COLORS, classLabel, displayClass, type ClassKey } from "@/lib/classes";
import { formatDate } from "@/lib/format";
import type { Dict, Lang } from "@/lib/i18n";
import { useI18n } from "@/lib/i18n/use-i18n";
import { motifName } from "@/lib/motifs";
import { playMove, playSound, preloadSounds, toggleMuted, useSoundMuted } from "@/lib/sounds";
import type { Color, Puzzle, PuzzleAttempt, PuzzleCounts, PuzzleFilters, PuzzleMode } from "@/lib/types";
import { Board, type BoardMarks } from "../review/board";
import { ClassBadge } from "../review/class-badge";
import { useFocusMode } from "../focus-mode";
import { CoachBubble } from "../review/summary";
import { Button, ErrorText } from "../ui";
import { hasFilters } from "./puzzle-view";

// Ход соперника (перед пазлом и ответы в решении) — с паузой, как у Chess.com.
const REPLY_DELAY_MS = 450;
const INTRO_DELAY_MS = 600;
const SOLUTION_STEP_MS = 800;
// Неверный ход виден на доске, потом откатывается.
const WRONG_SHOW_MS = 700;
// Забег: следующий пазл идёт сам — после верного сразу, после ошибки — дав рассмотреть верный ход.
const RUSH_NEXT_SOLVED_MS = 450;
const RUSH_NEXT_FAILED_MS = 1700;
// Сервер принимает в `exclude` не больше 100 id.
const MAX_EXCLUDE = 100;
// Высоту над доской (вкладки, фильтры экрана `/puzzles`) родитель задаёт переменной `--puzzle-chrome`,
// чтобы доска с панелью по-прежнему помещалась на экране; не уже 22rem (больше ширины телефона: там решает 100%).
const FOCUS_WIDTH = { maxWidth: "min(calc(100vw - 1.5rem), calc(100dvh - 7rem))" };
const BOARD_WIDTH = { maxWidth: "min(100%, max(22rem, calc(100dvh - var(--puzzle-chrome, 6rem))))" };

const LAST_MOVE = "rgba(247, 214, 92, 0.6)";
const SELECTED = "rgba(127, 176, 74, 0.6)";
const HINT = "rgba(92, 168, 222, 0.7)";
const BEST_ARROW = "rgba(127, 176, 74, 0.9)";

// `wrong` — неверный ход на доске: решение не показываем, игрок выбирает «Ещё раз»,
// «Подсказка» или «Показать решение» (как у Chess.com).
type Status = "intro" | "playing" | "waiting" | "wrong" | "solved" | "failed";

type Game = {
  puzzle: Puzzle;
  status: Status;
  fen: string;
  /** Сыгранные ходы пазла: игрок, ответ соперника, … */
  moves: string[];
  lastMove: string | null;
  /** Значок на клетке последнего хода игрока: верно / неверно. */
  badge: { square: string; value: ClassKey } | null;
  selected: string | null;
  hintShown: boolean;
  hintUsed: boolean;
  /** Итог попытки (solved / failed). */
  outcome: PuzzleAttempt | null;
  /** Верный ход стрелкой (после ошибки). */
  arrow: string | null;
  /** Индекс хода в решении, на котором игрок ошибся или сдался. */
  failedAt: number | null;
  /** После первой ошибки попытка уже записана на сервере: дальше ходы сверяются с решением
   * здесь (повторные попытки в зачёт не идут). */
  solution: string[] | null;
};

// Ошибка запроса: текст API (уже на языке интерфейса) или ключ запасного текста — его подставляет
// `errorText` при рендере, чтобы колбэки загрузки не зависели от словаря.
type ErrorState = { message: string | null; fallback: "loadError" | "checkError" } | null;

const errorText = (error: ErrorState, t: Dict) => (error ? (error.message ?? t.puzzles[error.fallback]) : null);

const apiMessage = (err: unknown) => (err instanceof ApiError ? err.message : null);

const opposite = (color: Color): Color => (color === "white" ? "black" : "white");

function startGame(puzzle: Puzzle): Game {
  return {
    puzzle,
    status: puzzle.last_move ? "intro" : "playing",
    fen: puzzle.last_move?.fen_before ?? puzzle.fen,
    moves: [],
    lastMove: null,
    badge: null,
    selected: null,
    hintShown: false,
    hintUsed: false,
    outcome: null,
    arrow: null,
    failedAt: null,
    solution: null,
  };
}

/** Забег (16.2): сессия сообщает о каждом решённом / проваленном пазле и сама идёт к
 * следующему; шапку панели заменяет `hud`. Колбэки читаются из ref — менять их между
 * рендерами можно, перезагрузки пазла это не вызовет. */
export type RushHooks = {
  onResult: (solved: boolean) => void;
  onExhausted: () => void;
};

export type PuzzleSessionProps = {
  mode: PuzzleMode;
  filters: PuzzleFilters;
  rush?: RushHooks;
  /** Вместо заголовка, счётчиков и серии в шапке панели (забег: таймер, счёт, ошибки). */
  hud?: ReactNode;
};

/** Пазлы из своих ошибок. Режимы: `srs` — сначала пора повторить, затем новые; `practice` —
 * любые по фильтрам без повторов в сессии; `rush` — на время, от коротких к длинным. Ход
 * проверяет сервер. Смена режима или фильтров — новый экземпляр (`key` у родителя). */
export function PuzzleSession(props: PuzzleSessionProps) {
  const { t } = useI18n();
  // Заголовок страницы для скринридеров — здесь, а не в серверной page.tsx (язык известен в браузере).
  return (
    <>
      <h1 className="sr-only">{t.puzzles.title}</h1>
      <Trainer {...props} />
    </>
  );
}

function Trainer({ mode, filters, rush, hud }: PuzzleSessionProps) {
  const { t, lang } = useI18n();
  const isRush = mode === "rush";
  const { on: focus } = useFocusMode();
  const rushRef = useRef(rush);
  useEffect(() => {
    rushRef.current = rush;
  });
  const [game, setGame] = useState<Game | null>(null);
  const [counts, setCounts] = useState<PuzzleCounts | null>(null);
  const [error, setError] = useState<ErrorState>(null);
  const [loading, setLoading] = useState(true);
  // Показанные в этой сессии пазлы (practice / rush без повторов); `shown` — для «Пазл N из M».
  const seen = useRef<string[]>([]);
  // Номер последнего запроса: устаревший ответ (смена пазла, двойной эффект) игнорируется.
  const requestId = useRef(0);
  const [shown, setShown] = useState(0);
  const muted = useSoundMuted();
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const later = useCallback((ms: number, action: () => void) => {
    timers.current.push(setTimeout(action, ms));
  }, []);
  const clearTimers = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  }, []);
  useEffect(() => clearTimers, [clearTimers]);
  useEffect(preloadSounds, []);

  const fetchNext = useCallback(() => {
    const id = ++requestId.current;
    api
      .nextPuzzle({ ...filters, mode, exclude: mode === "srs" ? [] : seen.current.slice(-MAX_EXCLUDE) })
      .then((next) => {
        if (id !== requestId.current) return;
        setCounts(next.counts);
        if (next.puzzle) {
          if (mode !== "srs") {
            seen.current.push(next.puzzle.id);
            setShown(seen.current.length);
          }
          setGame(startGame(next.puzzle));
        } else {
          setGame(null);
          if (isRush && seen.current.length > 0) rushRef.current?.onExhausted();
        }
        setError(null);
      })
      .catch((err) => id === requestId.current && setError({ message: apiMessage(err), fallback: "loadError" }))
      .finally(() => id === requestId.current && setLoading(false));
  }, [filters, mode, isRush]);

  useEffect(fetchNext, [fetchNext]);

  /** Практика: пройти список заново. */
  const restart = useCallback(() => {
    seen.current = [];
    setShown(0);
    setLoading(true);
    fetchNext();
  }, [fetchNext]);

  const load = useCallback(() => {
    clearTimers();
    setLoading(true);
    fetchNext();
  }, [clearTimers, fetchNext]);

  // Ход соперника, после которого возникла позиция пазла.
  const introId = game?.status === "intro" ? game.puzzle.id : null;
  useEffect(() => {
    if (!introId) return;
    const timer = setTimeout(() => {
      setGame((prev) => {
        if (!prev || prev.status !== "intro" || !prev.puzzle.last_move) return prev;
        const { uci, san } = prev.puzzle.last_move;
        playMove(san, opposite(prev.puzzle.color), prev.puzzle.color);
        return { ...prev, status: "playing", fen: prev.puzzle.fen, lastMove: uci };
      });
    }, INTRO_DELAY_MS);
    return () => clearTimeout(timer);
  }, [introId]);

  const finish = useCallback(
    (result: PuzzleAttempt) => {
      if (result.streak !== null) setCounts((prev) => (prev ? { ...prev, streak: result.streak! } : prev));
      if (result.puzzle_rating !== null) setCounts((prev) => (prev ? { ...prev, puzzle_rating: result.puzzle_rating } : prev));
      setGame((prev) => (prev ? { ...prev, outcome: result } : prev));
    },
    [],
  );

  /** Проиграть решение с позиции после `from` ходов (после ошибки или «Показать решение»). */
  const playSolution = useCallback(
    (solution: string[], from: number) => {
      setGame((prev) => {
        if (!prev) return prev;
        let fen = prev.puzzle.fen;
        for (const uci of solution.slice(0, from)) fen = applyUci(fen, uci) ?? fen;
        return { ...prev, fen, moves: solution.slice(0, from), lastMove: null, badge: null, arrow: null };
      });
      solution.slice(from).forEach((uci, offset) => {
        later(SOLUTION_STEP_MS * (offset + 1), () =>
          setGame((prev) => {
            if (!prev) return prev;
            const san = uciSan(prev.fen, uci) ?? "";
            const mover = sideToMove(prev.fen);
            playMove(san, mover, prev.puzzle.color);
            const last = from + offset === solution.length - 1;
            return {
              ...prev,
              fen: applyUci(prev.fen, uci) ?? prev.fen,
              moves: [...prev.moves, uci],
              lastMove: uci,
              badge: last ? { square: uciSquares(uci).to, value: "best" } : null,
            };
          }),
        );
      });
    },
    [later],
  );

  const submit = useCallback(
    (current: Game, moves: string[], extra: { gave_up?: boolean } = {}) => {
      api
        .attemptPuzzle(current.puzzle.id, { moves_uci: moves, hint_used: current.hintUsed, mode, ...extra })
        .then((result) => {
          if (result.result === "continue" && result.reply_uci) {
            const reply = result.reply_uci;
            later(REPLY_DELAY_MS, () =>
              setGame((prev) => {
                if (!prev || prev.puzzle.id !== current.puzzle.id) return prev;
                playMove(uciSan(prev.fen, reply) ?? "", opposite(prev.puzzle.color), prev.puzzle.color);
                return {
                  ...prev,
                  status: "playing",
                  fen: applyUci(prev.fen, reply) ?? prev.fen,
                  moves: [...prev.moves, reply],
                  lastMove: reply,
                  badge: null,
                  hintShown: false,
                };
              }),
            );
            return;
          }
          finish(result);
          if (isRush) {
            rushRef.current?.onResult(result.result === "solved");
            later(result.result === "solved" ? RUSH_NEXT_SOLVED_MS : RUSH_NEXT_FAILED_MS, load);
          }
          const last = moves.at(-1);
          if (result.result === "solved") {
            later(200, () => playSound("correct"));
            setGame((prev) =>
              prev ? { ...prev, status: "solved", badge: last ? { square: uciSquares(last).to, value: "best" } : null } : prev,
            );
            return;
          }
          const solution = result.solution_uci ?? [];
          if (extra.gave_up) {
            // Сдался: решение проигрывается с текущей позиции.
            setGame((prev) => (prev ? { ...prev, status: "failed", hintShown: false, failedAt: moves.length } : prev));
            playSolution(solution, moves.length);
            return;
          }
          const prefix = moves.slice(0, -1);
          playSound("incorrect");
          if (!isRush) {
            // Как у Chess.com: неверный ход остаётся на доске со значком, решение скрыто —
            // дальше «Ещё раз», «Подсказка» или «Показать решение».
            setGame((prev) =>
              prev
                ? {
                    ...prev,
                    status: "wrong",
                    hintShown: false,
                    failedAt: prefix.length,
                    solution,
                    badge: last ? { square: uciSquares(last).to, value: "blunder" } : null,
                  }
                : prev,
            );
            return;
          }
          // Забег: неверный ход виден со значком, затем откат и верный ход стрелкой.
          setGame((prev) =>
            prev
              ? {
                  ...prev,
                  status: "failed",
                  hintShown: false,
                  failedAt: prefix.length,
                  badge: last ? { square: uciSquares(last).to, value: "blunder" } : null,
                }
              : prev,
          );
          later(WRONG_SHOW_MS, () =>
            setGame((prev) => {
              if (!prev) return prev;
              let fen = prev.puzzle.fen;
              for (const uci of prefix) fen = applyUci(fen, uci) ?? fen;
              return { ...prev, fen, moves: prefix, lastMove: prefix.at(-1) ?? null, badge: null, arrow: result.expected_uci };
            }),
          );
        })
        .catch((err) => {
          setError({ message: apiMessage(err), fallback: "checkError" });
          setGame((prev) => (prev ? startGame(prev.puzzle) : prev));
        });
    },
    [finish, isRush, later, load, mode, playSolution],
  );

  /** Повторная попытка после ошибки: ход сверяется с решением без сервера (как на сервере:
   * совпадение клеток, на последнем ходе — ещё и любой мат). */
  const checkLocally = useCallback(
    (current: Game, uci: string, san: string) => {
      const solution = current.solution!;
      const index = current.moves.length;
      const expected = solution[index];
      const { from, to } = uciSquares(uci);
      const same = expected !== undefined && uciSquares(expected).from === from && uciSquares(expected).to === to;
      const last = index === solution.length - 1;
      const played = same ? expected : uci;
      const fen = applyUci(current.fen, played) ?? current.fen;
      const moves = [...current.moves, played];
      const base = { ...current, fen, moves, lastMove: played, selected: null, hintShown: false };
      if (!same && !(last && san.endsWith("#"))) {
        playSound("incorrect");
        setGame({ ...base, status: "wrong", failedAt: index, badge: { square: to, value: "blunder" } });
        return;
      }
      if (last || moves.length >= solution.length) {
        later(200, () => playSound("correct"));
        setGame({ ...base, status: "solved", badge: { square: to, value: "best" } });
        return;
      }
      const reply = solution[moves.length];
      setGame({ ...base, status: "waiting", badge: null });
      later(REPLY_DELAY_MS, () =>
        setGame((prev) => {
          if (!prev || prev.puzzle.id !== current.puzzle.id) return prev;
          playMove(uciSan(prev.fen, reply) ?? "", opposite(prev.puzzle.color), prev.puzzle.color);
          return {
            ...prev,
            status: "playing",
            fen: applyUci(prev.fen, reply) ?? prev.fen,
            moves: [...prev.moves, reply],
            lastMove: reply,
          };
        }),
      );
    },
    [later],
  );

  /** «Ещё раз» после неверного хода: откат к позиции до него; `withHint` — сразу подсветить фигуру. */
  const retry = useCallback((withHint = false) => {
    setGame((prev) => {
      if (!prev || prev.status !== "wrong" || prev.failedAt === null) return prev;
      const prefix = prev.moves.slice(0, prev.failedAt);
      let fen = prev.puzzle.fen;
      for (const uci of prefix) fen = applyUci(fen, uci) ?? fen;
      return {
        ...prev,
        status: "playing",
        fen,
        moves: prefix,
        lastMove: prefix.at(-1) ?? prev.puzzle.last_move?.uci ?? null,
        badge: null,
        selected: null,
        hintShown: withHint,
        hintUsed: prev.hintUsed || withHint,
      };
    });
  }, []);

  /** «Показать решение» после ошибки: откат и верный ход стрелкой; полное решение — в панели. */
  const revealSolution = useCallback(() => {
    setGame((prev) => {
      if (!prev || !prev.solution || (prev.status !== "wrong" && prev.status !== "playing")) return prev;
      const at = prev.status === "wrong" && prev.failedAt !== null ? prev.failedAt : prev.moves.length;
      const prefix = prev.moves.slice(0, at);
      let fen = prev.puzzle.fen;
      for (const uci of prefix) fen = applyUci(fen, uci) ?? fen;
      return {
        ...prev,
        status: "failed",
        fen,
        moves: prefix,
        failedAt: at,
        lastMove: prefix.at(-1) ?? null,
        badge: null,
        selected: null,
        hintShown: false,
        arrow: prev.solution[at] ?? null,
      };
    });
  }, []);

  const tryMove = useCallback(
    (from: string, to: string): boolean => {
      if (!game || game.status !== "playing") return false;
      const uci = boardMoveUci(game.fen, from, to);
      if (!uci) {
        playSound("illegal");
        setGame({ ...game, selected: null });
        return false;
      }
      const san = uciSan(game.fen, uci) ?? "";
      playMove(san, game.puzzle.color, game.puzzle.color);
      const moves = [...game.moves, uci];
      if (game.solution) {
        checkLocally(game, uci, san);
        return true;
      }
      const next: Game = {
        ...game,
        status: "waiting",
        fen: applyUci(game.fen, uci) ?? game.fen,
        moves,
        lastMove: uci,
        selected: null,
        badge: null,
        hintShown: false,
      };
      setGame(next);
      submit(next, moves);
      return true;
    },
    [game, submit, checkLocally],
  );

  const onSquareClick = useCallback(
    (square: string) => {
      if (!game || game.status !== "playing") return;
      if (game.selected && game.selected !== square && tryMove(game.selected, square)) return;
      if (game.selected === square) {
        setGame({ ...game, selected: null });
        return;
      }
      const piece = pieceOn(game.fen, square);
      const own = piece !== null && (piece === piece.toUpperCase()) === (game.puzzle.color === "white");
      setGame((prev) => (prev && prev.status === "playing" ? { ...prev, selected: own ? square : null } : prev));
    },
    [game, tryMove],
  );

  const showHint = () => setGame((prev) => (prev && prev.status === "playing" ? { ...prev, hintShown: true, hintUsed: true } : prev));

  const giveUp = () => {
    if (game?.solution) {
      revealSolution();
      return;
    }
    if (!game || game.status !== "playing") return;
    const next: Game = { ...game, status: "waiting" };
    setGame(next);
    submit(next, game.moves, { gave_up: true });
  };

  // Клавиши: M — звук, N / → — следующий пазл после завершения.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "m" || event.key === "M" || event.key === "ь" || event.key === "Ь") toggleMuted();
      if (!isRush && (event.key === "n" || event.key === "ArrowRight") && (game?.status === "solved" || game?.status === "failed" || game?.status === "wrong")) load();
      if (game?.status === "wrong" && (event.key === "r" || event.key === "R" || event.key === "к" || event.key === "К")) retry();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [game?.status, isRush, load, retry]);

  if (loading && !game) return <PuzzleSkeleton />;
  if (!game) {
    return (
      <div className="flex flex-col gap-3">
        <ErrorText>{errorText(error, t)}</ErrorText>
        {counts && (
          <NoPuzzles counts={counts} mode={mode} filtered={hasFilters(filters)} seen={shown} onRestart={restart} />
        )}
      </div>
    );
  }

  const { puzzle } = game;
  const playerMove = Math.floor(game.moves.length / 2);
  const highlights: Record<string, string> = {};
  if (game.lastMove) {
    const { from, to } = uciSquares(game.lastMove);
    const color =
      game.badge?.value === "blunder" ? `${CLASS_COLORS.blunder}aa` : game.badge ? `${CLASS_COLORS.best}aa` : LAST_MOVE;
    highlights[from] = color;
    highlights[to] = color;
  }
  if (game.selected) highlights[game.selected] = SELECTED;
  if (game.hintShown && puzzle.hints[playerMove]) highlights[puzzle.hints[playerMove]] = HINT;
  const marks: BoardMarks = {
    key: `${puzzle.id}-${game.moves.length}-${game.badge?.value ?? ""}-${game.arrow ?? ""}`,
    arrows: game.arrow
      ? [{ startSquare: uciSquares(game.arrow).from, endSquare: uciSquares(game.arrow).to, color: BEST_ARROW }]
      : [],
    highlights,
    badge: game.badge,
  };
  const finished = game.status === "solved" || game.status === "failed";
  const soundLabel = muted ? t.puzzles.soundOn : t.puzzles.soundOff;

  return (
    <div className="grid gap-4 zen:fixed zen:inset-0 zen:z-30 zen:flex zen:flex-col zen:items-center zen:justify-center zen:gap-3 zen:overflow-auto zen:bg-page zen:px-3 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
      <div className="mx-auto w-full" style={focus ? FOCUS_WIDTH : BOARD_WIDTH}>
        <Board
          fen={game.fen}
          orientation={puzzle.color}
          marks={marks}
          interactive={game.status === "playing"}
          onMove={tryMove}
          onSquareClick={onSquareClick}
        />
      </div>

      {/* В режиме фокуса от панели остаётся только строка кнопок под доской. */}
      <section
        aria-label={t.puzzles.section}
        className="flex min-w-0 flex-col rounded-xl bg-panel zen:w-full zen:bg-transparent"
        style={focus ? FOCUS_WIDTH : undefined}
      >
        <header className="flex zen:hidden items-center gap-3 rounded-t-xl border-b border-line bg-sunken/60 px-4 py-3">
          {hud ? (
            <div className="min-w-0 flex-1">{hud}</div>
          ) : (
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-extrabold">
                {t.puzzles.heading}
                {!puzzle.lichess_id && <span className="max-sm:hidden">{t.puzzles.headingSuffix}</span>}
              </h2>
              {counts && (
                <p className="text-xs font-semibold text-muted">
                  {mode === "practice"
                    ? counts.library > 0 && filters.origin !== "mine"
                      ? t.puzzles.library.progress(shown)
                      : t.puzzles.practice.progress(shown, counts.total)
                    : t.puzzles.counts(counts.due, counts.new, counts.total)}
                </p>
              )}
            </div>
          )}
          {!hud && counts?.puzzle_rating != null && (
            <RatingPill value={counts.puzzle_rating} delta={finished ? (game.outcome?.rating_delta ?? null) : null} />
          )}
          {mode === "srs" && <Streak value={counts?.streak ?? 0} />}
          <button
            type="button"
            onClick={toggleMuted}
            aria-pressed={muted}
            aria-label={soundLabel}
            title={soundLabel}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-soft hover:bg-raised hover:text-ink"
          >
            <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" />
              {muted ? <path d="m16 9.5 5 5m0-5-5 5" /> : <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />}
            </svg>
          </button>
        </header>

        <div key={puzzle.id} className="cc-slide-in flex flex-1 flex-col gap-4 p-4 zen:p-0">
          {!focus && (
            <>
              <TurnBanner color={puzzle.color} status={game.status} rating={isRush ? null : puzzle.rating} />
              <CoachBubble>
                <StatusText game={game} lang={lang} mode={mode} />
              </CoachBubble>
            </>
          )}
          <ErrorText>{errorText(error, t)}</ErrorText>

          {finished && !isRush && !focus && game.outcome?.solution_san && (
            <div className="flex flex-col gap-2">
              <p className="text-sm font-semibold text-soft">{t.puzzles.solution}</p>
              <p className="flex flex-wrap gap-x-2 gap-y-1 text-[15px] font-bold">
                {game.outcome.solution_san.map((san, index) => (
                  <span key={index} className={index % 2 === 0 ? "text-ink" : "text-muted"}>
                    {san}
                  </span>
                ))}
              </p>
              {puzzle.themes.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {puzzle.themes.map((theme) => (
                    <span key={theme} className="rounded-md bg-raised px-2 py-1 text-xs font-semibold text-soft">
                      {motifName(t, theme)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {puzzle.source && !isRush && !focus && <SourceLink source={puzzle.source} color={puzzle.color} lang={lang} />}
          {puzzle.lichess_id && !isRush && !focus && (
            <a
              href={`https://lichess.org/training/${puzzle.lichess_id}`}
              target="_blank"
              rel="noreferrer"
              className="self-start text-sm font-semibold text-muted hover:text-ink hover:underline"
            >
              {t.puzzles.library.link} ↗
            </a>
          )}

          {/* На телефоне действия липнут к низу экрана, как навигация в разборе. */}
          <div className="sticky bottom-0 -mx-4 -mb-4 mt-auto flex flex-col gap-2 rounded-b-xl border-t border-line bg-panel p-4 lg:static lg:mx-0 lg:mb-0 lg:border-0 lg:p-0 lg:pt-2 zen:static zen:m-0 zen:flex-row zen:flex-wrap zen:border-0 zen:bg-transparent zen:p-0 zen:[&_button]:flex-1">
            {isRush ? (
              <Button variant="raised" onClick={giveUp} disabled={game.status !== "playing"}>
                {t.puzzles.rush.skip}
              </Button>
            ) : game.status === "wrong" ? (
              <>
                <Button size="lg" onClick={() => retry()}>
                  {t.puzzles.retry}
                </Button>
                <div className="grid grid-cols-2 gap-2 zen:contents">
                  <Button variant="raised" onClick={() => retry(true)} disabled={!puzzle.hints[playerMove]}>
                    {t.puzzles.hint}
                  </Button>
                  <Button variant="raised" onClick={revealSolution}>
                    {t.puzzles.showSolution}
                  </Button>
                </div>
                <Button variant="raised" onClick={load} disabled={loading}>
                  {loading ? t.puzzles.loading : t.puzzles.next}
                </Button>
              </>
            ) : finished ? (
              <>
                <Button size="lg" onClick={load} disabled={loading}>
                  {loading ? t.puzzles.loading : t.puzzles.next}
                </Button>
                {game.status === "failed" && game.outcome?.solution_uci && (
                  <Button
                    variant="raised"
                    onClick={() => {
                      clearTimers();
                      playSolution(game.outcome!.solution_uci!, 0);
                    }}
                  >
                    {t.puzzles.replay}
                  </Button>
                )}
              </>
            ) : (
              <div className="grid grid-cols-2 gap-2 zen:contents">
                <Button variant="raised" onClick={showHint} disabled={game.status !== "playing" || game.hintShown}>
                  {t.puzzles.hint}
                </Button>
                <Button variant="raised" onClick={giveUp} disabled={game.status !== "playing"}>
                  {t.puzzles.giveUp}
                </Button>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

function TurnBanner({ color, status, rating }: { color: Color; status: Status; rating: number | null }) {
  const { banner, difficulty } = useI18n().t.puzzles;
  const text =
    status === "solved" ? banner.solved : status === "failed" ? banner.failed : status === "wrong" ? banner.wrong : banner[color];
  const missed = status === "failed" || status === "wrong";
  const tone =
    status === "solved" ? "bg-green text-white" : missed ? "bg-danger/90 text-white" : color === "white" ? "bg-white text-[#2c2925]" : "bg-sunken text-ink";
  return (
    <div className={`flex items-center gap-2 rounded-lg px-4 py-3 text-lg font-extrabold ${tone}`}>
      {status === "solved" && <ClassBadge value="best" size={24} title={false} />}
      {missed && <ClassBadge value="blunder" size={24} title={false} />}
      <span className="flex-1">{text}</span>
      {rating !== null && <span className="text-sm font-bold opacity-70">{difficulty(rating)}</span>}
    </div>
  );
}

/** Рейтинг в пазлах; после первой попытки пазла — на сколько изменился. */
function RatingPill({ value, delta }: { value: number; delta: number | null }) {
  const { t } = useI18n();
  return (
    <div title={t.puzzles.ratingTitle} className="flex flex-col items-end leading-tight">
      <span className="text-[11px] font-bold uppercase tracking-wide text-muted">{t.puzzles.ratingLabel}</span>
      <span className="flex items-baseline gap-1.5 text-xl font-extrabold tabular-nums">
        {value}
        {delta !== null && delta !== 0 && (
          <span key={value} className={`cc-slide-in text-sm font-bold ${delta > 0 ? "text-green" : "text-danger"}`}>
            {delta > 0 ? "+" : "−"}
            {Math.abs(delta)}
          </span>
        )}
      </span>
    </div>
  );
}

const relativeFormats: Partial<Record<Lang, Intl.RelativeTimeFormat>> = {};

/** Когда снова: «через 3 дня» / «in 3 days», «завтра» / «tomorrow». */
function whenText(iso: string | null, lang: Lang): string {
  if (!iso) return "";
  const relative = (relativeFormats[lang] ??= new Intl.RelativeTimeFormat(lang, { numeric: "auto" }));
  const minutes = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
  if (minutes < 60) return relative.format(Math.max(1, minutes), "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return relative.format(hours, "hour");
  return relative.format(Math.round(hours / 24), "day");
}

function StatusText({ game, lang, mode }: { game: Game; lang: Lang; mode: PuzzleMode }) {
  const { t: dict } = useI18n();
  const t = dict.puzzles;
  const text = t.status;
  const { puzzle, outcome } = game;
  if (game.status === "intro") return <>{text.intro}</>;
  if (game.status === "wrong") {
    return (
      <>
        <span className="font-bold">{text.incorrect}</span> {text.tryAgain}
      </>
    );
  }
  if (game.status === "solved" && outcome && outcome.result === "failed") {
    // Решено со второй (и дальше) попытки: первая уже записана как ошибка.
    return (
      <>
        <span className="font-bold">{text.correct}</span> {text.solvedOnRetry}{" "}
        {mode === "srs" ? text.returns(whenText(outcome.next_review_at, lang)) : null}
      </>
    );
  }
  if (game.status === "solved" && outcome) {
    return (
      <>
        <span className="font-bold">{text.correct}</span>
        {mode === "rush" ? null : (
          <>
            {" "}
            {mode === "practice" ? t.practice.note : `${game.hintUsed ? text.withHint : text.wellDone} ${text.showAgain(whenText(outcome.next_review_at, lang))}`}
          </>
        )}
      </>
    );
  }
  if (game.status === "failed" && outcome) {
    const san = game.failedAt !== null ? outcome.solution_san?.[game.failedAt] : null;
    return (
      <>
        <span className="font-bold">{text.incorrect}</span>{" "}
        {san ? (
          <>
            {text.correctMove} <span className="font-bold">{san}</span> {text.correctMoveAfter}{" "}
          </>
        ) : null}
        {mode === "srs"
          ? text.returns(whenText(outcome.next_review_at, lang))
          : mode === "practice"
            ? puzzle.lichess_id
              ? t.library.failedNote
              : t.practice.note
            : null}
      </>
    );
  }
  if (game.status === "waiting") return <>{text.checking}</>;
  const total = puzzle.player_moves;
  const done = Math.floor(game.moves.length / 2);
  if (done > 0) return <>{text.keepGoing(done + 1, total)}</>;
  return (
    <>
      {puzzle.lichess_id ? t.library.task(total) : text.task(total)}
      {mode === "srs" && (puzzle.box > 0 || puzzle.attempts > 0) ? text.repeat : ""}
    </>
  );
}

function SourceLink({ source, color, lang }: { source: NonNullable<Puzzle["source"]>; color: Color; lang: Lang }) {
  const { t } = useI18n();
  const value: ClassKey = displayClass(source);
  const number = `${source.fullmove}${color === "white" ? "." : "…"}`;
  return (
    <Link
      href={`/games/${source.game_id}?ply=${source.ply}`}
      className="flex items-center gap-2 rounded-lg bg-raised/60 px-3 py-2.5 text-sm text-soft hover:bg-raised hover:text-ink"
    >
      <ClassBadge value={value} size={20} />
      <span className="min-w-0 flex-1">
        {t.puzzles.source.fromGame} <span className="font-bold text-ink">{source.opponent}</span>
        {source.played_at && <>, {formatDate(source.played_at, lang)}</>}: {t.puzzles.source.played}{" "}
        <span className="font-bold text-ink">
          {number} {source.san}
        </span>{" "}
        ({classLabel(t, value).toLowerCase()})
      </span>
      <span aria-hidden className="text-muted">
        →
      </span>
    </Link>
  );
}

function Streak({ value }: { value: number }) {
  const { t } = useI18n();
  return (
    <div
      title={t.puzzles.streak}
      aria-label={t.puzzles.streakLabel(value)}
      className="flex h-9 items-center gap-1 rounded-lg bg-raised px-2.5 text-sm font-extrabold"
    >
      <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill={value > 0 ? "#f59a4c" : "var(--muted)"}>
        <path d="M12 2c1 3.5 5 5.5 5 11a5 5 0 0 1-10 0c0-2.2 1-3.8 2-5 .2 1.7 1 2.8 2 3 0-3.5-.5-6 1-9z" />
      </svg>
      {value}
    </div>
  );
}

function NoPuzzles({
  counts,
  mode,
  filtered,
  seen,
  onRestart,
}: {
  counts: PuzzleCounts;
  mode: PuzzleMode;
  filtered: boolean;
  seen: number;
  onRestart: () => void;
}) {
  const { t, lang } = useI18n();
  const box = "flex flex-col items-center gap-2 rounded-xl bg-panel px-6 py-12 text-center";
  if (counts.total === 0 && counts.library === 0 && filtered) {
    return (
      <div className={box}>
        <p className="text-lg font-bold">{t.puzzles.practice.noMatchTitle}</p>
        <p className="max-w-md text-soft">{t.puzzles.practice.noMatchText}</p>
      </div>
    );
  }
  if (counts.total === 0 && counts.library === 0) {
    return (
      <div className={box}>
        <p className="text-lg font-bold">{t.puzzles.empty.title}</p>
        <p className="max-w-md text-soft">
          {t.puzzles.empty.text}{" "}
          <Link href="/games" className="font-bold text-green hover:underline">
            {t.puzzles.empty.link}
          </Link>
          .
        </p>
      </div>
    );
  }
  if (mode !== "srs") {
    return (
      <div className={box}>
        <ClassBadge value="best" size={40} />
        <p className="text-lg font-bold">{t.puzzles.practice.doneTitle}</p>
        <p className="text-soft">{t.puzzles.practice.doneText(seen)}</p>
        <Button className="mt-2" onClick={onRestart}>
          {t.puzzles.practice.again}
        </Button>
      </div>
    );
  }
  return (
    <div className={box}>
      <ClassBadge value="best" size={40} />
      <p className="text-lg font-bold">{t.puzzles.done.title}</p>
      <p className="text-soft">{t.puzzles.done.text(whenText(counts.next_review_at, lang), counts.streak)}</p>
    </div>
  );
}

export function PuzzleSkeleton() {
  return (
    <div aria-busy className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
      <div className="mx-auto aspect-square w-full animate-pulse rounded bg-raised/50" style={BOARD_WIDTH} />
      <div className="h-96 animate-pulse rounded-xl bg-panel" />
    </div>
  );
}
