"use client";

// «Ход мастера»: ученик играет за победителя партии из книги и угадывает его ходы в миттельшпиле.
// Совпал с ходом партии — сразу «как мастер»; иначе движок (`./engine-eval`) сравнивает позиции
// после обоих ходов, ход ученика виден со значком и откатывается, ход мастера идёт стрелкой
// и анимацией. После каждого хода — комментарий автора книги. Ответ соперника — сам, по «Дальше».
// Итог (`./scoring`) пишется в `POST /middlegames/attempts` один раз.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { applyUci, boardMoveUci, pieceOn, uciSan, uciSquares } from "@/lib/chess";
import { CLASS_COLORS, type ClassKey } from "@/lib/classes";
import { useI18n } from "@/lib/i18n/use-i18n";
import { middlegamesApi, type MasterExercise, type MiddlegameProgress } from "@/lib/middlegames-api";
import { playMove, playSound, preloadSounds } from "@/lib/sounds";
import type { Color } from "@/lib/types";
import { Board, type BoardMarks } from "../review/board";
import { ClassBadge } from "../review/class-badge";
import { Figurine } from "../review/move-list";
import { CoachBubble } from "../review/summary";
import { Button, ErrorText } from "../ui";
import { positionWin } from "./engine-eval";
import { guessVerdict, totalScore, type GuessVerdict } from "./scoring";

const REVERT_MS = 900;
const REPLY_MS = 450;
const BOARD_WIDTH = { maxWidth: "min(100%, calc(100dvh - 6rem))" };
const LAST_MOVE = "rgba(247, 214, 92, 0.6)";
const SELECTED = "rgba(127, 176, 74, 0.6)";
const MASTER_ARROW = "rgba(127, 176, 74, 0.9)";

const VERDICT_BADGE: Record<GuessVerdict, ClassKey | null> = {
  master: "best",
  equal: "excellent",
  good: "good",
  weak: "mistake",
  unknown: null,
};

type Guess = {
  /** Индекс хода ученика в `exercise.moves`. */
  index: number;
  played: string;
  playedSan: string;
  verdict: GuessVerdict;
  /** Потеря win% относительно хода мастера (округлённая); null — нет оценки или совпало. */
  loss: number | null;
};

// guess — ждём ход; checking — движок сравнивает; reveal — вердикт и комментарий; reply — ответ
// соперника анимацией; done — итог.
type Phase = "guess" | "checking" | "reveal" | "reply" | "done";

type State = {
  /** Индекс текущего хода ученика в `exercise.moves`. */
  index: number;
  phase: Phase;
  fen: string;
  lastMove: string | null;
  selected: string | null;
  badge: { square: string; value: ClassKey } | null;
  arrow: string | null;
  guesses: Guess[];
};

function initial(exercise: MasterExercise): State {
  return { index: 0, phase: "guess", fen: exercise.fen, lastMove: null, selected: null, badge: null, arrow: null, guesses: [] };
}

/** Позиция перед ходом `index` (все ходы партии до него сыграны). */
function fenBefore(exercise: MasterExercise, index: number): string {
  return exercise.moves.slice(0, index).reduce((fen, move) => applyUci(fen, move.uci) ?? fen, exercise.fen);
}

export function MasterPlay({
  exercise,
  onBack,
  onNext,
  onRecorded,
}: {
  exercise: MasterExercise;
  onBack: () => void;
  onNext: (() => void) | null;
  onRecorded?: (progress: MiddlegameProgress) => void;
}) {
  const [round, setRound] = useState(0);
  return (
    <Round
      key={round}
      exercise={exercise}
      onAgain={() => setRound((n) => n + 1)}
      onBack={onBack}
      onNext={onNext}
      onRecorded={onRecorded}
    />
  );
}

