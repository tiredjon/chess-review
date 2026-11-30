"use client";

// Оценка позиции для тренажёра миттельшпиля → win% нужной стороны. Считает Stockfish в браузере
// (один воркер на вкладку, одна линия, глубина EVAL_DEPTH, не дольше EVAL_MS): сервер в это время
// может быть занят разбором партий, а здесь ответ нужен за секунду-две. Нет WebAssembly или
// движок не загрузился — сервер (`POST /engine/analyse`). Ответы — в кэше вкладки, одинаковые
// запросы склеиваются.
import { Chess } from "chess.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { sideToMove } from "@/lib/chess";
import { engineSupported, Stockfish } from "@/lib/engine/stockfish";
import type { Color } from "@/lib/types";
import { winFor } from "./scoring";

/** Ключ позиции без счётчиков ходов. */
const keyOf = (fen: string) => fen.split(" ").slice(0, 4).join(" ");

const EVAL_DEPTH = 16;
const EVAL_MS = 1500;

let browserEngine: Promise<Stockfish> | null = null;

/** Оценка позиции глазами ходящего: движком в браузере, при сбое — сервером. */
async function lineOf(fen: string): Promise<{ cp: number | null; mate: number | null } | null> {
  if (engineSupported()) {
    try {
      browserEngine ??= Stockfish.create();
      const engine = await browserEngine;
      const { lines } = await engine.search({ fen, depth: EVAL_DEPTH, movetime: EVAL_MS });
      const line = lines[0];
      if (line) return { cp: line.cp ?? null, mate: line.mate ?? null };
    } catch (error) {
      console.warn("browser engine failed, using server", error);
      browserEngine = null;
    }
  }
  const out = await api.explore(fen);
  return out.lines[0] ?? null;
}

/** Win% белых; null — оценить не удалось. */
const cache = new Map<string, Promise<number | null>>();

function terminalWhiteWin(fen: string): number | null {
  const board = new Chess(fen);
  if (board.moves().length > 0) return null;
  if (!board.isCheckmate()) return 50;
  return sideToMove(fen) === "white" ? 0 : 100;
}

function whiteWin(fen: string): Promise<number | null> {
  const key = keyOf(fen);
  const known = cache.get(key);
  if (known) return known;
  const terminal = terminalWhiteWin(fen);
  const request =
    terminal !== null
      ? Promise.resolve(terminal)
      : lineOf(fen)
          .then((line) => (line ? winFor("white", sideToMove(fen), line) : null))
          .catch((error: unknown) => {
            console.warn("middlegame eval failed", error);
            cache.delete(key);
            return null;
          });
  cache.set(key, request);
  return request;
}

export async function positionWin(fen: string, color: Color): Promise<number | null> {
  const win = await whiteWin(fen);
  return win === null ? null : color === "white" ? win : 100 - win;
}

export type WinState = number | null | undefined;

/**
 * Win% стороны `color` в позициях `fens`: `undefined` — считается, `null` — оценки нет.
 * Позиции оцениваются по очереди (запросы к серверу не идут пачкой).
 */
export function useWins(fens: readonly string[], color: Color): (fen: string) => WinState {
  const [wins, setWins] = useState<Record<string, number | null>>({});
  const busy = useRef(false);
  const next = fens.find((fen) => !(keyOf(fen) in wins));

  useEffect(() => {
    if (next === undefined || busy.current) return;
    busy.current = true;
    let cancelled = false;
    void positionWin(next, color).then((win) => {
      busy.current = false;
      if (!cancelled) setWins((prev) => ({ ...prev, [keyOf(next)]: win }));
    });
    return () => {
      cancelled = true;
      busy.current = false;
    };
  }, [next, color]);

  return useCallback((fen: string) => wins[keyOf(fen)], [wins]);
}
