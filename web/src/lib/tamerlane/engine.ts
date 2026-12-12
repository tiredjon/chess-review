// Шахматы Тамерлана: правила и простой бот (альфа-бета). Без зависимостей — модуль работает
// и на странице, и в Web Worker, и в `node --test`.
//
// Реконструкция по Википедии («Great chess»); где источники расходятся, выбран один вариант:
// - доска 11×10, клетки a1…k10; две цитадели: белых — справа от k2, чёрных — слева от a9;
// - король, вошедший в чужую цитадель, сразу даёт ничью (в рукописи — «может объявить ничью»);
//   войти может только старшая королевская фигура стороны (шах > принц > самозваный король);
// - в свою цитадель входит только самозваный король; в цитадели фигуру нельзя побить;
// - пат — поражение запатованного; голый король не проигрывает (бежит в цитадель);
// - шах один раз за партию может поменяться местами со своей фигурой, если ему шах или ходов нет;
// - у пешек нет двойного хода и взятия на проходе; пешка превращается в «свою» фигуру,
//   пешка шаха — в принца (ходит как король, вторая «жизнь»);
// - пешка пешек упрощена: на последней горизонтали в первый раз возвращается на своё поле,
//   во второй — на поле пешки шаха, в третий (или если поле занято) — становится самозваным королём;
// - пока у стороны несколько королевских фигур, шаха нет: одну из них можно потерять.

export type Color = "w" | "b";

/** Типы фигур. Пешка помнит, во что превращается (`kind`), — тем же кодом типа. */
export const KING = 1; // шах
export const PRINCE = 2; // принц (из пешки шаха)
export const ADVENTITIOUS = 3; // самозваный король (из пешки пешек)
export const GENERAL = 4; // ферзь-советник: 1 по диагонали
export const VIZIER = 5; // визирь: 1 по прямой
export const GIRAFFE = 6; // 1 по диагонали, затем не меньше 3 по прямой
export const PICKET = 7; // дозорный: как слон, но не меньше 2 клеток
export const KNIGHT = 8;
export const ROOK = 9;
export const ELEPHANT = 10; // прыжок на 2 по диагонали
export const CAMEL = 11; // прыжок (3,1)
export const ENGINE = 12; // дабаба, боевая машина: прыжок на 2 по прямой
export const PAWN = 13;

export const PIECE_TYPES = [KING, PRINCE, ADVENTITIOUS, GENERAL, VIZIER, GIRAFFE, PICKET, KNIGHT, ROOK, ELEPHANT, CAMEL, ENGINE, PAWN] as const;
export type PieceType = (typeof PIECE_TYPES)[number];

export const FILES = 11;
export const RANKS = 10;
/** Цитадель чёрных: слева от a9. */
export const CITADEL_BLACK = 110;
/** Цитадель белых: справа от k2. */
export const CITADEL_WHITE = 111;
export const SQUARES = 112;

// Фигура — число: тип (4 бита) | kind (4 бита) << 4 | stage (2 бита) << 8 | чёрная << 10.
export type Piece = number;
export const makePiece = (color: Color, type: PieceType, kind = 0, stage = 0): Piece =>
  type | (kind << 4) | (stage << 8) | (color === "b" ? 1 << 10 : 0);
export const typeOf = (piece: Piece): PieceType => (piece & 15) as PieceType;
export const kindOf = (piece: Piece): PieceType => ((piece >> 4) & 15) as PieceType;
export const stageOf = (piece: Piece) => (piece >> 8) & 3;
export const colorOf = (piece: Piece): Color => (piece & (1 << 10) ? "b" : "w");
const isRoyalType = (type: number) => type === KING || type === PRINCE || type === ADVENTITIOUS;

export type State = {
  board: Int16Array;
  turn: Color;
  /** Обмен шаха уже использован: [белые, чёрные]. */
  swapped: [boolean, boolean];
};

/** `swap` — обмен шаха (from) с собственной фигурой (to). */
export type Move = { from: number; to: number; swap?: boolean };

export type Outcome =
  | { over: false }
  | { over: true; winner: Color | null; reason: "checkmate" | "stalemate" | "citadel" };

// ---------- Координаты ----------