function Round({
  exercise,
  onAgain,
  onBack,
  onNext,
  onRecorded,
}: {
  exercise: MasterExercise;
  onAgain: () => void;
  onBack: () => void;
  onNext: (() => void) | null;
  onRecorded?: (progress: MiddlegameProgress) => void;
}) {
  const { t } = useI18n();
  const m = t.middlegames.master;
  const color: Color = exercise.color;
  const opponent: Color = color === "white" ? "black" : "white";
  const [state, setState] = useState<State>(() => initial(exercise));
  const [saveError, setSaveError] = useState<string | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const later = useCallback((ms: number, action: () => void) => {
    timers.current.push(setTimeout(action, ms));
  }, []);
  useEffect(
    () => () => {
      timers.current.forEach(clearTimeout);
      timers.current = [];
    },
    [],
  );
  useEffect(preloadSounds, []);

  const studentIndexes = useMemo(
    () => exercise.moves.flatMap((move, index) => (move.student ? [index] : [])),
    [exercise.moves],
  );
  const total = studentIndexes.length;
  const current = state.guesses.find((guess) => guess.index === state.index) ?? null;
  const score = totalScore(state.guesses.map((guess) => guess.verdict));

  /** Ход мастера после чужого хода ученика: откат и ход партии анимацией со стрелкой. */
  const showMaster = useCallback(
    (index: number) => {
      const before = fenBefore(exercise, index);
      const move = exercise.moves[index];
      setState((prev) => ({ ...prev, fen: before, lastMove: null, badge: null }));
      later(300, () => {
        playMove(move.san, color, color);
        setState((prev) => ({ ...prev, fen: applyUci(before, move.uci) ?? prev.fen, lastMove: move.uci, arrow: move.uci }));
      });
    },
    [color, exercise, later],
  );

  const judge = useCallback(
    async (index: number, uci: string, san: string) => {
      const before = fenBefore(exercise, index);
      const move = exercise.moves[index];
      const exact = uci === move.uci;
      let loss: number | null = null;
      if (!exact) {
        const [mine, theirs] = await Promise.all([
          positionWin(applyUci(before, uci) ?? before, color),
          positionWin(applyUci(before, move.uci) ?? before, color),
        ]);
        loss = mine === null || theirs === null ? null : Math.max(0, Math.round(theirs - mine));
      }
      const verdict = guessVerdict(exact, loss);
      const badge = VERDICT_BADGE[verdict];
      setState((prev) => ({
        ...prev,
        phase: "reveal",
        badge: badge ? { square: uciSquares(uci).to, value: badge } : null,
        guesses: [...prev.guesses, { index, played: uci, playedSan: san, verdict, loss: exact ? null : loss }],
      }));
      if (exact) {
        later(150, () => playSound("correct"));
        return;
      }
      playSound(verdict === "weak" ? "incorrect" : "correct");
      later(REVERT_MS, () => showMaster(index));
    },
    [color, exercise, later, showMaster],
  );

  const tryMove = useCallback(
    (from: string, to: string): boolean => {
      if (state.phase !== "guess") return false;
      const uci = boardMoveUci(state.fen, from, to);
      if (!uci) {
        playSound("illegal");
        setState((prev) => ({ ...prev, selected: null }));
        return false;
      }
      const san = uciSan(state.fen, uci) ?? uci;
      playMove(san, color, color);
      setState((prev) => ({
        ...prev,
        phase: "checking",
        fen: applyUci(prev.fen, uci) ?? prev.fen,
        lastMove: uci,
        selected: null,
        arrow: null,
        badge: null,
      }));
      void judge(state.index, uci, san);
      return true;
    },
    [color, judge, state.fen, state.index, state.phase],
  );

  const onSquareClick = useCallback(
    (square: string) => {
      if (state.phase !== "guess") return;
      if (state.selected && state.selected !== square && tryMove(state.selected, square)) return;
      const piece = pieceOn(state.fen, square);
      const own = piece !== null && (piece === piece.toUpperCase()) === (color === "white");
      setState((prev) => ({ ...prev, selected: own && square !== prev.selected ? square : null }));
    },
    [color, state.fen, state.phase, state.selected, tryMove],
  );

  /** «Дальше»: ответ соперника (если есть) и следующий ход ученика, либо итог. */
  const proceed = useCallback(() => {
    const nextStudent = studentIndexes.find((index) => index > state.index);
    if (nextStudent === undefined) {
      setState((prev) => ({ ...prev, phase: "done", arrow: null }));
      return;
    }
    const after = fenBefore(exercise, state.index + 1);
    setState((prev) => ({ ...prev, fen: after, lastMove: exercise.moves[state.index].uci, arrow: null, badge: null, phase: "reply" }));
    const replies = exercise.moves.slice(state.index + 1, nextStudent);
    replies.forEach((reply, offset) => {
      later(REPLY_MS * (offset + 1), () => {
        playMove(reply.san, opponent, color);
        setState((prev) => ({ ...prev, fen: applyUci(prev.fen, reply.uci) ?? prev.fen, lastMove: reply.uci }));
      });
    });
    later(REPLY_MS * (replies.length + 1), () => setState((prev) => ({ ...prev, index: nextStudent, phase: "guess" })));
  }, [color, exercise, later, opponent, state.index, studentIndexes]);

  // Итог — один раз.
  const recorded = useRef(false);
  const finished = state.phase === "done";
  useEffect(() => {
    if (!finished || recorded.current) return;
    recorded.current = true;
    const plies = exercise.moves.length;
    middlegamesApi
      .attempt({ source: "master", key: exercise.key, success: score.passed, score: score.score, max_score: score.max, plies })
      .then((progress) => onRecorded?.(progress))
      .catch((error: unknown) => setSaveError(error instanceof ApiError ? error.message : m.saveError));
  }, [finished, exercise, score.passed, score.score, score.max, onRecorded, m.saveError]);

  // Клавиши: Enter / → — «Дальше».
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target instanceof HTMLElement && ["INPUT", "TEXTAREA", "BUTTON"].includes(event.target.tagName)) return;
      if ((event.key === "Enter" || event.key === "ArrowRight") && state.phase === "reveal") proceed();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [proceed, state.phase]);

  const marks = boardMarks(state);
  const share = score.share === null ? 0 : Math.round(score.share * 100);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="mx-auto w-full" style={BOARD_WIDTH}>
        <Board fen={state.fen} orientation={color} marks={marks} interactive={state.phase === "guess"} onMove={tryMove} onSquareClick={onSquareClick} />
      </div>

      <section aria-label={t.middlegames.tabs.master} className="flex min-w-0 flex-col rounded-xl bg-panel">
        <header className="flex flex-col gap-1 rounded-t-xl border-b border-line bg-sunken/60 px-4 py-3">
          <h2 className="truncate text-lg font-extrabold">
            {t.middlegames.vs(exercise.white, exercise.black)}
            {exercise.year ? <span className="font-semibold text-muted"> · {exercise.year}</span> : null}
          </h2>
          <p className="truncate text-xs font-semibold text-muted">
            {[exercise.event, exercise.opening, exercise.book ? m.book(exercise.book) : null].filter(Boolean).join(" · ")}
          </p>
        </header>

        <div className="flex flex-1 flex-col gap-4 p-4">
          <Banner color={color} verdict={state.phase === "reveal" || state.phase === "done" ? (current?.verdict ?? null) : null} />

          <div className="flex items-center gap-3">
            <span className="text-xs font-bold tracking-wide text-muted uppercase">{m.progress(state.phase === "done" ? total : studentIndexes.indexOf(state.index) + 1, total)}</span>
            <span className="flex flex-1 gap-1" aria-hidden>
              {studentIndexes.map((index) => {
                const guess = state.guesses.find((g) => g.index === index);
                const badge = guess ? VERDICT_BADGE[guess.verdict] : null;
                return (
                  <span
                    key={index}
                    className="h-1.5 flex-1 rounded-full bg-sunken"
                    style={guess ? { background: badge ? CLASS_COLORS[badge] : "var(--muted)" } : undefined}
                  />
                );
              })}
            </span>
            <span className="text-xs font-semibold text-soft tabular-nums">{m.score(score.score, score.max)}</span>
          </div>

          {state.phase === "done" ? (
            <CoachBubble>
              <span className="font-bold">{score.passed ? m.done.passed : m.done.failed}</span> {m.done.text(score.score, score.max, share)}
            </CoachBubble>
          ) : state.phase === "reveal" && current ? (
            <Reveal exercise={exercise} guess={current} color={color} />
          ) : (
            <CoachBubble busy={state.phase === "checking"}>
              {state.phase === "checking" ? m.checking : state.index === studentIndexes[0] ? m.task : m.taskNext}
            </CoachBubble>
          )}

          {state.phase === "guess" && state.index === studentIndexes[0] && exercise.intro_san.length > 0 && (
            <IntroLine sans={exercise.intro_san} />
          )}

          {state.phase === "done" && <GuessList exercise={exercise} guesses={state.guesses} color={color} />}

          <ErrorText>{saveError}</ErrorText>

          <div className="sticky bottom-0 -mx-4 -mb-4 mt-auto flex flex-col gap-2 rounded-b-xl border-t border-line bg-panel p-4 lg:static lg:mx-0 lg:mb-0 lg:border-0 lg:p-0 lg:pt-2">
            {state.phase === "done" ? (
              <>
                <div className={`grid gap-2 ${onNext ? "grid-cols-2" : ""}`}>
                  <Button onClick={onAgain} autoFocus>
                    {m.done.again}
                  </Button>
                  {onNext && (
                    <Button variant="raised" onClick={onNext}>
                      {m.done.next}
                    </Button>
                  )}
                </div>
                <Button variant="raised" size="sm" onClick={onBack}>
                  {t.middlegames.back}
                </Button>
              </>
            ) : (
              <Button size="lg" onClick={proceed} disabled={state.phase !== "reveal"}>
                {m.continue}
              </Button>
            )}
          </div>
        </div>
      </section>
    </div>
  );

  function boardMarks(s: State): BoardMarks {
    const highlights: Record<string, string> = {};
    if (s.lastMove) {
      const { from, to } = uciSquares(s.lastMove);
      const color = s.badge ? `${CLASS_COLORS[s.badge.value]}aa` : LAST_MOVE;
      highlights[from] = color;
      highlights[to] = color;
    }
    if (s.selected) highlights[s.selected] = SELECTED;
    return {
      key: `${s.index}-${s.fen}-${s.badge?.value ?? ""}-${s.arrow ?? ""}`,
      arrows: s.arrow ? [{ startSquare: uciSquares(s.arrow).from, endSquare: uciSquares(s.arrow).to, color: MASTER_ARROW }] : [],
      highlights,
      badge: s.badge,
    };
  }
}

