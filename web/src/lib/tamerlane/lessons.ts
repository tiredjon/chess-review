// Уроки обучения шахматам Тамерлана: позиции и задания (без интерфейса — проверяются тестами).
import {
  at,
  CAMEL,
  CITADEL_BLACK,
  ELEPHANT,
  ENGINE,
  GENERAL,
  GIRAFFE,
  initialState,
  KING,
  KNIGHT,
  makePiece,
  outcome,
  PAWN,
  PICKET,
  ROOK,
  SQUARES,
  VIZIER,
  type Color,
  type Move,
  type PieceType,
  type State,
} from "./engine.ts";

export type Goal =
  | { kind: "explore" }
  | { kind: "capture"; sq: number }
  | { kind: "reach"; sq: number }
  | { kind: "swap" }
  | { kind: "mate" };

export type Lesson = { state: State; goal: Goal };

const sq = (name: string) => at("abcdefghijk".indexOf(name[0]), Number(name.slice(1)) - 1);

/** Позиция из списка «цвет, тип, поле, значок пешки»; ход белых. */
function position(pieces: [Color, PieceType, string, PieceType?][]): State {
  const board = new Int16Array(SQUARES);
  for (const [color, type, name, kind] of pieces) board[sq(name)] = makePiece(color, type, kind ?? 0);
  return { board, turn: "w", swapped: [false, false] };
}

const BLACK_KING: [Color, PieceType, string] = ["b", KING, "k10"];
const WHITE_KING: [Color, PieceType, string] = ["w", KING, "a1"];
const target = (name: string): [Color, PieceType, string, PieceType] => ["b", PAWN, name, PAWN];

/** Урок: одна фигура и чёрная пешка, которую нужно взять. */
const capture = (type: PieceType, from: string, prey: string, extra: [Color, PieceType, string, PieceType?][] = []): Lesson => ({
  state: position([...(type === KING ? [] : [WHITE_KING]), ["w", type, from], target(prey), BLACK_KING, ...extra]),
  goal: { kind: "capture", sq: sq(prey) },
});

export const LESSONS: Lesson[] = [
  { state: initialState(), goal: { kind: "explore" } },
  capture(KING, "e5", "f6"),
  capture(ROOK, "e5", "e9"),
  capture(KNIGHT, "e5", "g6"),
  capture(VIZIER, "e5", "e6"),
  capture(GENERAL, "e5", "f6"),
  capture(ELEPHANT, "e5", "g7"),
  capture(ENGINE, "e5", "e7"),
  capture(CAMEL, "e5", "h6"),
  capture(PICKET, "e5", "h8"),
  capture(GIRAFFE, "e5", "f9"),
  {
    state: position([WHITE_KING, ["w", PAWN, "e4", PAWN], target("f5"), target("d6"), BLACK_KING]),
    goal: { kind: "capture", sq: sq("f5") },
  },
  {
    state: position([WHITE_KING, ["w", PAWN, "e9", KING], BLACK_KING]),
    goal: { kind: "reach", sq: sq("e10") },
  },
  {
    state: position([["w", KING, "e5"], ["w", ROOK, "c3"], ["b", ROOK, "e9"], BLACK_KING]),
    goal: { kind: "swap" },
  },
  {
    state: position([["w", KING, "a9"], BLACK_KING]),
    goal: { kind: "reach", sq: CITADEL_BLACK },
  },
  {
    state: position([WHITE_KING, ["w", ROOK, "a9"], ["w", ROOK, "b9"], BLACK_KING]),
    goal: { kind: "mate" },
  },
  { state: initialState(), goal: { kind: "explore" } },
];

export function goalReached(goal: Goal, before: State, move: Move, after: State): boolean {
  switch (goal.kind) {
    case "capture":
    case "reach":
      return !move.swap && move.to === goal.sq;
    case "swap":
      return !!move.swap;
    case "mate": {
      const end = outcome(after);
      return end.over && end.reason === "checkmate" && end.winner === before.turn;
    }
    default:
      return false;
  }
}