export const xOf = (sq: number) => (sq === CITADEL_BLACK ? -1 : sq === CITADEL_WHITE ? FILES : sq % FILES);
export const yOf = (sq: number) => (sq === CITADEL_BLACK ? 8 : sq === CITADEL_WHITE ? 1 : Math.floor(sq / FILES));

/** Индекс клетки по координатам; -1 — вне доски. */
export function at(x: number, y: number): number {
  if (x >= 0 && x < FILES && y >= 0 && y < RANKS) return y * FILES + x;
  if (x === -1 && y === 8) return CITADEL_BLACK;
  if (x === FILES && y === 1) return CITADEL_WHITE;
  return -1;
}

export const isCitadel = (sq: number) => sq >= 110;
export const citadelOf = (color: Color) => (color === "w" ? CITADEL_WHITE : CITADEL_BLACK);
const other = (color: Color): Color => (color === "w" ? "b" : "w");

/** «e4», «k10»; цитадели — «Ц» с горизонталью (UI подписывает их сам). */
export function squareName(sq: number): string {
  if (sq === CITADEL_BLACK) return "Ц9";
  if (sq === CITADEL_WHITE) return "Ц2";
  return `${"abcdefghijk"[xOf(sq)]}${yOf(sq) + 1}`;
}

// ---------- Начальная позиция ----------

const BACK: (PieceType | 0)[] = [ELEPHANT, 0, CAMEL, 0, ENGINE, 0, ENGINE, 0, CAMEL, 0, ELEPHANT];
const SECOND: PieceType[] = [ROOK, KNIGHT, PICKET, GIRAFFE, GENERAL, KING, VIZIER, GIRAFFE, PICKET, KNIGHT, ROOK];
/** Пешки слева направо (для белых): пешка пешек, дабабы, верблюда, слона, ферзя, шаха, визиря, … */
const PAWNS: PieceType[] = [PAWN, ENGINE, CAMEL, ELEPHANT, GENERAL, KING, VIZIER, GIRAFFE, PICKET, KNIGHT, ROOK];

/** Стартовые поля пешки пешек и пешки шаха (куда переносится пешка пешек). */
const PAWN_OF_PAWNS_START = { w: at(0, 2), b: at(10, 7) };
const PAWN_OF_KINGS_START = { w: at(5, 2), b: at(5, 7) };

export function initialState(): State {
  const board = new Int16Array(SQUARES);
  for (let x = 0; x < FILES; x++) {
    const back = BACK[x];
    if (back) {
      board[at(x, 0)] = makePiece("w", back);
      board[at(10 - x, 9)] = makePiece("b", back);
    }
    board[at(x, 1)] = makePiece("w", SECOND[x]);
    board[at(10 - x, 8)] = makePiece("b", SECOND[x]);
    board[at(x, 2)] = makePiece("w", PAWN, PAWNS[x]);
    board[at(10 - x, 7)] = makePiece("b", PAWN, PAWNS[x]);
  }
  return { board, turn: "w", swapped: [false, false] };
}

// ---------- Ходы фигур ----------

const KING8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const FERZ = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const WAZIR = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const KNIGHT_JUMPS = [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]];
const ALFIL = [[2, 2], [2, -2], [-2, 2], [-2, -2]];
const DABBABA = [[2, 0], [-2, 0], [0, 2], [0, -2]];
const CAMEL_JUMPS = [[3, 1], [1, 3], [-3, 1], [-1, 3], [3, -1], [1, -3], [-3, -1], [-1, -3]];

const LEAPS: Partial<Record<number, number[][]>> = {
  [KING]: KING8,
  [PRINCE]: KING8,
  [ADVENTITIOUS]: KING8,
  [GENERAL]: FERZ,
  [VIZIER]: WAZIR,
  [KNIGHT]: KNIGHT_JUMPS,
  [ELEPHANT]: ALFIL,
  [CAMEL]: CAMEL_JUMPS,
  [ENGINE]: DABBABA,
};

/** Старшая королевская фигура стороны (только она может войти в чужую цитадель). */
function highestRoyal(board: Int16Array, color: Color): number {
  let best = 0;
  for (let sq = 0; sq < SQUARES; sq++) {
    const piece = board[sq];
    if (!piece || colorOf(piece) !== color) continue;
    const type = typeOf(piece);
    if (type === KING) return KING;
    if (type === PRINCE) best = PRINCE;
    else if (type === ADVENTITIOUS && !best) best = ADVENTITIOUS;
  }
  return best;
}

