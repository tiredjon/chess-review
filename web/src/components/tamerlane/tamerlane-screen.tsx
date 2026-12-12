"use client";

// Страница /play/tamerlane: выбор соперника (восемь ботов или двое за одной доской) и цвета → партия.
// Выбор — в localStorage, идущая партия — в sessionStorage (ходы проигрываются заново при загрузке).
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { Dict } from "@/lib/i18n";
import { useI18n } from "@/lib/i18n/use-i18n";
import {
  applyMove,
  BOT_LEVELS,
  checkedSquare,
  chooseMove,
  initialState,
  isCitadel,
  legalMoves,
  makePiece,
  outcome,
  PAWN,
  PIECE_TYPES,
  replay,
  squareName,
  typeOf,
  KING,
  KNIGHT,
  ROOK,
  GIRAFFE,
  VIZIER,
  CAMEL,
  PICKET,
  PRINCE,
  colorOf,
  type PieceType,
  type BotLevel,
  type Color,
  type Move,
  type Outcome,
  type State,
} from "@/lib/tamerlane/engine";
import type { BotReply, BotRequest } from "@/lib/tamerlane/bot.worker";
import { Button } from "../ui";
import { describePiece, PieceToken, TamerlaneBoard } from "./board";

type Opponent = BotLevel | "human";
type Setup = { opponent: Opponent; color: Color };
type Saved = { id: string; setup: Setup; moves: Move[]; resigned: Color | null };

const SETUP_KEY = "chess-review:tamerlane:setup";
const GAME_KEY = "chess-review:tamerlane:game";
const DEFAULT_SETUP: Setup = { opponent: 2, color: "w" };
const botName = (t: Dict, opponent: Opponent) => (opponent === "human" ? t.tamerlane.human.name : t.tamerlane.bots[opponent].name);
/** Фигура-аватар бота на экране выбора. */
const BOT_AVATARS: Record<BotLevel, PieceType> = { 1: PAWN, 2: KNIGHT, 3: ROOK, 4: GIRAFFE, 5: VIZIER, 6: CAMEL, 7: PICKET, 8: PRINCE };
const avatar = (opponent: Opponent) => {
  const type = opponent === "human" ? KING : BOT_AVATARS[opponent];
  return makePiece("w", type, type === PAWN ? PAWN : 0);
};
const OPPONENTS: Opponent[] = [...BOT_LEVELS, "human"];
// Доска 13×10 (с цитаделями): по высоте экрана ширина — 1,3 высоты.
const BOARD_WIDTH = { maxWidth: "min(100%, calc((100dvh - 11rem) * 1.3))" };
/** Минимальная пауза перед ходом бота, чтобы ответ не появлялся мгновенно. */
const BOT_MIN_DELAY_MS = 350;

const other = (color: Color): Color => (color === "w" ? "b" : "w");
const validOpponent = (value: unknown): value is Opponent => OPPONENTS.includes(value as Opponent);
const validMove = (value: unknown): value is Move =>
  typeof value === "object" && value !== null && Number.isInteger((value as Move).from) && Number.isInteger((value as Move).to);

function readSetup(): Setup {
  try {
    const saved = JSON.parse(localStorage.getItem(SETUP_KEY) ?? "null") as Partial<Setup> | null;
    return {
      opponent: validOpponent(saved?.opponent) ? saved.opponent : DEFAULT_SETUP.opponent,
      color: saved?.color === "b" ? "b" : "w",
    };
  } catch {
    return DEFAULT_SETUP;
  }
}

function readGame(): Saved | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(GAME_KEY) ?? "null") as Saved | null;
    if (!saved || typeof saved.id !== "string" || !validOpponent(saved.setup?.opponent)) return null;
    if (saved.setup.color !== "w" && saved.setup.color !== "b") return null;
    if (!Array.isArray(saved.moves) || !saved.moves.every(validMove)) return null;
    if (!replay(saved.moves)) return null;
    return { ...saved, resigned: saved.resigned === "w" || saved.resigned === "b" ? saved.resigned : null };
  } catch {
    return null;
  }
}

