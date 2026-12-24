/**
 * A professional checks a Reader's draft and hands the checked values to the person (plan 128 D70, the partner
 * demonstrator; READER-FOR-CONTACTS.md Part A, hand-over W2). 2.97.0 (data-model 4.64.0, D76): each `add` says who read
 * and checked the value (`hdsExtraction` `confirmedBy: contact`) and, with her original chart (`HandOverSource`), points at
 * its box there; `addProvenanceOf` is what her app copies when she applies it.
 *
 * - The professional's own HDS account is the person of a conversation with the Reader (CONVERSATION.md): the picture is
 *   a document of the professional's, the draft lands on the professional's `received` child, the professional answers on
 *   its `sent` child. A value handed over is answered `skip` there: nothing was written on the professional's account.
 *   2.130.0 (data-model 4.87.0, B-2026-12-09-15): that `skip` says why, `basis: handed-over` (sent as proposed) or
 *   `handed-over-corrected` (sent corrected, or typed for a box not read), so the Reader tells it from a value set aside.
 * - The professional is also a CMC contact of hers (it invited her, she accepted): `read` on her items and its own `corr-`
 *   child of `entry-corrections` (CORRECTIONS.md). A checked value goes to her as one `correction/entry-v1` `add` on that
 *   child, written with the contact's access; her app saves it with her token. Nothing enters her record without her (D9).
 * - Her one-time consent ("{name} may have my chart read by HDS Reader and send me what they checked") is the app key
 *   `readerCheck` on her `corr-` child for that contact: written by her own session, read by the contact through its
 *   grant before each share, removed to withdraw. **An app key for the demonstrator, not a data-model key** (provisional,
 *   Fable, D64): the provenance minor (READER-FOR-CONTACTS § A3 step 5) documents or replaces it.
 *
 * The functions that decide (`correctionOfProposedValue`, `sameAddCorrection`, `sentCandidates`,
 * `existingValueMatches`, `handOverRefusal`) are pure: the conversation, her events or corrections and the loaded pack,
 * never a connection, so a later analysis session (Part B) feeds them as well.
 */
import { pryv } from '../patchedPryv.ts';
import { HDSLibError } from '../errors.ts';
import { getModel } from '../HDSModel/HDSModelInitAndSingleton.ts';
import { ENTRY_CORRECTION, PROFESSIONAL_ROLES, buildCorrection, currentCorrections } from '../HDSModel/corrections.ts';
import { RESCALED_FROM_KEY, checkRescaledFrom } from '../HDSModel/rescale.ts';
import type { CorrectionLike, ProfessionalRole } from '../HDSModel/corrections.ts';
import { isCorrectionStreamId } from './correctionIds.ts';
import {
  BASES, CONFIRMABLE_STATUSES, answerProposedValues, handOverBasesKnown, answeredDateOf, askCoverRefusal, checkValueProposal, conversationOf, conversationStreamsFor, delegatedAccessOf, gridRows,
  REASON_NOT_READ, holdsProposedValue, isAsk, isNotVisible, isStamp, listConversationItems, onComparedDay, proposalRefusal, stampsNotShown
} from './conversation.ts';
import { CURATION_KEY } from './curation.ts';
import type { Curation } from './curation.ts';
import type {
  AnsweredDate, AnswerWritten, ConversationItem, ConversationRelationship, Decision, DocumentConversation, ProposalRefusal,
  ProposedValueView, ValueCorrection
} from './conversation.ts';

// ---- her consent (app key on her corr- child) ---- //

/** The app key of her consent on her `corr-` child for one contact (D70, not a data-model key). */
export const READER_CHECK_KEY = 'readerCheck';
/** The version of the consent text she accepted; a new text asks again. */
export const READER_CHECK_TEXT_VERSION = 1;

export interface ReaderCheckConsent { consentedAt: number; textVersion: number }

/** Her consent as a stream carries it (`streams.get`, either side), or null: absent, malformed or an older text. */
export function readerCheckConsentOf (stream: { clientData?: Record<string, any> | null } | null | undefined): ReaderCheckConsent | null {
  const c = stream?.clientData?.[READER_CHECK_KEY];
  if (c == null || typeof c !== 'object' || typeof c.consentedAt !== 'number' || c.textVersion !== READER_CHECK_TEXT_VERSION) return null;
  return { consentedAt: c.consentedAt, textVersion: c.textVersion };
}

async function streamOf (connection: pryv.Connection, streamId: string): Promise<any | null> {
  const all = await connection.apiOne('streams.get', {} as any, 'streams') as any[];
  const find = (list: any[]): any => {
    for (const s of list ?? []) {
      if (s.id === streamId) return s;
      const f = find(s.children);
      if (f != null) return f;
    }
    return null;
  };
  return find(all);
}

/**
 * She gives (or, `false`, withdraws) her consent on her `corr-` child for one contact, with her own token: a delegate's is
 * refused (`owner-grant-required`, as D69's grants). The child's other keys (`hdsEntryCorrections`) are kept.
 */
export async function setReaderCheckConsent (connection: pryv.Connection, corrStreamId: string, consent: boolean, opts: { now?: number } = {}): Promise<ReaderCheckConsent | null> {
  if (!isCorrectionStreamId(corrStreamId)) throw new HDSLibError('setReaderCheckConsent: not a corr- child', { reason: 'not-a-correction-child' });
  if (await delegatedAccessOf(connection) != null) throw new HDSLibError('setReaderCheckConsent: only the account owner consents', { reason: 'owner-grant-required' });
  const stream = await streamOf(connection, corrStreamId);
  if (stream == null) throw new HDSLibError('setReaderCheckConsent: no such child', { reason: 'unknown-stream' });
  const clientData = { ...(stream.clientData ?? {}) };
  const value = consent ? { consentedAt: Math.round(opts.now ?? Date.now() / 1000), textVersion: READER_CHECK_TEXT_VERSION } : null;
  // B-2026-12-01-20: a Pryv core merges `clientData` key by key on `streams.update`; only `null` removes a key
  clientData[READER_CHECK_KEY] = value;
  await connection.apiOne('streams.update', { id: corrStreamId, update: { clientData } } as any, 'stream');
  return value;
}

/**
 * The contact's side, before each share: its `corr-` child on her account (from its own `access-info`), and her consent
 * read fresh on it. Throws `HDSLibError` with `reason`: `no-correction-child` (she gave the contact no child: no hand-over
 * possible), `person-consent-required` (no consent, withdrawn, or an older text). Never cache the answer.
 */
