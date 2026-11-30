"use client";

// Доигрывание своей ошибки в миттельшпиле: BotGame со `startFen` против бота 2800. Движок
// (`./engine-eval`) оценивает стартовую позицию (цель и порог — `./scoring`) и позицию после
// каждого хода человека (плашка «Ваши шансы»). После `playMoves` своих ходов — итог по оценке
// последней позиции; при провале — ход с наибольшей потерей. Попытка пишется один раз.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { useI18n } from "@/lib/i18n/use-i18n";
import { middlegamesApi, type MiddlegamePosition, type MiddlegameProgress } from "@/lib/middlegames-api";
import type { Color } from "@/lib/types";
import { humanPlies } from "../endgames/goal";
import { BotGame } from "../play/bot-game";
import { replay, startOf } from "../play/game";
import type { BotGameVerdict, GameResult } from "../play/types";
import { CoachBubble } from "../review/summary";
import { Button } from "../ui";
import { useWins, type WinState } from "./engine-eval";
import { evaluatePlay, goalFor, keepThreshold, worstMove, type RulesEnd } from "./scoring";

const BOT_ELO = 2800;
const ATTEMPT_STORAGE = "chess-review:middlegames:attempt";

const newAttemptId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function readAttempt(storage: string): string {
  try {
    const saved = sessionStorage.getItem(storage);
    if (saved) return saved;
  } catch {
    // Хранилище недоступно — новая попытка.
  }
  return newAttemptId();
}

function writeAttempt(storage: string, id: string) {
  try {
    sessionStorage.setItem(storage, id);
  } catch {
    // Хранилище недоступно — партия не переживёт перезагрузку.
  }
}

export function MinePlay({
  position,
  playMoves,
  onBack,
  onNext,
  onRecorded,
}: {
  position: MiddlegamePosition;
  playMoves: number;
  onBack: () => void;
  onNext: (() => void) | null;
  onRecorded?: (progress: MiddlegameProgress) => void;
}) {
  const storage = `${ATTEMPT_STORAGE}:${position.key}`;
  const [attempt, setAttempt] = useState(() => readAttempt(storage));
  useEffect(() => writeAttempt(storage, attempt), [storage, attempt]);
  return (
    <Attempt
      key={attempt}
      attempt={attempt}
      position={position}
      playMoves={playMoves}
      onAgain={() => setAttempt(newAttemptId())}
      onBack={onBack}
      onNext={onNext}
      onRecorded={onRecorded}
    />
  );
}

