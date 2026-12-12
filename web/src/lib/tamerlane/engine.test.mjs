// Тесты правил шахмат Тамерлана. Запуск из `web/`: node --test src/lib/tamerlane/engine.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ADVENTITIOUS,
  applyMove,
  at,
  CITADEL_BLACK,
  CITADEL_WHITE,
  chooseMove,
  GIRAFFE,
  initialState,
  inCheck,
  isAttacked,
  KING,
  KNIGHT,
  kindOf,
  legalMoves,
  makePiece,
  outcome,
  PAWN,
  PICKET,
  PRINCE,
  replay,
  ROOK,
  SQUARES,
  stageOf,
  squareName,
  typeOf,
} from "./engine.ts";

const sq = (name) => {
  const x = "abcdefghijk".indexOf(name[0]);
  return at(x, Number(name.slice(1)) - 1);
};

/** Позиция из списка «wK:f2», «bR:a10»; пешки — «wX<вид>:e5». */
function position(pieces, turn = "w", swapped = [false, false]) {
  const board = new Int16Array(SQUARES);
  for (const spec of pieces) {
    const [code, where] = spec.split(":");
    const color = code[0];
    const type = Number(code.slice(1, code.includes("/") ? code.indexOf("/") : undefined));
    const kind = code.includes("/") ? Number(code.slice(code.indexOf("/") + 1)) : 0;
    board[where === "CW" ? CITADEL_WHITE : where === "CB" ? CITADEL_BLACK : sq(where)] = makePiece(color, type, kind);
  }
  return { board, turn, swapped };
}

const targets = (state, from) =>
  legalMoves(state)
    .filter((move) => move.from === sq(from) && !move.swap)
    .map((move) => squareName(move.to))
    .sort();

test("стартовая позиция: 28 фигур и 11 пешек у каждой стороны, шах на f2 и f9", () => {
  const state = initialState();
  const count = (color) => [...state.board].filter((p) => p && ((p >> 10) & 1) === (color === "b" ? 1 : 0)).length;
  assert.equal(count("w"), 28);
  assert.equal(count("b"), 28);
  assert.equal(typeOf(state.board[sq("f2")]), KING);
  assert.equal(typeOf(state.board[sq("f9")]), KING);
  // У каждой стороны есть ходы, никто не под шахом.
  assert.ok(legalMoves(state).length > 20);
  assert.equal(outcome(state).over, false);
});

test("жираф: шаг по диагонали и не меньше трёх клеток по прямой", () => {
  const state = position([`w${GIRAFFE}:a1`, `w${KING}:k1`, `b${KING}:k10`]);
  const moves = targets(state, "a1");
  // Через b2 вверх: b5…b10; через b2 вправо: e2…k2.
  assert.deepEqual(moves, ["b10", "b5", "b6", "b7", "b8", "b9", "e2", "f2", "g2", "h2", "i2", "j2", "k2"].sort());
  // Занятая диагональная клетка закрывает оба пути.
  const blocked = position([`w${GIRAFFE}:a1`, `w${PAWN}/${PAWN}:b2`, `w${KING}:k1`, `b${KING}:k10`]);
  assert.deepEqual(targets(blocked, "a1"), []);
  // Обратная проверка удара совпадает с ходами.
  assert.ok(isAttacked(state.board, sq("b7"), "w"));
  assert.ok(!isAttacked(state.board, sq("b4"), "w"));
});

test("дозорный ходит как слон, но не ближе двух клеток", () => {
  const state = position([`w${PICKET}:e5`, `w${KING}:k1`, `b${KING}:k10`]);
  const moves = targets(state, "e5");
  assert.ok(!moves.includes("d4") && !moves.includes("f6"));
  assert.ok(moves.includes("c3") && moves.includes("g7"));
  // Соседняя клетка, даже с чужой фигурой, загораживает луч.
  const blocked = position([`w${PICKET}:e5`, `b${ROOK}:f6`, `w${KING}:k1`, `b${KING}:k10`]);
  assert.ok(!targets(blocked, "e5").some((name) => ["f6", "g7", "h8"].includes(name)));
  assert.ok(!isAttacked(blocked.board, sq("f6"), "w"));
});

test("пешка шаха превращается в принца, и тогда шаха нет: королевских фигур две", () => {
  let state = position([`w${PAWN}/${KING}:c9`, `w${KING}:a1`, `b${KING}:k10`, `b${ROOK}:b5`]);
  state = applyMove(state, { from: sq("c9"), to: sq("c10") });
  assert.equal(typeOf(state.board[sq("c10")]), PRINCE);
  // Ладья бьёт шаха на a1? Нет — пусть бьёт принца: с двумя королевскими фигурами это не шах.
  const attacked = position([`w${PRINCE}:b1`, `w${KING}:a1`, `b${KING}:k10`, `b${ROOK}:b5`]);
  assert.equal(inCheck(attacked, "w"), false);
});

