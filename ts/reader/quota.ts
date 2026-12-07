/**
 * The Reader's quota state for an app (plan 128 phase Q, hds-reader-engine README § Sessions server): what may be asked of the
 * Reader now, so that an app does not offer what would only wait. One vocabulary whatever it comes from:
 *
 * - `fetch`: the sessions server's `GET /state` (an application key), with its `ETag`; `partnerClient.state` for a partner;
 * - `fromEnvelope`: the `quota` every session answer carries;
 * - `fromManaged`: her month and a pause, from her own managed store (`:_managed:ai-budget`, `:_managed:ai-usage`);
 * - `fromConversation`: what the Reader last said in its conversation (the alert `service-state`, data-model 4.75.0), and the holds
 *   said about her documents since; `fromRelationship` reads all it needs (what she took back, the documents gone);
 * - `merge`, `allows`: the worst of several, and whether an action is offered.
 *
 * Rules: nothing an app derives is ever `available`, only the engine says it, and it is trusted for `TRUST_S`; `unknown` (an old
 * engine, no answer, an expired state) offers the actions and claims nothing: the server stays the authority and holds or refuses
 * as before. A PDF is always allowed: one with a text layer is never limited, and only its bytes tell. No function here throws for
 * a state it cannot have: it answers `unknown`.
 */
import { HDSLibError } from '../errors.ts';
import { HOLD_CODE_ORDER, HOLD_CODES, SERVICE_SCOPES, SERVICE_STATES, SERVICE_WHATS, holdCodeOf, serviceStateOf, taskStatusOf } from '../cmc/conversation.ts';
import { listConversationAlerts } from '../cmc/conversation.ts';
import { DOCUMENT_ALERT_KINDS, listDocumentAlerts } from '../cmc/documents.ts';
import type { ConversationAlert } from '../cmc/conversation.ts';
import type { DocumentAlert } from '../cmc/documents.ts';
import { createReadCache } from '../cmc/readCache.ts';
import type { ReadCache } from '../cmc/readCache.ts';
import type { pryv } from '../patchedPryv.ts';

export type QuotaStateName = 'available' | 'limited-soon' | 'limited' | 'paused' | 'unknown';
/** `picture` includes charts. */
export type QuotaWhat = 'chart' | 'picture' | 'all';
export type QuotaScope = 'person' | 'relationship' | 'application' | 'system';

export interface QuotaState {
  v: 1;
  state: QuotaStateName;
  /** A hold code (`cmcConversation.HOLD_CODES`); one this version does not know is kept as it is. Absent: not said. */
  reason?: string;
  what?: QuotaWhat[];
  /** Whose limit; a derived state may not know. */
  scope?: QuotaScope;
  /** Seconds: the limit does not lift by itself before this. Never a promise for a waiting document. */
  until?: number;
  /** Seconds: when it was worked out (here: when it was last confirmed). */
  asOf: number;
  /** Increasing for one source (one key's `/state`, one session's answers); never compared between sources. */
  version: number;
  /** The caller's own counter (her own month from `fromManaged`), never another's. */
  gauge?: { unit: 'calls'; period: 'day' | 'month'; used: number; cap: number };
  /** Set here, never by the engine: worked out by the app from a hold said about a document (`fromConversation`). */
  derived?: true;
  /** Set here, never by the engine: this source speaks for every limit (a `service-state`), `merge`. */
  whole?: true;
  /** Set here, never by the engine: reasons this source proves are over, for a `derived` state (`merge`). */
  clears?: string[];
}

/** What the engine takes (`GET /state`, `open`): an app refuses a file before it uploads it. */
export interface ReaderIntake { maxFileMB: number; maxImagePages: number; pictureMinLongPx: number; pictureMinShortPx: number }

/** The fewest calls a chart is read with (hds-reader-engine `src/quota.ts`): under it, no chart is read. */
export const CHART_CALLS_MIN = 20;
/** How long a state of the sessions server is trusted without being confirmed (seconds). */
export const TRUST_S = 60;
/** How long a hold, or a limit, said in the conversation is, at most, while nothing else is said (seconds). */
export const HOLD_TRUST_S = 25 * 3600;
/** How long `available` said in the conversation (a `service-state`) is trusted (seconds). */
export const AVAILABLE_TRUST_S = 600;

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/** Nothing known: the actions are offered, nothing is claimed. */
export function unknown (nowS: number = nowSeconds()): QuotaState {
  return { v: 1, state: 'unknown', asOf: nowS, version: 0 };
}

