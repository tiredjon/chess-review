"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { shownAccuracy } from "@/lib/accuracy";
import { api, ApiError, codeText } from "@/lib/api";
import { pliesFromMoves, pliesFromPgn, START_FEN } from "@/lib/chess";
import {
  formatDate,
  formatResult,
  formatTimeControl,
  outcome,
  playerElo,
  playerName,
  SOURCE_NAMES,
} from "@/lib/format";
import { ANALYSIS_MODES, useAnalysisMode, useAnalysisSource, type AnalysisMode, type EngineSource } from "@/lib/engine/preference";
import { useI18n } from "@/lib/i18n/use-i18n";
import type { AnalysisOut, Color, EngineConfig, GameDetail } from "@/lib/types";
import { PlayerAvatar } from "../player-avatar";
import { Button, ErrorText } from "../ui";
import { EngineSourceSwitch } from "./move-panel";
import { Overview } from "./overview";
import { ShareButton } from "./share-button";
import { Review } from "./review";
import { TrainLine } from "./train-line";
import { CoachBubble, GameSummary } from "./summary";
import { useAnalysis, type AnalysisState } from "./use-analysis";

/** Экран разбора: загрузка партии, запуск анализа с прогрессом, сам разбор. */
export function GameReview({ id, autoAnalyze, initialPly = 0 }: { id: string; autoAnalyze: boolean; initialPly?: number }) {
  const { t } = useI18n();
  const [game, setGame] = useState<GameDetail | null>(null);
  // `message: null` — сеть/неизвестная ошибка: текст по текущему языку при показе.
  const [error, setError] = useState<{ status: number; message: string | null } | null>(null);

  const reload = useCallback(() => {
    api
      .game(id)
      .then(setGame)
      .catch((err) =>
        setError(
          err instanceof ApiError
            ? { status: err.status, message: err.message }
            : { status: 0, message: null },
        ),
      );
  }, [id]);

  useEffect(reload, [reload]);

  if (error) {
    return (
      <div className="flex flex-col items-start gap-3 py-10">
        <p className="text-xl font-extrabold">
          {error.status === 404 ? t.review.notFound : t.review.openFailed}
        </p>
        <ErrorText>{error.status === 404 ? null : (error.message ?? t.review.loadFailed)}</ErrorText>
        <Link href="/games" className="font-bold text-green hover:underline">
          {t.review.toGames}
        </Link>
      </div>
    );
  }
  if (!game) return <ReviewSkeleton />;
  return <LoadedGame game={game} autoAnalyze={autoAnalyze} initialPly={initialPly} onAnalysisDone={reload} />;
}

function LoadedGame({
  game,
  autoAnalyze,
  initialPly,
  onAnalysisDone,
}: {
  game: GameDetail;
  autoAnalyze: boolean;
  initialPly: number;
  onAnalysisDone: () => void;
}) {
  const router = useRouter();
  const { state, start, cancel, starting, startError } = useAnalysis(game, game.analysis, onAnalysisDone);
  const [source, setSource] = useAnalysisSource();
  const [mode, setMode] = useAnalysisMode();

  // `?analyze=1` (из списков и после вставки PGN): запустить анализ один раз и убрать параметр.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoAnalyze || autoStarted.current) return;
    autoStarted.current = true;
    if (!game.analysis || game.analysis.status === "failed") void start(source, mode);
    router.replace(`/games/${game.id}`, { scroll: false });
  }, [autoAnalyze, game.analysis, game.id, router, source, mode, start]);

  const analysis = game.analysis?.status === "done" ? game.analysis : null;
  const { plies, startFen } = useMemo(
    () =>
      analysis && analysis.moves.length > 0
        ? { plies: pliesFromMoves(analysis.moves), startFen: analysis.moves[0].fen_before }
        : pliesFromPgn(game.pgn),
    [analysis, game.pgn],
  );

  const subtitle = useGameSubtitle(game);

  const running = state?.status === "queued" || state?.status === "running";
  const statusProps = {
    state,
    starting,
    error: startError,
    source,
    onSource: setSource,
    mode,
    onMode: setMode,
    onStart: () => void start(source, mode),
    onCancel: cancel,
  };
  const status = <AnalysisStatus {...statusProps} />;
  const reanalyze = analysis && <Reanalyze analysis={analysis} running={running} {...statusProps} />;

  return (
    <>
      <h1 className="sr-only">
        {game.white} – {game.black}, {formatResult(game.result)}
      </h1>
      <Review
        plies={plies}
        startFen={plies.length > 0 ? startFen : START_FEN}
        initialCursor={Math.min(initialPly, plies.length)}
        initialOrientation={game.user_color ?? "white"}
        player={(color) => <PlayerBar game={game} color={color} />}
        clock={game.clock}
        subtitle={subtitle}
        actions={<ShareButton gameId={game.id} />}
        status={status}
        overview={
          analysis && (
            <>
              {running && reanalyze}
              <GameSummary analysisId={analysis.id} />
              <Overview game={game} analysis={analysis} />
              <TrainLine game={game} analysis={analysis} />
              {!running && reanalyze}
            </>
          )
        }
      />
    </>
  );
}