export async function checkReaderCheckConsent (contactConnection: pryv.Connection): Promise<{ streamId: string; consent: ReaderCheckConsent }> {
  const streamId = await handOverStreamOf(contactConnection);
  if (streamId == null) throw new HDSLibError('checkReaderCheckConsent: the contact holds no corr- child', { reason: 'no-correction-child' });
  const consent = readerCheckConsentOf(await streamOf(contactConnection, streamId));
  if (consent == null) throw new HDSLibError('checkReaderCheckConsent: she has not consented', { reason: 'person-consent-required' });
  return { streamId, consent };
}

/**
 * The hand-over target of a contact's connection to her account: its `corr-` child (granted `contribute`), or null when
 * the contact holds none. Reads `access-info`.
 */
export async function handOverStreamOf (contactConnection: pryv.Connection): Promise<string | null> {
  const info = await contactConnection.accessInfo() as { permissions?: Array<{ streamId?: string; level?: string }> };
  return (info?.permissions ?? []).find(p => isCorrectionStreamId(p.streamId) && p.level === 'contribute')?.streamId ?? null;
}

// ---- the people a professional checks for (the requester's side of CMC) ---- //

export interface CheckedPerson {
  /** The `consent/accept-cmc` event on the professional's `:_cmc:inbox`: the relationship, as the professional knows it */
  acceptEventId: string;
  username: string;
  host: string;
  /** Her data grant to the professional (holds a token: never store or log it) */
  apiEndpoint: string;
}

/**
 * The people who accepted an invite of this account and still hold the relationship: its `:_cmc:inbox` accepts, less
 * those a `consent/revoke-cmc` ended (as doctor-dashboard reads them), and less the acceptance of a **group membership**
 * this account asked for (2.95.1, B-2026-12-01-8: a group is not a person followed): an accept stamped `membership: true`,
 * or whose invite (this account's own trigger) carries `request.membership: true`. The latest accept per person.
 */
export async function requestedRelationshipsOf (connection: pryv.Connection, cmc: { revocationFromEvent: (e: any) => any; revocationMatches: (r: any, rel: any) => boolean }): Promise<CheckedPerson[]> {
  const events = await connection.apiOne('events.get', { streams: [':_cmc:inbox'], types: ['consent/accept-cmc', 'consent/revoke-cmc'], limit: 1000 } as any, 'events') as any[];
  const revocations = events.filter(e => e.type === 'consent/revoke-cmc').map(e => cmc.revocationFromEvent(e));
  const byPerson = new Map<string, CheckedPerson & { time: number }>();
  const membershipInvite = new Map<string, boolean>();
  const isMembership = async (c: any): Promise<boolean> => {
    if (c.membership === true) return true;
    const id = c.inviteEventId;
    if (typeof id !== 'string') return false;
    if (!membershipInvite.has(id)) {
      // the trigger is this account's own event; an access that cannot read it keeps the accept (as before)
      let invite: any = null;
      try { invite = await connection.apiOne('events.getOne', { id } as any, 'event'); } catch { invite = null; }
      membershipInvite.set(id, invite?.content?.request?.membership === true || invite?.content?.membership === true);
    }
    return membershipInvite.get(id) === true;
  };
  for (const e of events.filter(x => x.type === 'consent/accept-cmc')) {
    const c = e.content ?? {};
    if (await isMembership(c)) continue;
    const from = c.from ?? c.acceptedBy;
    const apiEndpoint = c.grantedAccess?.apiEndpoint ?? c.dataGrantApiEndpoint;
    if (typeof from?.username !== 'string' || typeof from?.host !== 'string' || typeof apiEndpoint !== 'string') continue;
    const rel = { accessId: c.backChannelAccessId ?? undefined, inviteEventId: c.inviteEventId ?? undefined, from: { username: from.username, host: from.host } };
    if (revocations.some(r => (r.time ?? 0) >= (e.time ?? 0) && cmc.revocationMatches(r, rel))) continue;
    const key = from.username + '@' + from.host;
    const prev = byPerson.get(key);
    if (prev == null || prev.time < (e.time ?? 0)) byPerson.set(key, { acceptEventId: e.id, username: from.username, host: from.host, apiEndpoint, time: e.time ?? 0 });
  }
  return [...byPerson.values()].map(({ time: _t, ...p }) => p).sort((a, b) => a.username.localeCompare(b.username));
}

// ---- the values (pure) ---- //

/** 2.122.0 (data-model 4.78.0): `stamp-not-shown` and `not-whole-box`, as `acceptProposedValues`. */
export type HandOverRefusal = ProposalRefusal | 'unknown-candidate' | 'changed-since-shown' | 'not-mine' | 'no-date' | 'no-correction' | 'invalid-correction' | 'ask-not-alone' | 'stamp-not-shown' | 'not-whole-box';

const CORRECTED_CLIENT_DATA = ['hdsComparator', 'hdsBasis'];

/**
 * Why a decision cannot be handed over, as her own app would refuse to write it (`acceptProposedValues`), less the
 * identity gate: the professional bound the picture to her before sharing it, and answers `is-this-yours` with `skip`.
 * Null when it can (pure). An `ask` (2.121.0, data-model 4.77.0) is `status` unless `params.ask` (the decisions of the call
 * are the asks of its one box: `askCoverRefusal`, as `handOverProposedValues` checks), and `no-proposal` without one.
 * A box's stamp (2.122.0, 4.78.0) is `stamp-not-shown` unless `params.stampsShown` names it: the professional's screen showed
 * that stamp (its colour) with its box's crop.
 */
export function handOverRefusal (conv: DocumentConversation, decision: Decision, params: { shownAt: number; engines: readonly string[]; ask?: boolean; stampsShown?: readonly string[] }): HandOverRefusal | null {
  const pv = conv.proposedValues.find(p => p.candidateId === decision.candidateId);
  if (pv == null) return 'unknown-candidate';
  if (pv.item.modified > params.shownAt) return 'changed-since-shown';
  if (isStamp(pv.item.content) && !(params.stampsShown ?? []).includes(pv.candidateId)) return 'stamp-not-shown';
  if (conv.identity === 'not-mine') return 'not-mine';
  const refusal = proposalRefusal(pv, params.engines, { ask: params.ask === true });
  if (refusal != null) return refusal;
  if (decision.action === 'correct') {
    if (decision.correction == null) return 'no-correction';
    const issue = checkValueProposal(decision.correction);
    if (issue != null) return issue;
  }
  if (pv.item.content.proposal.time == null && answeredDateOf(conv, pv.candidateId)?.time == null) return 'no-date';
  return null;
}

