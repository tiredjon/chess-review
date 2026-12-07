"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Chessboard, type Arrow, type SquareRenderer } from "react-chessboard";
import type { ClassKey } from "@/lib/classes";
import type { Color } from "@/lib/types";
import { useBoardTheme } from "../board-theme";
import { ClassBadge } from "./class-badge";

export type BoardMarks = {
  /** Меняется вместе с позицией: по нему заново проигрываются анимации подсветки и значка. */
  key: string;
  arrows: Arrow[];
  /** Подсветка клеток: клетка → цвет (полупрозрачный). */
  highlights: Record<string, string>;
  /** Значок класса хода на клетке, куда пошла фигура. */
  badge: { square: string; value: ClassKey } | null;
};

export const NO_MARKS: BoardMarks = { key: "none", arrows: [], highlights: {}, badge: null };

type BoardProps = {
  fen: string;
  orientation: Color;
  marks: BoardMarks;
  /** Режим «Найдите лучший ход»: можно двигать фигуры стороны на ходу. */
  interactive?: boolean;
  onMove?: (from: string, to: string) => boolean;
  onSquareClick?: (square: string) => void;
};

// Пометки пользователя, как на Chess.com: правая кнопка — клетка, протяжка правой — стрелка.
// Цвет зависит от зажатой клавиши; клик левой кнопкой или новая позиция их стирают.
const MARK_COLORS = {
  default: { arrow: "#ffaa00", square: "#eb6150" },
  shift: { arrow: "#9fcf3f", square: "#acce59" },
  alt: { arrow: "#48c1f9", square: "#52b0dc" },
  ctrl: { arrow: "#eb6150", square: "#ffaa00" },
} as const;

type Modifiers = { altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };

/** Тот же порядок клавиш, что у react-chessboard для стрелок: Option, Shift, Control/⌘. */
function markColor(m: Modifiers): keyof typeof MARK_COLORS {
  if (m.altKey) return "alt";
  if (m.shiftKey) return "shift";
  if (m.ctrlKey || m.metaKey) return "ctrl";
  return "default";
}

// Фигура едет ~200 мс; подсветка, стрелки и значок появляются, когда она доехала
// (задержки — в globals.css, классы cc-*).
const MOVE_MS = 200;

export function Board({ fen, orientation, marks, interactive = false, onMove, onSquareClick }: BoardProps) {
  const theme = useBoardTheme();
  const { badge, highlights, key } = marks;

  // Закрашенные пользователем клетки: клетка → цвет. Новая позиция — чистая доска.
  const [userSquares, setUserSquares] = useState<Record<string, string>>({});
  const [userSquaresFen, setUserSquaresFen] = useState(fen);
  if (userSquaresFen !== fen) {
    setUserSquaresFen(fen);
    setUserSquares({});
  }
  // Клавиши, зажатые при последнем правом клике (contextmenu приходит без них в onSquareRightClick).
  const modifiers = useRef<Modifiers>({ altKey: false, shiftKey: false, ctrlKey: false, metaKey: false });
  const rememberModifiers = useCallback((e: MouseEvent) => {
    modifiers.current = { altKey: e.altKey, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey };
  }, []);
  const toggleSquare = useCallback((square: string) => {
    const color = MARK_COLORS[markColor(modifiers.current)].square;
    setUserSquares((prev) => {
      const next = { ...prev };
      if (next[square] === color) delete next[square];
      else next[square] = color;
      return next;
    });
  }, []);

  // Стрелки — после того как фигура доехала (новые стрелки затем проявляются по CSS).
  const [arrowsKey, setArrowsKey] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setArrowsKey(key), MOVE_MS);
    return () => clearTimeout(timer);
  }, [key]);

  // react-chessboard берёт ключ стрелки из клеток «откуда-куда», поэтому две стрелки на одну
  // пару клеток (например, лучший ход и угроза e4→c5) дают ошибку дублирующихся ключей.
  // Оставляем первую: лучший ход стоит в массиве раньше угроз.
  const shownArrows = useMemo(() => {
    const seen = new Set<string>();
    return marks.arrows.filter((a) => {
      const id = `${a.startSquare}-${a.endSquare}`;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }, [marks.arrows]);

  // squareRenderer заменяет у react-chessboard div со squareStyles — подсветка здесь же.
  const squareRenderer = useCallback<SquareRenderer>(
    ({ square, children }) => (
      <div style={{ position: "relative", width: "100%", height: "100%" }}>
        {highlights[square] && (
          <span
            key={`${key}-hl`}
            aria-hidden
            className="cc-highlight pointer-events-none absolute inset-0"
            style={{ background: highlights[square] }}
          />
        )}
        {userSquares[square] && (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0"
            style={{ background: userSquares[square], opacity: 0.8 }}
          />
        )}
        <div style={{ position: "relative", width: "100%", height: "100%" }}>{children}</div>
        {badge?.square === square && (
          <span
            key={`${key}-badge`}
            className={`cc-badge pointer-events-none absolute -top-[16%] -right-[16%] z-30 w-[46%] drop-shadow-[0_2px_2px_rgba(0,0,0,0.45)] ${
              badge.value === "brilliant" || badge.value === "great" ? "cc-badge-shine" : ""
            }`}
          >
            <ClassBadge value={badge.value} size="100%" title={false} />
          </span>
        )}
      </div>
    ),
    [badge, highlights, key, userSquares],
  );

  return (
    <div className="cc-board" onContextMenuCapture={rememberModifiers} onMouseDownCapture={rememberModifiers}>
      <Chessboard
        options={{
          ...theme,
          id: "review-board",
          position: fen,
          boardOrientation: orientation,
          arrows: arrowsKey === key ? shownArrows : [],
          squareRenderer,
          allowDragging: interactive,
          // Клик по фигуре — выбор (ход кликами), а не перетаскивание на ту же клетку.
          dragActivationDistance: 4,
          allowDrawingArrows: true,
          animationDurationInMs: MOVE_MS,
          arrowOptions: {
            colors: {
              default: MARK_COLORS.default.arrow,
              shift: MARK_COLORS.shift.arrow,
              alt: MARK_COLORS.alt.arrow,
              ctrl: MARK_COLORS.ctrl.arrow,
              meta: MARK_COLORS.ctrl.arrow,
            },
            color: MARK_COLORS.default.arrow,
            secondaryColor: MARK_COLORS.shift.arrow,
            tertiaryColor: MARK_COLORS.ctrl.arrow,
            arrowLengthReducerDenominator: 8,
            sameTargetArrowLengthReducerDenominator: 4,
            arrowWidthDenominator: 5,
            activeArrowWidthMultiplier: 0.9,
            opacity: 0.85,
            activeOpacity: 0.5,
            arrowStartOffset: 0,
          },
          canDragPiece: ({ piece }) => interactive && piece.pieceType[0] === fen.split(" ")[1],
          onPieceDrop: ({ sourceSquare, targetSquare }) =>
            targetSquare !== null && targetSquare !== sourceSquare && onMove !== undefined && onMove(sourceSquare, targetSquare),
          onSquareClick: onSquareClick ? ({ square }) => onSquareClick(square) : undefined,
          onSquareRightClick: ({ square }) => toggleSquare(square),
          onSquareMouseDown: (_, e) => {
            if (e.button === 0) setUserSquares({});
          },
        }}
      />
    </div>
  );
}