/** Подзаголовок панели: результат, дебют, контроль, дата, площадка. */
export function useGameSubtitle(game: GameDetail): string {
  const { t, lang } = useI18n();
  const result = outcome(game);
  return [
    `${formatResult(game.result)}${result ? ` (${t.common.outcome[result].toLowerCase()})` : ""}`,
    game.opening_name,
    formatTimeControl(game.time_control, t),
    formatDate(game.played_at, lang),
    SOURCE_NAMES[game.source],
  ]
    .filter(Boolean)
    .join(", ");
}

export function PlayerBar({ game, color }: { game: GameDetail; color: Color }) {
  const name = playerName(game, color);
  const elo = playerElo(game, color);
  const accuracy = shownAccuracy(game, color);
  const group = game.group_accuracy?.[color] ?? null;
  const { t } = useI18n();
  return (
    <div className="flex min-h-10 items-center gap-2.5">
      <PlayerAvatar name={name} color={color} size={36} />
      <p className="min-w-0 flex-1 truncate text-[15px]">
        <span className="font-bold">{name}</span>
        {elo && <span className="ml-1.5 font-semibold text-muted">({elo})</span>}
      </p>
      {accuracy && group !== null && elo && (
        <span title={t.review.groupAccuracyHint(Number(elo))} className="hidden text-xs font-bold whitespace-nowrap text-muted sm:inline">
          {t.review.groupAccuracyShort(group.toFixed(1))}
        </span>
      )}
      {accuracy && (
        <span
          title={accuracy.official ? t.review.accuracyOfficial : t.review.accuracy}
          className={`rounded-md px-2.5 py-1 text-sm font-extrabold ${
            color === "white" ? "bg-white text-[#2c2925]" : "bg-sunken text-ink"
          }`}
        >
          {accuracy.value.toFixed(1)}
        </span>
      )}
    </div>
  );
}

