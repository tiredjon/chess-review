"use client";

import { useEffect, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { CLASS_COLORS } from "@/lib/classes";
import { useI18n } from "@/lib/i18n/use-i18n";
import type { GameSource, PeerGrade, PeerRow, PeerSectionKey, PeerStats, PeerUnit, TimeClass } from "@/lib/types";
import { Panel } from "../ui";

type Props = { source: GameSource | null; timeClass: TimeClass | null };

const GRADE_COLORS: Record<PeerGrade, string> = {
  A: CLASS_COLORS.best,
  B: CLASS_COLORS.good,
  C: CLASS_COLORS.inaccuracy,
  D: CLASS_COLORS.mistake,
  F: CLASS_COLORS.blunder,
};

const format = (value: number, unit: PeerUnit) => {
  if (unit === "pct") return `${value.toFixed(1)}%`;
  if (unit === "per_100") return value.toFixed(2);
  return value.toFixed(1);
};

/** Ключ строки → ключ подписи: `found:fork` и `allowed:fork` — одна подпись «Вилки». */
const labelKey = (key: string) => key.replace(/^(found|allowed):/, "");

/** Таблицы «вы против игроков вашего рейтинга» (как Insights у Chess.com): дебют, тактика
 *  (нашли / допустили), эндшпиль. Свой запрос: эталон не нужен остальной статистике. */
export function PeerStatsPanels({ source, timeClass }: Props) {
  const { t } = useI18n();
  const key = `${source ?? ""}|${timeClass ?? ""}`;
  const [result, setResult] = useState<{ key: string; data: PeerStats | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .peerStats({ source, timeClass })
      .then((data) => !cancelled && setResult({ key, data }))
      // Таблицы — дополнение к статистике: при ошибке их просто нет.
      .catch(() => !cancelled && setResult({ key, data: null }));
    return () => {
      cancelled = true;
    };
  }, [key, source, timeClass]);

  const data = result?.data ?? null;
  if (data === null || data.time_class === null || data.games === 0) return null;
  const loading = result?.key !== key;
  const labels = t.stats.peers;
  const section = (k: PeerSectionKey) => data.sections.find((s) => s.key === k)?.rows ?? [];
  const control = t.stats.timeClasses[data.time_class];
  const hasNorms = data.band_center !== null;

  return (
    <div className={`flex flex-col gap-5 transition-opacity ${loading ? "opacity-50" : ""}`} aria-busy={loading}>
      <div className="flex flex-col gap-1 text-sm">
        <p className="font-semibold text-soft">
          {hasNorms && data.norm_time_class
            ? labels.caption(data.band_center!, t.stats.timeClasses[data.norm_time_class])
            : labels.games(data.games, control)}
          {data.rating !== null && <span className="text-muted"> · {labels.rating(data.rating)}</span>}
        </p>
        {hasNorms && <p className="text-xs text-muted">{labels.games(data.games, control)}</p>}
        {data.band_far && data.rating !== null && <p className="text-xs text-muted">{labels.far(data.rating, data.band_center!)}</p>}
        {!hasNorms && (
          <p className="text-xs text-muted">{data.filters.source === "lichess" ? labels.noNorms : labels.noNormsYet}</p>
        )}
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <PeerTable title={labels.sections.opening} rows={section("opening")} note={labels.notes.opening} />
        <TacticsTable found={section("tactics_found")} allowed={section("tactics_allowed")} />
        <PeerTable title={labels.sections.endgame_win} rows={section("endgame_win")} note={labels.notes.endgame_win} />
        <PeerTable title={labels.sections.endgame_theme} rows={section("endgame_theme")} note={labels.notes.endgame_theme} />
      </div>
      {hasNorms && <p className="text-xs text-muted">{labels.footer}</p>}
    </div>
  );
}

function TacticsTable({ found, allowed }: { found: PeerRow[]; allowed: PeerRow[] }) {
  const { t } = useI18n();
  const labels = t.stats.peers;
  const [mode, setMode] = useState<"found" | "allowed">("found");
  const toggle = (
    <div role="group" aria-label={labels.sections.tactics} className="flex rounded-lg bg-sunken p-0.5 text-xs font-bold">
      {(["found", "allowed"] as const).map((m) => (
        <button
          key={m}
          type="button"
          aria-pressed={mode === m}
          onClick={() => setMode(m)}
          className={`min-h-8 rounded-md px-3 ${mode === m ? "bg-raised text-ink" : "text-muted hover:text-ink"}`}
        >
          {labels[m]}
        </button>
      ))}
    </div>
  );
  return (
    <PeerTable
      title={labels.sections.tactics}
      aside={toggle}
      rows={mode === "found" ? found : allowed}
      note={mode === "found" ? labels.notes.tactics_found : labels.notes.tactics_allowed}
    />
  );
}

function PeerTable({ title, rows, note, aside }: { title: string; rows: PeerRow[]; note: string; aside?: ReactNode }) {
  const { t } = useI18n();
  const labels = t.stats.peers;
  return (
    <Panel title={title} aside={aside} className="flex flex-col">
      <table className="w-full table-fixed text-sm">
        <thead className="text-left text-xs text-muted">
          <tr>
            <th className="py-1.5 font-semibold">{labels.stat}</th>
            <th className="w-14 py-1.5 text-center font-semibold">{labels.grade}</th>
            <th className="w-16 py-1.5 text-right font-semibold">{labels.you}</th>
            <th className="w-16 py-1.5 text-right font-semibold">{labels.peers}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t border-line">
              <td className="py-2.5 pr-2 font-semibold">
                {labels.rows[labelKey(row.key)] ?? row.key}
                {row.direction === "lower_better" && <span className="sr-only"> ({labels.lower})</span>}
              </td>
              <td className="py-2.5 text-center">
                <GradeBadge row={row} />
              </td>
              <td className="py-2.5 text-right font-extrabold tabular-nums" title={row.value === null ? labels.few(row.n, row.min_n) : undefined}>
                {row.value === null ? <span className="font-semibold text-muted">—</span> : format(row.value, row.unit)}
              </td>
              <td className="py-2.5 text-right tabular-nums text-soft">{row.peer === null ? "—" : format(row.peer, row.unit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-auto pt-3 text-xs text-muted">{note}</p>
    </Panel>
  );
}

function GradeBadge({ row }: { row: PeerRow }) {
  const { t } = useI18n();
  if (row.grade === null || row.percentile === null) return <span className="text-muted">—</span>;
  return (
    <span
      title={t.stats.peers.gradeHint(row.percentile)}
      className="inline-flex h-7 w-7 items-center justify-center rounded-full text-sm font-extrabold text-white"
      style={{ background: GRADE_COLORS[row.grade] }}
    >
      {row.grade}
    </span>
  );
}
