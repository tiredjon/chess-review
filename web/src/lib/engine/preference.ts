// Где считать: на сервере (воркер / пул API) или движком в браузере. Выбор запоминается
// в localStorage — это удобство одного браузера, без него всё работает со значениями по умолчанию.
import { useCallback, useSyncExternalStore } from "react";
import { engineSupported } from "./stockfish";

export type EngineSource = "browser" | "server";

/** Режим анализа: быстрый / оптимальный / максимальная точность (глубина и MultiPV — на сервере). */
export type AnalysisMode = "fast" | "balanced" | "max";
export const ANALYSIS_MODES: readonly AnalysisMode[] = ["fast", "balanced", "max"];

function createPreference<T extends string>(
  key: string,
  fallback: () => T,
  isValid: (value: string) => boolean,
) {
  const listeners = new Set<() => void>();
  let cached: T | null = null;

  const get = (): T => {
    if (cached !== null) return cached;
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(key);
    } catch {
      // Приватный режим / запрет хранилища — значение по умолчанию.
    }
    cached = stored !== null && isValid(stored) ? (stored as T) : fallback();
    return cached;
  };

  const set = (value: T) => {
    cached = value;
    try {
      localStorage.setItem(key, value);
    } catch {
      // см. выше
    }
    listeners.forEach((listener) => listener());
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  return function usePreference(): [T, (value: T) => void] {
    const value = useSyncExternalStore(subscribe, get, fallback);
    return [value, useCallback(set, [])];
  };
}

/** Анализ партии: по умолчанию на сервере (сильнее движок, браузер не занят). */
export const useAnalysisSource = createPreference<EngineSource>(
  "cr.analysis-engine",
  () => "server",
  (stored) => stored === "server" || (stored === "browser" && engineSupported()),
);

/** Режим анализа партии: по умолчанию оптимальный. */
export const useAnalysisMode = createPreference<AnalysisMode>(
  "cr.analysis-mode",
  () => "balanced",
  (stored) => (ANALYSIS_MODES as readonly string[]).includes(stored),
);

/** Режим исследования: по умолчанию в браузере (мгновенно, без лимитов), если он умеет WASM. */
export const useExploreSource = createPreference<EngineSource>(
  "cr.explore-engine",
  () => (engineSupported() ? "browser" : "server"),
  (stored) => stored === "server" || (stored === "browser" && engineSupported()),
);