function AnalysisStatus({
  state,
  starting,
  error,
  source,
  onSource,
  mode,
  onMode,
  onStart,
  onCancel,
}: {
  state: AnalysisState | null;
  starting: boolean;
  error: string | null;
  source: EngineSource;
  onSource: (source: EngineSource) => void;
  mode: AnalysisMode;
  onMode: (mode: AnalysisMode) => void;
  onStart: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  if (state && (state.status === "queued" || state.status === "running")) {
    const percent = state.total > 0 ? Math.round((state.done / state.total) * 100) : 0;
    const browser = state.runner === "browser";
    return (
      <div aria-live="polite" className="flex flex-col gap-3">
        <CoachBubble>
          {browser ? t.review.runningBrowser : state.status === "queued" ? t.review.queued : t.review.running}
        </CoachBubble>
        <div className="flex items-center gap-3">
          <div
            role="progressbar"
            aria-label={t.review.progressLabel}
            aria-valuemin={0}
            aria-valuemax={state.total || 1}
            aria-valuenow={state.done}
            className="h-3 flex-1 overflow-hidden rounded-full bg-sunken"
          >
            <div
              className={`h-full rounded-full bg-green transition-[width] duration-500 ${
                state.total === 0 ? "w-1/5 animate-pulse" : ""
              }`}
              style={state.total > 0 ? { width: `${percent}%` } : undefined}
            />
          </div>
          <span className="w-24 text-right text-sm font-bold text-soft">
            {state.total > 0 ? t.review.progress(state.done, state.total) : "…"}
          </span>
        </div>
        {browser && (
          <div>
            <Button variant="raised" onClick={onCancel}>
              {t.review.cancel}
            </Button>
          </div>
        )}
      </div>
    );
  }
  const failed = state?.status === "failed";
  return (
    <div className="flex flex-col gap-3">
      <CoachBubble>
        {failed
          ? t.review.failed(codeText(t, state.error_code, {}, state.error ?? t.review.unknownError))
          : t.review.notAnalyzed}
      </CoachBubble>
      <ErrorText>{error}</ErrorText>
      <RunSettings source={source} onSource={onSource} mode={mode} onMode={onMode} />
      <Button size="lg" onClick={onStart} disabled={starting}>
        {starting ? t.review.starting : failed ? t.review.restart : t.review.start}
      </Button>
    </div>
  );
}

/** Где считать (Docker / браузер) и режим анализа (глубина) — перед запуском и пересчётом. */
function RunSettings({
  source,
  onSource,
  mode,
  onMode,
}: {
  source: EngineSource;
  onSource: (source: EngineSource) => void;
  mode: AnalysisMode;
  onMode: (mode: AnalysisMode) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wide text-muted">{t.review.runnerLabel}</span>
          <EngineSourceSwitch
            label={t.review.runnerLabel}
            value={source}
            onChange={onSource}
            options={{ browser: t.review.runnerBrowser, server: t.review.runnerServer }}
          />
        </div>
        <p className="text-xs font-semibold text-muted">
          {source === "browser" ? t.review.runnerBrowserHint : t.review.runnerServerHint}
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-bold uppercase tracking-wide text-muted">{t.review.modeLabel}</span>
        <div
          role="radiogroup"
          aria-label={t.review.modeLabel}
          className="grid grid-cols-3 rounded-lg bg-sunken p-0.5 text-xs font-bold"
        >
          {ANALYSIS_MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              onClick={() => onMode(m)}
              className={`rounded-md px-2 py-1.5 ${mode === m ? "bg-raised-hover text-ink" : "text-muted hover:text-soft"}`}
            >
              {t.review.modes[m]}
            </button>
          ))}
        </div>
        <p className="text-xs font-semibold text-muted">{t.review.modeHints[mode]}</p>
      </div>
    </>
  );
}

/** Режим по глубине и числу линий анализа (`null` — не совпадает ни с одним пресетом). */
function modeOf(config: EngineConfig | null, analysis: { depth: number; multipv: number }): AnalysisMode | null {
  if (!config) return null;
  return ANALYSIS_MODES.find((m) => config.presets[m].depth === analysis.depth && config.presets[m].multipv === analysis.multipv) ?? null;
}

/** Глубина текущего разбора и пересчёт в другом режиме (или идущий пересчёт с прогрессом). */
function Reanalyze({
  analysis,
  running,
  ...status
}: {
  analysis: AnalysisOut;
  running: boolean;
} & ComponentProps<typeof AnalysisStatus>) {
  const { t } = useI18n();
  const [config, setConfig] = useState<EngineConfig | null>(null);
  useEffect(() => {
    let live = true;
    api.engineConfig().then((c) => live && setConfig(c), () => {});
    return () => {
      live = false;
    };
  }, []);
  const current = modeOf(config, analysis);
  if (running) return <AnalysisStatus {...status} />;
  const same = current !== null && current === status.mode;
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-sunken p-3">
      <p className="text-sm font-bold text-soft">
        {t.review.analysedAt(analysis.depth, analysis.multipv, current ? t.review.modes[current] : null)}
      </p>
      <RunSettings source={status.source} onSource={status.onSource} mode={status.mode} onMode={status.onMode} />
      <ErrorText>{status.error}</ErrorText>
      <Button variant="raised" onClick={status.onStart} disabled={status.starting || same}>
        {status.starting ? t.review.starting : same ? t.review.alreadyThisMode : t.review.reanalyze}
      </Button>
    </div>
  );
}

export function ReviewSkeleton() {
  return (
    <div aria-busy className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="mx-auto aspect-square w-full max-w-[min(100%,calc(100dvh-8.5rem))] animate-pulse rounded bg-raised/50" />
      <div className="h-96 animate-pulse rounded-xl bg-panel" />
    </div>
  );
}
