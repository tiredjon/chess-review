// Web Worker бота шахмат Тамерлана: поиск идёт до ~2 с и не должен морозить страницу.
import { chooseMove, type BotLevel, type Color } from "./engine";

export type BotRequest = { id: number; board: number[]; turn: Color; swapped: [boolean, boolean]; level: BotLevel };
export type BotReply = { id: number; move: { from: number; to: number; swap?: boolean } | null };

self.onmessage = (event: MessageEvent<BotRequest>) => {
  const { id, board, turn, swapped, level } = event.data;
  const move = chooseMove({ board: Int16Array.from(board), turn, swapped }, level);
  const reply: BotReply = { id, move };
  self.postMessage(reply);
};
