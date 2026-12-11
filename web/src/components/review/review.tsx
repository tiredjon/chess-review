"use client";

import { ShortcutsHelp } from "./shortcuts-help";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError } from "@/lib/api";
import { CLASS_COLORS, displayClass } from "@/lib/classes";
import { applyUci, boardMoveUci, lineFens, sideToMove, uciSan, uciSquares, type Ply } from "@/lib/chess";
import { useExploreSource } from "@/lib/engine/preference";
import { lineEval, positionEvals, type WhiteEval } from "@/lib/eval";
import { useI18n } from "@/lib/i18n/use-i18n";
import { threats } from "@/lib/threats";
import { playMove, playSound, preloadSounds, toggleMuted, useSoundMuted } from "@/lib/sounds";
import { clockAt, formatClock } from "@/lib/clock";
import type { Color, GameClock, LineMove, MoveClass } from "@/lib/types";
import { Board, NO_MARKS, type BoardMarks } from "./board";
import { EvalBar } from "./eval-bar";
import { EvalGraph } from "./eval-graph";
import { TimeGraph } from "./time-graph";
import { Button } from "../ui";
import { ClassBadge } from "./class-badge";
import { MoveList } from "./move-list";
import {
  ExplorePanel,
  exploreClassKey,
  LinePanel,
  MovePanel,
  RetryPanel,
  type Explanation,
  type LineKind,
  type RetryStatus,
} from "./move-panel";
import { useReviewSource } from "./review-source";
import { cachedExploreClass, useExploreClass, useExploreEvals } from "./use-explore-eval";

// Заголовок линии — ключ словаря: текст берётся при показе, на текущем языке.
type LineTitle = "bestLine" | "continuation" | "refutation";

type Mode =
  | { kind: "game" }
  | {
      kind: "line";
      title: LineTitle;
      baseFen: string;
      fens: string[];
      line: LineMove[];
      step: number;
      evaluation: WhiteEval | null;
    }
  | { kind: "retry"; plyIndex: number; status: RetryStatus; fen: string; selected: string | null }
  /** Свои ходы от позиции партии после `baseCursor` полуходов; `fens[step]` — на доске. */
  | {
      kind: "explore";
      baseCursor: number;
      baseFen: string;
      moves: LineMove[];
      fens: string[];
      step: number;
      selected: string | null;
    };

const GAME: Mode = { kind: "game" };
// Доска с плашками игроков помещается в экран по высоте.
const BOARD_WIDTH = { maxWidth: "min(100%, calc(100dvh - 8.5rem))" };
const LINE_STEP_MS = 900;
const EXPLAIN_DELAY_MS = 250;

const LAST_MOVE = "rgba(247, 214, 92, 0.6)";
const LINE_MOVE = "rgba(111, 152, 194, 0.6)";
const SELECTED = "rgba(127, 176, 74, 0.6)";

const alpha = (hex: string, value: string) => `${hex}${value}`;

const BEST_ARROW = "rgba(92, 168, 222, 0.85)";
const THREAT_ARROW = "rgba(232, 72, 56, 0.8)";

function moveMarks(ply: Ply): BoardMarks {
  const { from, to } = uciSquares(ply.uci);
  const move = ply.move;
  const key = `ply-${ply.index}`;
  // Угрозы сделавшего ход — красными стрелками (как «Показывать угрозы» в Chess.com).
  const arrows = threats(ply.fenAfter, ply.color).map((threat) => ({
    startSquare: threat.from,
    endSquare: threat.to,
    color: THREAT_ARROW,
  }));
  if (!move) return { key, arrows, highlights: { [from]: LAST_MOVE, [to]: LAST_MOVE }, badge: null };
  const value = displayClass(move);
  const color = CLASS_COLORS[value];
  // Лучший ход — синей стрелкой, если сыграно другое; сыгранный виден по подсветке и значку.
  if (move.best_uci && move.best_uci !== move.uci && !["book", "forced"].includes(move.class)) {
    const best = uciSquares(move.best_uci);
    arrows.unshift({ startSquare: best.from, endSquare: best.to, color: BEST_ARROW });
  }
  return {
    key,
    arrows,
    highlights: { [from]: alpha(color, "88"), [to]: alpha(color, "bb") },
    badge: { square: to, value },
  };
}

