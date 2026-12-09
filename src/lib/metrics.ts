import type { Session } from '../state/types';

/** Session counts belong to their end instant; elapsed work is apportioned separately. */
export function recordMetrics(sessions: Session[], from = -Infinity, to = Infinity) {
  const ended = sessions.filter((s) => !s.id.startsWith('live-') && s.end >= from && s.end < to);
  return { sessions: new Set(ended.map((s) => s.id)).size,
    completed: ended.filter((s) => s.kind === 'pomodoro' && s.pomodoroCompleted !== false).length,
    partial: ended.filter((s) => s.kind === 'pomodoro' && s.pomodoroCompleted === false).length,
  };
}
