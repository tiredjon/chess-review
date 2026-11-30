// node --test src/components/middlegames/scoring.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  evaluatePlay,
  goalFor,
  guessVerdict,
  keepThreshold,
  totalScore,
  verdictPoints,
  winFor,
  worstMove,
} from "./scoring.ts";

test("guess verdicts and points", () => {
  assert.equal(guessVerdict(true, null), "master");
  assert.equal(guessVerdict(false, -3), "equal");
  assert.equal(guessVerdict(false, 2), "equal");
  assert.equal(guessVerdict(false, 5.9), "good");
  assert.equal(guessVerdict(false, 12), "weak");
  assert.equal(guessVerdict(false, null), "unknown");
  assert.deepEqual(["master", "equal", "good", "weak", "unknown"].map(verdictPoints), [2, 2, 1, 0, null]);
});

test("total score skips unknown moves", () => {
  assert.deepEqual(totalScore([]), { score: 0, max: 0, share: null, passed: false });
  const score = totalScore(["master", "good", "weak", "unknown", "equal"]);
  assert.equal(score.score, 5);
  assert.equal(score.max, 8);
  assert.equal(score.passed, true);
  assert.equal(totalScore(["good", "weak", "master"]).passed, false); // 3 из 6
});

test("goal and threshold from the start evaluation", () => {
  assert.equal(goalFor(80), "win");
  assert.equal(goalFor(65), "win");
  assert.equal(goalFor(50), "hold");
  assert.equal(goalFor(34.9), null);
  assert.equal(keepThreshold("win", 90), 60);
  assert.equal(keepThreshold("hold", 50), 40);
  assert.equal(keepThreshold("hold", 30), 25);
});

const base = { goal: "win", threshold: 60, human: "white", humanMoves: 3, playMoves: 10, finalWin: undefined, end: null };

test("play status: moves, judging, verdict", () => {
  assert.deepEqual(evaluatePlay(base), { state: "playing" });
  assert.deepEqual(evaluatePlay({ ...base, humanMoves: 10 }), { state: "judging" });
  assert.deepEqual(evaluatePlay({ ...base, humanMoves: 10, finalWin: 61 }), { state: "success", reason: "kept" });
  assert.deepEqual(evaluatePlay({ ...base, humanMoves: 10, finalWin: 59 }), { state: "failure", reason: "dropped" });
});

test("play status: game ends by the rules", () => {
  const mate = (winner) => ({ reason: "checkmate", winner });
  assert.deepEqual(evaluatePlay({ ...base, end: mate("white") }), { state: "success", reason: "mate" });
  assert.deepEqual(evaluatePlay({ ...base, end: mate("black") }), { state: "failure", reason: "mated" });
  assert.deepEqual(evaluatePlay({ ...base, end: { reason: "resign", winner: "black" } }), { state: "failure", reason: "resigned" });
  const draw = { reason: "repetition", winner: null };
  assert.deepEqual(evaluatePlay({ ...base, end: draw }), { state: "failure", reason: "draw_rules" });
  assert.deepEqual(evaluatePlay({ ...base, goal: "hold", end: draw }), { state: "success", reason: "draw_rules" });
});

test("worst move", () => {
  assert.equal(worstMove(70, [68, 66, 64]), null);
  assert.deepEqual(worstMove(70, [68, 50, undefined, 45]), { index: 1, drop: 18 });
  assert.deepEqual(worstMove(70, [68, 50, undefined, 30]), { index: 3, drop: 20 });
});

test("win percent from the side to move", () => {
  assert.equal(winFor("white", "white", { cp: 0, mate: null }), 50);
  assert.equal(winFor("black", "white", { cp: null, mate: 3 }), 0);
  assert.ok(winFor("white", "white", { cp: 300, mate: null }) > 75);
  assert.ok(Math.abs(winFor("black", "white", { cp: 300, mate: null }) - (100 - winFor("white", "white", { cp: 300, mate: null }))) < 1e-9);
});
