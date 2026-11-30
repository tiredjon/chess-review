// Оценка ходов и итог попытки в тренажёре миттельшпиля: чистая логика без React и алиасов `@/`,
// чтобы её исполнял Node напрямую (≥ 23 — .ts без компиляции).
//
//   Тесты: cd web && node --test src/components/middlegames/scoring.test.mjs
//
// Числа отбора — в `backend/app/middlegames/rules.py`, здесь — то, что считает фронт.
//
// «Ход мастера»: за ход как в партии — 2 очка; иначе движок сравнивает позицию после хода
// ученика с позицией после хода мастера (win% глазами ученика): потеря ≤ CLOSE_LOSS — 2 очка
// («не хуже мастера»), ≤ GOOD_LOSS — 1 («хороший ход»), больше — 0. Ход, который движок не
// оценил, в счёт не идёт. Упражнение пройдено — набрано ≥ PASS_SHARE от максимума.
//
// «Из моих партий»: цель по win% стартовой позиции (оценка движка): ≥ WIN_GOAL_MIN — сохранить
// перевес (после PLAY_MOVES своих ходов win% ≥ WIN_KEEP), иначе — удержать позицию (win% не
// ниже стартового больше чем на HOLD_SLACK и не ниже HOLD_FLOOR). Мат сопернику — успех,
// мат себе и сдача — провал, ничья по правилам — успех только у цели «удержать».

export type Color = "white" | "black";
export type MiddlegameGoal = "win" | "hold";

export const POINTS_PER_MOVE = 2;
export const CLOSE_LOSS = 2;
export const GOOD_LOSS = 6;
export const PASS_SHARE = 0.6;

export const WIN_GOAL_MIN = 65;
export const HOLD_GOAL_MIN = 35;
export const WIN_KEEP = 60;
export const HOLD_SLACK = 10;
export const HOLD_FLOOR = 25;
/** Потеря win% за один ход, начиная с которой ход — ошибка (как mistake в разборе). */
export const MISTAKE_DROP = 10;

export type GuessVerdict = "master" | "equal" | "good" | "weak" | "unknown";

/**
 * Вердикт хода ученика. `loss` — win% после хода мастера минус win% после хода ученика (глазами
 * ученика); null — оценки нет.
 */
export function guessVerdict(exact: boolean, loss: number | null): GuessVerdict {
  if (exact) return "master";
  if (loss === null) return "unknown";
  if (loss <= CLOSE_LOSS) return "equal";
  if (loss <= GOOD_LOSS) return "good";
  return "weak";
}

export function verdictPoints(verdict: GuessVerdict): number | null {
  switch (verdict) {
    case "master":
    case "equal":
      return POINTS_PER_MOVE;
    case "good":
      return 1;
    case "weak":
      return 0;
    case "unknown":
      return null;
  }
}

export type Score = { score: number; max: number; share: number | null; passed: boolean };

export function totalScore(verdicts: readonly GuessVerdict[]): Score {
  let score = 0;
  let max = 0;
  for (const verdict of verdicts) {
    const points = verdictPoints(verdict);
    if (points === null) continue;
    score += points;
    max += POINTS_PER_MOVE;
  }
  const share = max > 0 ? score / max : null;
  return { score, max, share, passed: share !== null && share >= PASS_SHARE };
}

/** Цель по оценке движком стартовой позиции; null — позиция уже плохая, тренировать нечего. */
export function goalFor(startWin: number): MiddlegameGoal | null {
  if (startWin >= WIN_GOAL_MIN) return "win";
  if (startWin >= HOLD_GOAL_MIN) return "hold";
  return null;
}

/** Порог win% после PLAY_MOVES своих ходов. */
export function keepThreshold(goal: MiddlegameGoal, startWin: number): number {
  if (goal === "win") return WIN_KEEP;
  return Math.max(HOLD_FLOOR, Math.round(startWin - HOLD_SLACK));
}

export type RulesEnd = {
  reason: "checkmate" | "stalemate" | "repetition" | "fifty_moves" | "insufficient_material" | "resign";
  winner: Color | null;
};

export type PlayStatus =
  | { state: "playing" }
  /** Ходы сыграны, ждём оценку последней позиции. */
  | { state: "judging" }
  | { state: "success"; reason: "kept" | "mate" | "draw_rules" }
  | { state: "failure"; reason: "dropped" | "mated" | "resigned" | "draw_rules" };

export type PlayInput = {
  goal: MiddlegameGoal;
  threshold: number;
  human: Color;
  /** Своих ходов сыграно. */
  humanMoves: number;
  playMoves: number;
  /** Win% ученика после его последнего хода, когда сыграны все ходы; undefined — ещё считается. */
  finalWin: number | undefined;
  end: RulesEnd | null;
};

export function evaluatePlay(input: PlayInput): PlayStatus {
  const { end, human, goal } = input;
  if (end) {
    if (end.reason === "resign") return { state: "failure", reason: "resigned" };
    if (end.winner === human) return { state: "success", reason: "mate" };
    if (end.winner !== null) return { state: "failure", reason: "mated" };
    return goal === "hold" ? { state: "success", reason: "draw_rules" } : { state: "failure", reason: "draw_rules" };
  }
  if (input.humanMoves < input.playMoves) return { state: "playing" };
  if (input.finalWin === undefined) return { state: "judging" };
  return input.finalWin >= input.threshold ? { state: "success", reason: "kept" } : { state: "failure", reason: "dropped" };
}

/**
 * Ход с наибольшей потерей win% (глазами ученика) — «момент» для показа после провала.
 * `wins[i]` — win% после i-го своего хода, `start` — до первого. null — потерь ≥ MISTAKE_DROP нет.
 */
export function worstMove(start: number, wins: readonly (number | undefined)[]): { index: number; drop: number } | null {
  let previous = start;
  let worst: { index: number; drop: number } | null = null;
  wins.forEach((win, index) => {
    if (win === undefined) return;
    const drop = previous - win;
    if (drop >= MISTAKE_DROP && (worst === null || drop > worst.drop)) worst = { index, drop };
    previous = win;
  });
  return worst;
}

/** Win% стороны `color` по оценке позиции глазами ходящего (cp / mate), формула Lichess. */
export function winFor(color: Color, toMove: Color, line: { cp: number | null; mate: number | null }): number {
  let win: number;
  if (line.mate !== null) win = line.mate > 0 ? 100 : 0;
  else {
    const cp = Math.max(-1000, Math.min(1000, line.cp ?? 0));
    win = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
  }
  return color === toMove ? win : 100 - win;
}