/**
 * Her original chart the professional's copy was made from (data-model 4.64.0, D76): her `file/xds-v1` document, read
 * through the contact's grant, and for each attachment of the copy, made from her attachment's bytes unchanged, her
 * attachment's id.
 */
export interface HandOverSource {
  about: string;
  /** The copy's attachment id → her attachment id. An attachment not in the map gets no anchor. */
  attachments: Record<string, string>;
}

/**
 * The `correction/entry-v1` `add` for one proposed value, as checked (pure; the pack must be loaded): the proposal's (or
 * the correction's) type and content, its comparator, on the day of the proposal (or of `date`, a `which-date` answer);
 * 4.64.0: `hdsExtraction` (the program, `confirmedBy: 'contact'`, `corrected` with a correction) and, with `source`, her
 * document as `about`, the anchor on her attachment and the grid beside it (CORRECTIONS.md § A value a contact checked).
 * Without `source`, no `about`, no anchor, no grid. Never a `sourceKey` or a candidate id. Throws an `HDSLibError` with
 * `reason: 'no-date'` when the value has no day, and `buildCorrection`'s issues when it does not pass the writer's checks.
 * 2.145.0 (data-model 4.101.0): a rescaled value sent as proposed carries the proposal's `hdsRescaledFrom` beside
 * `hdsExtraction`, when it passes the reader's check; one sent corrected carries none (CORRECTIONS.md § A value a
 * contact checked).
 */
export function correctionOfProposedValue (
  pv: ConversationItem,
  p: { streamId: string; authorRole: ProfessionalRole | string; correction?: ValueCorrection; date?: AnsweredDate | null; comment?: string; source?: HandOverSource | null },
  opts: { model?: any } = {}
): ReturnType<typeof buildCorrection> {
  const proposal = pv.content.proposal;
  const source = p.correction ?? proposal;
  const carried: Record<string, any> = p.correction?.clientData ?? proposal.clientData ?? {};
  const clientData: Record<string, any> = {};
  for (const k of CORRECTED_CLIENT_DATA) if (carried[k] != null) clientData[k] = carried[k];
  let time: number | undefined;
  let timePrecision: any;
  if (typeof proposal.time === 'number') {
    time = proposal.time;
    timePrecision = proposal.clientData?.hdsTimePrecision;
  } else if (p.date != null && p.date.timePrecision !== 'unknown' && typeof p.date.time === 'number') {
    time = p.date.time;
    timePrecision = p.date.timePrecision;
  }
  if (time == null) throw new HDSLibError('correctionOfProposedValue: the value has no day', { reason: 'no-date', candidateId: pv.content.candidateId });
  const x = pv.content.extraction;
  const extraction = x != null && typeof x.engine === 'string'
    ? { engine: x.engine, engineVersion: x.engineVersion, kbVersion: x.kbVersion, backend: x.backend, ...(p.correction != null ? { corrected: true as const } : {}) }
    : undefined;
  const provenance: Record<string, any> = {};
  if (p.source != null && typeof p.source.about === 'string') {
    provenance.about = p.source.about;
    const a = pv.content.anchor;
    const herAttachment = a != null ? p.source.attachments?.[a.attachmentId] : undefined;
    if (a != null && typeof herAttachment === 'string' && Number.isInteger(a.page)) {
      provenance.anchor = { attachmentId: herAttachment, page: a.page, ...(Array.isArray(a.bbox) ? { bbox: a.bbox } : {}) };
      const grid = gridOf(pv.content.grid);
      if (grid != null) provenance.grid = grid;
    }
  }
  // 4.101.0: as proposed only, beside hdsExtraction, under the reader's check
  const key = proposal.clientData?.[RESCALED_FROM_KEY];
  if (p.correction == null && extraction != null && key != null && checkRescaledFrom(itemOf(proposal.itemKey, opts.model), proposal.type, proposal.content, key)) {
    provenance.rescaledFrom = { value: key.value, unit: key.unit };
  }
  return buildCorrection({
    ...provenance,
    ...(extraction != null ? { extraction } : {}),
    streamId: p.streamId,
    kind: 'add',
    authorRole: p.authorRole,
    itemKey: source.itemKey,
    corrected: { type: source.type, content: source.content, ...(Object.keys(clientData).length > 0 ? { clientData } : {}) },
    time,
    ...(timePrecision != null ? { timePrecision } : {}),
    ...(p.comment != null ? { comment: p.comment } : {})
  }, opts);
}

/**
 * Whether `existing` already says what `event` says: an `add` on the same child, for the same item, on the same moment
 * and precision, with the same type and content (as § A value she already has compares them, the comparator too). A
 * hand-over run again after a failure finds its earlier corrections this way and writes none twice (pure).
 */
export function sameAddCorrection (event: { streamIds: string[]; time: number; content: any; clientData?: any }, existing: CorrectionLike): boolean {
  const a = event.content;
  const b = existing?.content;
  if (b?.kind !== 'add' || a?.kind !== 'add' || existing.streamIds?.[0] !== event.streamIds[0] || b.itemKey !== a.itemKey) return false;
  if (existing.time !== event.time || (existing.clientData?.hdsTimePrecision ?? null) !== (event.clientData?.hdsTimePrecision ?? null)) return false;
  if ((b.corrected?.clientData?.hdsComparator ?? null) !== (a.corrected?.clientData?.hdsComparator ?? null)) return false;
  const proposal = { itemKey: a.itemKey, type: a.corrected?.type, content: a.corrected?.content, clientData: a.corrected?.clientData ?? {} };
  return holdsProposedValue({ type: b.corrected?.type, content: b.corrected?.content, clientData: b.corrected?.clientData ?? {} }, { content: { proposal } } as any);
}

/** The item of `model` (else the loaded pack), or null. */
function itemOf (itemKey: unknown, model?: any): any {
  if (typeof itemKey !== 'string') return null;
  try {
    return (model ?? getModel()).itemsDefs.forKey(itemKey, false) ?? null;
  } catch {
    return null;
  }
}

/** A dated grid's box (data-model 4.51.0 bounds, 1 to 99), or null. */
function gridOf (g: any): { row: number; column: number } | null {
  const ok = (n: unknown): boolean => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 99;
  return g != null && typeof g === 'object' && ok(g.row) && ok(g.column) ? { row: g.row, column: g.column } : null;
}

// ---- D77: a value typed for a box the Reader did not read (pure) ---- //

