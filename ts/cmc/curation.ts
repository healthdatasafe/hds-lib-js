/**
 * A third party's curation of a value (data-model 4.59.0, PROVENANCE.md § clientData.hdsCuration): the corrected value
 * is a new version of the event, her earlier value is the version the event history keeps, and `clientData.hdsCuration`
 * describes the current version (activity, role, reason, when, who by access id). Data-model 4.63.0: `confirm`, her
 * account delegate confirmed the value before it was written (at create, nothing replaced; `cmcConversation`).
 */
import { pryv } from '../patchedPryv.ts';
import { HDSLibError } from '../errors.ts';
import { PROFESSIONAL_ROLES } from '../HDSModel/corrections.ts';
import { RESCALED_FROM_KEY } from '../HDSModel/rescale.ts';
import type { ProfessionalRole } from '../HDSModel/corrections.ts';

export const CURATION_KEY = 'hdsCuration';
export const CURATION_ACTIVITIES = ['correct', 'confirm'] as const;
export const CURATION_REASONS = ['misread', 'entry-error', 'method-rule', 'date-misplaced', 'other'] as const;
export const CURATION_FIELDS = ['type', 'content', 'time', 'duration', 'streamIds', 'clientData'] as const;
/** The clientData keys a curation may change (as a correction's `corrected.clientData`, CORRECTIONS.md). */
export const CURATION_CLIENT_DATA_KEYS = ['hdsTimePrecision', 'hdsBasis', 'hdsComparator'] as const;

export type CurationReason = typeof CURATION_REASONS[number];
export type CurationField = typeof CURATION_FIELDS[number];

export interface Curation {
  activity: string;
  role: ProfessionalRole;
  appliedBy: 'curator' | 'person';
  accessId?: string;
  recorded: number;
  /** Absent on a `confirm` (4.63.0): nothing was wrong. */
  reason?: CurationReason;
  changed: string[];
  replacesModified?: number;
  basedOn?: string;
}

/** A delegate's confirmation of a value at create (data-model 4.63.0): `hdsCuration` with `activity: confirm`. */
export function confirmCurationOf (role: ProfessionalRole, accessId: string, now?: number): Curation {
  if (!(PROFESSIONAL_ROLES as readonly string[]).includes(role)) throw new HDSLibError(`confirmCurationOf: unknown role ${role}`, { reason: 'invalid-role' });
  if (typeof accessId !== 'string' || accessId === '') throw new HDSLibError('confirmCurationOf: the writing access has no id', { reason: 'no-access-id' });
  return { activity: 'confirm', role, appliedBy: 'curator', accessId, recorded: now ?? Math.round(Date.now() / 1000), changed: [] };
}

/** What a curator changes: any of the value's fields, and the clientData keys a correction may change. */
export interface CurationChange {
  type?: string;
  content?: unknown;
  time?: number;
  duration?: number | null;
  streamIds?: string[];
  clientData?: Partial<Record<typeof CURATION_CLIENT_DATA_KEYS[number], unknown>>;
}

/**
 * How the badge reads: `corrected` ("Corrected by {role}"), `confirmed` ("Confirmed by {role}", 4.63.0), `checked`
 * ("Checked by {role}": 4.64.0, a contact's checked value she applied, or an activity this version does not know with
 * nothing changed), `changed` for an unknown activity that changed a field.
 */
export type CurationBadge = 'corrected' | 'confirmed' | 'changed' | 'checked';

const VALUE_FIELDS = ['type', 'content', 'time', 'duration', 'streamIds'] as const;
/** The fields whose change makes `hdsRescaledFrom` stale (data-model 4.101.0): the value and its item. */
const RESCALE_FIELDS = ['type', 'content', 'streamIds'] as const;

/**
 * The curation of a value event, read tolerantly (readers never validate the key on read): null when there is none, or
 * no activity or `appliedBy`; a role or a reason this version does not know reads as `other`; unknown fields are dropped.
 */
