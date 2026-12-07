"use client";

// Фигуры Тамерлана в стиле набора Chess.com: у кого есть двойник в обычных шахматах (шах, ладья,
// конь, дозорный-слон, ферзь, пешка) — картинка из текущей темы; остальные нарисованы (piece-art.ts).
// Пешка несёт в углу значок фигуры, в которую превратится.
import { useId } from "react";
import type { PieceCode } from "@/lib/theme";
import {
  ADVENTITIOUS,
  CAMEL,
  colorOf,
  ELEPHANT,
  ENGINE,
  GENERAL,
  GIRAFFE,
  KING,
  kindOf,
  KNIGHT,
  makePiece,
  PAWN,
  PICKET,
  PRINCE,
  ROOK,
  typeOf,
  VIZIER,
  type Color,
  type Piece,
  type PieceType,
} from "@/lib/tamerlane/engine";
import { PieceImage } from "../board-theme";
import { ART, BASE, type Art, type ArtKey } from "./piece-art";

const STANDARD: Partial<Record<PieceType, string>> = {
  [KING]: "K",
  [ROOK]: "R",
  [KNIGHT]: "N",
  [PICKET]: "B",
  [GENERAL]: "Q",
  [PAWN]: "P",
};

const DRAWN: Partial<Record<PieceType, ArtKey>> = {
  [PRINCE]: "prince",
  [ADVENTITIOUS]: "adventitious",
  [VIZIER]: "vizier",
  [GIRAFFE]: "giraffe",
  [CAMEL]: "camel",
  [ELEPHANT]: "elephant",
  [ENGINE]: "engine",
};

const COLORS: Record<Color, { body: string; shade: string; light: string; ink: string; outline: string; grain: number }> = {
  w: { body: "#ebe0cc", shade: "#c8b597", light: "#fbf6ec", ink: "#262321", outline: "#262321", grain: 0.35 },
  b: { body: "#5a5552", shade: "#3e3a38", light: "#d8cfc2", ink: "#1c1a19", outline: "#1c1a19", grain: 0.5 },
};

/** Нарисованная фигура: контур — обводка силуэта под заливкой, дерево — шум, тень справа. */
function ArtSvg({ art, color }: { art: ArtKey; color: Color }) {
  const id = useId().replace(/:/g, "");
  const { body, parts }: Art = ART[art];
  const shapes = [...body, BASE];
  const c = COLORS[color];
  return (
    <svg viewBox="0 0 100 100" className="block h-full w-full" aria-hidden>
      <defs>
        <clipPath id={`${id}c`}>
          {shapes.map((d) => (
            <path key={d} d={d} />
          ))}
        </clipPath>
        <filter id={`${id}g`} x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="0.012 0.11" numOctaves={3} seed={7} />
          <feColorMatrix values="0 0 0 0 0.3  0 0 0 0 0.22  0 0 0 0 0.14  1.6 0 0 0 -0.6" />
        </filter>
      </defs>
      {shapes.map((d) => (
        <path key={d} d={d} fill={c.outline} stroke={c.outline} strokeWidth={7.4} strokeLinejoin="round" />
      ))}
      <g clipPath={`url(#${id}c)`}>
        <rect width="100" height="100" fill={c.body} />
        <rect width="100" height="100" filter={`url(#${id}g)`} opacity={c.grain} />
        <path d="M61 0 Q71 50 59 100 L100 100 L100 0 Z" fill={c.shade} opacity={0.9} />
      </g>
      {parts.map((part) => (
        <path
          key={part.d}
          d={part.d}
          fill={part.fill === "none" ? "none" : c[part.fill]}
          stroke={part.stroke === false || part.fill === "ink" ? "none" : c.outline}
          strokeWidth={part.width ?? 2.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}

/** Сама фигура без значка пешки. */
function Figure({ type, color }: { type: PieceType; color: Color }) {
  const art = DRAWN[type];
  if (art) return <ArtSvg art={art} color={color} />;
  return <PieceImage code={`${color}${STANDARD[type] ?? "P"}` as PieceCode} />;
}

/** Фигура на доске или в легенде; `name` — подсказка и подпись для скринридера. */
export function TamerlanePiece({ piece, name, className = "" }: { piece: Piece; name: string; className?: string }) {
  const color = colorOf(piece);
  const type = typeOf(piece);
  const kind = kindOf(piece);
  const badge: PieceType | null = type === PAWN && kind !== PAWN ? (kind === KING ? PRINCE : kind) : null;
  return (
    <span role="img" aria-label={name} title={name} className={`relative block h-full w-full ${className}`}>
      <Figure type={type} color={color} />
      {badge !== null && (
        <span className="absolute right-[2%] bottom-[2%] block h-[46%] w-[46%] rounded-full bg-[#f4e9d2] p-[6%] shadow-[0_0_0_1.5px_#262321]">
          <Figure type={typeOf(makePiece(color, badge))} color={color} />
        </span>
      )}
    </span>
  );
}