/**
 * A value the professional typed for a `not-read` box of a dated grid (D77, perki "Go, hds-lib only"): what it is
 * (`value`, as a correction: item, type, content) and its day (`time`, 12:00 UTC: the caller's, from the row's answered
 * first day and the box's column, as ChartReview's `day.date`). Several may name one box (mucus, bleeding, a mark).
 */
export interface EnteredValue {
  candidateId: string;
  value: ValueCorrection;
  time: number;
}

export type EnteredRefusal = 'unknown-candidate' | 'changed-since-shown' | 'not-mine' | 'not-a-not-read-box' | 'answered' |
  'engine-not-vouched' | 'invalid-time' | 'day-differs' | 'row-not-dated' | ProposalRefusal;

const DAY_S = 86400;

/** A box nothing is proposed from, so a value is typed for it: a `not-read` one, or (4.77.0) an `ask` without `proposal`. */
function enterable (c: Record<string, any>): boolean {
  // 4.93.0: a box outside the picture too: a value typed for that day is an entry, as for a not-read box
  return c.reason === REASON_NOT_READ || isNotVisible(c) || (isAsk(c) && c.proposal == null);
}

/** Two proposed values of one box: same attachment, page, row and column */
function sameBox (a: any, b: any): boolean {
  return a?.grid != null && b?.grid != null && a.grid.row === b.grid.row && a.grid.column === b.grid.column &&
    a.anchor?.attachmentId === b.anchor?.attachmentId && a.anchor?.page === b.anchor?.page;
}

/**
 * Why a typed value cannot be sent for a box (D77), null when it can (pure): the candidate is a `not-read` box of a dated
 * grid (with `grid` and `anchor`), open or skipped, not changed since `shownAt`, the conversation not `not-mine`; the
 * engine that placed the box is vouched for (the box is its claim); the value passes `checkValueProposal`; `time` is
 * 12:00 UTC of a day, not after tomorrow; and when a read part of the same box has its day, it is that day. Since 2.101.0
 * (data-model 4.66.0) a box of an asked row needs her day, kept by the contact (`gridRows`: `checking` or `dated`), else
 * `row-not-dated`, and `time` is that day by the box's column, else `day-differs`; a row with no question keeps the
 * caller's day (2.103.1). 2.121.0 (data-model 4.77.0): an `ask` without `proposal` (a box marked unsure whose readings
 * disagree) is such a box too: what is typed for it is an entry, never a confirmed reading. 2.135.0 (data-model 4.93.0): so
 * is a `not-visible` box (outside the picture): the day she or her professional enters from the paper chart.
 */
export function enteredRefusal (conv: DocumentConversation, entry: EnteredValue, params: { shownAt: number; engines: readonly string[]; now?: number }): EnteredRefusal | null {
  const pv = conv.proposedValues.find(p => p.candidateId === entry?.candidateId);
  if (pv == null) return 'unknown-candidate';
  if (pv.item.modified > params.shownAt) return 'changed-since-shown';
  if (conv.identity === 'not-mine') return 'not-mine';
  const c = pv.item.content;
  if (!enterable(c) || c.grid == null || c.anchor == null) return 'not-a-not-read-box';
  if (pv.state !== 'open' && pv.state !== 'skipped') return 'answered';
  if (!(params.engines ?? []).includes(c.extraction?.engine)) return 'engine-not-vouched';
  const issue = checkValueProposal(entry.value);
  if (issue != null) return issue;
  const t = entry.time;
  const now = params.now ?? Date.now() / 1000;
  if (!Number.isInteger(t) || ((t % DAY_S) + DAY_S) % DAY_S !== DAY_S / 2 || t > now + DAY_S) return 'invalid-time';
  const read = conv.proposedValues.find(p => p !== pv && p.item.content.reason !== REASON_NOT_READ && !isNotVisible(p.item.content) && sameBox(p.item.content, c) && typeof p.item.content.proposal?.time === 'number');
  if (read != null && read.item.content.proposal.time !== t) return 'day-differs';
  // 4.66.0: a box of an asked row needs her day, kept by the contact; the day is that day by the box's column. A row with no
  // question (nothing read in it to date, or its question gone after `done`) keeps the caller's day, as before 2.101.0
  // (2.103.1: a chart read with every box not-read could not be sent at all, Easy-Monitor 2026-12-02)
  const row = gridRows(conv).find(r => r.values.includes(pv));
  if (row == null || row.question == null) return null;
  if ((row.state !== 'checking' && row.state !== 'dated') || row.day == null || row.askedColumn == null) return 'row-not-dated';
  if (t !== Date.parse(row.day + 'T12:00:00Z') / 1000 + (c.grid.column - row.askedColumn) * DAY_S) return 'day-differs';
  return null;
}

/**
 * The `correction/entry-v1` `add` for a typed value (D77, pure; the pack must be loaded): the value on its day
 * (`hdsTimePrecision: day`), and with `source` (her original chart) `about`, the anchor on her attachment and the grid of
 * the box. **No `hdsExtraction`**: the program did not read it (CORRECTIONS.md § A value a contact checked: "a value a
 * program read"); her app applies it as a plain add. Never a `sourceKey` or a candidate id.
 */
export function correctionOfEnteredValue (
  pv: ConversationItem,
  entry: EnteredValue,
  p: { streamId: string; authorRole: ProfessionalRole | string; source?: HandOverSource | null; comment?: string },
  opts: { model?: any } = {}
): ReturnType<typeof buildCorrection> {
  const v = entry.value;
  const clientData: Record<string, any> = {};
  for (const k of CORRECTED_CLIENT_DATA) if (v.clientData?.[k] != null) clientData[k] = v.clientData[k];
  const provenance: Record<string, any> = {};
  if (p.source != null && typeof p.source.about === 'string') {
    provenance.about = p.source.about;
    const a = pv.content.anchor;
    const herAttachment = a != null ? p.source.attachments?.[a.attachmentId] : undefined;
    if (a != null && typeof herAttachment === 'string' && Number.isInteger(a.page)) {
      provenance.anchor = { attachmentId: herAttachment, page: a.page, ...(Array.isArray(a.bbox) ? { bbox: a.bbox } : {}) };
      const grid = gridOf(pv.content.grid);
      if (grid != null) provenance.grid = grid;
    }
  }
  return buildCorrection({
    ...provenance,
    streamId: p.streamId,
    kind: 'add',
    authorRole: p.authorRole,
    itemKey: v.itemKey,
    corrected: { type: v.type, content: v.content, ...(Object.keys(clientData).length > 0 ? { clientData } : {}) },
    time: entry.time,
    timePrecision: 'day',
    ...(p.comment != null ? { comment: p.comment } : {})
  }, opts);
}

