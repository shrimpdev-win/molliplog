import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { memo, useEffect, useMemo, useState } from 'react';
import { durationKo } from '../lib/time';
import { goalAt, queryCaption } from '../lib/query';
import { calculateInsights, type Insights } from '../state/insights';
import { runDataJob } from '../lib/dataJobs';
import { liveSessions } from '../state/selectors';
import { useDataView as useStore } from '../state/store';
import { Character } from './Character';
import { usePanels } from './PanelOptions';
import type { Session } from '../state/types';
import './InsightsPanel.css';

function maxCappedEnd(list: Session[], cap: number): number {
  let latest = 0;
  for (const s of list) {
    const capped = Math.min(s.end, cap);
    if (capped > latest) latest = capped;
  }
  return latest;
}

function isHeavy(list: Session[]): boolean {
  return list.length >= 2000 || list.some(s => s.end - s.start > 31 * 86400_000);
}

function InsightsPanelContent({ sessions, streakSessions, scope, now: nowProp }: { sessions?: Session[]; streakSessions?: Session[]; scope?: { from: number; to: number }; now?: number }) {
  useLocale();
  const { state, minuteNow } = useStore();
  const [panels] = usePanels();
  const history = useMemo(() => state.history?.flatMap(entry => {
    const changes = entry.changes.filter(change => change.collection === 'settings');
    return changes.length ? [{ ...entry, changes }] : [];
  }), [state.history]);
  const hasGoalHistory = useMemo(() => Boolean(history?.some(entry =>
    entry.changes.some(change => {
      const before = (change.before as { dailyGoalMin?: number } | undefined)?.dailyGoalMin;
      const after = (change.after as { dailyGoalMin?: number } | undefined)?.dailyGoalMin;
      return (before !== undefined && after !== undefined && before !== after)
        || (before !== undefined && before !== state.settings.dailyGoalMin)
        || (after !== undefined && after !== state.settings.dailyGoalMin);
    }),
  )), [history, state.settings.dailyGoalMin]);

  const job = useMemo(() => {
    const wallNow = Date.now();
    const baseNow = nowProp ?? Math.max(minuteNow, maxCappedEnd(sessions ?? state.sessions, wallNow));
    const list = sessions ?? [...state.sessions, ...liveSessions(state, baseNow)];
    const effectiveNow = Math.max(baseNow, maxCappedEnd(list, wallNow));
    return {
      kind: 'insights' as const,
      sessions: list,
      settings: state.settings,
      history,
      now: scope ? Math.min(effectiveNow, scope.to - 1) : effectiveNow,
    };
  }, [state.sessions, state.timers, state.settings, history, minuteNow, nowProp, sessions, scope?.to]);

  const streakJob = useMemo(() => {
    if (!streakSessions || !scope) return null;
    const wallNow = Date.now();
    const effectiveNow = Math.max(nowProp ?? minuteNow, maxCappedEnd(streakSessions, wallNow));
    return {
      kind: 'insights' as const,
      sessions: streakSessions,
      settings: state.settings,
      history,
      now: effectiveNow,
    };
  }, [streakSessions, scope, state.settings, history, minuteNow, nowProp]);

  const background = isHeavy(job.sessions);
  const streakBackground = streakJob ? isHeavy(streakJob.sessions) : false;

  const immediate = useMemo(() => background ? null : calculateInsights(job.sessions, job.settings.dailyGoalMin, job.now, day => goalAt(job, day)), [job, background]);
  const immediateStreak = useMemo(
    () => !streakJob || streakBackground ? null : calculateInsights(streakJob.sessions, streakJob.settings.dailyGoalMin, streakJob.now, day => goalAt(streakJob, day)),
    [streakJob, streakBackground],
  );

  const [finished, setFinished] = useState<{ job: typeof job; insights?: Insights; error?: string } | null>(null);
  const [finishedStreak, setFinishedStreak] = useState<{ job: NonNullable<typeof streakJob>; insights?: Insights; error?: string } | null>(null);

  useEffect(() => {
    if (!background) return;
    const controller = new AbortController();
    void runDataJob(job, controller.signal).then(insights => { if (!controller.signal.aborted) setFinished({ job, insights }); })
      .catch(error => { if (!controller.signal.aborted) setFinished({ job, error: error instanceof Error ? error.message : tr("인사이트를 계산하지 못했어요.") }); });
    return () => controller.abort();
  }, [job, background]);

  useEffect(() => {
    if (!streakJob || !streakBackground) return;
    const controller = new AbortController();
    void runDataJob(streakJob, controller.signal).then(insights => { if (!controller.signal.aborted) setFinishedStreak({ job: streakJob, insights }); })
      .catch(error => { if (!controller.signal.aborted) setFinishedStreak({ job: streakJob, error: error instanceof Error ? error.message : tr("인사이트를 계산하지 못했어요.") }); });
    return () => controller.abort();
  }, [streakJob, streakBackground]);

  const scopedInsights = immediate ?? (finished?.job === job ? finished.insights : null);
  const streakInsights = streakJob ? (immediateStreak ?? (finishedStreak?.job === streakJob ? finishedStreak.insights : null)) : null;
  const insights = scopedInsights && (!streakJob || streakInsights)
    ? (streakInsights ? {
      ...scopedInsights,
      currentStreak: streakInsights.currentStreak,
      bestStreak: streakInsights.bestStreak,
      goalDays: streakInsights.goalDays,
      legacyEstimated: scopedInsights.legacyEstimated || streakInsights.legacyEstimated,
    } : scopedInsights)
    : null;

  if (!insights) {
    const error = (finished?.job === job ? finished.error : undefined)
      ?? (streakJob && finishedStreak?.job === streakJob ? finishedStreak.error : undefined);
    return <section className="insights-loading" data-state={error ? 'error' : 'loading'} role={error ? 'alert' : 'status'} aria-busy={!error}>
      {!error && <span className="insights-spinner" aria-hidden="true" />}{error ?? tr("인사이트를 계산하고 있어요…")}
    </section>;
  }
  const scopeLabel = scope ? tr("{0} · 선택 조건", queryCaption(scope.from, scope.to)) : tr("전체 기록");
  const goalText = durationKo(state.settings.dailyGoalMin * 60_000);
  const subtitle = hasGoalHistory
    ? tr("{0} · 날짜별 목표 이력 기준 · 현재 하루 목표 {1}", scopeLabel, goalText)
    : `${scopeLabel} · ${tr("현재 하루 목표 {0} 기준", goalText)}`;

  return <section className="insights-panel" aria-labelledby="insights-heading">
    <div className="insights-title">{panels.character && <Character size={90} mood={insights.currentStreak > 0 ? 'cheer' : 'idle'} />}<div><h2 id="insights-heading">{tr("나의 몰입 인사이트")}</h2><p className="muted">{subtitle}</p></div></div>
    <dl className="insights-metrics">
      <div><dt>{tr("목표 연속 달성")}</dt><dd>{insights.currentStreak}{tr("일")}<span>{tr("최고 {0}일 · 누적 {1}일", insights.bestStreak, insights.goalDays)}</span></dd></div>
      <div><dt>{tr("가장 많이 작업한 시간대")}</dt><dd>{insights.goldenHour === null ? tr("기록 없음") : tr("{0}–{1}시", insights.goldenHour, insights.goldenHour + 1)}<span>{insights.goldenHour === null ? tr("작업을 기록하면 알려드려요") : tr("누적 {0}", durationKo(insights.goldenHourMs))}</span></dd></div>
      <div><dt>{tr("몰입 비율")}</dt><dd>{Math.round(insights.focusRatio * 100)}%<span>{tr("세션 전체 기간 중 실제 작업 시간")}</span></dd></div>
    </dl>
    <p className="muted insights-note">{tr("오늘 목표를 채우기 전에는 어제까지의 연속 기록을 유지해요.{0}", insights.legacyEstimated ? tr(" 작업 구간이 없는 과거 기록은 시간대와 날짜에 비례 배분한 추정치예요.") : '')}</p>
  </section>;
}

export const InsightsPanel = memo(InsightsPanelContent);