const STATES: readonly string[] = ['available', 'limited-soon', 'limited', 'paused', 'unknown'];
const WHATS: readonly string[] = ['chart', 'picture', 'all'];
const SCOPES: readonly string[] = ['person', 'relationship', 'application', 'system'];
const count = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/** A state as the engine says it, read tolerantly: one this version does not know is `unknown`. */
export function parse (x: unknown, nowS: number = nowSeconds()): QuotaState {
  const q = x as Record<string, any> | null;
  if (q == null || typeof q !== 'object' || q.v !== 1 || !STATES.includes(q.state)) return unknown(nowS);
  const what = Array.isArray(q.what) ? q.what.filter((w: unknown): w is QuotaWhat => typeof w === 'string' && WHATS.includes(w)) : [];
  const g = q.gauge;
  return {
    v: 1,
    state: q.state,
    ...(typeof q.reason === 'string' ? { reason: q.reason } : {}),
    ...(what.length > 0 ? { what } : {}),
    ...(SCOPES.includes(q.scope) ? { scope: q.scope } : {}),
    ...(count(q.until) ? { until: q.until } : {}),
    asOf: count(q.asOf) ? q.asOf : nowS,
    version: count(q.version) ? q.version : 0,
    ...(g != null && g.unit === 'calls' && (g.period === 'day' || g.period === 'month') && count(g.used) && count(g.cap) && g.cap > 0
      ? { gauge: { unit: 'calls' as const, period: g.period as 'day' | 'month', used: g.used, cap: g.cap } }
      : {})
  };
}

/**
 * The state as it stands now: past its `until`, or not confirmed for `trustS` (default `TRUST_S`; a state of `fromConversation`
 * takes `HOLD_TRUST_S`), it is `unknown`, never `available`.
 */
export function current (state: QuotaState | null | undefined, opts: { nowS?: number; trustS?: number } = {}): QuotaState {
  const nowS = opts.nowS ?? nowSeconds();
  if (state == null || state.state === 'unknown') return state ?? unknown(nowS);
  if (state.until != null && nowS >= state.until) return unknown(nowS);
  // a device whose clock is behind the server's: a state from the future is as fresh as now
  if (nowS - state.asOf > (opts.trustS ?? TRUST_S)) return unknown(nowS);
  return state;
}

/** Of two states of one source, the newer (a lower version is dropped; the same one is the later confirmation). */
export function newer (before: QuotaState | null | undefined, next: QuotaState): QuotaState {
  return before != null && next.state !== 'unknown' && before.version > next.version ? before : next;
}

/** The `quota` of a session's answer (`Envelope.quota`); none (an older engine, `close`): `unknown`. */
export function fromEnvelope (envelope: { quota?: unknown } | null | undefined, opts: { nowS?: number } = {}): QuotaState {
  const nowS = opts.nowS ?? nowSeconds();
  // said now: the server's clock does not age it
  const q = parse(envelope?.quota, nowS);
  return { ...q, asOf: nowS };
}

/** What `fetch` gives, and takes back the next time (its `etag`). */
export interface FetchedQuota {
  quota: QuotaState;
  intake?: ReaderIntake;
  etag?: string;
  /** Why there is no fresh state: the server's error code (`not-found` on an older engine, `key-refused`, `rate-limited`), or `unreachable`. */
  error?: string;
  /** With `rate-limited`: seconds to wait before asking again. */
  retryAfterS?: number;
}

export interface FetchOptions {
  /** The sessions server, e.g. `https://demo-reader-s.datasafe.dev`. */
  baseUrl: string;
  /** The application key (`Authorization` header only). */
  key: string;
  fetch?: typeof globalThis.fetch;
  /** The last answer: its state is kept when the server says it has not changed (304) or does not answer, as long as it is trusted. */
  previous?: FetchedQuota | null;
  nowS?: number;
}

/**
 * `GET /state` of the sessions server. Poll it every 30 to 60 s while its state is shown (304 while nothing changes). Never throws
 * for an answer it cannot have: the previous state while trusted, else `unknown`, with `error`.
 */