// ---- C-10: a remark on one of her entries (data-model 4.69.0, pure) ---- //

/**
 * The `correction/entry-v1` `annotate` for one entry of hers (data-model 4.69.0, CORRECTIONS.md § A remark on an entry):
 * the remark in `comment`, nothing corrected, never applied; her app shows it beside the entry. The entry as read gives
 * `entryId`, `entryModified` and the event `time` (with its `hdsTimePrecision`). With `source` (her original document) and
 * `box` (where the author looked, on the copy: `attachmentId`, `page`, `bbox?`), `about` and the anchor on her attachment;
 * an attachment not in `source.attachments` gets no anchor. Never a grid, never `hdsExtraction` (an `add` only). Throws
 * `buildCorrection`'s issues when it does not pass the writer's checks (an empty comment included).
 */
export function annotationOfEntry (
  entry: { id: string; time: number; modified: number; streamIds?: string[]; type?: string; clientData?: any },
  p: { streamId: string; authorRole: ProfessionalRole | string; itemKey: string; comment: string; markdown?: boolean; source?: HandOverSource | null; box?: { attachmentId: string; page: number; bbox?: number[] } | null },
  opts: { model?: any } = {}
): ReturnType<typeof buildCorrection> {
  const provenance: Record<string, any> = {};
  if (p.source != null && typeof p.source.about === 'string') {
    provenance.about = p.source.about;
    const herAttachment = p.box != null ? p.source.attachments?.[p.box.attachmentId] : undefined;
    if (p.box != null && typeof herAttachment === 'string' && Number.isInteger(p.box.page)) {
      provenance.anchor = { attachmentId: herAttachment, page: p.box.page, ...(Array.isArray(p.box.bbox) ? { bbox: p.box.bbox } : {}) };
    }
  }
  return buildCorrection({
    ...provenance,
    streamId: p.streamId,
    kind: 'annotate',
    authorRole: p.authorRole,
    itemKey: p.itemKey,
    entry,
    comment: p.comment,
    ...(p.markdown === true ? { markdown: true } : {})
  }, opts);
}

/**
 * Whether `event` carries provenance `existing` (the same add, `sameAddCorrection`) lacks (data-model 4.64.0): who read
 * and checked it (`hdsExtraction`), her document (`about`, 2.103.2) or its box on her chart (`hdsSourceAnchor`). Such an
 * add, sent before D76 or without `source`, is superseded rather than reused (B-2026-12-01-24, B-2026-12-02-19). Pure.
 */
export function provenanceAdded (existing: CorrectionLike, event: { content?: Record<string, any>; clientData?: Record<string, any> }): boolean {
  const had = existing?.clientData ?? {};
  const has = event?.clientData ?? {};
  // 2.103.2 (B-2026-12-02-19): her document too, else an add sent without `source` was kept without `about`
  const aboutAdded = typeof event?.content?.about === 'string' && typeof (existing as any)?.content?.about !== 'string';
  return aboutAdded || (has.hdsExtraction != null && had.hdsExtraction == null) || (has.hdsSourceAnchor != null && had.hdsSourceAnchor == null) ||
    // 2.145.0 (data-model 4.101.0): the printed figure and unit of a rescaled value
    (has[RESCALED_FROM_KEY] != null && had[RESCALED_FROM_KEY] == null);
}

const EXTRACTION_STRING_FIELDS =['engine', 'engineVersion', 'kbVersion', 'backend'] as const;
const ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const isPercent = (n: unknown): boolean => typeof n === 'number' && n >= 0 && n <= 100;

/**
 * What her app writes on the entry when she applies a checked `add` (data-model 4.64.0, CORRECTIONS.md § Applying a
 * checked add), pure, beside the entry's own `type`, `content`, `time` and `corrected.clientData`:
 * - `related`: the correction's id, and `about` when `document` (her document as she reads it, null when she cannot) is
 *   `about`;
 * - `hdsSourceAnchor`, only when its `eventId` is `about`, she reads `about` and it holds its attachment; otherwise
 *   dropped, with the grid;
 * - `hdsSourceGrid`, only with the anchor;
 * - `hdsExtraction`, copied as it is, only with `confirmedBy: 'contact'`; then `hdsCuration` `confirm`, `appliedBy:
 *   person`, `basedOn` the correction, `role` its `authorRole` when it `counts`, else `other`. One that is not
 *   `contact` or fails its shape is ignored whole: a plain add, no anchor, no grid (never `person` from a correction).
 * - 2.145.0 (data-model 4.101.0): `hdsRescaledFrom`, copied only with that `hdsExtraction` and when it passes the
 *   reader's check against `corrected`'s `type` and `content` on the add's item (the loaded pack); otherwise dropped,
 *   the rest copied as before.
 * Her app calls it only when she writes the entry exactly as the add says, and never in a managed session.
 * `document` names the document to index (`hdsDocumentValues`) once the entry is written, null when none. Throws on
 * anything but an `add` with an id.
 */