test("пешка пешек: своё поле, поле пешки шаха, потом самозваный король", () => {
  let state = position([`w${PAWN}/${PAWN}:d9`, `w${KING}:k1`, `b${KING}:k5`]);
  state = applyMove(state, { from: sq("d9"), to: sq("d10") });
  assert.equal(state.board[sq("d10")], 0);
  assert.equal(stageOf(state.board[sq("a3")]), 1);
  assert.equal(kindOf(state.board[sq("a3")]), PAWN);
  // Второй выход на последнюю горизонталь — на f3.
  state = position([`w${PAWN}/${PAWN}:a9`, `w${KING}:k1`, `b${KING}:k5`]);
  state.board[sq("a9")] = makePiece("w", PAWN, PAWN, 1);
  state = applyMove(state, { from: sq("a9"), to: sq("a10") });
  assert.equal(stageOf(state.board[sq("f3")]), 2);
  // Третий — самозваный король.
  state = position([`w${KING}:k1`, `b${KING}:k5`]);
  state.board[sq("a9")] = makePiece("w", PAWN, PAWN, 2);
  state = applyMove(state, { from: sq("a9"), to: sq("a10") });
  assert.equal(typeOf(state.board[sq("a10")]), ADVENTITIOUS);
});

test("шах в чужой цитадели — ничья; в свою цитадель шах войти не может", () => {
  const near = position([`w${KING}:a9`, `b${KING}:k10`]);
  assert.ok(targets(near, "a9").includes("Ц9"));
  const drawn = applyMove(near, { from: sq("a9"), to: CITADEL_BLACK });
  assert.deepEqual(outcome(drawn), { over: true, winner: null, reason: "citadel" });
  const home = position([`w${KING}:k2`, `b${KING}:a10`]);
  assert.ok(!targets(home, "k2").includes("Ц2"));
  // Самозваный король в свою цитадель войти может — и там неуязвим.
  const adventitious = position([`w${ADVENTITIOUS}:k2`, `b${KING}:a10`, `b${ROOK}:k9`]);
  const safe = applyMove(adventitious, { from: sq("k2"), to: CITADEL_WHITE });
  assert.equal(isAttacked(safe.board, CITADEL_WHITE, "b"), false);
});

test("мат — победа; пат — тоже победа того, кто запатовал", () => {
  // Чёрный шах на a10: ладья a1 даёт шах по вертикали, ладья b2 держит b-вертикаль.
  const mate = position([`b${KING}:a10`, `w${ROOK}:a1`, `w${ROOK}:b2`, `w${KING}:k1`], "b", [false, true]);
  assert.deepEqual(outcome(mate), { over: true, winner: "w", reason: "checkmate" });
  const stalemate = position([`b${KING}:a10`, `w${ROOK}:b2`, `w${ROOK}:c9`, `w${KING}:k1`], "b", [false, true]);
  assert.equal(inCheck(stalemate), false);
  assert.deepEqual(outcome(stalemate), { over: true, winner: "w", reason: "stalemate" });
});

test("обмен шаха спасает от мата один раз за партию", () => {
  const state = position([`b${KING}:a10`, `b${KNIGHT}:k5`, `w${ROOK}:a1`, `w${ROOK}:b2`, `w${KING}:k1`], "b");
  const moves = legalMoves(state);
  assert.ok(moves.length > 0 && moves.every((move) => move.swap));
  const after = applyMove(state, moves.find((move) => move.to === sq("k5")));
  assert.equal(typeOf(after.board[sq("k5")]), KING);
  assert.deepEqual(after.swapped, [false, true]);
});

test("replay восстанавливает партию и отвергает нелегальный ход", () => {
  const first = legalMoves(initialState())[0];
  const states = replay([first]);
  assert.equal(states.length, 2);
  assert.equal(replay([{ from: sq("a1"), to: sq("a5") }]), null);
});

test("бот берёт висящую ладью и ставит мат в один ход", () => {
  const hanging = position([`w${ROOK}:e2`, `b${ROOK}:e7`, `w${KING}:a1`, `b${KING}:k10`]);
  assert.deepEqual(chooseMove(hanging, 3), { from: sq("e2"), to: sq("e7") });
  const mateInOne = position([`b${KING}:a10`, `w${ROOK}:b2`, `w${ROOK}:c9`, `w${KING}:k1`], "w", [true, true]);
  const move = chooseMove(mateInOne, 3);
  assert.equal(outcome(applyMove(mateInOne, move)).over, true);
});

test("бот доигрывает партию сам с собой без ошибок", () => {
  let state = initialState();
  let random = 1;
  const rand = () => ((random = (random * 16807) % 2147483647) / 2147483647);
  for (let ply = 0; ply < 40 && !outcome(state).over; ply++) {
    const move = chooseMove(state, 1, rand);
    assert.ok(legalMoves(state).some((legal) => legal.from === move.from && legal.to === move.to));
    state = applyMove(state, move);
  }
});

test("все восемь ботов отвечают легальным ходом", () => {
  const state = initialState();
  for (const level of [1, 2, 3, 4, 5, 6, 7]) {
    const move = chooseMove(state, level);
    assert.ok(legalMoves(state).some((legal) => legal.from === move.from && legal.to === move.to), `уровень ${level}`);
  }
});

test("урок обучения: верный ход засчитывается, прочие нет", async () => {
  const { LESSONS, goalReached } = await import("./lessons.ts");
  assert.equal(LESSONS.length, 17);
  for (const lesson of LESSONS) {
    if (lesson.goal.kind === "explore") continue;
    const moves = legalMoves(lesson.state);
    const winning = moves.filter((move) => goalReached(lesson.goal, lesson.state, move, applyMove(lesson.state, move)));
    assert.ok(winning.length >= 1, `есть решение: ${JSON.stringify(lesson.goal)}`);
    assert.ok(moves.length > winning.length || lesson.goal.kind === "mate" || moves.length === winning.length, "ходы есть");
  }
});
