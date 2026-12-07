/**
 * Incremental reads of the conversation and document alerts and items (2.120.0). A stream read again and again (a page that
 * polls, a hook read again on each alert) is read whole once, then only what changed since the last read: `events.get` with
 * `modifiedSince` (a minute before the last read, `overlapS`: a write committed late, a clock that moved), `state: 'all'` (what
 * was trashed since) and `includeDeletions` (what was deleted since), merged into the events kept. The result is the one a
 * whole read gives.
 *
 * A change that takes an event out of the query (moved to another stream, another type) is not seen until the next whole read:
 * every `wholeEveryS` (an hour by default), or on `whole: true`. So is an event trashed and deleted between two reads under an
 * access the platform gives no deletion records to (one that does not read the whole account): alerts and items are not
 * moved, alerts are not deleted, items are (`deleteConversationItems`, her notes) under her own access, which gets the records.
 */
import type { pryv } from '../patchedPryv.ts';

export interface ReadCacheOptions {
  /** Seconds between two whole reads of one query (default 3600). 0: every read is whole. */
  wholeEveryS?: number;
  /** Seconds a read of what changed goes back before the last read (default 60). */
  overlapS?: number;
}

/** What `createReadCache` returns: pass it to the reads (`cache`), keep it as long as their results are wanted. */
export interface ReadCache {
  readonly wholeEveryS: number;
  readonly overlapS: number;
  /** `events.get` requests sent through it, whole reads and reads of what changed (for a host's metrics, and tests). */
  requests: number;
}

interface Mirror {
  events: Map<string, any>;
  /** Server time (seconds) the last read started at; null: the next read is whole. */
  since: number | null;
  /** Local time (ms) of the last whole read. */
  wholeAt: number;
  inflight: Promise<any[]> | null;
}

class Cache implements ReadCache {
  readonly wholeEveryS: number;
  readonly overlapS: number;
  requests = 0;
  readonly byConnection = new WeakMap<object, Map<string, Mirror>>();

  constructor (opts: ReadCacheOptions) {
    this.wholeEveryS = nonNegative(opts.wholeEveryS, 3600);
    this.overlapS = nonNegative(opts.overlapS, 60);
  }

  mirror (connection: object, key: string): Mirror {
    let mirrors = this.byConnection.get(connection);
    if (mirrors == null) this.byConnection.set(connection, mirrors = new Map());
    let m = mirrors.get(key);
    if (m == null) mirrors.set(key, m = { events: new Map(), since: null, wholeAt: 0, inflight: null });
    return m;
  }
}

const nonNegative = (x: unknown, fallback: number): number => typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : fallback;

/** A cache for incremental reads (`listConversationAlerts`, `listConversationItems`, `listDocumentAlerts`, `readerQuota.fromRelationship`). */
export function createReadCache (opts: ReadCacheOptions = {}): ReadCache {
  return new Cache(opts ?? {});
}

export const ITEMS_PAGE = 1000;
/** Requests sent together (pages after the first, documents, days). */
export const PARALLEL_READS = 4;

/** Each event once (a page boundary moved by a write during the read repeats one). */
export function uniqueById (events: any[]): any[] {
  const seen = new Set<string>();
  return events.filter(e => e?.id == null || (seen.has(e.id) ? false : (seen.add(e.id), true)));
}

/** Every page of an `events.get`: the first alone, then `PARALLEL_READS` pages at a time until one is not full. */
async function readAllPages (connection: pryv.Connection, params: Record<string, unknown>, count: () => void): Promise<any[]> {
  const page = (skip: number): Promise<any[]> => { count(); return connection.apiOne('events.get', { ...params, limit: ITEMS_PAGE, skip } as any, 'events') as Promise<any[]>; };
  const events = await page(0);
  if (events.length < ITEMS_PAGE) return events;
  for (let skip = ITEMS_PAGE; ; skip += ITEMS_PAGE * PARALLEL_READS) {
    const pages = await Promise.all(Array.from({ length: PARALLEL_READS }, (_, i) => page(skip + i * ITEMS_PAGE)));
    for (const p of pages) events.push(...p);
    if (pages.some(p => p.length < ITEMS_PAGE)) return uniqueById(events);
  }
}

