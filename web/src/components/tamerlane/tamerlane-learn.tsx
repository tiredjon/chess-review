"use client";

// Обучение /play/tamerlane/learn: 17 уроков на настоящей доске. В большинстве — задание:
// сделать ход (взять пешку, поменять шаха, поставить мат). Верный ход применяется, неверный — подсказка.
import Link from "next/link";
import { useMemo, useState } from "react";
import { useI18n } from "@/lib/i18n/use-i18n";
import { applyMove, colorOf, legalMoves, outcome, type Move, type State } from "@/lib/tamerlane/engine";
import { goalReached, LESSONS } from "@/lib/tamerlane/lessons";
import { Button } from "../ui";
import { describePiece, TamerlaneBoard } from "./board";

const LINK_BASE = "inline-flex items-center justify-center gap-2 rounded-lg font-bold transition-[transform,box-shadow] active:translate-y-[2px] active:shadow-none ";
const PROGRESS_KEY = "chess-review:tamerlane:learn";
const EMPTY = new Set<number>();
const BOARD_WIDTH = { maxWidth: "min(100%, calc((100dvh - 7rem) * 1.3))" };

function readStep(): number {
  try {
    const value = Number(localStorage.getItem(PROGRESS_KEY));
    return Number.isInteger(value) && value >= 0 && value < LESSONS.length ? value : 0;
  } catch {
    return 0;
  }
}

export function TamerlaneLearn() {
  const [step, setStep] = useState(readStep);
  const go = (next: number) => {
    setStep(next);
    try {
      localStorage.setItem(PROGRESS_KEY, String(next));
    } catch {
      // Прогресс не сохраняется — не страшно.
    }
    window.scrollTo({ top: 0 });
  };
  return <LessonView key={step} index={step} onGo={go} />;
}