export async function fetchState (o: FetchOptions): Promise<FetchedQuota> {
  if (typeof o?.baseUrl !== 'string' || o.baseUrl === '' || typeof o.key !== 'string' || o.key === '') throw new HDSLibError('readerQuota: baseUrl and key are required', { reason: 'bad-options' });
  const nowS = o.nowS ?? nowSeconds();
  const prev = o.previous ?? null;
  const without = (error: string, retryAfterS?: number): FetchedQuota => {
    const quota = current(prev?.quota, { nowS });
    return {
      quota,
      ...(prev?.intake === undefined ? {} : { intake: prev.intake }),
      // the ETag names a state still held: without it the next answer is whole (a 304 would keep `unknown`)
      ...(prev?.etag === undefined || quota !== prev.quota ? {} : { etag: prev.etag }),
      error,
      ...(retryAfterS === undefined ? {} : { retryAfterS })
    };
  };
  let res: Response;
  try {
    res = await (o.fetch ?? globalThis.fetch)(o.baseUrl.replace(/\/+$/, '') + '/state', { headers: { authorization: `Bearer ${o.key}`, ...(prev?.etag === undefined ? {} : { 'if-none-match': prev.etag }) } });
  } catch { return without('unreachable'); }
  if (res.status === 304 && prev != null) {
    const { error: _e, retryAfterS: _r, ...kept } = prev;
    return { ...kept, quota: { ...prev.quota, asOf: nowS } };
  }
  let json: any = null;
  try { json = await res.json(); } catch { json = null; }
  if (!res.ok || json?.quota == null) {
    const wait = Number(res.headers?.get?.('retry-after'));
    return without(typeof json?.error?.id === 'string' ? json.error.id : 'unexpected-response', res.status === 429 && wait > 0 ? wait : undefined);
  }
  const etag = res.headers?.get?.('etag');
  const i = json.intake;
  const intake = i != null && [i.maxFileMB, i.maxImagePages, i.pictureMinLongPx, i.pictureMinShortPx].every(count) ? i as ReaderIntake : undefined;
  return { quota: { ...parse(json.quota, nowS), asOf: nowS }, ...(intake === undefined ? {} : { intake }), ...(etag == null ? {} : { etag }) };
}

// ---- derived: her managed store, her conversation ---- //

/** The next 00:00 UTC, or the next 1st of the month, in seconds. */
export function nextReset (period: 'day' | 'month', nowS: number): number {
  const d = new Date(nowS * 1000);
  return (period === 'day' ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)) / 1000;
}

const SERVICE = 'hds-reader';
const BUDGET = { stream: ':_managed:ai-budget', type: 'budget/ai-v1' };
const USAGE = { stream: ':_managed:ai-usage', type: 'usage/ai-v1' };
/** What a connection to her account is for this reading (a `pryv.Connection` of hers fits). */
export interface ManagedConnection { api: (calls: any) => Promise<any> }

/**
 * Her month and a pause, from her own account's managed store (data-model AI-USAGE.md: the latest `budget/ai-v1` of `hds-reader`,
 * and each writer's latest `monthToDate` of the UTC month, summed). With her personal token (a delegate's too, as the platform
 * rules it); another access, an account with no managed store, or a store that does not answer: `unknown`.
 *
 * `paused`, or `limited` / `monthly-limit` with `until` the 1st; else `unknown` (a day cap or the kill switch may still hold), with
 * `clears: ['monthly-limit']`. Her month is the `gauge` when she has a cap.
 */