function store(storage: () => Storage, key: string, value: unknown) {
  try {
    if (value === null) storage().removeItem(key);
    else storage().setItem(key, JSON.stringify(value));
  } catch {
    // Хранилище недоступно — партия живёт до перезагрузки.
  }
}

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function TamerlaneScreen() {
  const [setup, setSetup] = useState<Setup>(readSetup);
  const [game, setGame] = useState<Saved | null>(readGame);

  const updateSetup = (next: Setup) => {
    setSetup(next);
    store(() => localStorage, SETUP_KEY, next);
  };
  const start = (choice: Setup) => {
    const next: Saved = { id: newId(), setup: choice, moves: [], resigned: null };
    setGame(next);
    store(() => sessionStorage, GAME_KEY, next);
    window.scrollTo({ top: 0 });
  };
  const toSetup = () => {
    setGame(null);
    store(() => sessionStorage, GAME_KEY, null);
  };

  if (game) {
    return (
      <TamerlaneGame
        key={game.id}
        saved={game}
        onChange={(next) => store(() => sessionStorage, GAME_KEY, next)}
        onNewGame={() => start(game.setup)}
        onSettings={toSetup}
      />
    );
  }
  return <SetupPanel setup={setup} onChange={updateSetup} onStart={() => start(setup)} />;
}

// ---------- Выбор соперника ----------

