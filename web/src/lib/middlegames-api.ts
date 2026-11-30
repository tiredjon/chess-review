// Клиент API тренажёра миттельшпиля (`backend/app/api/middlegames.py`): «Ход мастера» по партиям
// книг, позиции из своих партий, попытки.
import type { MiddlegameGoal } from "@/components/middlegames/scoring";
import { request } from "./api";
import type { Color } from "./types";

export type MiddlegameProgress = {
  attempts: number;
  successes: number;
  /** Лучший результат «Хода мастера», % от максимума очков; у позиций из партий — null. */
  best: number | null;
};

export type MasterMove = {
  /** Полуход партии после хода. */
  ply: number;
  uci: string;
  san: string;
  /** Ход ученика (его угадывают); иначе — ответ соперника. */
  student: boolean;
  /** Комментарий автора книги (по-английски); пусто — нет. */
  comment: string;
};

export type MasterExercise = MiddlegameProgress & {
  /** Ключ партии книги — ключ попытки. */
  key: string;
  white: string;
  black: string;
  year: number | null;
  event: string | null;
  opening: string | null;
  annotator: string;
  book: string | null;
  result: string;
  /** Цвет ученика — победитель партии, он же на ходу в `fen`. */
  color: Color;
  fen: string;
  start_ply: number;
  intro_san: string[];
  /** С `fen`: ходы ученика и ответы соперника по очереди; последний — ход ученика. */
  moves: MasterMove[];
  guesses: number;
};

export type MiddlegamePosition = MiddlegameProgress & {
  /** Id хода — ключ попытки. */
  key: string;
  fen: string;
  goal: MiddlegameGoal;
  game_id: string;
  ply: number;
  played_at: string | null;
  opponent: string;
  /** Ход, сыгранный в партии (ошибка). */
  san: string;
  best_san: string | null;
  win_before: number;
};

export type MiddlegameAttempt =
  | { source: "master"; key: string; success: boolean; score: number; max_score: number; plies: number }
  | { source: "game"; key: string; success: boolean; goal: MiddlegameGoal; plies: number };

export const middlegamesApi = {
  master: () => request<{ points_per_move: number; exercises: MasterExercise[] }>("/middlegames/master"),
  mine: (limit?: number) =>
    request<{ play_moves: number; positions: MiddlegamePosition[] }>(`/middlegames/mine${limit ? `?limit=${limit}` : ""}`),
  attempt: (body: MiddlegameAttempt) =>
    request<MiddlegameProgress>("/middlegames/attempts", { method: "POST", body: JSON.stringify(body) }),
};