/** Может ли фигура встать на клетку цитадели (взятий в цитадели нет: там фигура неуязвима). */
function citadelAllows(board: Int16Array, sq: number, piece: Piece): boolean {
  if (board[sq]) return false;
  const type = typeOf(piece);
  const color = colorOf(piece);
  if (sq === citadelOf(color)) return type === ADVENTITIOUS;
  return isRoyalType(type) && highestRoyal(board, color) === type;
}

/** Псевдолегальные ходы фигуры с клетки `from` (без проверки, что свой король под ударом). */
function pieceMoves(board: Int16Array, from: number, out: Move[]) {
  const piece = board[from];
  const color = colorOf(piece);
  const type = typeOf(piece);
  const x = xOf(from);
  const y = yOf(from);

  // Можно ли встать на клетку; для скольжения — продолжать ли дальше.
  const land = (to: number): "stop" | "go" => {
    if (to < 0) return "stop";
    if (isCitadel(to)) {
      if (citadelAllows(board, to, piece)) out.push({ from, to });
      return "stop";
    }
    const target = board[to];
    if (!target) {
      out.push({ from, to });
      return "go";
    }
    if (colorOf(target) !== color) out.push({ from, to });
    return "stop";
  };

  const leaps = LEAPS[type];
  if (leaps) {
    for (const [dx, dy] of leaps) land(at(x + dx, y + dy));
    return;
  }
  if (type === ROOK) {
    for (const [dx, dy] of WAZIR) for (let k = 1; land(at(x + dx * k, y + dy * k)) === "go"; k++);
    return;
  }
  if (type === PICKET) {
    for (const [dx, dy] of FERZ) {
      const first = at(x + dx, y + dy);
      if (first < 0 || isCitadel(first) || board[first]) continue;
      for (let k = 2; land(at(x + dx * k, y + dy * k)) === "go"; k++);
    }
    return;
  }
  if (type === GIRAFFE) {
    for (const [ux, uy] of WAZIR) {
      for (const side of [1, -1]) {
        // Диагональный шаг «вперёд по u» и вбок, затем прямо по u не меньше 3 клеток.
        const mx = x + ux + side * uy;
        const my = y + uy + side * ux;
        const middle = at(mx, my);
        if (middle < 0 || isCitadel(middle) || board[middle]) continue;
        for (let k = 1; ; k++) {
          const to = at(mx + ux * k, my + uy * k);
          if (to < 0 || isCitadel(to)) break;
          if (k < 3) {
            if (board[to]) break;
            continue;
          }
          if (land(to) === "stop") break;
        }
      }
    }
    return;
  }
  if (type === PAWN) {
    const dy = color === "w" ? 1 : -1;
    const ahead = at(x, y + dy);
    if (ahead >= 0 && !isCitadel(ahead) && !board[ahead]) out.push({ from, to: ahead });
    for (const dx of [-1, 1]) {
      const to = at(x + dx, y + dy);
      if (to >= 0 && !isCitadel(to) && board[to] && colorOf(board[to]) !== color) out.push({ from, to });
    }
  }
}

