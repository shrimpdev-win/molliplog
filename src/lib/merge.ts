import type { Data, HistoryChange, HistoryEntry, ItemVersion, Project, State } from '../state/types';
import { focusProgramsFor, idleTimeoutFor, isFlowFocus, pendingSegments, segmentDuration, targetOf, workSegments } from '../state/selectors';
import { samePrograms } from './focusProgram';
import { reducer, toData } from '../state/reducer';
import { validateBackup } from './storage';
import { uid } from './util';
import { canonical, valueFingerprint } from './valueFingerprint';
export { canonical } from './valueFingerprint';

export const SYNC_COLLECTIONS = ['projects', 'sessions', 'tasks', 'routines'] as const;
type Collection = typeof SYNC_COLLECTIONS[number];
type Item = { id: string; [key: string]: unknown };
export interface BackupSource { id: string; data: Data }
export interface MergeVariant { token: string; source: string; at: number | null; deleted: boolean; value?: unknown }
export interface MergeConflict { key: string; collection: Collection; id: string; variants: MergeVariant[]; selected?: string }
export interface MergeResult { data: Data; conflicts: number; unresolved: number; details: MergeConflict[]; dependencies: string[] }
export type MergeChoices = Record<string, string>;
type Candidate = MergeVariant & { version?: ItemVersion; value?: Item; serialized: string };

/** Merge causally newer edits automatically; concurrent values require an item-specific choice. */
export function mergeMany(local: Data, remote: BackupSource[], choices: MergeChoices | 'local' | 'remote' = {}): MergeResult {
  return prepareMerge(local, remote)(choices);
}