function SetupPanel({ setup, onChange, onStart }: { setup: Setup; onChange: (next: Setup) => void; onStart: () => void }) {
  const { t } = useI18n();
  const preview = useMemo(() => initialState().board, []);
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
      <div className="mx-auto w-full max-lg:hidden" style={BOARD_WIDTH}>
        <TamerlaneBoard
          board={preview}
          orientation={setup.color}
          selected={null}
          targets={EMPTY}
          swapTargets={EMPTY}
          lastMove={null}
          checkSquare={-1}
          onSquare={() => undefined}
        />
      </div>

      <section className="flex min-w-0 flex-col rounded-xl bg-panel lg:h-0 lg:min-h-[max(100%,calc(100dvh-2rem))]">
        <header className="rounded-t-xl border-b border-line bg-sunken/60 px-4 py-3">
          <h1 className="text-lg font-extrabold">{t.tamerlane.title}</h1>
          <p className="text-xs font-semibold text-muted">{t.tamerlane.subtitle}</p>
        </header>

        <div className="flex flex-col gap-4 p-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
          <div className="flex flex-col gap-2">
            <h2 className="text-sm font-bold text-soft">{t.tamerlane.opponent}</h2>
            <div role="radiogroup" aria-label={t.tamerlane.opponent} className="flex flex-col gap-2">
              {OPPONENTS.map((opponent) => (
                <button
                  key={opponent}
                  type="button"
                  role="radio"
                  aria-checked={setup.opponent === opponent}
                  onClick={() => onChange({ ...setup, opponent })}
                  className={`rounded-lg px-3 py-2 text-left ${
                    setup.opponent === opponent ? "bg-raised text-ink ring-2 ring-green ring-inset" : "bg-raised/60 text-soft hover:bg-raised hover:text-ink"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <span className="h-9 w-9 shrink-0">
                      <PieceToken piece={avatar(opponent)} />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-extrabold">
                        {opponent === "human" ? t.tamerlane.human.name : t.tamerlane.bots[opponent].name}
                        {opponent !== "human" && <span className="ml-2 text-xs font-semibold text-muted">{t.tamerlane.bots[opponent].tag}</span>}
                      </span>
                      <span className="block text-xs text-muted">{opponent === "human" ? t.tamerlane.human.hint : t.tamerlane.bots[opponent].hint}</span>
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <Link href="/play/tamerlane/learn" className="rounded-lg bg-raised/60 px-3 py-2 hover:bg-raised">
            <span className="block text-sm font-extrabold text-ink">{t.tamerlane.learn.link}</span>
            <span className="block text-xs text-muted">{t.tamerlane.learn.linkHint}</span>
          </Link>
          <Rules />
        </div>

        <div className="sticky bottom-0 flex flex-col gap-3 rounded-b-xl border-t border-line bg-panel p-4 lg:static">
          <div className="flex flex-col gap-2">
            <h2 className="text-sm font-bold text-soft">{t.tamerlane.color}</h2>
            <div role="radiogroup" aria-label={t.tamerlane.color} className="grid grid-cols-2 gap-2">
              {(["w", "b"] as const).map((color) => (
                <button
                  key={color}
                  type="button"
                  role="radio"
                  aria-checked={setup.color === color}
                  onClick={() => onChange({ ...setup, color })}
                  className={`flex min-h-14 items-center justify-center gap-2 rounded-lg text-sm font-bold ${
                    setup.color === color ? "bg-raised text-ink ring-2 ring-green ring-inset" : "bg-raised/60 text-soft hover:bg-raised hover:text-ink"
                  }`}
                >
                  <span className="h-8 w-8">
                    <PieceToken piece={makePiece(color, KING)} />
                  </span>
                  {t.tamerlane.colors[color]}
                </button>
              ))}
            </div>
          </div>
          <Button size="lg" onClick={onStart}>
            {t.tamerlane.start}
          </Button>
        </div>
      </section>
    </div>
  );
}

const EMPTY = new Set<number>();

/** Правила и фигуры — раскрывающиеся блоки (на экране выбора и в партии). */
function Rules() {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-2">
      <details className="group rounded-lg bg-raised/40 px-3 py-2">
        <summary className="cursor-pointer text-sm font-extrabold text-ink">{t.tamerlane.piecesTitle}</summary>
        <ul className="mt-2 flex flex-col gap-2">
          {PIECE_TYPES.map((type) => {
            const piece = makePiece("w", type, type === PAWN ? PAWN : 0);
            const info = describePiece(t, piece);
            return (
              <li key={type} className="flex items-start gap-2.5">
                <span className="h-9 w-9 shrink-0">
                  <PieceToken piece={piece} />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-bold text-ink">{info.name}</span>
                  <span className="block text-xs text-muted">{info.move}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </details>
      <details className="rounded-lg bg-raised/40 px-3 py-2">
        <summary className="cursor-pointer text-sm font-extrabold text-ink">{t.tamerlane.rulesTitle}</summary>
        <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-4 text-xs text-soft">
          {t.tamerlane.rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
        <p className="mt-2 text-[11px] text-muted">{t.tamerlane.rulesSource}</p>
      </details>
    </div>
  );
}

// ---------- Партия ----------

type Line = { states: State[]; moves: Move[] };

const squareLabel = (sq: number) => (isCitadel(sq) ? "⌂" : squareName(sq));

/** Запись хода: «Жр d2–g5», «Л a1×a7», «e3–e4», «e9–e10=Жр», «Ш⇄Л f2–k1». */
function notation(t: Dict, before: State, move: Move, after: State): string {
  const piece = before.board[move.from];
  const info = describePiece(t, piece);
  if (move.swap) return `${info.short}⇄${describePiece(t, before.board[move.to]).short} ${squareLabel(move.from)}–${squareLabel(move.to)}`;
  const capture = before.board[move.to] !== 0;
  const text = `${info.pawn ? "" : `${info.short} `}${squareLabel(move.from)}${capture ? "×" : "–"}${squareLabel(move.to)}`;
  if (typeOf(piece) !== PAWN) return text;
  const landed = after.board[move.to];
  if (!landed) return `${text}↺`; // пешка пешек вернулась назад
  return typeOf(landed) === PAWN ? text : `${text}=${describePiece(t, landed).short}`;
}

type Result = { winner: Color | null; reason: keyof Dict["tamerlane"]["result"]["reasons"] };

function TamerlaneGame({
  saved,
  onChange,
  onNewGame,
  onSettings,
}: {
  saved: Saved;
  onChange: (next: Saved) => void;
  onNewGame: () => void;
  onSettings: () => void;
}) {
  const { t } = useI18n();
  const { setup } = saved;
  const [line, setLine] = useState<Line>(() => ({ states: replay(saved.moves) ?? [initialState()], moves: saved.moves }));
  const [resigned, setResigned] = useState<Color | null>(saved.resigned);
  const [selected, setSelected] = useState<number | null>(null);
  const [flipped, setFlipped] = useState(false);
  const workerRef = useRef<Worker | null>(null);
  const requestRef = useRef(0);

  const current = line.states[line.states.length - 1];
  const legal = useMemo(() => legalMoves(current), [current]);
  const ended: Outcome = useMemo(() => outcome(current, legal), [current, legal]);
  const result: Result | null = resigned ? { winner: other(resigned), reason: "resign" } : ended.over ? { winner: ended.winner, reason: ended.reason } : null;
  const botColor: Color | null = setup.opponent === "human" ? null : other(setup.color);
  const botTurn = !result && botColor === current.turn;
  const humanTurn = !result && !botTurn;
  const orientation: Color = flipped ? other(setup.color) : setup.color;

  const notes = useMemo(
    () => line.moves.map((move, index) => notation(t, line.states[index], move, line.states[index + 1])),
    [line, t],
  );

  useEffect(() => {
    onChange({ ...saved, moves: line.moves, resigned });
    // `saved` и `onChange` неизменны в пределах партии (key = id).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line, resigned]);

  const play = (move: Move) => {
    setSelected(null);
    setLine((prev) => {
      const last = prev.states[prev.states.length - 1];
      return { states: [...prev.states, applyMove(last, move)], moves: [...prev.moves, move] };
    });
  };

  // Ход бота: в Web Worker; если воркер не поднялся — на странице.
  useEffect(() => {
    if (!botTurn || setup.opponent === "human") return;
    const level = setup.opponent;
    const id = ++requestRef.current;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const deliver = (move: Move | null) => {
      if (cancelled || !move) return;
      timer = setTimeout(() => {
        if (!cancelled) play(move);
      }, Math.max(0, BOT_MIN_DELAY_MS - (Date.now() - started)));
    };
    let worker = workerRef.current;
    if (!worker && typeof Worker !== "undefined") {
      try {
        worker = new Worker(new URL("../../lib/tamerlane/bot.worker.ts", import.meta.url), { type: "module" });
        workerRef.current = worker;
      } catch {
        worker = null;
      }
    }
    if (worker) {
      worker.onmessage = (event: MessageEvent<BotReply>) => {
        if (event.data.id === id) deliver(event.data.move);
      };
      worker.onerror = () => deliver(chooseMove(current, level));
      const request: BotRequest = { id, board: Array.from(current.board), turn: current.turn, swapped: current.swapped, level };
      worker.postMessage(request);
    } else {
      timer = setTimeout(() => deliver(chooseMove(current, level)), 30);
    }
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [botTurn, current, setup.opponent]);

  useEffect(() => () => workerRef.current?.terminate(), []);

  const fromSelected = selected === null ? [] : legal.filter((move) => move.from === selected);
  const targets = new Set(fromSelected.filter((move) => !move.swap).map((move) => move.to));
  const swapTargets = new Set(fromSelected.filter((move) => move.swap).map((move) => move.to));
  const canSwap = humanTurn && legal.some((move) => move.swap);

  const onSquare = (sq: number) => {
    if (!humanTurn) return;
    if (selected !== null) {
      const move = fromSelected.find((candidate) => candidate.to === sq && (swapTargets.has(sq) ? candidate.swap : !candidate.swap));
      if (move) {
        play(move);
        return;
      }
    }
    const piece = current.board[sq];
    setSelected(piece && colorOf(piece) === current.turn && sq !== selected ? sq : null);
  };

  const last = line.moves[line.moves.length - 1] ?? null;
  const selectedInfo = selected !== null && current.board[selected] ? describePiece(t, current.board[selected]) : null;
  const sideName = (color: Color) =>
    setup.opponent === "human" ? t.tamerlane.colors[color] : color === setup.color ? t.play.you : `${botName(t, setup.opponent)} · ${t.tamerlane.bots[setup.opponent].tag}`;

  let headline: string;
  if (result) {
    headline =
      result.winner === null
        ? t.tamerlane.result.draw
        : setup.opponent === "human"
          ? t.tamerlane.result.wins[result.winner]
          : result.winner === setup.color
            ? t.tamerlane.result.win
            : t.tamerlane.result.loss;
  } else if (botTurn) headline = t.tamerlane.status.thinking;
  else if (setup.opponent === "human") headline = t.tamerlane.status.turn[current.turn];
  else headline = t.tamerlane.status.yourMove;
  const check = !result && checkedSquare(current) >= 0;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
      <h1 className="sr-only">{t.tamerlane.title}</h1>
      <div className="mx-auto flex w-full flex-col gap-2" style={BOARD_WIDTH}>
        <PlayerBar name={sideName(other(orientation))} color={other(orientation)} active={!result && current.turn === other(orientation)} />
        <TamerlaneBoard
          board={current.board}
          orientation={orientation}
          selected={selected}
          targets={targets}
          swapTargets={swapTargets}
          lastMove={last}
          checkSquare={result ? -1 : checkedSquare(current)}
          onSquare={onSquare}
        />
        <PlayerBar name={sideName(orientation)} color={orientation} active={!result && current.turn === orientation} />
      </div>

      <section className="flex min-w-0 flex-col rounded-xl bg-panel lg:h-0 lg:min-h-[max(100%,calc(100dvh-2rem))]">
        <header className="rounded-t-xl border-b border-line bg-sunken/60 px-4 py-3">
          <p className="text-lg font-extrabold" role="status" aria-live="polite">
            {headline}
            {check && <span className="ml-2 text-danger">{t.tamerlane.status.check}</span>}
          </p>
          {result && <p className="text-xs font-semibold text-muted">{t.tamerlane.result.reasons[result.reason]}</p>}
          {!result && <p className="text-xs font-semibold text-muted">{t.tamerlane.title}</p>}
        </header>

        <div className="flex flex-col gap-3 p-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
          {humanTurn && (
            <div className="rounded-lg bg-raised/40 px-3 py-2">
              {selectedInfo ? (
                <>
                  <p className="text-sm font-extrabold text-ink">{selectedInfo.name}</p>
                  <p className="text-xs text-muted">{selectedInfo.move}</p>
                </>
              ) : (
                <p className="text-xs text-muted">{t.tamerlane.status.pick}</p>
              )}
              {canSwap && <p className="mt-1 text-xs font-semibold text-sky-400">{t.tamerlane.status.swapAvailable}</p>}
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <h2 className="text-sm font-bold text-soft">{t.tamerlane.moves}</h2>
            {notes.length === 0 ? (
              <p className="text-xs text-muted">{t.tamerlane.noMoves}</p>
            ) : (
              <ol className="grid grid-cols-[2.25rem_1fr_1fr] gap-x-2 gap-y-0.5 text-sm tabular-nums">
                {Array.from({ length: Math.ceil(notes.length / 2) }, (_, pair) => (
                  <li key={pair} className="contents">
                    <span className="text-muted">{pair + 1}.</span>
                    <span className={pair * 2 === notes.length - 1 ? "font-bold text-ink" : "text-soft"}>{notes[pair * 2]}</span>
                    <span className={pair * 2 + 1 === notes.length - 1 ? "font-bold text-ink" : "text-soft"}>{notes[pair * 2 + 1] ?? ""}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
          <Rules />
        </div>

        <div className="sticky bottom-0 grid grid-cols-2 gap-2 rounded-b-xl border-t border-line bg-panel p-4 lg:static">
          {result ? (
            <Button className="col-span-2" onClick={onNewGame}>
              {t.tamerlane.newGame}
            </Button>
          ) : (
            <Button variant="raised" className="col-span-2" onClick={() => setResigned(setup.opponent === "human" ? current.turn : setup.color)}>
              {t.tamerlane.resign}
            </Button>
          )}
          <Button variant="raised" size="sm" onClick={() => setFlipped((value) => !value)}>
            {t.tamerlane.flip}
          </Button>
          <Button variant="raised" size="sm" onClick={onSettings}>
            {t.tamerlane.settings}
          </Button>
        </div>
      </section>
    </div>
  );
}

function PlayerBar({ name, color, active }: { name: string; color: Color; active: boolean }) {
  return (
    <div className="flex items-center gap-2 px-1">
      <span className="h-7 w-7 shrink-0">
        <PieceToken piece={makePiece(color, KING)} />
      </span>
      <span className={`truncate text-sm font-bold ${active ? "text-ink" : "text-muted"}`}>{name}</span>
      {active && <span className="h-2 w-2 shrink-0 rounded-full bg-green" aria-hidden />}
    </div>
  );
}

