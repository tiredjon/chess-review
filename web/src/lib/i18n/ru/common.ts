import { ruPlural } from "../plural";

// Общие подписи: навигация, классы ходов, фазы, мотивы, исходы, кнопки.
export const common = {
  appName: "Chess Review",
  description: "Разбор шахматных партий на Stockfish с объяснениями ошибок",
  nav: {
    label: "Навигация",
    toHome: "Chess Review — на главную",
    home: "Главная",
    games: "Партии",
    stats: "Статистика",
    puzzles: "Пазлы",
    openings: "Дебюты",
    play: "Игра",
    coach: "Тренер",
    profile: "Профиль",
    logout: "Выйти",
  },
  // Заголовки вкладки браузера («… — Chess Review»).
  titles: {
    home: "Разбор партий",
    games: "Партии",
    review: "Разбор партии",
    stats: "Статистика",
    puzzles: "Пазлы",
    profile: "Профиль",
    login: "Вход",
    shared: "Разбор партии",
    register: "Регистрация",
    // Сессия 13: дебюты.
    repertoire: "Мой репертуар",
    courses: "Курсы дебютов",
    course: "Курс",
    trainer: "Тренажёр дебютов",
    // Сессия 14: игра с ботами.
    play: "Игра с ботом",
    coursePlay: "Партия по курсу",
    // Сессия 16: тренировка.
    weaknesses: "Слабые места",
    endgames: "Тренажёр эндшпиля",
    middlegames: "Тренажёр миттельшпиля",
    tamerlane: "Шахматы Тамерлана",
    // Сессия 17: тренер.
    coach: "Тренер",
    coachLesson: "Урок тренера",
  },
  // Режим фокуса: только доска.
  focus: {
    enter: "Режим фокуса: только доска (F)",
    exit: "Выйти из режима фокуса (Esc)",
    enterShort: "Фокус",
    exitShort: "Выйти",
  },
  errorBoundary: {
    title: "Что-то пошло не так",
    home: "На главную",
  },
  actions: {
    retry: "Повторить",
    save: "Сохранить",
    saved: "Сохранено",
    cancel: "Отмена",
    close: "Закрыть",
    loading: "Загрузка…",
    more: "Показать ещё",
  },
  language: {
    label: "Язык",
    ru: "Русский",
    en: "English",
  },
  // Классы ходов (SPEC §4.5); цвета — lib/classes.ts.
  classes: {
    brilliant: { label: "Блестящий", plural: "Блестящие" },
    great: { label: "Отличный", plural: "Отличные" },
    best: { label: "Лучший", plural: "Лучшие" },
    excellent: { label: "Превосходный", plural: "Превосходные" },
    good: { label: "Хороший", plural: "Хорошие" },
    book: { label: "Теория", plural: "Теория" },
    forced: { label: "Вынужденный", plural: "Вынужденные" },
    inaccuracy: { label: "Неточность", plural: "Неточности" },
    mistake: { label: "Ошибка", plural: "Ошибки" },
    miss: { label: "Упущение", plural: "Упущения" },
    blunder: { label: "Зевок", plural: "Зевки" },
  },
  phases: {
    opening: "Дебют",
    middlegame: "Миттельшпиль",
    endgame: "Эндшпиль",
  },
  // Тактические мотивы (backend/app/review/motifs/, как в explain/templates.py) и темы пазлов.
  motifs: {
    hanging_piece: "Незащищённая фигура",
    fork: "Вилка",
    pin: "Связка",
    skewer: "Линейный удар",
    discovered_attack: "Вскрытое нападение",
    discovered_check: "Вскрытый шах",
    double_check: "Двойной шах",
    mate_in_n: "Мат",
    mate_threat: "Угроза мата",
    back_rank: "Мат по последней горизонтали",
    trapped_piece: "Пойманная фигура",
    removing_defender: "Устранение защитника",
    overload: "Перегрузка",
    promotion: "Превращение пешки",
    promotion_threat: "Угроза превращения",
    only_move: "Единственный ход",
    // Темы библиотеки Lichess (`backend/app/puzzles/library.py`).
    smothered_mate: "Спёртый мат",
    attraction: "Завлечение",
    deflection: "Отвлечение",
    sacrifice: "Жертва",
    quiet_move: "Тихий ход",
    zugzwang: "Цугцванг",
    intermezzo: "Промежуточный ход",
    clearance: "Освобождение поля",
    interference: "Перекрытие",
    x_ray: "Рентген",
    defensive_move: "Защита",
    exposed_king: "Открытый король",
    kingside_attack: "Атака на короля",
    rook_endgame: "Ладейный эндшпиль",
    pawn_endgame: "Пешечный эндшпиль",
    queen_endgame: "Ферзевый эндшпиль",
    bishop_endgame: "Слоновый эндшпиль",
    knight_endgame: "Коневой эндшпиль",
    queen_rook_endgame: "Ферзь и ладья в эндшпиле",
  } as Record<string, string>,
  outcome: { win: "Победа", loss: "Поражение", draw: "Ничья" },
  colors: { white: "белые", black: "чёрные", White: "Белые", Black: "Чёрные" },
  // Контроль времени: `10+5`, `3 мин`, `30 с`, `1 д.`.
  time: {
    seconds: (n: number | string) => `${n} с`,
    minutes: (n: number | string) => `${n} мин`,
    days: (n: number | string) => `${n} д.`,
  },
  // Сколько ждать: «45 с», «12 мин», «2 ч».
  wait: (seconds: number) => {
    if (seconds < 60) return `${seconds} с`;
    if (seconds < 3600) return `${Math.ceil(seconds / 60)} мин`;
    return `${Math.ceil(seconds / 3600)} ч`;
  },
  games: (n: number) => `${n} ${ruPlural(n, "партия", "партии", "партий")}`,
};