function Banner({ color, verdict }: { color: Color; verdict: GuessVerdict | null }) {
  const { t } = useI18n();
  const m = t.middlegames.master;
  const badge = verdict ? VERDICT_BADGE[verdict] : null;
  const tone =
    verdict === "master" || verdict === "equal" || verdict === "good"
      ? "bg-green text-white"
      : verdict === "weak"
        ? "bg-[#f59a4c] text-white"
        : verdict === "unknown"
          ? "bg-raised text-ink"
          : color === "white"
            ? "bg-white text-[#2c2925]"
            : "bg-sunken text-ink";
  return (
    <div className={`flex items-center gap-2 rounded-lg px-4 py-3 text-lg font-extrabold ${tone}`}>
      {badge && <ClassBadge value={badge} size={24} title={false} />}
      {verdict ? m.verdict[verdict] : t.middlegames.side[color]}
    </div>
  );
}

function Reveal({ exercise, guess, color }: { exercise: MasterExercise; guess: Guess; color: Color }) {
  const { t } = useI18n();
  const m = t.middlegames.master;
  const move = exercise.moves[guess.index];
  const text =
    guess.verdict === "good" || guess.verdict === "weak" ? m.verdictText[guess.verdict](guess.loss ?? 0) : m.verdictText[guess.verdict];
  return (
    <div className="flex flex-col gap-3">
      <CoachBubble>
        {text}{" "}
        {guess.verdict !== "master" && (
          <>
            {m.masterPlayed}{" "}
            <span className="font-bold">
              <Figurine san={move.san} color={color} />
            </span>
            .
          </>
        )}
      </CoachBubble>
      <figure className="rounded-lg bg-sunken/50 p-3">
        <figcaption className="text-xs font-bold tracking-wide text-muted uppercase">
          {m.comment(exercise.annotator)} <span className="font-semibold normal-case">· {m.commentNote}</span>
        </figcaption>
        <blockquote lang="en" className="mt-1.5 text-sm leading-relaxed text-soft">
          {move.comment || <span className="italic">{m.noComment}</span>}
        </blockquote>
      </figure>
    </div>
  );
}