/** Бьёт ли сторона `by` клетку `sq`. Клетки цитаделей неуязвимы. */
export function isAttacked(board: Int16Array, sq: number, by: Color): boolean {
  if (isCitadel(sq)) return false;
  const x = xOf(sq);
  const y = yOf(sq);
  const is = (q: number, type: number) => q >= 0 && board[q] !== 0 && typeOf(board[q]) === type && colorOf(board[q]) === by;

  for (const type of [KING, PRINCE, ADVENTITIOUS, GENERAL, VIZIER, KNIGHT, ELEPHANT, CAMEL, ENGINE]) {
    for (const [dx, dy] of LEAPS[type]!) if (is(at(x - dx, y - dy), type)) return true;
  }
  const pawnY = by === "w" ? y - 1 : y + 1;
  if (is(at(x - 1, pawnY), PAWN) || is(at(x + 1, pawnY), PAWN)) return true;

  for (const [dx, dy] of WAZIR) {
    for (let k = 1; ; k++) {
      const q = at(x + dx * k, y + dy * k);
      if (q < 0) break;
      if (board[q]) {
        if (is(q, ROOK)) return true;
        break;
      }
    }
  }
  for (const [dx, dy] of FERZ) {
    for (let k = 1; ; k++) {
      const q = at(x + dx * k, y + dy * k);
      if (q < 0) break;
      if (board[q]) {
        if (k >= 2 && is(q, PICKET)) return true;
        break;
      }
    }
  }
  // Жираф: идём от клетки назад по прямой через пустые клетки; с 3-й пустой — её диагональный сосед.
  for (const [ux, uy] of WAZIR) {
    for (let j = 1; ; j++) {
      const qx = x - ux * j;
      const qy = y - uy * j;
      const q = at(qx, qy);
      if (q < 0 || isCitadel(q) || board[q]) break;
      if (j < 3) continue;
      for (const side of [1, -1]) if (is(at(qx - ux - side * uy, qy - uy - side * ux), GIRAFFE)) return true;
    }
  }
  return false;
}

function royals(board: Int16Array, color: Color): number[] {
  const found: number[] = [];
  for (let sq = 0; sq < SQUARES; sq++) {
    const piece = board[sq];
    if (piece && colorOf(piece) === color && isRoyalType(typeOf(piece))) found.push(sq);
  }
  return found;
}

/** Шах: королевская фигура единственная и под ударом. */
export function inCheck(state: State, color: Color = state.turn): boolean {
  const list = royals(state.board, color);
  return list.length === 1 && isAttacked(state.board, list[0], other(color));
}

/** Клетка единственной королевской фигуры под шахом (для подсветки) или -1. */
export function checkedSquare(state: State): number {
  const list = royals(state.board, state.turn);
  return list.length === 1 && isAttacked(state.board, list[0], other(state.turn)) ? list[0] : -1;
}

export function applyMove(state: State, move: Move): State {
  const board = state.board.slice();
  const color = state.turn;
  const swapped: [boolean, boolean] = [state.swapped[0], state.swapped[1]];
  if (move.swap) {
    const king = board[move.from];
    board[move.from] = board[move.to];
    board[move.to] = king;
    swapped[color === "w" ? 0 : 1] = true;
    return { board, turn: other(color), swapped };
  }
  let piece = board[move.from];
  board[move.from] = 0;
  board[move.to] = 0;
  let to = move.to;
  if (typeOf(piece) === PAWN && yOf(to) === (color === "w" ? RANKS - 1 : 0)) {
    const kind = kindOf(piece);
    if (kind === PAWN) {
      // Пешка пешек: возвращается на своё поле, потом на поле пешки шаха, потом — самозваный король.
      const stage = stageOf(piece);
      const next = stage === 0 ? PAWN_OF_PAWNS_START[color] : stage === 1 ? PAWN_OF_KINGS_START[color] : -1;
      if (next >= 0 && !board[next]) {
        piece = makePiece(color, PAWN, PAWN, stage + 1);
        to = next;
      } else {
        piece = makePiece(color, ADVENTITIOUS);
      }
    } else {
      piece = makePiece(color, kind === KING ? PRINCE : kind);
    }
  }
  board[to] = piece;
  return { board, turn: other(color), swapped };
}

function isLegalAfter(next: State, color: Color): boolean {
  const list = royals(next.board, color);
  if (list.length !== 1) return list.length > 1;
  return !isAttacked(next.board, list[0], other(color));
}

export function legalMoves(state: State): Move[] {
  const color = state.turn;
  const pseudo: Move[] = [];
  for (let sq = 0; sq < SQUARES; sq++) {
    const piece = state.board[sq];
    if (piece && colorOf(piece) === color) pieceMoves(state.board, sq, pseudo);
  }
  const legal = pseudo.filter((move) => isLegalAfter(applyMove(state, move), color));
  const index = color === "w" ? 0 : 1;
  if (!state.swapped[index] && (legal.length === 0 || inCheck(state, color))) {
    let king = -1;
    for (let sq = 0; sq < SQUARES; sq++) {
      const piece = state.board[sq];
      if (piece && colorOf(piece) === color && typeOf(piece) === KING) king = sq;
    }
    if (king >= 0 && !isCitadel(king)) {
      for (let sq = 0; sq < 110; sq++) {
        const piece = state.board[sq];
        if (sq === king || !piece || colorOf(piece) !== color) continue;
        const move: Move = { from: king, to: sq, swap: true };
        if (isLegalAfter(applyMove(state, move), color)) legal.push(move);
      }
    }
  }
  return legal;
}