/** A query a read of what changed can follow: no time window, no paging, no state of its own. */
const FIXED = ['fromTime', 'toTime', 'limit', 'skip', 'state', 'modifiedSince', 'includeDeletions', 'sortAscending', 'running'];

/**
 * The events of a query (`events.get` params without paging), every page. With `cache`: read whole the first time, then what
 * changed since, merged; `whole`: read whole now. Without: read whole, as before.
 */
export async function readEvents (connection: pryv.Connection, params: Record<string, unknown>, opts: { cache?: ReadCache | null; whole?: boolean } = {}): Promise<any[]> {
  const cache = opts.cache instanceof Cache ? opts.cache : null;
  if (cache == null || FIXED.some(k => params[k] != null)) {
    return await readAllPages(connection, params, () => { if (cache != null) cache.requests++; });
  }
  const m = cache.mirror(connection, JSON.stringify(params));
  if (m.inflight != null) return await m.inflight;
  const whole = opts.whole === true || m.since == null || cache.wholeEveryS === 0 || Date.now() - m.wholeAt >= cache.wholeEveryS * 1000;
  const run = (whole ? readWhole(connection, params, cache, m) : readChanges(connection, params, cache, m)).finally(() => { m.inflight = null; });
  m.inflight = run;
  return await run;
}

/** The server's time now (seconds), as the connection measured it; null when it does not say. */
function serverNow (connection: pryv.Connection, localS: number): number | null {
  const delta = (connection as unknown as { deltaTime?: unknown }).deltaTime;
  return typeof delta === 'number' && Number.isFinite(delta) ? localS + delta : null;
}

/** The latest change the events show (seconds, server time): the start of the next read when the connection does not measure the server's time. */
function latestChange (events: Iterable<any>): number | null {
  let latest: number | null = null;
  for (const e of events) {
    const t = typeof e?.modified === 'number' ? e.modified : null;
    if (t != null && (latest == null || t > latest)) latest = t;
  }
  return latest;
}

async function readWhole (connection: pryv.Connection, params: Record<string, unknown>, cache: Cache, m: Mirror): Promise<any[]> {
  const startedS = Date.now() / 1000;
  m.since = null;
  const events = await readAllPages(connection, params, () => { cache.requests++; });
  m.events = new Map();
  for (const e of events) if (e?.id != null && e.trashed !== true) m.events.set(e.id, e);
  m.since = serverNow(connection, startedS) ?? latestChange(m.events.values());
  m.wholeAt = Date.now();
  return current(m);
}

async function readChanges (connection: pryv.Connection, params: Record<string, unknown>, cache: Cache, m: Mirror): Promise<any[]> {
  const startedS = Date.now() / 1000;
  const query = { ...params, modifiedSince: m.since! - cache.overlapS, state: 'all', includeDeletions: true };
  const changed: any[] = [];
  const deleted: any[] = [];
  try {
    for (let skip = 0; ; skip += ITEMS_PAGE) {
      cache.requests++;
      const res = await connection.apiOne('events.get', { ...query, limit: ITEMS_PAGE, skip } as any) as { events?: any[]; eventDeletions?: any[] };
      const events = Array.isArray(res?.events) ? res.events : [];
      const deletions = Array.isArray(res?.eventDeletions) ? res.eventDeletions : [];
      changed.push(...events);
      deleted.push(...deletions);
      if (events.length < ITEMS_PAGE && deletions.length < ITEMS_PAGE) break;
    }
  } catch (e) {
    // the next read is whole: what this one missed is not known
    m.since = null;
    throw e;
  }
  for (const e of changed) {
    if (e?.id == null) continue;
    if (e.trashed === true) m.events.delete(e.id);
    else m.events.set(e.id, e);
  }
  for (const d of deleted) if (d?.id != null) m.events.delete(d.id);
  m.since = serverNow(connection, startedS) ?? Math.max(m.since!, latestChange(changed) ?? -Infinity);
  return current(m);
}

/** The events kept, newest first as the platform returns them (then by id: one order whatever the reads). */
function current (m: Mirror): any[] {
  return [...m.events.values()].sort((a, b) => (b.time ?? 0) - (a.time ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