function GuessList({ exercise, guesses, color }: { exercise: MasterExercise; guesses: Guess[]; color: Color }) {
  const { t } = useI18n();
  const m = t.middlegames.master;
  return (
    <ol className="flex flex-col gap-1.5 text-sm">
      {guesses.map((guess) => {
        const move = exercise.moves[guess.index];
        const badge = VERDICT_BADGE[guess.verdict];
        const number = Math.floor((move.ply - 1) / 2) + 1;
        return (
          <li key={guess.index} className="flex items-center gap-2 rounded-md bg-sunken/40 px-2.5 py-1.5">
            <span className="w-10 shrink-0 font-semibold text-muted tabular-nums">
              {number}
              {color === "white" ? "." : "…"}
            </span>
            <span className="font-bold">
              <Figurine san={move.san} color={color} />
            </span>
            {guess.verdict !== "master" && (
              <span className="text-xs text-muted">
                {m.yourMove} <Figurine san={guess.playedSan} color={color} />
              </span>
            )}
            <span className="ml-auto flex items-center gap-1.5 text-xs font-semibold text-soft">
              {badge && <ClassBadge value={badge} size={16} title={false} />}
              {m.verdict[guess.verdict]}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Ходы партии до старта (последние): «… 12. Nf3 O-O». */
function IntroLine({ sans }: { sans: string[] }) {
  const { t } = useI18n();
  const shown = sans.slice(-10);
  const offset = sans.length - shown.length;
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-bold tracking-wide text-muted uppercase">{t.middlegames.master.intro}</span>
      <p className="flex flex-wrap items-center gap-x-1 text-sm font-bold text-soft">
        {offset > 0 && <span className="text-muted">…</span>}
        {shown.map((san, i) => {
          const ply = offset + i;
          const white = ply % 2 === 0;
          return (
            <span key={ply} className="whitespace-nowrap">
              {(white || i === 0) && (
                <span className="mr-0.5 font-semibold text-muted">
                  {Math.floor(ply / 2) + 1}
                  {white ? "." : "…"}
                </span>
              )}
              <Figurine san={san} color={white ? "white" : "black"} />
            </span>
          );
        })}
      </p>
    </div>
  );
}