/** Inputs are immutable snapshots. Reuse their canonical values and ancestry when choices change. */
export function prepareMerge(local: Data, remote: BackupSource[]) {
  const sources = [{ id: 'local', data: local }, ...remote];
  const history = new Map<string, HistoryEntry>((local.history ?? []).map((entry) => [entry.id, entry]));
  for (const source of remote) for (const entry of source.data.history ?? []) {
    if (history.has(entry.id)) continue;
    const changes = entry.changes.filter((c) => (SYNC_COLLECTIONS as readonly string[]).includes(c.collection));
    if (changes.length) history.set(entry.id, { ...entry, changes });
  }
  const graph = new Map<string, Map<string, HistoryChange>>();
  for (const entry of history.values()) for (const change of entry.changes) {
    if (!change.version) continue;
    const key = `${change.collection}:${change.key}`;
    const nodes = graph.get(key) ?? new Map<string, HistoryChange>();
    nodes.set(change.version.id, change); graph.set(key, nodes);
  }
  const ancestry = new Map<string, HistoryChange[]>();
  const ancestors = (key: string, version?: ItemVersion): HistoryChange[] => {
    if (!version) return [];
    const cacheKey = JSON.stringify([key, version.id]);
    const known = ancestry.get(cacheKey);
    if (known) return known;
    const nodes = graph.get(key), queue = [version.id, ...version.parents], visited = new Set<string>(), result: HistoryChange[] = [];
    while (queue.length) {
      const id = queue.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const node = nodes?.get(id);
      if (node) { result.push(node); queue.push(...node.version!.parents); }
    }
    ancestry.set(cacheKey, result); return result;
  };
  const candidatesByCollection = new Map<Collection, Map<string, Candidate[]>>();
  const fallbackByCollection = new Map<Collection, Map<string, Item>>();
  const serialized = new WeakMap<object, string>();
  const serialize = (value: Item | undefined) => {
    if (!value) return canonical(value);
    let text = serialized.get(value);
    if (text === undefined) { text = canonical(value); serialized.set(value, text); }
    return text;
  };
  for (const collection of SYNC_COLLECTIONS) {
    const candidates = new Map<string, Candidate[]>(), fallback = new Map<string, Item>();
    for (const source of sources) {
      const rows = new Map<string, Item | undefined>((source.data[collection] ?? []).map(item => [item.id, item as unknown as Item]));
      for (const [id, item] of rows) if (item && !fallback.has(id)) fallback.set(id, item);
      for (const [key, version] of Object.entries(source.data.versions ?? {})) {
        if (key.startsWith(`${collection}:`) && version.deleted) {
          const id = key.slice(collection.length + 1);
          if (!rows.has(id)) rows.set(id, undefined);
        }
      }
      for (const [id, value] of rows) {
        const version = source.data.versions?.[`${collection}:${id}`];
        const candidate: Candidate = { token: version?.id ?? `legacy:${source.id}:${id}`, source: source.id,
          at: version?.at ?? null, deleted: !value, value, version, serialized: serialize(value) };
        const list = candidates.get(id) ?? []; list.push(candidate); candidates.set(id, list);
      }
    }
    candidatesByCollection.set(collection, candidates); fallbackByCollection.set(collection, fallback);
  }
  return (choices: MergeChoices | 'local' | 'remote' = {}): MergeResult => {
  const versions = { ...local.versions };
  const output = {} as Record<Collection, Item[]>;
  const details: MergeConflict[] = [];
  const dependencies: string[] = [];
  const resolved = (collection: Collection, id: string, value: Item | undefined, parents: string[]) => {
    const entryId = uid(), at = Date.now();
    const version: ItemVersion = { id: entryId, at, parents: [...new Set(parents)], deleted: value === undefined };
    versions[`${collection}:${id}`] = version;
  };
  for (const collection of SYNC_COLLECTIONS) {
    const candidates = candidatesByCollection.get(collection)!;
    const rows: Item[] = [];
    for (const [id, all] of candidates) {
      const key = `${collection}:${id}`;
      const chains = new Map(all.map((candidate) => [candidate, ancestors(key, candidate.version)]));
      const surviving = all.filter((candidate) => !all.some((other) => {
        if (candidate === other || candidate.token === other.token || !other.version) return false;
        const chain = chains.get(other)!;
        if (candidate.version) return other.version.parents.includes(candidate.version.id) || chain.some((c) => c.version!.parents.includes(candidate.version!.id));
        return other.version.parents.includes(valueFingerprint(candidate.value)) || chain.some((c) => c.before !== undefined && canonical(c.before) === candidate.serialized);
      }));
      const groups = new Map<string, Candidate[]>();
      for (const candidate of surviving) { const group = groups.get(candidate.serialized) ?? []; group.push(candidate); groups.set(candidate.serialized, group); }
      // Cyclic or inconsistent version metadata never discards all available values.
      if (!groups.size) for (const candidate of all) groups.set(candidate.serialized, [candidate]);
      const variants = [...groups.values()].map((group) => group.find((c) => c.source === 'local') ?? group[0]);
      const preferred = typeof choices === 'string' ? (choices === 'local' ? variants.find((v) => v.source === 'local') : [...variants].reverse().find((v) => v.source !== 'local')) : variants.find((v) => v.token === choices[key]);
      const chosen = preferred ?? variants.find((v) => v.source === 'local') ?? variants[0];
      if (variants.length > 1) details.push({ key, collection, id,
        variants: variants.map(({ token, source, at, deleted, value }) => ({ token, source, at, deleted, value })),
        ...(preferred ? { selected: chosen.token } : {}) });
      if (chosen.value) rows.push(chosen.value);
      if (chosen.version) versions[key] = { ...chosen.version, parents: [...new Set([
        ...chosen.version.parents, ...chains.get(chosen)!.flatMap(change => [...change.version!.parents, ...(change.before !== undefined ? [valueFingerprint(change.before)] : [])]),
      ])] };
      const heads = new Set(surviving.flatMap(c => c.version ? [c.version.id] : []));
      const parents = [...new Set(surviving.flatMap(c => c.version ? [c.version.id, ...c.version.parents, ...chains.get(c)!.flatMap(change => [...change.version!.parents, ...(change.before !== undefined ? [valueFingerprint(change.before)] : [])])] : [valueFingerprint(c.value)]))];
      if ((variants.length > 1 && preferred) || (variants.length === 1 && heads.size > 1)) {
        resolved(collection, id, chosen.value, parents);
      }
    }
    output[collection] = rows;
  }
  // Retain dependencies of explicitly kept records. Device timers can use a remaining project.
  const retained = new Map(SYNC_COLLECTIONS.map(collection => [collection, new Set(output[collection].map(item => item.id))]));
  const retain = (collection: Collection, id: string) => {
    if (retained.get(collection)!.has(id)) return;
    const found = fallbackByCollection.get(collection)!.get(id);
    if (!found) return;
    output[collection].push(found); retained.get(collection)!.add(id); dependencies.push(`${collection}:${id}`);
    const old = versions[`${collection}:${id}`];
    resolved(collection, id, found, old ? [old.id, ...old.parents] : []);
  };
  for (const session of output.sessions) if (typeof session.taskId === 'string') retain('tasks', session.taskId);
  for (const task of output.tasks) if (typeof task.routineId === 'string') retain('routines', task.routineId);
  for (const item of [...output.sessions, ...output.tasks, ...output.routines]) if (typeof item.projectId === 'string') retain('projects', item.projectId);
  if (!output.projects.length) retain('projects', local.projects[0].id);
  const projectIds = new Set(output.projects.map((p) => p.id)), taskIds = new Set(output.tasks.map((t) => t.id));
  const mergeNow = Date.now();
  let data = validateBackup({ ...local, ...output, versions,
    timers: local.timers.map((t) => {
      const moved = { ...t, projectId: projectIds.has(t.projectId) ? t.projectId : output.projects[0].id, ...(t.taskId && !taskIds.has(t.taskId) ? { taskId: undefined } : {}) };
      const programs = focusProgramsFor(moved, output.projects as unknown as Project[]);
      const idleTimeout = idleTimeoutFor(moved, output.projects as unknown as Project[]);
      if (!t.running || (samePrograms(programs, focusProgramsFor(t, local.projects)) && idleTimeout === idleTimeoutFor(t, local.projects))) return moved;
      const now = Math.max(mergeNow, t.sessionStart ?? -Infinity, t.segments?.at(-1)?.end ?? -Infinity);
      const segments = workSegments(t, now);
      return { ...moved, segments, elapsed: segmentDuration(segments), startedAt: programs.length || idleTimeout ? null : now,
        programGate: programs.length || idleTimeout ? { since: now, active: false, ...(idleTimeout ? { reason: 'idle' as const } : {}) } : undefined };
    }),
  });
  // Project modes sync with projects. Settle device work under its old rules first.
  // Use a deterministic settlement ID so preview+upload followed by local commit never double-records the same active work.
  let configured: State = { ...data, projects: data.projects.map(p => local.projects.find(old => old.id === p.id) ?? p), events: [] };
  const now = mergeNow;
  const beforeSessionIds = new Set(configured.sessions.map(s => s.id));
  const timerStartMap = new Map<string, string>();
  for (const t of configured.timers) {
    if (t.sessionStart !== null) {
      timerStartMap.set(`${t.projectId}:${t.kind}:${t.sessionStart}`, t.id);
    }
    const pendingStart = pendingSegments(
      t,
      now,
      isFlowFocus(t) ? Infinity : targetOf(t, configured.settings, configured.projects) ?? Infinity,
    )[0]?.start;
    if (pendingStart !== undefined) {
      timerStartMap.set(`${t.projectId}:${t.kind}:${pendingStart}`, t.id);
    }
  }
  for (const project of data.projects) {
    configured = reducer(configured, { type: 'updateProject', id: project.id, patch: { ...project,
      ...(project.focusPrograms !== undefined ? { focusPrograms: project.focusPrograms } : { focusProgram: project.focusProgram }),
      programMonitoring: project.programMonitoring, autoStartOnProgramLaunch: project.autoStartOnProgramLaunch,
      timerKind: project.timerKind, timerRules: project.timerRules,
      countdownMin: project.countdownMin, flow: project.flow,
      idlePause: project.idlePause, idleTimeoutSec: project.idleTimeoutSec, idleTimeoutMin: project.idleTimeoutMin,
    }, now });
  }
  const applied = toData(configured);
  const settledVersions: Record<string, ItemVersion> = { ...data.versions };
  const mergedSessions = [...data.sessions];
  const sessionIndexById = new Map(mergedSessions.map((s, idx) => [s.id, idx]));
  for (const session of applied.sessions) {
    if (beforeSessionIds.has(session.id)) continue;
    const matchedTimerId = timerStartMap.get(`${session.projectId}:${session.kind}:${session.start}`);
    const stableId = matchedTimerId ? `settle-${matchedTimerId}-${session.start}` : session.id;
    const stableSession = stableId === session.id ? session : { ...session, id: stableId };
    const existingIdx = sessionIndexById.get(stableId);
    const generatedVersion = applied.versions?.[`sessions:${session.id}`];
    if (existingIdx !== undefined) {
      mergedSessions[existingIdx] = stableSession;
      const prevVersion = settledVersions[`sessions:${stableId}`];
      if (generatedVersion) {
        settledVersions[`sessions:${stableId}`] = {
          ...generatedVersion,
          parents: prevVersion ? [...new Set([prevVersion.id, ...prevVersion.parents])].slice(0, 32) : generatedVersion.parents,
        };
      }
    } else {
      sessionIndexById.set(stableId, mergedSessions.length);
      mergedSessions.push(stableSession);
      if (generatedVersion) settledVersions[`sessions:${stableId}`] = generatedVersion;
    }
  }
  data = { ...applied, sessions: mergedSessions, projects: data.projects, versions: settledVersions };
  return { data, conflicts: details.length, unresolved: details.filter((d) => !d.selected).length, details, dependencies };
  };
}

export async function syncDigest(data: Pick<Data, 'sessions' | 'projects' | 'tasks' | 'routines' | 'versions'>): Promise<string> {
  const value = Object.fromEntries(SYNC_COLLECTIONS.map((key) => [key, [...data[key] ?? []].sort((a, b) => a.id.localeCompare(b.id))]));
  const bytes = new TextEncoder().encode(canonical({ ...value, versions: Object.fromEntries(Object.entries(data.versions ?? {}).filter(([key]) => SYNC_COLLECTIONS.some((c) => key.startsWith(`${c}:`)))) }));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
}