export async function fromManaged (connection: ManagedConnection, opts: { nowS?: number } = {}): Promise<QuotaState> {
  const nowS = opts.nowS ?? nowSeconds();
  const period = new Date(nowS * 1000).toISOString().slice(0, 7);
  const monthStart = Date.parse(period + '-01T00:00:00Z') / 1000;
  const events = async (params: Record<string, unknown>): Promise<any[]> => {
    const res = await connection.api([{ method: 'events.get', params }]);
    const r = res?.[0];
    if (r == null || r.error != null || !Array.isArray(r.events)) throw new Error('managed store');
    return r.events;
  };
  try {
    const budget = (await events({ streams: [BUDGET.stream], types: [BUDGET.type], limit: 50 })).find(e => e?.content?.service === SERVICE)?.content;
    if (budget == null) return unknown(nowS);
    const base = { v: 1 as const, asOf: nowS, version: nowS };
    const latest = new Map<string, number>();
    for (let skip = 0; skip < 2000; skip += 200) {
      const page = await events({ streams: [USAGE.stream], types: [USAGE.type], fromTime: monthStart, limit: 200, skip });
      for (const e of page) {
        const c = e?.content;
        if (c?.service === SERVICE && c.period === period && typeof c.writer === 'string' && !latest.has(c.writer)) latest.set(c.writer, count(c.monthToDate?.calls) ? c.monthToDate.calls : 0);
      }
      // the two writers of hds-reader (AI-USAGE.md § Registered codes): no need to go on once both are found
      if (page.length < 200 || latest.size >= 2) break;
    }
    const used = [...latest.values()].reduce((a, b) => a + b, 0);
    const cap = Number.isInteger(budget.monthlyCapCalls) && budget.monthlyCapCalls >= 0 ? budget.monthlyCapCalls as number : null;
    const gauge = cap === null || cap === 0 ? {} : { gauge: { unit: 'calls' as const, period: 'month' as const, used, cap } };
    if (budget.active !== true) return { ...base, state: 'paused', reason: HOLD_CODES.PAUSED, what: ['picture'], scope: 'person', ...gauge };
    if (cap !== null && cap - used < CHART_CALLS_MIN) {
      const never = used < cap && cap < CHART_CALLS_MIN;
      return { ...base, state: 'limited', what: cap - used < 1 ? ['picture'] : ['chart'], scope: 'person', ...(never ? {} : { reason: HOLD_CODES.MONTHLY_LIMIT, ...(cap === 0 ? {} : { until: nextReset('month', nowS) }) }), ...gauge };
    }
    return { ...base, state: 'unknown', ...gauge, clears: [HOLD_CODES.MONTHLY_LIMIT] };
  } catch {
    return unknown(nowS);
  }
}

/** What `fromConversation` takes beside the alerts. */
export interface ConversationOptions {
  nowS?: number;
  isChart?: (about: string) => boolean;
  direction?: 'sent' | 'received';
  /** The document alerts of the same stream (`cmcDocuments.listDocumentAlerts`): a document taken back since its hold holds nothing. */
  documentAlerts?: readonly DocumentAlert[];
  /** Whether a document is gone (deleted, trashed): its hold holds nothing. */
  gone?: (about: string) => boolean;
}

/** `fromRelationship`'s own reads, by connection (held as long as the connection is). */
const RELATIONSHIP_CACHE: ReadCache = createReadCache();

/** Taken back at or after that time; shared again since or not, the hold before it is over. */
const takenBackSince = (documents: readonly DocumentAlert[] | undefined, about: string, time: number): boolean =>
  (documents ?? []).some(d => d.kind === DOCUMENT_ALERT_KINDS.UNSHARED && d.eventId === about && d.time >= time);

/**
 * What the Reader's relationship tells, read whole (2.115.0): its conversation alerts, what she took back, and whether the documents
 * that hold it still exist. `connection`: her account (or her delegate's, or a professional's own), `collectorStreamId` the
 * relationship's (`localCollectorStreamId`). Never throws: `unknown` when it cannot be read.
 *
 * 2.120.0: read incrementally. The first call on a connection reads the stream whole, the next ones only the alerts changed since
 * (one request when nothing changed, `cmcConversation.listConversationAlerts` `cache`), whole again every hour; both reads are one.
 * `cache`: a cache of the caller's (`cmcConversation.createReadCache`), null to read whole each time (as before); `whole`: read
 * whole now. Before, each call read every page of the stream, and the newest 500 alerts again for what she took back.
 */