function isTyping(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

export function Review({
  plies,
  startFen,
  initialCursor = 0,
  initialOrientation,
  player,
  subtitle,
  status,
  overview,
  actions,
  clock = null,
}: {
  plies: Ply[];
  startFen: string;
  /** Открыть сразу на этом ходе (разбор по ходам вместо обзора). */
  initialCursor?: number;
  initialOrientation: Color;
  /** Плашка игрока над / под доской. */
  player: (color: Color) => ReactNode;
  /** Дебют, дата — под заголовком панели. */
  subtitle: ReactNode;
  /** Пока анализа нет: статус и кнопка запуска. */
  status: ReactNode;
  /** Обзор партии (итог, точность, классы), когда анализ готов. */
  overview: ReactNode;
  /** Кнопки в шапке панели рядом со звуком (например, «Поделиться»). */
  actions?: ReactNode;
  /** Часы партии (`%clk`): время на ход, остаток у игроков. */
  clock?: GameClock | null;
}) {
  const { t, lang } = useI18n();
  const [cursor, setCursor] = useState(initialCursor);
  // Панель: обзор партии или разбор по ходам (как «Начать разбор»).
  const [view, setView] = useState<"overview" | "moves">(initialCursor > 0 ? "moves" : "overview");
  const [mode, setMode] = useState<Mode>(GAME);
  const [playing, setPlaying] = useState(false);
  const [orientation, setOrientation] = useState<Color>(initialOrientation);
  // Выбранная фигура для хода кликами по клеткам в режиме партии (ход уводит в исследование).
  const [gameSelected, setGameSelected] = useState<{ cursor: number; square: string } | null>(null);
  const [exploreSource, setExploreSource] = useExploreSource();
  // Исследование: оценки позиции на доске и позиции до последнего хода (для его класса).
  const exploreTargets =
    mode.kind === "explore" ? [mode.fens[mode.step], ...(mode.step > 0 ? [mode.fens[mode.step - 1]] : [])] : [];
  const exploreEvalOf = useExploreEvals(exploreTargets, exploreSource);
  const exploreCurrent = mode.kind === "explore" ? exploreEvalOf(mode.fens[mode.step]) : null;
  const exploreBefore = mode.kind === "explore" && mode.step > 0 ? exploreEvalOf(mode.fens[mode.step - 1]) : null;
  // Класс предыдущего хода (соперника) — для «упущения»: ход партии или прошлый ход линии.
  let explorePrevious: { cls: MoveClass | null; fen: string | null } = { cls: null, fen: null };
  if (mode.kind === "explore" && mode.step > 0) {
    if (mode.step === 1) {
      const ply = plies[mode.baseCursor - 1];
      explorePrevious = { cls: ply?.move?.class ?? null, fen: ply?.fenBefore ?? null };
    } else {
      const prev = cachedExploreClass(exploreSource, mode.fens[mode.step - 2], mode.moves[mode.step - 2].uci);
      explorePrevious = { cls: prev?.class ?? null, fen: mode.fens[mode.step - 2] };
    }
  }
  const exploreResult = useExploreClass(
    mode.kind === "explore" && mode.step > 0 && exploreCurrent && exploreBefore
      ? {
          fenBefore: mode.fens[mode.step - 1],
          uci: mode.moves[mode.step - 1].uci,
          before: exploreBefore,
          after: exploreCurrent,
          previous: explorePrevious.cls,
          priorFen: explorePrevious.fen,
        }
      : null,
    exploreSource,
  );
  // Объяснения приходят на языке профиля: ключ — `язык:id хода`, после смены языка — запрос заново.
  const [explanations, setExplanations] = useState<Record<string, Explanation>>({});
  const requested = useRef(new Set<string>());
  const source = useReviewSource();

  const analysed = plies.length > 0 && plies.every((ply) => ply.move !== null);
  const evals = useMemo(
    () => (analysed ? positionEvals(plies.map((ply) => ply.move!)) : []),
    [analysed, plies],
  );
  const current = cursor > 0 ? plies[cursor - 1] : null;
  // «Свои» ходы для звука — за сторону пользователя (её же по умолчанию снизу на доске).
  const selfColor = initialOrientation;
  const muted = useSoundMuted();

  // Звуки ходов как в Chess.com: при шаге вперёд — звук сделанного хода, назад — отменённого;
  // на последнем ходе партии — ещё и звук конца партии.
  useEffect(preloadSounds, []);
  const prevCursor = useRef(cursor);
  useEffect(() => {
    const prev = prevCursor.current;
    prevCursor.current = cursor;
    if (prev === cursor) return;
    const forward = cursor > prev;
    const ply = plies[(forward ? cursor : prev) - 1];
    if (ply) playMove(ply.san, ply.color, selfColor, forward && cursor === plies.length);
  }, [cursor, plies, selfColor]);

  const goTo = useCallback(
    (index: number) => {
      setMode(GAME);
      setPlaying(false);
      setView("moves");
      setCursor(Math.max(0, Math.min(plies.length, index)));
    },
    [plies.length],
  );

  // Ленивая загрузка объяснения текущего хода; при быстром листании — только последнего.
  const currentMoveId = mode.kind === "game" ? (current?.move?.id ?? null) : null;
  const unavailable = t.review.explanationUnavailable;
  useEffect(() => {
    if (currentMoveId === null) return;
    const key = `${lang}:${currentMoveId}`;
    if (requested.current.has(key)) return;
    const timer = setTimeout(() => {
      requested.current.add(key);
      source
        .explainMove(currentMoveId, lang)
        .then((result) => setExplanations((prev) => ({ ...prev, [key]: { text: result.text } })))
        .catch((err) => {
          requested.current.delete(key);
          const error = err instanceof ApiError ? err.message : unavailable;
          setExplanations((prev) => ({ ...prev, [key]: { error } }));
        });
    }, EXPLAIN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [currentMoveId, lang, source, unavailable]);

  // Звук шага по линии (проигрывание и ручные шаги).
  const lineKey = mode.kind === "line" ? `${mode.baseFen}|${mode.title}` : null;
  const lineStep = mode.kind === "line" ? mode.step : null;
  const prevLine = useRef({ key: lineKey, step: lineStep });
  useEffect(() => {
    const prev = prevLine.current;
    prevLine.current = { key: lineKey, step: lineStep };
    if (mode.kind !== "line" || lineStep === null || prev.key !== lineKey || prev.step === null) return;
    if (prev.step === lineStep) return;
    const index = lineStep > prev.step ? lineStep - 1 : prev.step - 1;
    const move = mode.line[index];
    if (!move) return;
    // Ходы линии чередуются начиная со стороны на ходу в исходной позиции.
    const first = sideToMove(mode.baseFen);
    const color = index % 2 === 0 ? first : first === "white" ? "black" : "white";
    playMove(move.san, color, selfColor);
  }, [lineKey, lineStep, mode, selfColor]);

  // Проигрывание линии.
  useEffect(() => {
    if (!playing || mode.kind !== "line") return;
    if (mode.step >= mode.line.length) return;
    const timer = setTimeout(() => {
      setMode((prev) => (prev.kind === "line" ? { ...prev, step: prev.step + 1 } : prev));
    }, LINE_STEP_MS);
    return () => clearTimeout(timer);
  }, [playing, mode]);

  const lineEnded = mode.kind === "line" && mode.step >= mode.line.length;
  const effectivePlaying = playing && !lineEnded;

  const showLine = useCallback(
    (kind: LineKind) => {
      const move = current?.move;
      if (!current || !move) return;
      const line = (kind === "best" ? move.pv : move.reply_pv) ?? [];
      const baseFen = kind === "best" ? current.fenBefore : current.fenAfter;
      const fens = lineFens(baseFen, line);
      const best = move.multipv?.[0];
      setMode({
        kind: "line",
        title: kind === "best" ? (move.best_uci === move.uci ? "continuation" : "bestLine") : "refutation",
        baseFen,
        fens,
        line: line.slice(0, fens.length - 1),
        step: 0,
        evaluation:
          kind === "best"
            ? best
              ? lineEval(current.color, best.cp, best.mate)
              : (evals[cursor - 1] ?? null)
            : (evals[cursor] ?? null),
      });
      setPlaying(true);
    },
    [current, cursor, evals],
  );

  const startRetry = useCallback(() => {
    if (!current) return;
    setPlaying(false);
    setMode({ kind: "retry", plyIndex: current.index, status: "waiting", fen: current.fenBefore, selected: null });
  }, [current]);

  const tryMove = useCallback(
    (from: string, to: string): boolean => {
      if (mode.kind !== "retry" || mode.status === "solved") return false;
      const ply = plies[mode.plyIndex];
      const uci = boardMoveUci(mode.fen, from, to);
      if (!uci) {
        setMode({ ...mode, selected: null });
        playSound("illegal");
        return false;
      }
      const best = ply.move?.best_uci ?? "";
      // Превращение с доски — всегда в ферзя; клетки «откуда-куда» достаточно.
      if (uci.slice(0, 4) === best.slice(0, 4)) {
        setMode({ ...mode, status: "solved", fen: lineFens(mode.fen, [{ uci: best, san: "" }]).at(-1)!, selected: null });
        if (ply.move?.best_san) playMove(ply.move.best_san, ply.color, selfColor);
        setTimeout(() => playSound("correct"), 200);
        return true;
      }
      setMode({ ...mode, status: "wrong", selected: null });
      playSound("incorrect");
      return false;
    },
    [mode, plies, selfColor],
  );

  const onSquareClick = useCallback(
    (square: string) => {
      if (mode.kind !== "retry" || mode.status === "solved") return;
      if (mode.selected && mode.selected !== square && tryMove(mode.selected, square)) return;
      if (mode.selected === square) {
        setMode({ ...mode, selected: null });
        return;
      }
      // Выбрать можно только свою фигуру; иначе сброс выбора (tryMove уже сбросил).
      const piece = pieceAt(mode.fen, square);
      const own = piece !== null && (piece === piece.toUpperCase()) === (sideToMove(mode.fen) === "white");
      setMode((prev) => (prev.kind === "retry" && prev.status !== "solved" ? { ...prev, selected: own ? square : null } : prev));
    },
    [mode, tryMove],
  );

  // Ход на доске в режиме партии или исследования: совпал со следующим ходом партии —
  // просто шаг вперёд, иначе — исследование своей линии от этой позиции.
  const exploreMove = useCallback(
    (from: string, to: string, promotion?: string): boolean => {
      if (mode.kind !== "game" && mode.kind !== "explore") return false;
      const fen = mode.kind === "explore" ? mode.fens[mode.step] : cursor > 0 ? plies[cursor - 1].fenAfter : startFen;
      setGameSelected(null);
      const uci = boardMoveUci(fen, from, to, promotion);
      if (!uci) {
        if (mode.kind === "explore") setMode({ ...mode, selected: null });
        playSound("illegal");
        return false;
      }
      const san = uciSan(fen, uci) ?? uci;
      const after = applyUci(fen, uci) ?? fen;
      if (mode.kind === "game") {
        if (plies[cursor]?.uci.slice(0, 4) === uci.slice(0, 4)) {
          goTo(cursor + 1);
          return true;
        }
        setPlaying(false);
        setMode({ kind: "explore", baseCursor: cursor, baseFen: fen, moves: [{ uci, san }], fens: [fen, after], step: 1, selected: null });
      } else if (mode.moves[mode.step]?.uci === uci) {
        setMode({ ...mode, step: mode.step + 1, selected: null });
      } else {
        setMode({
          ...mode,
          moves: [...mode.moves.slice(0, mode.step), { uci, san }],
          fens: [...mode.fens.slice(0, mode.step + 1), after],
          step: mode.step + 1,
          selected: null,
        });
      }
      playMove(san, sideToMove(fen), selfColor);
      return true;
    },
    [cursor, goTo, mode, plies, selfColor, startFen],
  );

  const exploreClick = useCallback(
    (square: string) => {
      if (mode.kind !== "game" && mode.kind !== "explore") return;
      const fen = mode.kind === "explore" ? mode.fens[mode.step] : cursor > 0 ? plies[cursor - 1].fenAfter : startFen;
      const selected = mode.kind === "explore" ? mode.selected : gameSelected?.cursor === cursor ? gameSelected.square : null;
      const select = (value: string | null) => {
        if (mode.kind === "explore") setMode({ ...mode, selected: value });
        else setGameSelected(value ? { cursor, square: value } : null);
      };
      const piece = pieceAt(fen, square);
      const own = piece !== null && (piece === piece.toUpperCase()) === (sideToMove(fen) === "white");
      if (selected && selected !== square && !own) {
        exploreMove(selected, square);
        return;
      }
      select(own && selected !== square ? square : null);
    },
    [cursor, exploreMove, gameSelected, mode, plies, startFen],
  );

  // Звук шага по линии исследования кнопками / клавишами (свой ход звучит в exploreMove).
  // Шаг назад до начала ответвления — это позиция партии: возврат в партию, чтобы
  // стрелки дальше листали её ходы, а не упирались в начало линии.
  const exploreStep = useCallback(
    (step: number) => {
      if (mode.kind !== "explore") return;
      const next = Math.max(0, Math.min(mode.moves.length, step));
      if (next === mode.step && next > 0) return;
      const index = next > mode.step ? next - 1 : mode.step - 1;
      const move = mode.moves[index];
      if (move && next !== mode.step) playMove(move.san, sideToMove(mode.fens[index]), selfColor);
      if (next === 0) goTo(mode.baseCursor);
      else setMode({ ...mode, step: next, selected: null });
    },
    [goTo, mode, selfColor],
  );

  // Клавиатура: ← → по ходам (или по линии), ↑/Home — начало, ↓/End — конец, Esc — к партии,
  // F — перевернуть, M — звук.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      const key = event.key;
      if (key === "f" || key === "F" || key === "а" || key === "А") {
        setOrientation((o) => (o === "white" ? "black" : "white"));
        return;
      }
      if (key === "m" || key === "M" || key === "ь" || key === "Ь") {
        toggleMuted();
        return;
      }
      if (key === "Escape") {
        if (mode.kind === "explore") setCursor(mode.baseCursor);
        setMode(GAME);
        setPlaying(false);
        return;
      }
      const delta =
        key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : key === "ArrowUp" || key === "Home" ? -Infinity : key === "ArrowDown" || key === "End" ? Infinity : 0;
      if (delta === 0) return;
      event.preventDefault();
      if (mode.kind === "line") {
        setPlaying(false);
        setMode({ ...mode, step: Math.max(0, Math.min(mode.line.length, mode.step + delta)) });
      } else if (mode.kind === "explore") {
        exploreStep(mode.step + delta);
      } else if (mode.kind === "game") {
        setView("moves");
        setCursor((c) => Math.max(0, Math.min(plies.length, c + delta)));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [exploreStep, mode, plies.length]);

  // Что на доске.
  let fen = cursor > 0 ? plies[cursor - 1].fenAfter : startFen;
  let marks: BoardMarks = current ? moveMarks(current) : NO_MARKS;
  let evaluation: WhiteEval | null = evals[cursor] ?? null;
  const pickedSquare = mode.kind === "game" && gameSelected?.cursor === cursor ? gameSelected.square : null;
  if (pickedSquare) {
    marks = { ...marks, key: `${marks.key}-${pickedSquare}`, highlights: { ...marks.highlights, [pickedSquare]: SELECTED } };
  }
  if (mode.kind === "line") {
    fen = mode.fens[mode.step];
    const last = mode.step > 0 ? mode.line[mode.step - 1] : null;
    const next = mode.line[mode.step];
    const highlights: Record<string, string> = {};
    if (last) {
      const { from, to } = uciSquares(last.uci);
      highlights[from] = LINE_MOVE;
      highlights[to] = LINE_MOVE;
    }
    marks = {
      key: `line-${mode.baseFen}-${mode.step}`,
      arrows: next && !effectivePlaying ? [{ startSquare: next.uci.slice(0, 2), endSquare: next.uci.slice(2, 4), color: "rgba(91,139,180,0.75)" }] : [],
      highlights,
      badge: null,
    };
    evaluation = mode.evaluation;
  } else if (mode.kind === "explore") {
    fen = mode.fens[mode.step];
    const last = mode.step > 0 ? mode.moves[mode.step - 1] : null;
    const value = exploreResult && exploreClassKey(exploreResult);
    const highlights: Record<string, string> = {};
    let badge: BoardMarks["badge"] = null;
    if (last) {
      // Как у ходов партии: клетки «откуда-куда» цветом класса и значок на клетке хода.
      const { from, to } = uciSquares(last.uci);
      highlights[from] = value ? alpha(CLASS_COLORS[value], "88") : LINE_MOVE;
      highlights[to] = value ? alpha(CLASS_COLORS[value], "bb") : LINE_MOVE;
      if (value) badge = { square: to, value };
    }
    if (mode.selected) highlights[mode.selected] = SELECTED;
    const best = exploreCurrent?.lines[0]?.moves[0];
    marks = {
      key: `explore-${mode.step}-${fen}-${mode.selected ?? ""}-${best?.uci ?? ""}-${value ?? ""}`,
      arrows: best ? [{ startSquare: best.uci.slice(0, 2), endSquare: best.uci.slice(2, 4), color: BEST_ARROW }] : [],
      highlights,
      badge,
    };
    evaluation = exploreCurrent?.evaluation ?? null;
  } else if (mode.kind === "retry") {
    fen = mode.fen;
    const ply = plies[mode.plyIndex];
    evaluation = evals[mode.plyIndex] ?? null;
    marks = {
      key: `retry-${mode.plyIndex}-${mode.selected ?? ""}`,
      arrows: [],
      highlights: mode.selected ? { [mode.selected]: SELECTED } : {},
      badge: null,
    };
    if (mode.status === "solved" && ply.move?.best_uci) {
      const { from, to } = uciSquares(ply.move.best_uci);
      marks = {
        key: `retry-${mode.plyIndex}-solved`,
        arrows: [],
        highlights: { [from]: alpha(CLASS_COLORS.best, "88"), [to]: alpha(CLASS_COLORS.best, "bb") },
        badge: { square: to, value: "best" },
      };
    }
  }

  let panel: ReactNode;
  if (mode.kind === "line") {
    panel = (
      <LinePanel
        title={t.review[mode.title]}
        baseFen={mode.baseFen}
        line={mode.line}
        step={mode.step}
        playing={effectivePlaying}
        onStep={(step) => {
          setPlaying(false);
          setMode({ ...mode, step });
        }}
        onTogglePlay={() => {
          if (lineEnded) {
            setMode({ ...mode, step: 0 });
            setPlaying(true);
          } else setPlaying(!effectivePlaying);
        }}
        onClose={() => goTo(cursor)}
      />
    );
  } else if (mode.kind === "explore") {
    const back = mode.baseCursor;
    panel = (
      <ExplorePanel
        baseFen={mode.baseFen}
        fens={mode.fens}
        moves={mode.moves}
        step={mode.step}
        classes={mode.moves.map((move, i) => cachedExploreClass(exploreSource, mode.fens[i], move.uci))}
        current={exploreCurrent!}
        before={exploreBefore}
        result={exploreResult}
        source={exploreSource}
        onSource={setExploreSource}
        onStep={exploreStep}
        onPlayMove={(uci) => exploreMove(uci.slice(0, 2), uci.slice(2, 4), uci[4])}
        onClose={() => goTo(back)}
      />
    );
  } else if (mode.kind === "retry") {
    const ply = plies[mode.plyIndex];
    panel = (
      <RetryPanel
        ply={ply}
        status={mode.status}
        onShowAnswer={() => {
          const best = ply.move?.best_uci;
          if (best) tryMove(best.slice(0, 2), best.slice(2, 4));
        }}
        onShowLine={() => showLine("best")}
        onClose={() => goTo(cursor)}
      />
    );
  } else {
    panel = (
      <MovePanel
        key={current?.index ?? "start"}
        ply={current}
        explanation={current?.move ? explanations[`${lang}:${current.move.id}`] : undefined}
        onShowLine={showLine}
        onRetry={startRetry}
        time={current ? clock?.plies[current.index] : undefined}
      />
    );
  }

  const showOverview = analysed && view === "overview" && mode.kind === "game";
  const flip = () => setOrientation((o) => (o === "white" ? "black" : "white"));

  // Десктоп: доска слева, панель справа высотой с блок доски, но не ниже экрана
  // (h-0 + min-h), внутри панели прокручивается список ходов или обзор.
  // Телефон: доска, затем панель целиком.
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
      {/* На телефоне доска липнет под шапкой, панель прокручивается под ней. */}
      <div
        className="z-20 mx-auto flex w-full flex-col gap-2 max-lg:sticky max-lg:top-14 max-lg:-mx-3 max-lg:w-auto max-lg:bg-page max-lg:px-3 max-lg:pb-2"
        style={BOARD_WIDTH}
      >
        <PlayerRow clock={clock} plies={plies} cursor={cursor} color={orientation === "white" ? "black" : "white"}>
          {player(orientation === "white" ? "black" : "white")}
        </PlayerRow>
        <div className="flex gap-1.5 sm:gap-2">
          <div className="w-4 shrink-0 sm:w-7">
            <EvalBar evaluation={evaluation} orientation={orientation} />
          </div>
          <div className="min-w-0 flex-1">
            <Board
              fen={fen}
              orientation={orientation}
              marks={marks}
              interactive={(mode.kind === "retry" && mode.status !== "solved") || mode.kind === "game" || mode.kind === "explore"}
              onMove={mode.kind === "retry" ? tryMove : exploreMove}
              onSquareClick={mode.kind === "retry" ? onSquareClick : mode.kind === "line" ? undefined : exploreClick}
            />
          </div>
        </div>
        <PlayerRow clock={clock} plies={plies} cursor={cursor} color={orientation}>
          {player(orientation)}
        </PlayerRow>
      </div>

      <section
        aria-label={t.review.title}
        className="flex min-w-0 flex-col rounded-xl bg-panel lg:h-0 lg:min-h-[max(100%,calc(100dvh-2rem))] lg:overflow-hidden"
      >
        <header className="flex items-center gap-3 rounded-t-xl border-b border-line bg-sunken/60 px-4 py-3">
          {analysed && view === "moves" && (
            <button
              type="button"
              onClick={() => {
                setMode(GAME);
                setPlaying(false);
                setView("overview");
              }}
              aria-label={t.review.toOverview}
              title={t.review.toOverview}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-soft hover:bg-raised hover:text-ink"
            >
              <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5">
                <path d="M15 5 8 12l7 7" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
          <div className="min-w-0 flex-1">
            <h2 className="flex items-center gap-2 text-lg font-extrabold">
              <ClassBadge value="best" size={22} title={false} />
              {t.review.title}
            </h2>
            <p className="truncate text-xs font-semibold text-muted">{subtitle}</p>
          </div>
          {actions}
          <ShortcutsHelp />
          <button
            type="button"
            onClick={toggleMuted}
            aria-pressed={muted}
            aria-label={muted ? t.review.soundOn : t.review.soundOff}
            title={muted ? t.review.soundOn : t.review.soundOff}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-soft hover:bg-raised hover:text-ink"
          >
            <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" />
              {muted ? <path d="m16 9.5 5 5m0-5-5 5" /> : <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />}
            </svg>
          </button>
        </header>

        {showOverview ? (
          <>
            <div key="overview" className="cc-slide-in flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
              {overview}
              <EvalGraph evals={evals} plies={plies} cursor={cursor} onSelect={goTo} draw />
              {clock && <TimeGraph clock={clock} plies={plies} cursor={cursor} onSelect={goTo} />}
            </div>
            {/* На телефоне главная кнопка и навигация липнут к низу экрана. */}
            <div className="sticky bottom-0 rounded-b-xl border-t border-line bg-panel p-4 lg:static">
              <Button size="lg" className="w-full" onClick={() => goTo(Math.max(cursor, 1))}>
                {t.review.startReview}
              </Button>
            </div>
          </>
        ) : (
          <>
            {/* Верх (ход, объяснение, график) уступает место списку ходов и прокручивается сам. */}
            <div key="moves" className="cc-slide-in flex min-h-0 flex-1 flex-col">
              <div className="flex flex-col gap-3 p-4 pb-3 lg:min-h-0 lg:shrink lg:overflow-y-auto">
                {analysed || mode.kind !== "game" ? panel : status}
                {analysed && <EvalGraph evals={evals} plies={plies} cursor={cursor} onSelect={goTo} compact />}
                {clock && <TimeGraph clock={clock} plies={plies} cursor={cursor} onSelect={goTo} compact />}
              </div>
              <MoveList
                plies={plies}
                cursor={mode.kind === "explore" ? mode.baseCursor : cursor}
                onSelect={goTo}
                className="max-h-80 border-t border-line lg:max-h-none lg:flex-[1_0_13rem]"
              />
            </div>
            <NavBar
              cursor={cursor}
              total={plies.length}
              onGo={goTo}
              onFlip={flip}
              // В исследовании ◀ ▶ листают ответвление (◀ с его начала — обратно в партию).
              step={
                mode.kind === "explore"
                  ? {
                      onPrev: () => exploreStep(mode.step - 1),
                      onNext: () => exploreStep(mode.step + 1),
                      onLast: () => exploreStep(mode.moves.length),
                      atEnd: mode.step >= mode.moves.length,
                    }
                  : undefined
              }
            />
          </>
        )}
      </section>
    </div>
  );
}

/** Плашка игрока и его часы в текущей позиции (как на Chess.com); у ходящего — подсвечены. */
function PlayerRow({
  clock,
  plies,
  cursor,
  color,
  children,
}: {
  clock: GameClock | null;
  plies: Ply[];
  cursor: number;
  color: Color;
  children: ReactNode;
}) {
  const { t } = useI18n();
  if (!clock) return <>{children}</>;
  const left = clockAt(clock, plies, cursor, color);
  // Подсвечены часы ходящего; в конце партии — оба.
  const active = cursor >= plies.length || plies[cursor].color === color;
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">{children}</div>
      {left != null && (
        <span
          aria-label={t.review.time.clockLabel}
          className={`shrink-0 rounded-md px-2.5 py-1 font-mono text-base font-extrabold tabular-nums ${
            color === "white" ? "bg-white text-[#2c2925]" : "bg-sunken text-ink"
          } ${active ? "" : "opacity-60"}`}
        >
          {formatClock(left)}
        </span>
      )}
    </div>
  );
}

function pieceAt(fen: string, square: string): string | null {
  const rows = fen.split(" ")[0].split("/");
  const file = square.charCodeAt(0) - 97;
  const rank = 8 - Number(square[1]);
  let col = 0;
  for (const char of rows[rank] ?? "") {
    if (/\d/.test(char)) col += Number(char);
    else {
      if (col === file) return char;
      col += 1;
    }
  }
  return null;
}

const NAV_ICONS = {
  first: "M7 6v12M18 6l-7 6 7 6z",
  prev: "M16 6l-8 6 8 6z",
  next: "M8 6l8 6-8 6z",
  last: "M17 6v12M6 6l7 6-7 6z",
  flip: "M8 4v14m0 0-3-3m3 3 3-3M16 20V6m0 0-3 3m3-3 3 3",
};

function NavBar({
  cursor,
  total,
  onGo,
  onFlip,
  step,
}: {
  cursor: number;
  total: number;
  onGo: (index: number) => void;
  onFlip: () => void;
  /** Листание ответвления вместо ходов партии. */
  step?: { onPrev: () => void; onNext: () => void; onLast: () => void; atEnd: boolean };
}) {
  const { t } = useI18n();
  const buttons: [keyof typeof NAV_ICONS, string, () => void, boolean][] = step
    ? [
        ["first", t.review.navFirst, () => onGo(0), false],
        ["prev", t.review.navPrev, step.onPrev, false],
        ["next", t.review.navNext, step.onNext, step.atEnd],
        ["last", t.review.navLast, step.onLast, step.atEnd],
      ]
    : [
        ["first", t.review.navFirst, () => onGo(0), cursor === 0],
        ["prev", t.review.navPrev, () => onGo(cursor - 1), cursor === 0],
        ["next", t.review.navNext, () => onGo(cursor + 1), cursor >= total],
        ["last", t.review.navLast, () => onGo(total), cursor >= total],
      ];
  buttons.push(["flip", t.review.navFlip, onFlip, false]);
  return (
    <div
      className="sticky bottom-0 grid grid-cols-[1fr_1fr_1.4fr_1fr_0.8fr] gap-1.5 rounded-b-xl border-t border-line bg-panel p-3 lg:static"
      role="toolbar"
      aria-label={t.review.navLabel}
    >
      {buttons.map(([icon, label, action, disabled]) => (
        <button
          key={icon}
          type="button"
          onClick={action}
          disabled={disabled}
          aria-label={label}
          title={label}
          className="flex h-12 items-center justify-center rounded-lg bg-raised text-soft shadow-[0_3px_0_0_rgba(0,0,0,0.35)] hover:bg-raised-hover hover:text-ink active:translate-y-[2px] active:shadow-none disabled:opacity-35 disabled:hover:bg-raised"
        >
          <svg aria-hidden viewBox="0 0 24 24" className="h-6 w-6">
            <path
              d={NAV_ICONS[icon]}
              fill={icon === "flip" ? "none" : "currentColor"}
              stroke="currentColor"
              strokeWidth={icon === "flip" ? 2.2 : 1.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      ))}
    </div>
  );
}
