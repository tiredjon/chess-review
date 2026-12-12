import assert from "node:assert/strict";
import { test } from "node:test";

// Тип-импорты стираются; сам модуль — чистые функции.
const { parseFilters, filtersHref, isFiltered } = await import("./games-filters.ts");

const sources = ["lichess", "chesscom", "pgn"];

test("parseFilters отбрасывает неизвестные значения", () => {
  const f = parseFilters({ source: "x", outcome: "win", color: "green", q: "ab" }, sources);
  assert.deepEqual(f, { source: null, outcome: "win", color: null, q: "ab" });
});

test("filtersHref пропускает пустые фильтры", () => {
  assert.equal(filtersHref({ source: null, outcome: null, color: null, q: " " }), "/games");
  assert.equal(
    filtersHref({ source: "pgn", outcome: "loss", color: "black", q: " Sicilian " }),
    "/games?source=pgn&outcome=loss&color=black&q=Sicilian",
  );
});

test("isFiltered", () => {
  assert.equal(isFiltered({ source: null, outcome: null, color: null, q: "" }), false);
  assert.equal(isFiltered({ source: null, outcome: "draw", color: null, q: "" }), true);
});