export async function fromRelationship (
  connection: pryv.Connection,
  collectorStreamId: string,
  opts: { nowS?: number; isChart?: (about: string) => boolean; cache?: ReadCache | null; whole?: boolean } = {}
): Promise<QuotaState> {
  try {
    const read = { cache: opts.cache === undefined ? RELATIONSHIP_CACHE : opts.cache, whole: opts.whole };
    const [alerts, documentAlerts] = read.cache == null
      ? await Promise.all([listConversationAlerts(connection, collectorStreamId), listDocumentAlerts(connection, collectorStreamId)])
      : await Promise.all([listConversationAlerts(connection, collectorStreamId, read), listDocumentAlerts(connection, collectorStreamId, read)]);
    const said = fromConversation(alerts, { ...opts, documentAlerts });
    if (said.derived !== true) return said;
    const held = [...new Set(alerts.filter(a => a.direction === 'received' && a.kind === 'task-status' && typeof a.hds?.about === 'string').map(a => a.hds.about as string))]
      .filter(about => holdCodeOf(taskStatusOf(alerts, about)) != null);
    const results = await connection.api(held.map(id => ({ method: 'events.getOne', params: { id } })) as any) as any[];
    // an answer that is neither the document nor its absence proves nothing: its hold stands
    const gone = new Set(held.filter((_, i) => results?.[i]?.error?.id === 'unknown-resource' || results?.[i]?.event?.trashed === true));
    return fromConversation(alerts, { ...opts, documentAlerts, gone: about => gone.has(about) });
  } catch {
    return unknown(opts.nowS);
  }
}

/** A `service-state` as it stands now: past its trust, or a state this version does not know, `unknown`. */
function fromServiceState (alert: ConversationAlert, nowS: number): QuotaState {
  const h = alert.hds;
  const state = (SERVICE_STATES as readonly unknown[]).includes(h.state) ? h.state as typeof SERVICE_STATES[number] : null;
  if (state == null) return unknown(nowS);
  const limiting = state !== 'available';
  const what = state === 'limited' && Array.isArray(h.what) ? h.what.filter((w: unknown): w is QuotaWhat => (SERVICE_WHATS as readonly unknown[]).includes(w)) : [];
  return current({
    v: 1,
    state,
    ...(limiting && typeof h.reason === 'string' ? { reason: h.reason } : {}),
    ...(limiting ? { what: what.length > 0 ? what : ['picture' as const] } : {}),
    ...(limiting && (SERVICE_SCOPES as readonly unknown[]).includes(h.scope) ? { scope: h.scope as QuotaScope } : {}),
    ...(state === 'limited' && count(h.until) ? { until: h.until } : {}),
    // a device whose clock is behind: a state from the future is as fresh as now (`current`)
    asOf: Math.floor(alert.time),
    version: h.version,
    whole: true
    // a limit with its end is trusted until then (a month's), one without 25 h
  }, { nowS, trustS: state === 'available' ? AVAILABLE_TRUST_S : state === 'limited' && count(h.until) ? Infinity : HOLD_TRUST_S });
}

/**
 * What a Reader's conversation tells. Its `service-state` with the highest `version` (4.75.0), as long as it is trusted: the only
 * one that can say `available`. And the holds said since: her documents' latest statuses (received ones, or `direction`), an
 * `on-hold` with a limit's code, later than that state and under 25 h old, which can only say `limited` or `paused`: a hold that
 * ended (read, done, another status) tells nothing, and a `daily-limit` past the day's end, or a `monthly-limit` past the month's,
 * is over. The worst of both; nothing: `unknown`. A hold not later than the state never counts again, also once the state is no
 * longer trusted. Its own trust is in it: `current` is not needed on what it returns, call it again as time passes.
 *
 * A hold ends with its document (2.115.0): taken back since (`documentAlerts`, hds-lib `listDocumentAlerts` of the same stream) or gone
 * (`gone`). Without them a hold of a document she took back counts until its time: pass them, or use `fromRelationship`.
 *
 * Pass the alerts of the Reader's relationship only. `isChart`: the documents the app knows are charts (a professional's checks):
 * a chart held proves nothing of a single page.
 */
