"use client";

// Доска шахмат Тамерлана: 11×10 клеток без шахматной раскраски и две цитадели по бокам.
// Фигуры — фишки с буквами, как на старинных схемах; полное имя — во всплывающей подсказке.
import type { Dict } from "@/lib/i18n";
import { useI18n } from "@/lib/i18n/use-i18n";
import { TamerlanePiece } from "./pieces";
import {
  ADVENTITIOUS,
  at,
  CAMEL,
  CITADEL_BLACK,
  CITADEL_WHITE,
  ELEPHANT,
  ENGINE,
  FILES,
  GENERAL,
  GIRAFFE,
  KING,
  kindOf,
  KNIGHT,
  PAWN,
  PICKET,
  PRINCE,
  RANKS,
  ROOK,
  typeOf,
  VIZIER,
  type Color,
  type Piece,
  type PieceType,
} from "@/lib/tamerlane/engine";

export type PieceKey = keyof Dict["tamerlane"]["pieces"];

export const PIECE_KEYS: Record<PieceType, PieceKey> = {
  [KING]: "king",
  [PRINCE]: "prince",
  [ADVENTITIOUS]: "adventitious",
  [GENERAL]: "general",
  [VIZIER]: "vizier",
  [GIRAFFE]: "giraffe",
  [PICKET]: "picket",
  [KNIGHT]: "knight",
  [ROOK]: "rook",
  [ELEPHANT]: "elephant",
  [CAMEL]: "camel",
  [ENGINE]: "engine",
  [PAWN]: "pawn",
};

/** Имя, буквы и описание хода фигуры (пешки — по виду: «пешка: жираф»). */
export function describePiece(t: Dict, piece: Piece): { name: string; short: string; move: string; pawn: boolean } {
  const type = typeOf(piece);
  if (type !== PAWN || kindOf(piece) === PAWN) {
    const info = t.tamerlane.pieces[PIECE_KEYS[type]];
    return { ...info, pawn: type === PAWN };
  }
  const kind = kindOf(piece);
  const info = t.tamerlane.pieces[PIECE_KEYS[kind]];
  return {
    name: t.tamerlane.pawnOf(info.name),
    short: info.short,
    move: kind === KING ? t.tamerlane.pawnOfKingMove : t.tamerlane.pawnMove(info.name),
    pawn: true,
  };
}

/** Фигура в стиле Chess.com с полным именем в подсказке. */
export function PieceToken({ piece, className = "" }: { piece: Piece; className?: string }) {
  const { t } = useI18n();
  return <TamerlanePiece piece={piece} name={describePiece(t, piece).name} className={className} />;
}

export type BoardProps = {
  board: Int16Array;
  orientation: Color;
  selected: number | null;
  /** Клетки, куда может пойти выбранная фигура. */
  targets: Set<number>;
  /** Фигуры, с которыми шах может поменяться местами. */
  swapTargets: Set<number>;
  lastMove: { from: number; to: number } | null;
  checkSquare: number;
  /** Клетки-цели (в обучении): подсвечены зелёным кольцом. */
  marks?: Set<number>;
  onSquare: (sq: number) => void;
};

const FILE_NAMES = "abcdefghijk";

export function TamerlaneBoard({ board, orientation, selected, targets, swapTargets, lastMove, checkSquare, marks, onSquare }: BoardProps) {
  const { t } = useI18n();
  const cells = [];
  // 13 столбцов: цитадель, 11 вертикалей, цитадель.
  for (let row = 0; row < RANKS; row++) {
    for (let col = 0; col < FILES + 2; col++) {
      const x = orientation === "w" ? col - 1 : FILES - col;
      const y = orientation === "w" ? RANKS - 1 - row : row;
      const sq = at(x, y);
      if (sq < 0) {
        cells.push(<div key={`${row}:${col}`} aria-hidden />);
        continue;
      }
      const citadel = sq === CITADEL_WHITE || sq === CITADEL_BLACK;
      const piece = board[sq];
      const highlight =
        sq === selected ? "rgba(255, 214, 10, 0.55)" : lastMove && (sq === lastMove.from || sq === lastMove.to) ? "rgba(255, 214, 10, 0.3)" : null;
      const label = citadel ? t.tamerlane.citadel[sq === CITADEL_WHITE ? "w" : "b"] : `${FILE_NAMES[x]}${y + 1}`;
      cells.push(
        <button
          key={sq}
          type="button"
          onClick={() => onSquare(sq)}
          aria-label={piece ? `${label}: ${describePiece(t, piece).name}` : label}
          title={citadel ? `${label}. ${t.tamerlane.citadelHint}` : undefined}
          className={`relative aspect-square outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-green ${
            citadel ? "rounded-md bg-[#b98f58] ring-2 ring-[#7a5732] ring-inset" : "bg-[#e9d3a6]"
          }`}
        >
          {citadel && !piece && (
            <svg aria-hidden viewBox="0 0 24 24" className="absolute inset-[22%] text-[#7a5732] opacity-70" fill="currentColor">
              <path d="M4 21V9h2V5h2v2h2V5h4v2h2V5h2v4h2v12h-6v-5a2 2 0 0 0-4 0v5z" />
            </svg>
          )}
          {highlight && <span className="pointer-events-none absolute inset-0" style={{ background: highlight }} />}
          {sq === checkSquare && (
            <span className="pointer-events-none absolute inset-0" style={{ background: "radial-gradient(circle, rgba(235,64,52,0.9) 0%, rgba(235,64,52,0.35) 55%, transparent 75%)" }} />
          )}
          {piece !== 0 && <PieceToken piece={piece} className="relative" />}
          {!citadel && col === 1 && (
            <span className="pointer-events-none absolute z-[1] top-[3%] left-[6%] text-[clamp(7px,1.1vw,12px)] leading-none font-bold text-[#8a6a45]">{y + 1}</span>
          )}
          {!citadel && row === RANKS - 1 && (
            <span className="pointer-events-none absolute z-[1] right-[6%] bottom-[2%] text-[clamp(7px,1.1vw,12px)] leading-none font-bold text-[#8a6a45]">{FILE_NAMES[x]}</span>
          )}
          {targets.has(sq) &&
            (piece ? (
              <span className="pointer-events-none absolute inset-[4%] rounded-full border-[0.35em] border-black/25" />
            ) : (
              <span className="pointer-events-none absolute inset-[36%] rounded-full bg-black/25" />
            ))}
          {marks?.has(sq) && <span className="pointer-events-none absolute inset-[6%] rounded-full border-[0.3em] border-green" />}
          {swapTargets.has(sq) && <span className="pointer-events-none absolute inset-[4%] rounded-full border-[0.35em] border-sky-500/80" />}
        </button>,
      );
    }
  }
  return (
    <div
      className="grid gap-px rounded-md p-px select-none"
      style={{ gridTemplateColumns: `repeat(${FILES + 2}, minmax(0, 1fr))`, background: "linear-gradient(to right, transparent calc(100% / 13), #a27d4f calc(100% / 13), #a27d4f calc(100% * 12 / 13), transparent calc(100% * 12 / 13))" }}
    >
      {cells}
    </div>
  );
}