/** Какая сторона заняла чужую цитадель (это ничья) — или null. */
function citadelEntered(board: Int16Array): boolean {
  const inBlack = board[CITADEL_BLACK];
  const inWhite = board[CITADEL_WHITE];
  return (inBlack !== 0 && colorOf(inBlack) === "w") || (inWhite !== 0 && colorOf(inWhite) === "b");
}

export function outcome(state: State, moves: Move[] = legalMoves(state)): Outcome {
  if (citadelEntered(state.board)) return { over: true, winner: null, reason: "citadel" };
  if (moves.length > 0) return { over: false };
  return { over: true, winner: other(state.turn), reason: inCheck(state) ? "checkmate" : "stalemate" };
}

export const sameMove = (a: Move, b: Move) => a.from === b.from && a.to === b.to && !a.swap === !b.swap;

/** Проигрывает ходы с начала; null — если какой-то ход нелегален (повреждённое сохранение). */
export function replay(moves: Move[]): State[] | null {
  const states = [initialState()];
  for (const move of moves) {
    const current = states[states.length - 1];
    if (outcome(current).over || !legalMoves(current).some((legal) => sameMove(legal, move))) return null;
    states.push(applyMove(current, move));
  }
  return states;
}

// ---------- Бот ----------

/** Цена фигур в сантипешках (королевские — запасные «жизни», шах бесценен). */
export const VALUES: Record<PieceType, number> = {
  [KING]: 0,
  [PRINCE]: 350,
  [ADVENTITIOUS]: 350,
  [GENERAL]: 150,
  [VIZIER]: 150,
  [GIRAFFE]: 450,
  [PICKET]: 330,
  [KNIGHT]: 300,
  [ROOK]: 500,
  [ELEPHANT]: 130,
  [CAMEL]: 250,
  [ENGINE]: 140,
  [PAWN]: 100,
};

/** Характер бота: множители к позиционным слагаемым оценки (1 — нейтрально). */
export type BotStyle = { advance: number; centre: number; shelter: number };
const NEUTRAL: BotStyle = { advance: 1, centre: 1, shelter: 1 };

/** Оценка с точки зрения стороны, чей ход. */
export function evaluate(state: State, style: BotStyle = NEUTRAL): number {
  let score = 0;
  for (let sq = 0; sq < 110; sq++) {
    const piece = state.board[sq];
    if (!piece) continue;
    const type = typeOf(piece);
    const white = colorOf(piece) === "w";
    const x = xOf(sq);
    const y = yOf(sq);
    let value = VALUES[type];
    if (type === PAWN) value += (white ? y - 2 : 7 - y) * 8 * style.advance;
    else if (type === KING) value -= (white ? y : 9 - y) * 6 * style.shelter; // шах держится дома
    else value += (12 - 3 * (Math.abs(x - 5) + Math.abs(y - 4.5)) / 2) * style.centre;
    score += white ? value : -value;
  }
  return state.turn === "w" ? score : -score;
}

const MATE = 100_000;

class Timeout extends Error {}

type SearchContext = { deadline: number; nodes: number; style: BotStyle };

function orderMoves(state: State, moves: Move[], first: Move | null): Move[] {
  const weight = (move: Move) => {
    if (first && sameMove(move, first)) return 1e9;
    const victim = move.swap ? 0 : state.board[move.to];
    return victim ? VALUES[typeOf(victim)] * 10 - VALUES[typeOf(state.board[move.from])] / 10 + 1000 : 0;
  };
  return moves.map((move) => [weight(move), move] as const).sort((a, b) => b[0] - a[0]).map(([, move]) => move);
}