export function curationOf (event: { clientData?: Record<string, any> } | null | undefined): Curation | null {
  const c = event?.clientData?.[CURATION_KEY];
  if (c == null || typeof c !== 'object' || Array.isArray(c)) return null;
  if (typeof c.activity !== 'string' || (c.appliedBy !== 'curator' && c.appliedBy !== 'person')) return null;
  const out: Curation = {
    activity: c.activity,
    role: (PROFESSIONAL_ROLES as readonly string[]).includes(c.role) ? c.role : 'other',
    appliedBy: c.appliedBy,
    recorded: typeof c.recorded === 'number' ? c.recorded : 0,
    changed: Array.isArray(c.changed) ? c.changed.filter((f: unknown) => typeof f === 'string') : []
  };
  if ((CURATION_REASONS as readonly string[]).includes(c.reason)) out.reason = c.reason;
  else if (c.activity !== 'confirm') out.reason = 'other';
  if (typeof c.accessId === 'string') out.accessId = c.accessId;
  if (typeof c.replacesModified === 'number') out.replacesModified = c.replacesModified;
  if (typeof c.basedOn === 'string') out.basedOn = c.basedOn;
  return out;
}

/** The badge a reader shows: an activity this version does not know reads as `changed` when `changed` lists a field, else `checked`. */
export function curationBadgeOf (curation: Curation): CurationBadge {
  if (curation.activity === 'correct') return 'corrected';
  // 4.64.0: a contact checked the value, she applied it ("Checked by {role}")
  if (curation.activity === 'confirm' && curation.appliedBy === 'person') return 'checked';
  if (curation.activity === 'confirm') return 'confirmed';
  return curation.changed.length > 0 ? 'changed' : 'checked';
}

/**
 * Whether a reader names the curator's role (PROVENANCE.md § Trusted only when it matches): with `curator`, the version
 * the key describes was written by `accessId`: the event itself, or, after her app's index writes, the history version
 * that first carries this key. With `person`, the correction it is based on is in `related`. A `confirm` (4.63.0, written
 * at create): the event's `createdBy` is `accessId`. Otherwise "Changed by an app".
 */
export function isCurationTrusted (event: { createdBy?: string; modifiedBy?: string; clientData?: Record<string, any> }, history: Array<{ modifiedBy?: string; clientData?: Record<string, any> }> = []): boolean {
  const c = curationOf(event);
  if (c == null) return false;
  if (c.appliedBy === 'person') return c.basedOn != null && event.clientData?.related?.[c.basedOn] === true;
  if (c.accessId == null) return false;
  const by = (ref: string | undefined): boolean => sameAccess(ref, c.accessId);
  if (c.activity === 'confirm') return by(event.createdBy);
  if (by(event.modifiedBy)) return true;
  const same = (v: { clientData?: Record<string, any> }): boolean => curationOf(v)?.recorded === c.recorded && by(curationOf(v)?.accessId);
  const first = [...history].filter(same).sort((a: any, b: any) => (a.modified ?? 0) - (b.modified ?? 0))[0];
  return by(first?.modifiedBy);
}

/**
 * Two references to one access: an updated access is `<id>:<serial>` (the serial of its version at write time), and
 * the platform may append a caller id after a space (`<accessId> <callerId>`).
 */
function sameAccess (a: string | null | undefined, b: string | null | undefined): boolean {
  const base = (ref: string | null | undefined): string | null => {
    const head = typeof ref === 'string' ? ref.split(' ')[0] : '';
    if (head === '') return null;
    try {
      return (pryv as any).utils.parseAccessRef(head).base;
    } catch {
      return head;
    }
  };
  const x = base(a);
  return x != null && x === base(b);
}

/**
 * Her value before any curation (PROVENANCE.md § Restore my value): walk `replacesModified` back through the history to
 * the latest version that carries no `hdsCuration`. Null when the event is not curated, or a version is missing. A walk
 * that ends on a delegate's `confirm` (4.63.0) returns that version (the value as first written, never hers); the event
 * itself being a `confirm` has nothing to walk back to (null).
 */