export function addProvenanceOf (
  correction: CorrectionLike,
  p: { document?: { id: string; attachments?: Array<{ id: string }> } | null; counts: boolean; now?: number }
): { clientData: Record<string, any>; document: string | null } {
  const c = correction?.content;
  if (c?.kind !== 'add' || typeof correction.id !== 'string') throw new HDSLibError('addProvenanceOf: an add with its id', { reason: 'not-an-add' });
  if (!ID_RE.test(correction.id)) throw new HDSLibError('addProvenanceOf: the correction id is not an event id', { reason: 'invalid-id' });
  const cd = correction.clientData ?? {};
  const clientData: Record<string, any> = { related: { [correction.id]: true } };
  const x = cd.hdsExtraction;
  const extractionOk = x != null && typeof x === 'object' && x.confirmedBy === 'contact' &&
    EXTRACTION_STRING_FIELDS.every(f => typeof x[f] === 'string' && x[f] !== '' && x[f].length <= 128) &&
    (x.corrected == null || x.corrected === true);
  // a plain add: anything but a contact's valid extraction is ignored whole
  if (!extractionOk) return { clientData, document: null };
  clientData.hdsExtraction = { ...Object.fromEntries(EXTRACTION_STRING_FIELDS.map(f => [f, x[f]])), confirmedBy: 'contact', ...(x.corrected === true ? { corrected: true } : {}) };
  const role = p.counts && (PROFESSIONAL_ROLES as readonly string[]).includes(c.authorRole) ? c.authorRole : 'other';
  const curation: Curation = { activity: 'confirm', role, appliedBy: 'person', basedOn: correction.id, recorded: p.now ?? Math.round(Date.now() / 1000), changed: [] };
  clientData[CURATION_KEY] = curation;
  // 4.101.0: the printed figure and unit, under the reader's check against what is written
  const key = cd[RESCALED_FROM_KEY];
  if (key != null && checkRescaledFrom(itemOf(c.itemKey), c.corrected?.type, c.corrected?.content, key)) clientData[RESCALED_FROM_KEY] = { value: key.value, unit: key.unit };
  const about = typeof c.about === 'string' ? c.about : null;
  if (about == null || p.document?.id !== about) return { clientData, document: null };
  clientData.related[about] = true;
  const a = cd.hdsSourceAnchor;
  const anchorOk = a != null && a.eventId === about && typeof a.attachmentId === 'string' &&
    (p.document.attachments ?? []).some(d => d.id === a.attachmentId) && Number.isInteger(a.page) && a.page >= 1 &&
    (a.bbox == null || (Array.isArray(a.bbox) && a.bbox.length === 4 && a.bbox.every(isPercent)));
  if (anchorOk) {
    clientData.hdsSourceAnchor = { eventId: about, attachmentId: a.attachmentId, page: a.page, ...(a.bbox != null ? { bbox: a.bbox } : {}) };
    const grid = gridOf(cd.hdsSourceGrid);
    if (grid != null) clientData.hdsSourceGrid = grid;
  }
  return { clientData, document: about };
}

/**
 * The candidates of `conv` already handed over: answered (`skip`, with `basis: handed-over` or `handed-over-corrected` since
 * data-model 4.87.0, without it before: `ProposedValueView.handedOver` says which) on the professional's side, with an `add` on `streamId`
 * among `corrections` (current ones, trashed left out) for the same item and day holding the value as proposed or as
 * corrected. What the professional's screen says "sent to {name}" (pure).
 */
export function sentCandidates (conv: DocumentConversation, corrections: CorrectionLike[], streamId: string): Set<string> {
  const adds = currentCorrections(corrections ?? []).filter(c => c.content?.kind === 'add' && c.streamIds?.[0] === streamId);
  const out = new Set<string>();
  for (const pv of conv.proposedValues) {
    if (pv.state === 'open') continue;
    const p = pv.item.content.proposal;
    // D77: a not-read box (4.77.0: or an ask without proposal) sent as a typed value: an add on its box (grid and page),
    // when it was sent with her chart
    if (p == null && enterable(pv.item.content)) {
      const c = pv.item.content;
      if (adds.some(a => a.clientData?.hdsSourceGrid?.row === c.grid?.row && a.clientData?.hdsSourceGrid?.column === c.grid?.column && a.clientData?.hdsSourceAnchor?.page === c.anchor?.page)) out.add(pv.candidateId);
      continue;
    }
    if (p == null) continue;
    const time = typeof p.time === 'number' ? p.time : answeredDateOf(conv, pv.candidateId)?.time;
    if (typeof time !== 'number') continue;
    if (adds.some(c => c.time === time && c.content?.itemKey === p.itemKey)) out.add(pv.candidateId);
  }
  return out;
}

/**
 * 2.137.0 (B-2026-12-21-4): what was handed over for the boxes typed by hand (D77 `entries`: a not-read box, an ask
 * without proposal, a box outside the photo), by candidate: the current `add`s on `streamId` on its box (grid and page),
 * matched as `sentCandidates` matches them. Such a box has no proposal, so this is the only place its sent value lives:
 * the professional's chart draws it on that day as sent (hds-forms-js `chartDraftOf`'s `entered`) (pure).
 */
export function sentEntries<T extends CorrectionLike> (conv: DocumentConversation, corrections: T[], streamId: string): Map<string, T[]> {
  const adds = currentCorrections(corrections ?? []).filter(c => c.content?.kind === 'add' && c.streamIds?.[0] === streamId);
  const out = new Map<string, T[]>();
  for (const pv of conv.proposedValues) {
    const c = pv.item.content;
    if (pv.state === 'open' || c.proposal != null || !enterable(c)) continue;
    const mine = adds.filter(a => a.clientData?.hdsSourceGrid?.row === c.grid?.row && a.clientData?.hdsSourceGrid?.column === c.grid?.column && a.clientData?.hdsSourceAnchor?.page === c.anchor?.page);
    if (mine.length > 0) out.set(pv.candidateId, mine);
  }
  return out;
}

/**
 * CONVERSATION.md § A value she already has, as a pure function (pack loaded): which open proposed values of `conv` her
 * `events` already hold, one event per candidate. Her events: of the item's stream and one of its types, not trashed,
 * not written from document `about` (`sourceKey`), on the value's day (`onComparedDay`), holding the value. An event goes
 * to one candidate: its own UTC day first, then the nearest, then the first candidate. For her events read through a
 * contact's grant (a professional's check, D70); her own app keeps `autoMarkDuplicates`. Only values with a confirmable
 * `status` (`clear`, `check`): 2.121.0, never an `ask` (data-model 4.77.0) or an unknown status (R8).
 */
export function existingValueMatches (
  conv: DocumentConversation,
  events: Array<{ id: string; type: string; time: number; streamIds?: string[]; trashed?: boolean; content?: any; clientData?: Record<string, any> }>,
  opts: { about?: string } = {}
): Array<{ candidateId: string; eventId: string }> {
  const model = getModel();
  const marker = opts.about != null ? `:document:${opts.about}:` : null;
  const pairs: Array<{ candidateId: string; index: number; event: string; own: number; distance: number }> = [];
  conv.proposedValues.forEach((pv: ProposedValueView, index) => {
    const proposal = pv.item.content.proposal;
    if (pv.state !== 'open' || proposal == null || !CONFIRMABLE_STATUSES.includes(pv.item.content.status)) return;
    const time = typeof proposal.time === 'number' ? proposal.time : answeredDateOf(conv, pv.candidateId)?.time;
    if (typeof time !== 'number') return;
    const day = utcDay(time);
    const itemDef = model.itemsDefs.forKey(proposal.itemKey, false);
    if (itemDef == null) return;
    const streamId = itemDef.data.streamId;
    const noon = Date.parse(day + 'T12:00:00Z') / 1000;
    for (const e of events ?? []) {
      if (e.trashed === true || !(e.streamIds ?? []).includes(streamId) || !itemDef.eventTypes.includes(e.type)) continue;
      if (marker != null && typeof e.clientData?.sourceKey === 'string' && e.clientData.sourceKey.includes(marker)) continue;
      if (!onComparedDay(e, day) || !holdsProposedValue(e, pv.item)) continue;
      pairs.push({ candidateId: pv.candidateId, index, event: e.id, own: utcDay(e.time) === day ? 0 : 1, distance: Math.abs(e.time - noon) });
    }
  });
  pairs.sort((a, b) => a.own - b.own || a.distance - b.distance || a.index - b.index);
  const taken = new Set<string>();
  const out = new Map<string, string>();
  for (const p of pairs) {
    if (taken.has(p.event) || out.has(p.candidateId)) continue;
    taken.add(p.event);
    out.set(p.candidateId, p.event);
  }
  return [...out].map(([candidateId, eventId]) => ({ candidateId, eventId }));
}