function quiesce(state: State, alpha: number, beta: number, ctx: SearchContext, depth: number): number {
  tick(ctx);
  const stand = evaluate(state, ctx.style);
  if (stand >= beta || depth <= 0) return stand;
  if (stand > alpha) alpha = stand;
  const captures = legalMoves(state).filter((move) => !move.swap && state.board[move.to] !== 0);
  for (const move of orderMoves(state, captures, null)) {
    const next = applyMove(state, move);
    const score = citadelEntered(next.board) ? 0 : -quiesce(next, -beta, -alpha, ctx, depth - 1);
    if (score >= beta) return score;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

function tick(ctx: SearchContext) {
  if (++ctx.nodes % 512 === 0 && Date.now() > ctx.deadline) throw new Timeout();
}

function search(state: State, depth: number, alpha: number, beta: number, ply: number, ctx: SearchContext): number {
  tick(ctx);
  const moves = legalMoves(state);
  // Ходов нет — поражение (и мат, и пат).
  if (moves.length === 0) return -MATE + ply;
  if (depth <= 0) return quiesce(state, alpha, beta, ctx, 4);
  let best = -Infinity;
  for (const move of orderMoves(state, moves, null)) {
    const next = applyMove(state, move);
    const score = citadelEntered(next.board) ? 0 : -search(next, depth - 1, -beta, -alpha, ply + 1, ctx);
    if (score > best) best = score;
    if (score > alpha) alpha = score;
    if (alpha >= beta) break;
  }
  return best;
}

export type BotLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export const BOT_LEVELS: BotLevel[] = [1, 2, 3, 4, 5, 6, 7, 8];

/**
 * Глубина, лимит времени, «шум» оценки (слабым — ошибки по-человечески) и характер.
 * Уровни 1–3 — прежние «Новичок / Любитель / Сильный»; 4–8 — именные боты с манерой игры.
 */
export const LEVELS: Record<BotLevel, { depth: number; ms: number; noise: number; style: BotStyle }> = {
  1: { depth: 1, ms: 400, noise: 160, style: NEUTRAL },
  2: { depth: 2, ms: 1200, noise: 40, style: NEUTRAL },
  3: { depth: 6, ms: 1800, noise: 0, style: NEUTRAL },
  // Нападающий: гонит пешки и фигуры вперёд, мало заботится о своём шахе.
  4: { depth: 2, ms: 1000, noise: 70, style: { advance: 2, centre: 1.6, shelter: 0.3 } },
  // Осторожный: держит шаха дома и считает чуть глубже.
  5: { depth: 3, ms: 1200, noise: 30, style: { advance: 0.5, centre: 0.8, shelter: 2.5 } },
  // Стратег: центр и порядок, ошибается редко.
  6: { depth: 4, ms: 1500, noise: 15, style: { advance: 1, centre: 2, shelter: 1.2 } },
  // Агрессивный и сильный.
  7: { depth: 5, ms: 2200, noise: 8, style: { advance: 1.8, centre: 1.4, shelter: 0.6 } },
  // Самый сильный: глубокий поиск без шума.
  8: { depth: 9, ms: 3500, noise: 0, style: NEUTRAL },
};

/** Ход бота: итеративное углубление с лимитом времени. null — ходов нет. */
export function chooseMove(state: State, level: BotLevel, random: () => number = Math.random): Move | null {
  const moves = legalMoves(state);
  if (moves.length === 0) return null;
  if (moves.length === 1) return moves[0];
  const { depth: maxDepth, ms, noise, style } = LEVELS[level];
  const ctx: SearchContext = { deadline: Date.now() + ms, nodes: 0, style };
  const jitter = new Map(moves.map((move) => [move, (random() - 0.5) * 2 * noise]));
  let bestMove = moves[0];
  for (let depth = 1; depth <= maxDepth; depth++) {
    try {
      let alpha = -Infinity;
      let current = bestMove;
      for (const move of orderMoves(state, moves, bestMove)) {
        const next = applyMove(state, move);
        const score =
          (citadelEntered(next.board) ? 0 : -search(next, depth - 1, -Infinity, -(alpha - noise), 1, ctx)) + jitter.get(move)!;
        if (score > alpha) {
          alpha = score;
          current = move;
        }
      }
      bestMove = current;
      if (alpha > MATE / 2) break;
    } catch (error) {
      if (error instanceof Timeout) break;
      throw error;
    }
  }
  return bestMove;
}