export function originalVersionOf<T extends { modified?: number; clientData?: Record<string, any> }> (event: T, history: T[]): T | null {
  let current: T | null = event;
  for (let hops = 0; current != null && hops <= history.length; hops++) {
    const c = curationOf(current);
    if (c == null) return current === event ? null : current;
    if (c.activity === 'confirm') return current === event ? null : current;
    if (c.replacesModified == null) return null;
    current = history.find(h => h.modified === c.replacesModified) ?? null;
  }
  return null;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The fields a change alters on the event, in CURATION_FIELDS order (`clientData` when one of the keys it may change
 * differs). Fields the change does not name are not compared.
 */
export function changedFieldsOf (event: Record<string, any>, change: CurationChange): CurationField[] {
  const out: CurationField[] = [];
  for (const f of VALUE_FIELDS) if (Object.hasOwn(change, f) && !same(event[f], (change as any)[f])) out.push(f);
  if (change.clientData != null && Object.entries(change.clientData).some(([k, v]) => !same(event.clientData?.[k], v))) out.push('clientData');
  return CURATION_FIELDS.filter(f => out.includes(f));
}

export interface CurateParams {
  role: ProfessionalRole;
  reason: CurationReason;
  /** The writing access's id; read from `accessInfo` when left out. */
  accessId?: string;
  /** Unix seconds; now when left out. */
  now?: number;
}

/**
 * The stale-key rule of `hdsRescaledFrom` (data-model 4.101.0, PROVENANCE.md § clientData.hdsRescaledFrom): `{
 * hdsRescaledFrom: null }` to merge into the `clientData` of an `events.update` that changes the event's `type`,
 * `content` or `streamIds` while it carries the key (a curation, an applied correction, an edit in a form; `events.update`
 * merges `clientData` by key, so the key would otherwise survive), else `{}` (an index write, a change of `time`). Never
 * counted in `hdsCuration.changed`. Her `correct` typed in the printed unit rewrites the key instead (`cmcConversation`).
 */
export function staleRescaledFromOf (event: { clientData?: Record<string, any> | null } & Record<string, any>, update: Record<string, any>): Record<string, null> {
  if (event?.clientData?.[RESCALED_FROM_KEY] == null) return {};
  return RESCALE_FIELDS.some(f => Object.hasOwn(update ?? {}, f) && !same(event[f], update[f])) ? { [RESCALED_FROM_KEY]: null } : {};
}

/**
 * The `events.update` of a curator's correction (`appliedBy: curator`): the changed fields and `hdsCuration`, with
 * `replacesModified` = the event's `modified`. Refuses a trashed event, a field or clientData key a curation does not
 * change, and a change that changes nothing. 2.145.0 (data-model 4.101.0): a change of `type`, `content` or `streamIds`
 * also writes `hdsRescaledFrom: null` when the event carries it (`staleRescaledFromOf`), not listed in `changed`.
 */
export function curationUpdateOf (event: Record<string, any>, change: CurationChange, params: CurateParams & { accessId: string }): { update: Record<string, any>; curation: Curation } {
  if (event.trashed === true) throw new HDSLibError('curateValue: the event is trashed', { reason: 'trashed' });
  if (typeof event.modified !== 'number') throw new HDSLibError('curateValue: the event has no modified', { reason: 'invalid-event' });
  const unknown = Object.keys(change).filter(k => !(CURATION_FIELDS as readonly string[]).includes(k));
  const unknownKeys = Object.keys(change.clientData ?? {}).filter(k => !(CURATION_CLIENT_DATA_KEYS as readonly string[]).includes(k));
  if (unknown.length > 0 || unknownKeys.length > 0) throw new HDSLibError('curateValue: a curation changes ' + [...unknown, ...unknownKeys].join(', '), { reason: 'invalid-change' });
  if (!(PROFESSIONAL_ROLES as readonly string[]).includes(params.role)) throw new HDSLibError(`curateValue: unknown role ${params.role}`, { reason: 'invalid-role' });
  if (!(CURATION_REASONS as readonly string[]).includes(params.reason)) throw new HDSLibError(`curateValue: unknown reason ${params.reason}`, { reason: 'invalid-reason' });
  const changed = changedFieldsOf(event, change);
  if (changed.length === 0) throw new HDSLibError('curateValue: the change changes nothing', { reason: 'nothing-changed' });
  const curation: Curation = {
    activity: 'correct',
    role: params.role,
    appliedBy: 'curator',
    accessId: params.accessId,
    recorded: params.now ?? Math.round(Date.now() / 1000),
    reason: params.reason,
    changed,
    replacesModified: event.modified
  };
  const update: Record<string, any> = {};
  for (const f of VALUE_FIELDS) if (changed.includes(f)) update[f] = (change as any)[f];
  update.clientData = { ...(changed.includes('clientData') ? change.clientData : {}), ...staleRescaledFromOf(event, update), [CURATION_KEY]: curation };
  return { update, curation };
}

/**
 * The update that writes the replaced version's fields back (a refused curation's rollback). 4.101.0: with its
 * `hdsRescaledFrom` when the value or its item is written back (the key it carried, or null).
 */
function writeBackOf (version: Record<string, any>, changed: string[], curationValue: unknown): Record<string, any> {
  const update: Record<string, any> = {};
  for (const f of VALUE_FIELDS) if (changed.includes(f)) update[f] = version[f] ?? null;
  update.clientData = { [CURATION_KEY]: curationValue ?? null };
  if (changed.includes('clientData')) for (const k of CURATION_CLIENT_DATA_KEYS) update.clientData[k] = version.clientData?.[k] ?? null;
  if (RESCALE_FIELDS.some(f => changed.includes(f))) update.clientData[RESCALED_FROM_KEY] = version.clientData?.[RESCALED_FROM_KEY] ?? null;
  return update;
}

/**
 * A curator corrects a value (PROVENANCE.md § clientData.hdsCuration, `appliedBy: curator`): reads the event, writes the
 * new version and the key in one `events.update`, then reads the history once and checks that the replaced version is
 * there. On a platform that keeps no history the value is written back as it was and the call throws `no-history`.
 * Never trashes or deletes. For an account delegate only: an app never asks for `contribute` on a clinical stream to curate.
 */
export async function curateValue (connection: pryv.Connection, eventId: string, change: CurationChange, params: CurateParams): Promise<{ event: Record<string, any>; curation: Curation }> {
  const before = await connection.apiOne('events.getOne', { id: eventId } as any, 'event') as Record<string, any>;
  const accessId = params.accessId ?? (await connection.accessInfo() as { id?: string }).id;
  if (typeof accessId !== 'string') throw new HDSLibError('curateValue: the writing access has no id', { reason: 'no-access-id' });
  const { update, curation } = curationUpdateOf(before, change, { ...params, accessId });
  const after = await connection.apiOne('events.update', { id: eventId, update } as any, 'event') as Record<string, any>;
  const read = await connection.apiOne('events.getOne', { id: eventId, includeHistory: true } as any) as { history?: Array<{ modified?: number }> };
  if (!(read?.history ?? []).some(h => h.modified === before.modified)) {
    await connection.apiOne('events.update', { id: eventId, update: writeBackOf(before, curation.changed, before.clientData?.[CURATION_KEY]) } as any, 'event');
    throw new HDSLibError('curateValue: the platform keeps no event history; the value was written back', { reason: 'no-history' });
  }
  return { event: after, curation };
}

/**
 * The clientData to add to a plain edit of a value (PROVENANCE.md § It describes the current version): `hdsCuration: null`
 * when the edit changes a value field of a curated event, else nothing (an index write leaves the key). 2.145.0
 * (data-model 4.101.0): also `hdsRescaledFrom: null` when the edit changes `type`, `content` or `streamIds` of an event
 * that carries it (`staleRescaledFromOf`).
 */
export function plainEditClientData (event: { clientData?: Record<string, any> } & Record<string, any>, update: Record<string, any>): Record<string, null> {
  const out: Record<string, null> = { ...staleRescaledFromOf(event, update) };
  if (event.clientData?.[CURATION_KEY] != null && VALUE_FIELDS.some(f => Object.hasOwn(update, f) && !same(event[f], update[f]))) out[CURATION_KEY] = null;
  return out;
}

/**
 * A curated value with its history (one `events.getOne` with `includeHistory`), and her value before any curation
 * (`originalVersionOf`): null when the event is not curated, or the platform kept no version to walk back to.
 */
export async function curationHistoryOf (connection: pryv.Connection, eventId: string): Promise<{ event: Record<string, any>; history: Array<Record<string, any>>; original: Record<string, any> | null }> {
  const read = await connection.apiOne('events.getOne', { id: eventId, includeHistory: true } as any) as { event: Record<string, any>; history?: Array<Record<string, any>> };
  const history = read?.history ?? [];
  return { event: read.event, history, original: originalVersionOf(read.event, history) };
}

/**
 * The `events.update` of her "Restore my value" (PROVENANCE.md § Restore my value): the value fields and the clientData
 * keys a curation may change, back as in `original`, and `hdsCuration: null`. Only what differs is written; the other
 * clientData keys are left as they are (an index written meanwhile stays). 2.145.0 (data-model 4.101.0): with that
 * version's `hdsRescaledFrom` (the key it carried, or null when it carried none), when it differs.
 */
export function restoreUpdateOf (event: Record<string, any>, original: Record<string, any>): Record<string, any> {
  const update: Record<string, any> = {};
  for (const f of VALUE_FIELDS) if (!same(event[f], original[f])) update[f] = original[f] ?? null;
  update.clientData = { [CURATION_KEY]: null };
  for (const k of [...CURATION_CLIENT_DATA_KEYS, RESCALED_FROM_KEY]) if (!same(event.clientData?.[k], original.clientData?.[k])) update.clientData[k] = original.clientData?.[k] ?? null;
  return update;
}

/**
 * Her "Restore my value": reads the history, writes her value before any curation back with `hdsCuration: null`; the
 * curated versions stay in the history. Refuses (`not-curated`) an event with no `hdsCuration`, and (`no-original`) one
 * whose history no longer holds her version. Her app does it with her own token, never a delegate's.
 */
export async function restoreValue (connection: pryv.Connection, eventId: string): Promise<Record<string, any>> {
  const { event, original } = await curationHistoryOf(connection, eventId);
  if (curationOf(event) == null) throw new HDSLibError('restoreValue: the value is not curated', { reason: 'not-curated' });
  if (original == null) throw new HDSLibError('restoreValue: her version is not in the history', { reason: 'no-original' });
  return await connection.apiOne('events.update', { id: eventId, update: restoreUpdateOf(event, original) } as any, 'event') as Record<string, any>;
}

/**
 * Her "It is right" (PROVENANCE.md § confirm, 4.63.0): she keeps a curated or delegate-confirmed value as it is; only
 * `hdsCuration: null` is written, the value and its other keys stay. Refuses (`not-curated`) an event with no
 * `hdsCuration`. Her app does it with her own token, never a delegate's.
 */
export async function keepValue (connection: pryv.Connection, eventId: string): Promise<Record<string, any>> {
  const event = await connection.apiOne('events.getOne', { id: eventId } as any, 'event') as Record<string, any>;
  if (curationOf(event) == null) throw new HDSLibError('keepValue: the value is not curated', { reason: 'not-curated' });
  return await connection.apiOne('events.update', { id: eventId, update: { clientData: { [CURATION_KEY]: null } } } as any, 'event') as Record<string, any>;
}
