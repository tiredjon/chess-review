// Рисунки фигур Тамерлана, которых нет в обычном наборе, — в духе «деревянных» фигур Chess.com:
// плоский силуэт, толстый тёмный контур, текстура дерева, тень справа и подставка снизу.
// Координаты в квадрате 100×100. `body` — силуэт (заливка + контур); `parts` — детали поверх.

export type ArtPart = {
  d: string;
  /** shade — тень цвета фигуры, light — светлая вставка (бивни, камни), ink — заливка контурным цветом. */
  fill: "body" | "shade" | "light" | "ink" | "none";
  /** Обводить контуром (по умолчанию да, кроме ink). */
  stroke?: boolean;
  width?: number;
};

export type Art = { body: string[]; parts: ArtPart[] };

/** Общая подставка, как у фигур Chess.com. */
export const BASE = "M19 91 L19 85 Q19 78 27 78 L73 78 Q81 78 81 85 L81 91 Z";

const circle = (cx: number, cy: number, r: number) => `M${cx - r} ${cy} a${r} ${r} 0 1 0 ${r * 2} 0 a${r} ${r} 0 1 0 ${-r * 2} 0 Z`;

export const ART = {
  // Визирь: чалма с пером и камнем на высокой шее.
  vizier: {
    body: [
      "M35 79 Q37 66 43 60 L57 60 Q63 66 65 79 Z",
      "M27 45 Q27 23 50 21 Q73 23 73 45 Q73 58 50 61 Q27 58 27 45 Z",
      circle(50, 15, 5.5),
    ],
    parts: [
      { d: "M29 40 Q50 31 71 40", fill: "none" },
      { d: "M29 50 Q50 41 71 50", fill: "none" },
      { d: circle(50, 37, 4.2), fill: "light" },
    ],
  },
  // Жираф: длинная шея, рожки-оссиконы, пятна.
  giraffe: {
    body: [
      "M71 79 C69 60 65 45 61 32 L64 17 Q65 12 60 13 L56 22 L52 22 L51 12 Q50 8 46 11 L46 24 Q35 25 26 33 Q21 38 25 42 L33 44 Q40 43 46 41 C48 55 44 67 37 79 Z",
    ],
    parts: [
      { d: circle(43, 30, 2), fill: "ink" },
      { d: "M29 40 L33 39", fill: "none", width: 2 },
      { d: "M53 50 q4 -3 7 1 q1 4 -3 6 q-5 0 -4 -7 Z", fill: "shade", width: 2 },
      { d: "M50 63 q4 -3 7 1 q0 4 -4 5 q-4 -1 -3 -6 Z", fill: "shade", width: 2 },
      { d: "M62 61 q3 -2 5 2 q0 3 -3 4 q-3 -2 -2 -6 Z", fill: "shade", width: 2 },
      { d: "M57 36 q3 -1 4 2 q-1 3 -4 2 Z", fill: "shade", width: 2 },
    ],
  },
  // Верблюд: большой горб, шея дугой вперёд, голова слева.
  camel: {
    body: [
      "M27 79 C25 65 27 55 32 48 C30 41 26 35 24 29 L16 28 Q11 26 13 21 L21 16 Q28 12 33 18 C36 26 38 33 43 39 C47 28 56 22 64 25 C73 29 77 42 77 55 C77 65 75 72 75 79 Z",
    ],
    parts: [
      { d: circle(24, 20.5, 1.9), fill: "ink" },
      { d: "M29 15 L31 10 L34 16", fill: "body" },
      { d: "M14 25 L19 25", fill: "none", width: 2 },
      { d: "M44 53 Q59 58 74 53", fill: "none", width: 2.4 },
    ],
  },
  // Слон: большое ухо, хобот завитком, бивень.
  elephant: {
    body: [
      "M73 79 Q77 63 71 51 Q75 35 63 27 Q51 20 40 26 Q31 32 32 44 Q31 54 27 62 Q23 71 30 73 Q35 73 36 66 Q39 59 43 55 Q45 67 43 79 Z",
    ],
    parts: [
      { d: "M53 34 Q67 29 70 45 Q71 59 56 62 Q48 52 53 34 Z", fill: "shade" },
      { d: circle(43, 38, 2), fill: "ink" },
      { d: "M41 51 Q38 58 30 59 Q35 54 37 49 Z", fill: "light", width: 2 },
    ],
  },
  // Дабаба: осадная башня на колёсах с тараном.
  engine: {
    body: [
      "M31 74 L34 31 L30 31 L30 16 L38 16 L38 22 L45 22 L45 16 L55 16 L55 22 L62 22 L62 16 L70 16 L70 31 L66 31 L69 74 Z",
      "M14 52 L34 52 L34 60 L14 60 Q10 56 14 52 Z",
    ],
    parts: [
      { d: "M33 42 L67 42", fill: "none", width: 2.2 },
      { d: "M32 58 L68 58", fill: "none", width: 2.2 },
      { d: "M44 74 L44 64 Q50 58 56 64 L56 74 Z", fill: "ink" },
      { d: circle(36, 77, 8), fill: "body" },
      { d: circle(64, 77, 8), fill: "body" },
      { d: circle(36, 77, 2.5), fill: "ink" },
      { d: circle(64, 77, 2.5), fill: "ink" },
    ],
  },
  // Принц: корона-венец с шариками, без креста.
  prince: {
    body: [
      "M33 79 Q37 62 41 53 L59 53 Q63 62 67 79 Z",
      "M30 53 L26 30 L39 39 L45 22 L50 34 L55 22 L61 39 L74 30 L70 53 Z",
      circle(26, 28, 4),
      circle(45, 20, 4),
      circle(55, 20, 4),
      circle(74, 28, 4),
    ],
    parts: [
      { d: "M31 47 L69 47", fill: "none", width: 2.2 },
      { d: circle(50, 42, 3), fill: "light", width: 2 },
    ],
  },
  // Самозваный король: луковичный купол с полумесяцем.
  adventitious: {
    body: [
      "M33 79 Q37 62 41 54 L59 54 Q63 62 67 79 Z",
      "M27 55 Q25 38 40 31 Q49 27 50 18 Q51 27 60 31 Q75 38 73 55 Z",
      "M43 6 A8 8 0 1 0 58 13 A6 6 0 0 1 43 6 Z",
    ],
    parts: [
      { d: "M29 48 L71 48", fill: "none", width: 2.4 },
      { d: circle(50, 40, 3.2), fill: "light", width: 2 },
    ],
  },
} satisfies Record<string, Art>;

export type ArtKey = keyof typeof ART;