function LessonView({ index, onGo }: { index: number; onGo: (step: number) => void }) {
  const { t } = useI18n();
  const lesson = LESSONS[index];
  const text = t.tamerlane.learn.lessons[index];
  const [state, setState] = useState(lesson.state);
  const [selected, setSelected] = useState<number | null>(null);
  const [solved, setSolved] = useState(false);
  const [wrong, setWrong] = useState(false);
  const [last, setLast] = useState<Move | null>(null);

  const explore = lesson.goal.kind === "explore";
  const legal = useMemo(() => legalMoves(state), [state]);
  const fromSelected = selected === null ? [] : legal.filter((move) => move.from === selected);
  const targets = new Set(fromSelected.filter((move) => !move.swap).map((move) => move.to));
  const swapTargets = new Set(fromSelected.filter((move) => move.swap).map((move) => move.to));
  const marks = useMemo(() => {
    if (solved) return EMPTY;
    const goal = lesson.goal;
    return goal.kind === "capture" || goal.kind === "reach" ? new Set([goal.sq]) : EMPTY;
  }, [lesson, solved]);

  const onSquare = (square: number) => {
    if (solved) return;
    const piece = state.board[square];
    if (!explore && selected !== null) {
      const move = fromSelected.find((candidate) => candidate.to === square && (swapTargets.has(square) ? candidate.swap : !candidate.swap));
      if (move) {
        const after = applyMove(state, move);
        setSelected(null);
        if (goalReached(lesson.goal, state, move, after)) {
          setState(after);
          setLast(move);
          setSolved(true);
          setWrong(false);
        } else {
          setWrong(true);
        }
        return;
      }
    }
    setWrong(false);
    // В режиме знакомства можно смотреть ходы и чужих фигур: ход считается для стороны, которой принадлежит фигура.
    setSelected(piece && (explore || colorOf(piece) === state.turn) && square !== selected ? square : null);
  };

  // Ходы выбранной фигуры в знакомстве: считаем за её цвет, не меняя позицию.
  const exploreMoves = useMemo(() => {
    if (!explore || selected === null || !state.board[selected]) return null;
    const mover: State = { ...state, turn: colorOf(state.board[selected]) };
    return legalMoves(mover).filter((move) => move.from === selected && !move.swap);
  }, [explore, selected, state]);
  const shownTargets = explore ? new Set((exploreMoves ?? []).map((move) => move.to)) : targets;

  const info = selected !== null && state.board[selected] ? describePiece(t, state.board[selected]) : null;
  const goalKind = lesson.goal.kind;
  const finished = solved && goalKind === "mate" ? outcome(state) : null;
  const wrongText = goalKind === "swap" ? t.tamerlane.learn.wrongSwap : goalKind === "mate" ? t.tamerlane.learn.wrongMate : t.tamerlane.learn.wrong;
  const total = LESSONS.length;
  const lastLesson = index === total - 1;
  const canNext = (explore || solved) && !lastLesson;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
      <div className="mx-auto w-full" style={BOARD_WIDTH}>
        <TamerlaneBoard
          board={state.board}
          orientation="w"
          selected={selected}
          targets={shownTargets}
          swapTargets={swapTargets}
          lastMove={last}
          checkSquare={-1}
          marks={marks}
          onSquare={onSquare}
        />
      </div>

      <section className="flex min-w-0 flex-col rounded-xl bg-panel lg:h-0 lg:min-h-[max(100%,calc(100dvh-2rem))]">
        <header className="rounded-t-xl border-b border-line bg-sunken/60 px-4 py-3">
          <p className="text-xs font-semibold text-muted">{t.tamerlane.learn.step(index + 1, total)}</p>
          <h1 className="text-lg font-extrabold">{text.title}</h1>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuemin={1} aria-valuemax={total} aria-valuenow={index + 1}>
            <div className="h-full rounded-full bg-green" style={{ width: `${((index + 1) / total) * 100}%` }} />
          </div>
        </header>

        <div className="flex flex-col gap-3 p-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
          <p className="text-sm text-soft">{text.text}</p>
          {text.task && (
            <div className="rounded-lg bg-raised/40 px-3 py-2">
              <p className="text-xs font-bold text-muted">{t.tamerlane.learn.task}</p>
              <p className="text-sm font-extrabold text-ink">{text.task}</p>
            </div>
          )}
          {explore && !lastLesson && <p className="text-xs text-muted">{t.tamerlane.learn.explore}</p>}
          {info && (
            <div className="rounded-lg bg-raised/40 px-3 py-2">
              <p className="text-sm font-extrabold text-ink">{info.name}</p>
              <p className="text-xs text-muted">{info.move}</p>
            </div>
          )}
          {wrong && !solved && (
            <p role="alert" className="text-sm font-semibold text-danger">
              {wrongText}
            </p>
          )}
          {solved && (
            <p role="status" className="text-sm font-extrabold text-green">
              {t.tamerlane.learn.done}
              {finished?.over && finished.reason && ` ${t.tamerlane.result.reasons[finished.reason]}.`}
            </p>
          )}
        </div>

        <div className="sticky bottom-0 flex flex-col gap-2 rounded-b-xl border-t border-line bg-panel p-4 lg:static">
          {lastLesson ? (
            <>
              <Link href="/play/tamerlane" className={`${LINK_BASE} min-h-14 bg-green px-6 text-xl text-white shadow-[0_4px_0_0_var(--green-edge)] hover:bg-green-hover`}>
                {t.tamerlane.learn.toBot}
              </Link>
              <Button variant="raised" size="sm" onClick={() => onGo(0)}>
                {t.tamerlane.learn.again}
              </Button>
            </>
          ) : (
            <Button size="lg" disabled={!canNext} onClick={() => onGo(index + 1)}>
              {t.tamerlane.learn.next}
            </Button>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="raised" size="sm" disabled={index === 0} onClick={() => onGo(index - 1)}>
              {t.tamerlane.learn.back}
            </Button>
            <Link href="/play/tamerlane" className={`${LINK_BASE} min-h-9 bg-raised px-3 text-sm text-soft shadow-[0_3px_0_0_rgba(0,0,0,0.35)] hover:bg-raised-hover hover:text-ink`}>
              {t.tamerlane.title}
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