function utcDay (t: number): string {
  return new Date(t * 1000).toISOString().slice(0, 10);
}

// ---- the hand-over ---- //

/** Where checked values go: her account through the contact's access, its `corr-` child, the role it writes as. */
export interface HandOverTarget {
  /** The contact's connection to her account (the relationship's data grant) */
  connection: pryv.Connection;
  /** The contact's own `corr-` child on her account */
  streamId: string;
  authorRole: ProfessionalRole;
}

/**
 * The professional hands the values it checked to her (D70, W2). For each decision (`confirm`, or `correct` with the
 * value as corrected): the professional's conversation is read again and the decision refused as `handOverRefusal` says;
 * her consent is read fresh first (`checkReaderCheckConsent`, throws `person-consent-required`). An accepted decision
 * becomes one `add` on `to.streamId`, written through `to.connection` unless that child already holds the same
 * (`sameAddCorrection`: a second run writes none twice). Then `skip` answers on the professional's `sent` child for the
 * candidates sent (nothing was written on the professional's account), so the Reader can finish the document. 2.130.0
 * (data-model 4.87.0, B-2026-12-09-15): one with `basis: handed-over` for the values sent as proposed (`confirm`), one with
 * `handed-over-corrected` for those sent corrected (`correct`) or typed (`entries`); `answer` is the first written,
 * `answers` every one. On a loaded pack before 4.87.0 (`handOverBasesKnown` false, checked before any add is written):
 * one plain `skip`, as before, still valid. A Reader on an older hds-lib does not count such an answer (an unknown basis, R8): the value stays
 * open and the document never reaches `done`, so the Reader is upgraded before any app sends them.
 *
 * 2.100.0, a Reader session's draft (plan 128 phase S, `readerSession.toDocumentConversation`): with `params.conversation`
 * that conversation is used as is, `readerConnection` and `readerRel` may be null, and no answer is written (`answer`
 * null: the session is the Reader's side, its answers go through the session's `answer`).
 *
 * 2.103.2 (B-2026-12-02-19): with `source`, every add names `about`; one already on her child without it is superseded.
 * A `source` without a string `about` throws `bad-request`; a non-empty `attachments` map matching none of the sent
 * values' attachment ids (the copy's, as `anchor.attachmentId`; never hers) throws `source-attachments-mismatch` before
 * anything is written. An empty map is allowed: `about` only, no anchor, no grid.
 */