export function fromConversation (alerts: ConversationAlert[], opts: ConversationOptions = {}): QuotaState {
  const nowS = opts.nowS ?? nowSeconds();
  const direction = opts.direction ?? 'received';
  const service = serviceStateOf(alerts, direction);
  const said0 = service == null ? null : fromServiceState(service, nowS);
  let worst: QuotaState | null = said0 == null || said0.state === 'unknown' ? null : said0;
  const abouts = new Set((alerts ?? []).filter(a => a.kind === 'task-status' && a.direction === direction && typeof a.hds?.about === 'string').map(a => a.hds.about as string));
  for (const about of abouts) {
    const status = taskStatusOf(alerts, about, direction);
    const code = holdCodeOf(status);
    if (status == null || code == null || nowS - status.time >= HOLD_TRUST_S) continue;
    if (service != null && status.time <= service.time) continue;
    if (opts.gone?.(about) === true || takenBackSince(opts.documentAlerts, about, status.time)) continue;
    if (code !== HOLD_CODES.DAILY_LIMIT && code !== HOLD_CODES.MONTHLY_LIMIT && code !== HOLD_CODES.PAUSED) continue;
    const until = code === HOLD_CODES.PAUSED ? null : nextReset(code === HOLD_CODES.MONTHLY_LIMIT ? 'month' : 'day', status.time);
    if (until != null && nowS >= until) continue;
    const chart = code !== HOLD_CODES.PAUSED && opts.isChart?.(about) === true;
    const said: QuotaState = {
      v: 1,
      state: code === HOLD_CODES.PAUSED ? 'paused' : 'limited',
      reason: code,
      what: [chart ? 'chart' : 'picture'],
      ...(code === HOLD_CODES.MONTHLY_LIMIT ? { scope: 'person' as const } : {}),
      ...(until == null ? {} : { until }),
      asOf: Math.floor(status.time),
      version: Math.floor(status.time),
      derived: true
    };
    worst = worst == null ? said : worseOf(worst, said);
  }
  return worst ?? unknown(nowS);
}

// ---- several, and what to offer ---- //

const covers = (s: QuotaState, what: 'chart' | 'picture'): boolean => {
  // a limit that does not say what it covers covers pictures
  const w = s.what == null || s.what.length === 0 ? ['picture'] : s.what;
  return w.includes('all') || w.includes('picture') || (what === 'chart' && w.includes('chart'));
};

const rankOf = (s: QuotaState): number => {
  switch (s.state) {
    case 'paused': return 5;
    case 'limited': return covers(s, 'picture') ? 4 : 3;
    case 'limited-soon': return 2;
    case 'unknown': return 1;
    default: return 0;
  }
};

function worseOf (a: QuotaState, b: QuotaState): QuotaState {
  if (rankOf(a) !== rankOf(b)) return rankOf(a) > rankOf(b) ? a : b;
  const order = (s: QuotaState): number => { const i = s.reason == null ? -1 : HOLD_CODE_ORDER.indexOf(s.reason); return i < 0 ? HOLD_CODE_ORDER.length : i; };
  if (order(a) !== order(b)) return order(a) < order(b) ? a : b;
  return (b.until ?? Infinity) > (a.until ?? Infinity) ? b : a;
}

/**
 * The worst of several sources: `paused`, then `limited`, then `limited-soon`, then `unknown`, then `available` (said only when every
 * source says it, or by one that speaks for every limit while the others know nothing, `whole`). A source that proves a reason over (`clears`: her month read and not spent) drops another's derived state for it.
 * Each state is taken as it stands (`current`, its own trust): pass them through it first when they may be old. The gauge is the
 * first one found, whatever state wins.
 */
export function merge (states: ReadonlyArray<QuotaState | null | undefined>, opts: { nowS?: number } = {}): QuotaState {
  const all = states.filter((s): s is QuotaState => s != null);
  const cleared = new Set(all.flatMap(s => s.clears ?? []));
  const left = all.map(s => (s.derived === true && s.state === 'limited' && s.reason != null && cleared.has(s.reason) ? unknown(s.asOf) : s));
  if (left.length === 0) return unknown(opts.nowS);
  let worst = left.reduce(worseOf);
  if (worst.state === 'unknown') worst = left.find(s => s.state === 'available' && s.whole === true) ?? worst;
  const gauge = all.find(s => s.gauge != null)?.gauge;
  const { clears: _c, derived: _d, gauge: _g, whole: _w, ...said } = worst;
  return { ...said, ...(gauge == null ? {} : { gauge }) };
}

/**
 * Whether an app offers the action now. A PDF always (one with a text layer is never limited; a scanned one waits, as before).
 * Anything but `limited` and `paused` offers everything: the server stays the authority.
 */
export function allows (state: QuotaState | null | undefined, what: 'chart' | 'picture' | 'pdf'): boolean {
  if (what === 'pdf' || state == null || (state.state !== 'limited' && state.state !== 'paused')) return true;
  return !covers(state, what);
}

export { fetchState as fetch };