function Attempt({
  attempt,
  position,
  playMoves,
  onAgain,
  onBack,
  onNext,
  onRecorded,
}: {
  attempt: string;
  position: MiddlegamePosition;
  playMoves: number;
  onAgain: () => void;
  onBack: () => void;
  onNext: (() => void) | null;
  onRecorded?: (progress: MiddlegameProgress) => void;
}) {
  const { t } = useI18n();
  const g = t.middlegames.mine;
  const start = useMemo(() => startOf(position.fen), [position.fen]);
  const human: Color = start.turn;

  const [history, setHistory] = useState<readonly string[]>([]);
  const [end, setEnd] = useState<RulesEnd | null>(null);
  const [focus, setFocus] = useState<{ ply: number; key: number } | null>(null);
  const [showHint, setShowHint] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const game = useMemo(() => replay(history, position.fen), [history, position.fen]);
  const own = useMemo(
    () => humanPlies(human, start.turn, game.moves.length).slice(0, playMoves),
    [human, start.turn, game.moves.length, playMoves],
  );
  const ownFens = useMemo(() => own.map((after) => game.fens[after]), [own, game.fens]);
  const targets = useMemo(() => [position.fen, ...ownFens], [position.fen, ownFens]);
  const winOf = useWins(targets, human);

  // Цель — по оценке движка; не оценил — по win% разбора.
  const startState: WinState = winOf(position.fen);
  const startWin = startState === undefined ? undefined : (startState ?? position.win_before);
  const goal = startWin === undefined ? undefined : goalFor(startWin);
  const threshold = goal ? keepThreshold(goal, startWin!) : null;
  const wins = ownFens.map((fen) => winOf(fen));

  const finalState = own.length >= playMoves ? wins[playMoves - 1] : undefined;
  const status =
    goal && threshold !== null
      ? evaluatePlay({
          goal,
          threshold,
          human,
          humanMoves: own.length,
          playMoves,
          finalWin: finalState ?? undefined,
          end,
        })
      : null;
  const evalFailed = finalState === null && !end;
  const finished = status?.state === "success" || status?.state === "failure";

  const known = wins.map((win) => (win === null ? undefined : win));
  const worst = status?.state === "failure" && startWin !== undefined ? worstMove(startWin, known) : null;
  const worstAfter = worst ? own[worst.index] : null;

  // Попытка — один раз.
  const recorded = useRef(false);
  const success = status?.state === "success";
  const plies = game.moves.length;
  useEffect(() => {
    if (!finished || !goal || recorded.current) return;
    recorded.current = true;
    middlegamesApi
      .attempt({ source: "game", key: position.key, goal, success, plies })
      .then((progress) => onRecorded?.(progress))
      .catch((error: unknown) => setSaveError(error instanceof ApiError ? error.message : g.saveError));
  }, [finished, goal, success, plies, position.key, onRecorded, g.saveError]);

  const onFinished = useCallback((result: GameResult) => {
    if (result.reason !== "timeout") setEnd({ reason: result.reason, winner: result.winner });
  }, []);

  const moveLabel = (after: number) => {
    const index = after - 1;
    const offset = start.turn === "black" ? 1 : 0;
    const number = start.fullmove + Math.floor((index + offset) / 2);
    const white = (index + offset) % 2 === 0;
    return `${number}${white ? "." : "…"} ${game.sans[index] ?? ""}`;
  };

  const actions = (
    <div className="flex flex-col gap-2">
      <div className={`grid gap-2 ${onNext ? "grid-cols-2" : ""}`}>
        <Button onClick={onAgain} autoFocus>
          {g.again}
        </Button>
        {onNext && (
          <Button variant="raised" onClick={onNext}>
            {g.next}
          </Button>
        )}
      </div>
      <Button variant="raised" size="sm" onClick={onBack}>
        {t.middlegames.back}
      </Button>
    </div>
  );

  let verdict: BotGameVerdict | null = null;
  if (goal === null) verdict = { tone: "neutral", text: g.nothingToTrain, actions };
  else if (status?.state === "success") verdict = { tone: "success", text: g.success[status.reason], actions };
  else if (status?.state === "failure") verdict = { tone: "failure", text: g.failure[status.reason], actions };
  else if (evalFailed) verdict = { tone: "neutral", text: g.startFailed, actions };
  // Ходы сыграны — партия стоит, пока движок оценивает позицию.
  else if (status?.state === "judging") verdict = { tone: "neutral", text: g.judging };

  const lastWin = wins.length > 0 ? wins[wins.length - 1] : startState;
  const left = Math.max(0, playMoves - own.length);

  const aside = (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg bg-sunken/60 p-3">
        <p className="text-[15px] font-extrabold">{g.title(position.opponent)}</p>
        {goal && threshold !== null ? (
          <p className="mt-0.5 text-sm font-semibold text-soft">
            {g.goalLong[goal](playMoves, threshold)} · {t.middlegames.side[human]}
          </p>
        ) : (
          <p className="mt-0.5 text-sm font-semibold text-soft">{goal === undefined ? g.startPending : t.middlegames.side[human]}</p>
        )}
        <p className="mt-1.5 text-xs text-muted">{g.opponent}</p>
        {position.best_san && (
          <div className="mt-2">
            {showHint && (
              <p className="text-sm text-soft">
                {g.played(position.san)}, {g.better(position.best_san)}.
              </p>
            )}
            <button
              type="button"
              onClick={() => setShowHint((shown) => !shown)}
              className="mt-1 text-sm font-bold text-green hover:underline"
              aria-expanded={showHint}
            >
              {showHint ? g.hideHint : g.hint}
            </button>
          </div>
        )}
        <Link href={`/games/${position.game_id}?ply=${position.ply}`} className="mt-2 inline-block text-sm font-bold text-green hover:underline">
          {g.openReview}
        </Link>
      </div>

      {goal && goal !== position.goal && <CoachBubble>{g.goalAdjusted[goal]}</CoachBubble>}

      <WinBar title={own.length > 0 ? g.evalTitle : g.evalStart} win={lastWin} threshold={threshold} />

      {!finished && goal && <p className="text-sm font-semibold text-soft">{g.movesLeft(left)}</p>}

      {worst && worstAfter !== null && (
        <div role="note" className="flex flex-col gap-2 rounded-lg bg-danger/15 p-3">
          <p className="text-sm font-bold text-ink">{g.worst(moveLabel(worstAfter), worst.drop)}</p>
          <Button variant="raised" size="sm" className="self-start" onClick={() => setFocus({ ply: worstAfter - 1, key: Date.now() })}>
            {g.showMoment}
          </Button>
        </div>
      )}
      {saveError && (
        <p role="alert" className="text-sm font-medium text-danger">
          {saveError}
        </p>
      )}
    </div>
  );

  return (
    <BotGame
      startFen={position.fen}
      elo={BOT_ELO}
      color={human}
      onHistoryChange={setHistory}
      onFinished={onFinished}
      storageKey={`middlegame:${position.key}:${attempt}`}
      verdict={verdict}
      focus={focus}
      hideAnalyze
      aside={aside}
      pgnHeaders={{ Event: g.title(position.opponent) }}
    />
  );
}

function WinBar({ title, win, threshold }: { title: string; win: WinState; threshold: number | null }) {
  const { t } = useI18n();
  const g = t.middlegames.mine;
  const value = typeof win === "number" ? Math.round(win) : null;
  const tone =
    value === null || threshold === null
      ? "bg-sunken text-soft"
      : value >= threshold
        ? "bg-green text-white"
        : "bg-danger/90 text-white";
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-sunken/60 px-3 py-2" aria-live="polite">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-bold tracking-wide text-muted uppercase">{title}</span>
        <span className={`rounded-md px-2.5 py-1 text-sm font-extrabold tabular-nums ${tone}`}>
          {value !== null ? `${value}%` : win === null ? g.evalNone : g.evalPending}
        </span>
      </div>
      <span aria-hidden className="relative block h-1.5 overflow-hidden rounded-full bg-raised">
        {value !== null && <span className="block h-full rounded-full bg-soft" style={{ width: `${value}%` }} />}
        {threshold !== null && <span className="absolute top-0 h-full w-0.5 bg-green" style={{ left: `${threshold}%` }} />}
      </span>
    </div>
  );
}