export async function handOverProposedValues (
  readerConnection: pryv.Connection | null,
  readerRel: ConversationRelationship | null,
  params: { about: string; decisions: Decision[]; shownAt: number; engines: readonly string[]; to: HandOverTarget; source?: HandOverSource | null; entries?: EnteredValue[]; conversation?: DocumentConversation | null; stampsShown?: readonly string[] }
): Promise<{ answer: AnswerWritten | null; answers: AnswerWritten[]; refused: Array<{ candidateId: string; reason: HandOverRefusal | EnteredRefusal }>; sent: Array<{ candidateId: string; correctionId: string }> }> {
  const given = params?.conversation ?? null;
  if (given != null && given.about !== params.about) throw new HDSLibError('handOverProposedValues: the conversation is not about this document', { reason: 'bad-request' });
  if (given == null && !readerRel?.accessId) throw new HDSLibError('handOverProposedValues: the Reader relationship\'s accessId is required');
  if (typeof params?.shownAt !== 'number') throw new HDSLibError('handOverProposedValues: shownAt is required');
  const to = params.to;
  if (to?.connection == null || !isCorrectionStreamId(to.streamId)) throw new HDSLibError('handOverProposedValues: `to` needs the contact\'s connection and its corr- child', { reason: 'no-hand-over-target' });
  if (!(PROFESSIONAL_ROLES as readonly string[]).includes(to.authorRole)) throw new HDSLibError(`handOverProposedValues: unknown role ${to.authorRole}`, { reason: 'invalid-role' });
  if (params.source != null && (typeof params.source.about !== 'string' || params.source.about === '' || (params.source.attachments != null && typeof params.source.attachments !== 'object'))) {
    throw new HDSLibError('handOverProposedValues: source needs `about`, her document\'s id, and `attachments`, a map', { reason: 'bad-request' });
  }
  // 2.95.2: no vouched engine refuses every value (R9) one by one: said once, loudly (a hand-built relationship without
  // its appCode gives `vouchedEnginesFor` nothing)
  if (!Array.isArray(params.engines) || params.engines.length === 0) {
    throw new HDSLibError('handOverProposedValues: no vouched engine (pass vouchedEnginesFor(readerRel.appCode); is appCode set?)', { reason: 'no-vouched-engine' });
  }
  const consent = await checkReaderCheckConsent(to.connection);
  if (consent.streamId !== to.streamId) throw new HDSLibError('handOverProposedValues: not the contact\'s corr- child', { reason: 'no-hand-over-target' });
  let conv: DocumentConversation;
  if (given != null) conv = given;
  else {
    const streams = await conversationStreamsFor(readerConnection!, readerRel!.accessId);
    if (streams == null) throw new HDSLibError('handOverProposedValues: no conversation children', { reason: 'no-conversation' });
    conv = conversationOf(await listConversationItems(readerConnection!, streams, { about: params.about }), params.about);
  }
  const refused: Array<{ candidateId: string; reason: HandOverRefusal | EnteredRefusal }> = [];
  // `corrected` (4.87.0): sent as the professional changed or typed it, not as proposed
  const accepted: Array<{ pv: ProposedValueView; event: ReturnType<typeof buildCorrection>; corrected: boolean }> = [];
  // D77 (2.98.0): values typed for boxes the Reader did not read, plain adds pointing at the box
  for (const entry of params.entries ?? []) {
    const reason = enteredRefusal(conv, entry, params);
    if (reason != null) { refused.push({ candidateId: entry?.candidateId, reason }); continue; }
    const pv = conv.proposedValues.find(p => p.candidateId === entry.candidateId)!;
    try {
      accepted.push({ pv, event: correctionOfEnteredValue(pv.item, entry, { streamId: to.streamId, authorRole: to.authorRole, source: params.source ?? null }), corrected: true });
    } catch {
      refused.push({ candidateId: entry.candidateId, reason: 'invalid-correction' });
    }
  }
  // 2.122.0 (4.78.0): a stamp only from a screen that showed it
  const unseen = new Set(stampsNotShown(conv, (params.decisions ?? []).map(d => d.candidateId), params.stampsShown));
  const decisions = (params.decisions ?? []).filter(d => {
    if (unseen.has(d.candidateId)) refused.push({ candidateId: d.candidateId, reason: 'stamp-not-shown' });
    return !unseen.has(d.candidateId);
  });
  // 2.121.0 (4.77.0): an ask is handed over only with the asks of its own box, as her own app writes it; 2.122.0 (4.78.0):
  // a box asked stamp-differs, whole
  const decisionIds = decisions.map(d => d.candidateId);
  const askIds = new Set(decisionIds.filter(id => { const pv = conv.proposedValues.find(p => p.candidateId === id); return pv != null && isAsk(pv.item.content); }));
  const confirms = decisions.filter(d => d.action === 'confirm').map(d => d.candidateId);
  const askAlone = askIds.size > 0 && askCoverRefusal(conv, decisionIds) !== 'ask-not-alone';
  const askWhole = confirms.length === 0 || askCoverRefusal(conv, confirms, { action: 'confirm' }) !== 'not-whole-box';
  const asksAlone = askAlone && askWhole;
  for (const decision of decisions) {
    if (askIds.has(decision.candidateId) && !asksAlone) { refused.push({ candidateId: decision.candidateId, reason: askAlone ? 'not-whole-box' : 'ask-not-alone' }); continue; }
    const reason = handOverRefusal(conv, decision, { ...params, ask: asksAlone });
    if (reason != null) { refused.push({ candidateId: decision.candidateId, reason }); continue; }
    const pv = conv.proposedValues.find(p => p.candidateId === decision.candidateId)!;
    try {
      const event = correctionOfProposedValue(pv.item, {
        streamId: to.streamId,
        authorRole: to.authorRole,
        correction: decision.action === 'correct' ? decision.correction : undefined,
        date: answeredDateOf(conv, pv.candidateId),
        source: params.source ?? null
      });
      accepted.push({ pv, event, corrected: decision.action === 'correct' });
    } catch (e) {
      refused.push({ candidateId: decision.candidateId, reason: (e as any)?.innerObject?.reason === 'no-date' ? 'no-date' : 'invalid-correction' });
    }
  }
  if (accepted.length === 0) return { answer: null, answers: [], refused, sent: [] };
  // 2.103.2 (B-2026-12-02-19): a map keyed by anything but the anchors' attachment ids dropped every anchor silently
  const map = params.source?.attachments ?? {};
  const anchored = [...new Set(accepted.map(a => a.pv.item.content.anchor?.attachmentId).filter((id): id is string => typeof id === 'string'))];
  if (Object.keys(map).length > 0 && anchored.length > 0 && !anchored.some(id => typeof map[id] === 'string')) {
    throw new HDSLibError(`handOverProposedValues: source.attachments matches none of the values' attachments (keys are the copy's attachment ids: ${anchored.join(', ')})`, { reason: 'source-attachments-mismatch', expected: anchored });
  }
  // 4.87.0: decided before any add is written; an older pack refuses the bases, so the plain skip of before (still valid)
  const withBasis = given == null && handOverBasesKnown();
  const existing =currentCorrections(await to.connection.apiOne('events.get', { streams: [to.streamId], types: [ENTRY_CORRECTION], state: 'all', limit: 2000 } as any, 'events') as CorrectionLike[]);
  const sent: Array<{ candidateId: string; correctionId: string }> = [];
  for (const a of accepted) {
    const found = existing.find(c => sameAddCorrection(a.event, c));
    if (found != null && found.id != null && provenanceAdded(found, a.event)) {
      // 2.97.2 (B-2026-12-01-24): an add sent before D76 holds the value without its provenance: superseded
      // (CORRECTIONS.md § Lifecycle), the new one names it in `replaces`, then the old one is trashed
      const event = { ...a.event, content: { ...a.event.content, replaces: found.id }, clientData: { ...a.event.clientData, related: { ...(a.event.clientData.related ?? {}), [found.id]: true } } };
      const created = await to.connection.apiOne('events.create', event as any, 'event') as { id: string };
      try { await to.connection.apiOne('events.delete', { id: found.id } as any); } catch { /* superseded anyway */ }
      sent.push({ candidateId: a.pv.candidateId, correctionId: created.id });
      continue;
    }
    const id = found?.id ?? (await to.connection.apiOne('events.create', a.event as any, 'event') as { id: string }).id;
    sent.push({ candidateId: a.pv.candidateId, correctionId: id });
  }
  if (given != null) return { answer: null, answers: [], refused, sent };
  // 4.87.0 (B-2026-12-09-15): the skip says why, one answer per basis; a candidate sent corrected is never also "as proposed"
  const correctedIds = new Set(accepted.filter(a => a.corrected).map(a => a.pv.candidateId));
  const sentIds = [...new Set(sent.map(s => s.candidateId))];
  const groups: Array<{ basis?: 'handed-over' | 'handed-over-corrected'; candidateIds: string[] }> = withBasis
    ? [
        { basis: BASES.HANDED_OVER, candidateIds: sentIds.filter(id => !correctedIds.has(id)) },
        { basis: BASES.HANDED_OVER_CORRECTED, candidateIds: sentIds.filter(id => correctedIds.has(id)) }
      ]
    : [{ candidateIds: sentIds }];
  const answers: AnswerWritten[] = [];
  for (const g of groups) {
    if (g.candidateIds.length === 0) continue;
    const a = await answerProposedValues(readerConnection!, readerRel!, { about: params.about, candidateIds: g.candidateIds, action: 'skip', ...(g.basis != null ? { basis: g.basis } : {}), shownAt: params.shownAt });
    answers.push(a, ...(a.more ?? []));
  }
  return { answer: answers[0] ?? null, answers, refused, sent };
}
