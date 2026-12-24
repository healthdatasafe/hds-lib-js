/**
 * The standard conversation of a CMC relationship: questions, proposed values and answers between the person and a
 * contact (a doctor, the HDS Reader, a third party's service). data-model 4.22.0, `documentation/CONVERSATION.md`
 * (the wire contract, the source of truth for every rule named R1..R12 below) and `CUSTOM-FIELDS-AND-SYSTEM.md` (the
 * six alert kinds).
 *
 * The items live on the person's account, in two children of the `explicitGrantOnly` root `conversation-items`, one
 * pair per relationship, created by her app:
 *
 *   conversation-items/conv-<12 base36>   name = id
 *     clientData.hdsConversationItems = { relationship, direction: 'received' | 'sent' }
 *
 * - `received`, granted `contribute`: the contact's `question`, `proposed-value` and (4.26.0) `proposed-document`
 *   events;
 * - `sent`, granted `read`: her `answer` events.
 *
 * What travels over CMC is a pointer: a `notification/alert-cmc` whose `hds` block carries kinds, event ids, codes
 * and counts only, with fixed words. **Her app writes the values** she confirmed (`acceptProposedValues`), never the
 * contact.
 *
 * Both sides are here, as in `documents.ts`: the person's app (streams, reading, answering, writing values) and the
 * primitives a contact uses through its grant (`writeQuestion`, `writeProposedValues`, `postConversationAlert`),
 * which lib-bridge-js wraps for bridges. Writers validate (R8): every item against the pack's
 * `message/hds-conversation-v1` and the contract's conditional rules, every alert's `hds` against
 * `hds-conversation-alert.json` (mirrored here as `CONVERSATION_ALERT_HDS_SCHEMA`). Readers never validate: they
 * dispatch on `kind` and skip what they do not know.
 */

import type { localizableText } from '../localizeText.ts';
import { pryv } from '../patchedPryv.ts';
import { HDSLibError } from '../errors.ts';
import { getModel } from '../HDSModel/HDSModelInitAndSingleton.ts';
import { schemaIssues } from '../utils/schemaCheck.ts';
import { RESCALED_FROM_KEY, checkRescaledFrom, rescalePrinted } from '../HDSModel/rescale.ts';
import type { RescaledFrom } from '../HDSModel/rescale.ts';
import { pryvErrorCode } from './appScope.ts';
import { cmcText } from './cmcText.ts';
import { ET_ALERT } from './dataExport.ts';
import { DOCUMENTS_STREAM_ID, ensureShareStream, fileDocument, relationshipIdOf, shareStreamsOf, sharesAllDocuments } from './documents.ts';
import { shareStreamsAgain } from './scope.ts';
import { PARALLEL_READS, readEvents, uniqueById } from './readCache.ts';
import type { ReadCache } from './readCache.ts';
export { createReadCache } from './readCache.ts';
export type { ReadCache, ReadCacheOptions } from './readCache.ts';
import { CURATION_KEY, confirmCurationOf } from './curation.ts';
import { PROFESSIONAL_ROLES } from '../HDSModel/corrections.ts';
import type { ProfessionalRole } from '../HDSModel/corrections.ts';
import type { ScopeChangeOptions, ScopeChangeResult, ScopePermission, ScopeRelationship } from './scope.ts';

export const CONVERSATION_ROOT_ID = 'conversation-items';
export const CONVERSATION_STREAM_PREFIX = 'conv-';
export const ET_CONVERSATION = 'message/hds-conversation-v1';

export const CONVERSATION_ALERT_KINDS = {
  TASK_STATUS: 'task-status',
  NOTICE: 'notice',
  QUESTION: 'question',
  PROPOSED_VALUES: 'proposed-values',
  ANSWER: 'answer',
  /** 4.75.0: what the contact can be asked in the relationship now, about no document (`serviceStateOf`, `readerQuota`). */
  SERVICE_STATE: 'service-state'
} as const;
export type ConversationAlertKind = typeof CONVERSATION_ALERT_KINDS[keyof typeof CONVERSATION_ALERT_KINDS];

export const ITEM_KINDS = { QUESTION: 'question', PROPOSED_VALUE: 'proposed-value', PROPOSED_DOCUMENT: 'proposed-document', ANSWER: 'answer' } as const;
export type ConversationItemKind = typeof ITEM_KINDS[keyof typeof ITEM_KINDS];

export const QUESTION_CODES = {
  WHICH_SPECIMEN: 'which-specimen',
  WHICH_UNIT: 'which-unit',
  WHICH_ANALYTE: 'which-analyte',
  IS_FASTING: 'is-fasting',
  WHICH_DATE: 'which-date',
  IS_THIS_YOURS: 'is-this-yours',
  /** 4.26.0: the kind of a document waiting for it, about a `proposed-document`. */
  WHICH_DOCUMENT_KIND: 'which-document-kind',
  /** 4.26.0: the date of a document waiting for it, about a `proposed-document`. */
  WHICH_DOCUMENT_DATE: 'which-document-date',
  /** 4.36.0: the day of one box of a row of a dated grid (`context.grid`, `context.anchor`). */
  WHICH_ROW_DATE: 'which-row-date',
  /** 4.39.0: the day of one result column of a table read per column on a picture (`context.column`, `context.anchor`). */
  WHICH_COLUMN_DATE: 'which-column-date',
  /** 4.49.0: the day of one page of a document dated per page (`context.anchor`: attachmentId and page). */
  WHICH_PAGE_DATE: 'which-page-date'
} as const;

/** `proposed-value.reason` (4.36.0): the contact sees writing in this box of a dated grid and proposes nothing from it. */
export const REASON_NOT_READ = 'not-read';
/**
 * `proposed-value.reason` (4.93.0, CONVERSATION.md § A dated grid), with status `unmapped` only: a box of a row the contact
 * read lies outside the picture and nothing is seen in it. Carries `printed.label`, `grid` and `anchor` only. Her app
 * shows the day as not visible on the photo; it is never confirmed, corrected, requested or marked duplicate (a `skip`
 * settles it, as a `not-read`), and it is no value and no box of its row in any row rule (`gridRows`' last box, a row's
 * span: the pre-filled day, a box after today, an overlap). It stays until answered (R10), as a `not-read`.
 */
export const REASON_NOT_VISIBLE = 'not-visible';

/** 4.93.0: a proposed value (its content) that names a box of a dated grid outside the picture (reason `not-visible`). */
export function isNotVisible (content: Record<string, any> | null | undefined): boolean {
  return content?.reason === REASON_NOT_VISIBLE;
}
/** 4.93.0: everything a `not-visible` proposed value may carry. */
const NOT_VISIBLE_KEYS = new Set(['kind', 'about', 'candidateId', 'printed', 'grid', 'anchor', 'status', 'reason', 'extraction']);
/**
 * `proposed-value.status` (4.77.0, CONVERSATION.md § A value the document marks unsure): the contact read something the
 * document itself marks unsure and asks her about that one item. Never in `CONFIRMABLE_STATUSES`: never in a row's, a day's
 * or a batch's confirm, never answered by her app; her app asks it on its own card (`askBoxOf`, `proposalRefusal` with `ask`).
 */
export const STATUS_ASK = 'ask';
/** `proposed-value.reason` (4.77.0), with status `ask` only: the writer marked it unsure (a "?" in the box). */
export const REASON_MARKED_UNSURE = 'marked-unsure';
/**
 * `proposed-value.reason` (4.78.0), with status `ask` only: the stamp the contact saw in a box of a dated grid and the box's
 * writing differ. Every part of the box, the stamp included, is an `ask` with this reason and its `proposal`; a `confirm`
 * names every open part of the box (`askCoverRefusal` with `action: 'confirm'`), a `correct` one part, the others stay asked.
 */
export const REASON_STAMP_DIFFERS = 'stamp-differs';
/**
 * 4.78.0: the item of a box's stamp (sticker) a contact may propose on a dated grid (CONVERSATION.md § A dated grid, A box's
 * stamp; MENSTRUAL-CYCLE.md § Charted stamp). Status `check` (never `clear`) or `ask` with `stamp-differs`. Her app never
 * confirms or corrects one it did not show her (its colour and the box's crop): `acceptProposedValues` and
 * `handOverProposedValues` refuse it (`stamp-not-shown`) unless the caller names it in `stampsShown`.
 */
export const STAMP_ITEM_KEY = 'fertility-cycles-chart-stamp';
/**
 * 4.79.0 (plan 128 D116): the stamps a contact proposes only in a relationship where it turned them on (a setting of the
 * contact, not on the wire): `writeProposedValues` writes one only with `{ stampsYellow: true }`. Her app reads no setting:
 * it shows and confirms them as any other stamp.
 */
export const STAMPS_PER_RELATIONSHIP: readonly string[] = ['yellow', 'yellow-baby'];
/** @deprecated 2.123.0 (data-model 4.79.0): a contact may propose them, per relationship. Use `STAMPS_PER_RELATIONSHIP`. */
export const STAMPS_NEVER_PROPOSED: readonly string[] = STAMPS_PER_RELATIONSHIP;

/** 4.78.0: a proposed value (its content) that proposes a box's stamp. */
export function isStamp (content: Record<string, any> | null | undefined): boolean {
  return content?.proposal?.itemKey === STAMP_ITEM_KEY;
}

/** The options of `which-specimen`, registered in CONVERSATION.md § Specimen codes (4.26.0), with their labels. */
export const SPECIMEN_CODES: Readonly<Record<string, Record<'en' | 'fr' | 'es', string> & localizableText>> = {
  'serum-plasma': { en: 'Serum or plasma', fr: 'Sérum ou plasma', es: 'Suero o plasma', it: 'Siero o plasma', 'pt-BR': 'Soro ou plasma' },
  'whole-blood': { en: 'Whole blood', fr: 'Sang total', es: 'Sangre total', it: 'Sangue intero', 'pt-BR': 'Sangue total' },
  'citrated-plasma': { en: 'Citrated plasma (coagulation)', fr: 'Plasma citraté (coagulation)', es: 'Plasma citratado (coagulación)', it: 'Plasma citrato (coagulazione)', 'pt-BR': 'Plasma citratado (coagulação)' },
  rbc: { en: 'Red blood cells', fr: 'Globules rouges', es: 'Glóbulos rojos', it: 'Globuli rossi', 'pt-BR': 'Hemácias' },
  urine: { en: 'Urine', fr: 'Urine', es: 'Orina', it: 'Urine', 'pt-BR': 'Urina' },
  'urine-24h': { en: '24-hour urine', fr: 'Urines de 24 heures', es: 'Orina de 24 horas', it: 'Urine delle 24 ore', 'pt-BR': 'Urina de 24 horas' },
  semen: { en: 'Semen', fr: 'Sperme', es: 'Semen', it: 'Liquido seminale', 'pt-BR': 'Sêmen' },
  csf: { en: 'Cerebrospinal fluid', fr: 'Liquide céphalorachidien', es: 'Líquido cefalorraquídeo', it: 'Liquido cerebrospinale', 'pt-BR': 'Líquido cefalorraquidiano' },
  stool: { en: 'Stool', fr: 'Selles', es: 'Heces', it: 'Feci', 'pt-BR': 'Fezes' },
  saliva: { en: 'Saliva', fr: 'Salive', es: 'Saliva', it: 'Saliva', 'pt-BR': 'Saliva' }
};

/** The document `clientData` keys of 4.26.0 (DOCUMENTS.md, PROVENANCE.md). */
export const DOCUMENT_PENDING_KEY = 'hdsDocumentPending';
export const DOCUMENT_VALUES_KEY = 'hdsDocumentValues';
export const PRINTED_IN_KEY = 'hdsPrintedIn';
export type DocumentField = 'time' | 'kind';
/** `answer.note`: her comment, plain text (CONVERSATION.md § Her note). */
export const NOTE_MAX_LENGTH = 1000;

/** `on-hold` (data-model 4.33.0): the contact has the document and cannot work on it now; not settled, nothing confirmable. */
export const TASK_STATUSES = ['received', 'reading', 'on-hold', 'awaiting-answers', 'done', 'error'] as const;
export type TaskStatus = typeof TASK_STATUSES[number];

export const ANSWER_ACTIONS = ['confirm', 'correct', 'not-mine', 'skip', 'choose', 'request-item', 'duplicate'] as const;
export type AnswerAction = typeof ANSWER_ACTIONS[number];

export const NOTICE_CODES = {
  NO_RESULT_FOUND: 'no-result-found',
  TYPED_TEXT_NOT_READ: 'typed-text-not-read',
  SEVERAL_SAMPLING_DATES: 'several-sampling-dates',
  /** 4.26.0: the contact does not read her notes, once per document. */
  NOTE_NOT_READ: 'note-not-read',
  /** 4.27.0: the contact is ready to read her documents, once per relationship. */
  READY: 'ready',
  /** 4.39.0: a column of a table read per column is not proposed. */
  COLUMNS_NOT_READ: 'columns-not-read',
  /** 4.45.0: several result columns and fewer than two sampling days told apart; nothing proposed, ends the work. */
  SEVERAL_RESULT_COLUMNS: 'several-result-columns',
  /** 4.45.0: the page of a picture prints more result lines than were read; the proposals stand. */
  LINES_MAY_BE_MISSING: 'lines-may-be-missing',
  /** 4.45.0: a dated grid (or a document that may be one) whose grid is not located; nothing read, ends the work. */
  GRID_NOT_LOCATED: 'grid-not-located',
  /** 4.45.0: the contact does not read this kind of document; ends the work. */
  KIND_NOT_READ: 'kind-not-read',
  /** 4.47.0: a document read page by page has at least one page not read; the other pages' values stand, the work goes on. */
  PAGES_NOT_READ: 'pages-not-read',
  /** 4.70.0: a picture of the document has fewer pixels than the contact needs; nothing read, ends the work. No size said. */
  PICTURE_TOO_SMALL: 'picture-too-small'
} as const;
/**
 * `task-status.errorCode` values. `NOT_ACCEPTED` (4.69.0): a document the contact is set never to read; never which rule or
 * why, not retried, posted again on a share again while it still does not accept it.
 */
export const ERROR_CODES = { NO_ATTACHMENT: 'no-attachment', WRITE_FAILED: 'write-failed', READING_FAILED: 'reading-failed', NOT_ACCEPTED: 'not-accepted' } as const;
/**
 * The steps of a reading's `progress` (4.69.0, with `reading` only): `GRID_FOUND` (`total`: the grid rows to read, every
 * page counted), `ROWS_READ` (`done` of `total`). An open code: a step this version does not know reads as the plain
 * `reading`.
 */
export const PROGRESS_STEPS = { GRID_FOUND: 'grid-found', ROWS_READ: 'rows-read' } as const;

/**
 * The progress of a `task-status` alert, read tolerantly (4.69.0): null unless its status is `reading` and it carries a
 * step code; `done` and `total` only when they are counts.
 */
export function progressOf (alert: { hds?: Record<string, any> } | null | undefined): { step: string; done?: number; total?: number } | null {
  const h = alert?.hds;
  const p = h?.progress;
  if (h?.kind !== 'task-status' || h.status !== 'reading' || p == null || typeof p.step !== 'string') return null;
  const count = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;
  return { step: p.step, ...(count(p.done) ? { done: p.done } : {}), ...(count(p.total) ? { total: p.total } : {}) };
}
/**
 * Why a document is on hold (data-model 4.60.0, `task-status.holdCode`, with `on-hold` only). `DAILY_LIMIT`: a reading
 * limit (hers or everyone's) that resets at least once per 24 h, no day or hour promised; `BUSY`: the reading service is
 * busy or briefly unavailable; `PAUSED`: reading paused, no time promised; `MONTHLY_LIMIT` (4.67.0): a monthly reading
 * allowance of her account, reset with the calendar month, no hour promised. Several reasons: the longest wins
 * (`HOLD_CODE_ORDER`). A document that needs more than a whole limit is never `DAILY_LIMIT` or `MONTHLY_LIMIT`.
 */
export const HOLD_CODES = { DAILY_LIMIT: 'daily-limit', MONTHLY_LIMIT: 'monthly-limit', BUSY: 'busy', PAUSED: 'paused' } as const;
/** The hold codes from the longest wait to the shortest: a document waiting for several reasons gives the first */
export const HOLD_CODE_ORDER: readonly string[] = [HOLD_CODES.PAUSED, HOLD_CODES.MONTHLY_LIMIT, HOLD_CODES.DAILY_LIMIT, HOLD_CODES.BUSY];

/**
 * The hold code of a `task-status` alert, read tolerantly (4.60.0): null unless its status is `on-hold` and it carries a
 * code; a code this version does not know is returned as it is (her app shows its generic on-hold text for it).
 */
export function holdCodeOf (alert: { hds?: Record<string, any> } | null | undefined): string | null {
  const h = alert?.hds;
  if (h?.kind !== 'task-status' || h.status !== 'on-hold' || typeof h.holdCode !== 'string') return null;
  return h.holdCode;
}

/** `service-state` (data-model 4.75.0, CONVERSATION.md § What the contact can be asked now): its states, what waits, whose limit. */
export const SERVICE_STATES = ['available', 'limited', 'paused'] as const;
export type ServiceState = typeof SERVICE_STATES[number];
export const SERVICE_WHATS = ['chart', 'picture'] as const;
export const SERVICE_SCOPES = ['person', 'relationship', 'system'] as const;

/**
 * `proposed-value.status` values her app may offer to confirm; any other (or unknown, R8) is shown, not confirmable. An `ask`
 * (4.77.0) is not one of them: it is confirmed alone, on its own card (`isAsk`, `askBoxOf`).
 */
export const CONFIRMABLE_STATUSES: readonly string[] = ['clear', 'check'];

/** 4.77.0: a proposed value the document marks unsure (status `ask`), whatever its `reason` (R8: an unknown one still asks). */
export function isAsk (content: Record<string, any> | null | undefined): boolean {
  return content?.status === STATUS_ASK;
}

/** The box of a proposed value of a dated grid (attachment, page, row, column), or null outside a grid. */
function boxKeyOf (content: Record<string, any> | null | undefined): string | null {
  const g = content?.grid;
  if (g == null || !Number.isInteger(g.row) || !Number.isInteger(g.column)) return null;
  return `${content?.anchor?.attachmentId ?? ''}|${content?.anchor?.page ?? ''}|${g.row}|${g.column}`;
}

/**
 * 4.77.0: the `ask` items a `confirm` that covers `pv` may name together: the open or skipped `ask`s of its box (same
 * attachment, page and `grid`, in the conversation's order), `pv` first; outside a grid, `pv` alone. Empty when `pv` is not
 * an `ask`. Her app asks them on one card, beside the box's crop, never with another box. 2.121.1: once the box is proposed on
 * its day, its undated asks (the first read's, there until the contact deletes them) are left out, `pv` too when it is one.
 */
export function askBoxOf (conv: DocumentConversation, pv: ProposedValueView): ProposedValueView[] {
  if (!isAsk(pv.item.content)) return [];
  const key = boxKeyOf(pv.item.content);
  if (key == null) return [pv];
  const others = conv.proposedValues.filter(p => p !== pv && isAsk(p.item.content) && boxKeyOf(p.item.content) === key && (p.state === 'open' || p.state === 'skipped'));
  const box = [pv, ...others];
  return box.some(p => typeof p.item.content.proposal?.time === 'number') ? box.filter(p => !isUndatedGridValue(p.item.content)) : box;
}

/**
 * 4.77.0: whether `candidateIds` may be covered by one `confirm` or `correct` (`correct`: one candidate). With no `ask` among
 * them: yes. With one: every candidate is an `ask` of that one box (outside a grid, exactly one), each with a `proposal`.
 *
 * 2.122.0 (4.78.0): with `opts.action` `confirm`, a box asked `stamp-differs` is confirmed whole: `not-whole-box` unless
 * `candidateIds` name every open part of it (`askBoxOf`); a `correct` covers one part, the others stay asked. Without
 * `opts.action`, as before (the caller checks the confirm apart).
 */
export function askCoverRefusal (conv: DocumentConversation, candidateIds: readonly string[], opts: { action?: string } = {}): 'ask-not-alone' | 'no-proposal' | 'not-whole-box' | null {
  const pvs = candidateIds.map(id => conv.proposedValues.find(p => p.candidateId === id));
  if (!pvs.some(p => p != null && isAsk(p.item.content))) return null;
  if (pvs.some(p => p == null || !isAsk(p.item.content))) return 'ask-not-alone';
  const key = boxKeyOf(pvs[0]!.item.content);
  if (key == null ? pvs.length !== 1 : pvs.some(p => boxKeyOf(p!.item.content) !== key)) return 'ask-not-alone';
  if (pvs.some(p => p!.item.content.proposal == null)) return 'no-proposal';
  if (opts?.action === 'confirm' && pvs.some(p => p!.item.content.reason === REASON_STAMP_DIFFERS)) {
    const named = new Set(candidateIds);
    if (askBoxOf(conv, pvs[0]!).some(p => p.state === 'open' && !named.has(p.candidateId))) return 'not-whole-box';
  }
  return null;
}

/**
 * 2.122.0 (4.78.0): the candidates among `candidateIds` that propose a stamp and are not in `stampsShown` (the stamps her app
 * showed her, each with its colour and its box's crop): a `confirm` or `correct` never covers them. In the order given.
 */
export function stampsNotShown (conv: DocumentConversation, candidateIds: readonly string[], stampsShown: readonly string[] | null | undefined): string[] {
  const shown = new Set(stampsShown ?? []);
  return candidateIds.filter(id => !shown.has(id) && isStamp(conv.proposedValues.find(p => p.candidateId === id)?.item.content));
}

/**
 * R9, the engine bound to the relationship: the engines whose proposals a relationship's app is vouched for, by CMC
 * app code. In 4.22.0, `hds-reader` from the HDS Reader's relationship only.
 */
export const VOUCHED_ENGINES: Readonly<Record<string, readonly string[]>> = { 'hds-bridge-reader': ['hds-reader'] };

/** The engines vouched for a relationship's app (`VOUCHED_ENGINES`); none for an unknown app. */
export function vouchedEnginesFor (appCode: string | null | undefined): string[] {
  return appCode != null && Object.hasOwn(VOUCHED_ENGINES, appCode) ? [...VOUCHED_ENGINES[appCode]] : [];
}

export type ConversationDirection = 'received' | 'sent';

/** A conversation child as the person's stream tree lists it. */
export interface ConversationStream {
  id: string;
  relationship: string;
  direction: ConversationDirection;
}

/** The two children of one relationship. */
export interface ConversationStreams {
  received: string;
  sent: string;
}

/** A relationship as the person's helpers need it (a `CmcRelationship` fits). */
export type ConversationRelationship = ScopeRelationship;

/** A `message/hds-conversation-v1` event a reader kept (R2: the right kind on the right child). */
export interface ConversationItem {
  id: string;
  streamId: string;
  direction: ConversationDirection;
  kind: ConversationItemKind;
  /** The document's event id. */
  about: string;
  time: number;
  created: number;
  modified: number;
  content: Record<string, any>;
  /**
   * The access that wrote the item (the event's `createdBy`), when the platform gave it: on her side, her app's own
   * access, or her account delegate's (data-model 4.63.0: a delegate answers in a managed session). `delegateOfAccess`
   * tells which.
   */
  createdBy?: string;
}

/**
 * The account delegate an access of hers stands for (data-model 4.63.0, CONVERSATION.md § A delegate in the
 * conversation), from her `accesses.get`: the token the platform mints for a delegation carries
 * `clientData.delegation { kind: 'delegate-pat', delegate: { username } }`. Null for any other access.
 */
export function delegateOfAccess (access: { clientData?: Record<string, any> | null } | null | undefined): { username: string } | null {
  const d = access?.clientData?.delegation;
  if (d == null || typeof d !== 'object' || d.kind !== 'delegate-pat' || typeof d.delegate?.username !== 'string') return null;
  return { username: d.delegate.username };
}

/** A conversation alert, one per alert event once duplicates are dropped. */
export interface ConversationAlert {
  alertEventId: string;
  kind: ConversationAlertKind;
  hds: Record<string, any>;
  time: number;
  /** `received` when the alert carries `content.from` (delivered by the peer), else `sent` (the writer's own copy). */
  direction: 'sent' | 'received';
  from: { username: string; host: string } | null;
}

// ---- the alert `hds` block: published schema, mirrored ---- //

const ID = { type: 'string', maxLength: 64, pattern: '^[a-zA-Z0-9_-]+$' };
const CODE = { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$' };
const COUNT = { type: 'integer', minimum: 0 };
function alertBranch (kind: string, required: string[], properties: Record<string, unknown>): Record<string, unknown> {
  return { type: 'object', additionalProperties: false, required: ['kind', ...required], properties: { kind: { type: 'string', enum: [kind] }, ...properties } };
}

/**
 * `json-schemas/hds-conversation-alert.json` of data-model 4.22.0 (descriptions left out). The cores do not validate
 * `hds`, so every writer checks it; `tests/cmcConversation.test.js` compares this copy with the published one.
 */
export const CONVERSATION_ALERT_HDS_SCHEMA = {
  type: 'object',
  required: ['kind'],
  oneOf: [
    alertBranch('task-status', ['about', 'status', 'attempt'], {
      about: ID,
      status: { type: 'string', enum: [...TASK_STATUSES] },
      attempt: { type: 'integer', minimum: 1 },
      counts: { type: 'object', additionalProperties: false, properties: { proposed: COUNT, questions: COUNT, keptAside: COUNT, dropped: COUNT, notRead: COUNT } },
      errorCode: CODE,
      holdCode: CODE,
      progress: { type: 'object', additionalProperties: false, required: ['step'], properties: { step: CODE, done: { type: 'integer', minimum: 0, maximum: 9999 }, total: { type: 'integer', minimum: 1, maximum: 9999 } } }
    }),
    alertBranch('notice', ['code'], { code: CODE, about: ID }),
    alertBranch('question', ['eventId', 'about'], { eventId: ID, about: ID }),
    alertBranch('proposed-values', ['about', 'count'], { about: ID, count: { type: 'integer', minimum: 1 } }),
    alertBranch('answer', ['eventId', 'inReplyTo', 'about'], { eventId: ID, inReplyTo: ID, about: ID }),
    alertBranch('service-state', ['state', 'version'], {
      state: { type: 'string', enum: [...SERVICE_STATES] },
      reason: CODE,
      what: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', enum: [...SERVICE_WHATS] } },
      scope: { type: 'string', enum: [...SERVICE_SCOPES] },
      until: { type: 'integer', minimum: 0 },
      version: { type: 'integer', minimum: 1, maximum: 9007199254740991 }
    })
  ]
};

/**
 * The issues of an alert's `hds` block: the published schema, plus the MUSTs it cannot say (§ What a writer MUST include):
 * `errorCode` with `status: error`, `holdCode` and `progress` with their status, the fields of a `service-state` with its state.
 */
export function checkConversationAlertHds (hds: unknown): string[] {
  const issues = schemaIssues(CONVERSATION_ALERT_HDS_SCHEMA, hds, 'hds');
  const h = hds as Record<string, any> | null;
  if (h?.kind === 'task-status' && h.status === 'error' && h.errorCode == null) issues.push('hds: errorCode is required with status error');
  // 4.75.0: what goes with which state; an outage (`busy`) is no limit
  if (h?.kind === 'service-state') {
    for (const k of ['what', 'until']) if (h[k] != null && h.state !== 'limited') issues.push(`hds: ${k} only with state limited`);
    for (const k of ['reason', 'scope']) if (h[k] != null && h.state === 'available') issues.push(`hds: ${k} never with state available`);
    if (h.reason === HOLD_CODES.BUSY) issues.push('hds: reason is never busy');
    if (h.reason === HOLD_CODES.PAUSED && h.state !== 'paused') issues.push('hds: reason paused only with state paused');
    if ((h.reason === HOLD_CODES.DAILY_LIMIT || h.reason === HOLD_CODES.MONTHLY_LIMIT) && h.state !== 'limited') issues.push(`hds: reason ${h.reason} only with state limited`);
  }
  if (h?.kind === 'task-status' && h.holdCode != null && h.status !== 'on-hold') issues.push('hds: holdCode only with status on-hold');
  // 4.69.0: progress with reading only; grid-found carries total, rows-read done and total, done below total
  const p = h?.kind === 'task-status' ? h.progress : null;
  if (p != null) {
    if (h!.status !== 'reading') issues.push('hds: progress only with status reading');
    if (p.step === PROGRESS_STEPS.GRID_FOUND && p.total == null) issues.push('hds: progress grid-found carries total');
    if (p.step === PROGRESS_STEPS.ROWS_READ && (p.done == null || p.total == null)) issues.push('hds: progress rows-read carries done and total');
    if (typeof p.done === 'number' && typeof p.total === 'number' && p.done >= p.total) issues.push('hds: progress done below total');
  }
  return issues;
}

/**
 * Alert content for one conversation kind (R12): the kind's fixed `title` and `body` in every language the contract
 * defines, `code: hds-<kind>`, and the checked `hds` block. Never anything about the document.
 */
export function buildConversationAlertContent (hds: Record<string, unknown>): Record<string, unknown> {
  const issues = checkConversationAlertHds(hds);
  if (issues.length > 0) throw new HDSLibError('buildConversationAlertContent: invalid hds block: ' + issues.join('; '), { reason: 'invalid-alert', issues });
  const kind = hds.kind as ConversationAlertKind;
  return { level: 'info', title: cmcText(ALERT_TEXT[kind].title), body: cmcText(ALERT_TEXT[kind].body), code: 'hds-' + kind, hds: { ...hds } };
}

/**
 * Pure part of `listConversationAlerts`: the conversation alerts, oldest first, a duplicate (two devices) kept once
 * per direction, keyed as CUSTOM-FIELDS-AND-SYSTEM.md says: `task-status` by (about, attempt, status, progress.step,
 * progress.done) (the last two from data-model 4.69.0), `notice` by (code, about), `question` and `answer` by eventId,
 * `proposed-values` by about (a wake-up), `service-state` by version (4.75.0). Of two alerts with one key, the latest by time is kept (4.69.0).
 */
export function parseConversationAlerts (events: Array<{ id: string; type: string; time?: number; content?: Record<string, any> | null }>): ConversationAlert[] {
  const kinds = new Set<string>(Object.values(CONVERSATION_ALERT_KINDS));
  const ids = new Set<string>();
  const byKey = new Map<string, number>();
  const out: Array<ConversationAlert | null> = [];
  const sorted = [...(events ?? [])].sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  for (const e of sorted) {
    if (e.type !== ET_ALERT || ids.has(e.id)) continue;
    const c = e.content ?? {};
    const hds = c.hds;
    if (hds == null || typeof hds !== 'object' || !kinds.has(hds.kind)) continue;
    ids.add(e.id);
    const from = c.from && typeof c.from.username === 'string' ? { username: c.from.username, host: String(c.from.host ?? '') } : null;
    const direction = from ? 'received' : 'sent';
    const key = direction + ':' + alertKey(hds);
    const alert: ConversationAlert = { alertEventId: e.id, kind: hds.kind, hds, time: e.time ?? 0, direction, from };
    const earlier = byKey.get(key);
    // of two alerts with one key the latest by time is kept (4.69.0): a `task-status` repeated later (a restarted contact
    // reusing an attempt, a document shared again after an error) is the newer state (R4), a notice repeated later is the
    // one of a later read (4.45.0)
    if (earlier != null) out[earlier] = null;
    byKey.set(key, out.length);
    out.push(alert);
  }
  // 4.45.0, CONVERSATION.md "A notice speaks of one read": a notice about a document earlier than the latest
  // `received` status about it, in the same direction, belongs to an earlier read and is dropped
  const readStart = new Map<string, number>();
  for (const a of out) {
    if (a == null || a.kind !== 'task-status' || a.hds.status !== 'received' || typeof a.hds.about !== 'string') continue;
    const k = a.direction + ':' + a.hds.about;
    readStart.set(k, Math.max(readStart.get(k) ?? -Infinity, a.time));
  }
  return out.filter((a): a is ConversationAlert => {
    if (a == null) return false;
    if (a.kind !== 'notice' || typeof a.hds.about !== 'string') return true;
    const start = readStart.get(a.direction + ':' + a.hds.about);
    return start == null || a.time >= start;
  });
}

function alertKey (hds: Record<string, any>): string {
  switch (hds.kind) {
    // 4.69.0: a reading's progress is part of the key (both absent without `progress`), so each step of one attempt shows
    case 'task-status': return ['task-status', hds.about, hds.attempt, hds.status, hds.progress?.step ?? '', hds.progress?.done ?? ''].join('|');
    case 'notice': return ['notice', hds.code, hds.about ?? ''].join('|');
    case 'proposed-values': return ['proposed-values', hds.about].join('|');
    case 'service-state': return ['service-state', hds.version].join('|');
    default: return [hds.kind, hds.eventId].join('|');
  }
}

/**
 * R4: the state of the work on one document, the latest `task-status` of `direction` (default `received`, the
 * contact's as her app reads them) by alert time, `attempt` breaking a tie. Null when none. An unknown `status` is
 * read as in progress (R8) by the caller.
 */
export function taskStatusOf (alerts: ConversationAlert[], about: string, direction: 'sent' | 'received' = 'received'): ConversationAlert | null {
  let best: ConversationAlert | null = null;
  for (const a of alerts ?? []) {
    if (a.kind !== 'task-status' || a.direction !== direction || a.hds.about !== about) continue;
    if (best == null || a.time > best.time || (a.time === best.time && (a.hds.attempt ?? 0) > (best.hds.attempt ?? 0))) best = a;
  }
  return best;
}

/**
 * What the contact last said it can be asked (4.75.0): the `service-state` of `direction` (default `received`) with the highest
 * `version`, whatever the alerts' order and time. Null when none. Pass one relationship's alerts. Not a state by itself: how long
 * it is trusted, and what a later hold says, is `readerQuota.fromConversation`.
 */
export function serviceStateOf (alerts: ReadonlyArray<ConversationAlert>, direction: 'sent' | 'received' = 'received'): ConversationAlert | null {
  let best: ConversationAlert | null = null;
  for (const a of alerts ?? []) {
    if (a.kind !== 'service-state' || a.direction !== direction || !Number.isSafeInteger(a.hds.version)) continue;
    if (best == null || a.hds.version > best.hds.version || (a.hds.version === best.hds.version && a.time > best.time)) best = a;
  }
  return best;
}

/**
 * The latest `done` of the work on one document (her app's side), whatever the contact posted after it (the document shared
 * again, then read or on hold): what the removal of her notes waits for (`notesToRemove`). Null when none.
 */
export function latestDoneOf (alerts: ConversationAlert[], about: string): ConversationAlert | null {
  return taskStatusOf((alerts ?? []).filter(a => a.hds?.status === 'done'), about);
}

// ---- streams ---- //

/** A new conversation child id: `conv-` + 12 lowercase base36 characters, random. */
export function newConversationStreamId (): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return CONVERSATION_STREAM_PREFIX + Array.from(bytes, b => (b % 36).toString(36)).join('');
}

export function isConversationStreamId (streamId: unknown): streamId is string {
  return typeof streamId === 'string' && /^conv-[a-z0-9]{12}$/.test(streamId);
}

/** The conversation children in a stream tree (`streams.get` output, any depth), with a valid `hdsConversationItems`. */
export function conversationStreamsIn (streams: Array<{ id: string; parentId?: string | null; clientData?: any; children?: any[] }>): ConversationStream[] {
  const out: ConversationStream[] = [];
  const walk = (list: any[]): void => {
    for (const s of list ?? []) {
      const info = s.clientData?.hdsConversationItems;
      if (s.parentId === CONVERSATION_ROOT_ID && isConversationStreamId(s.id) && typeof info?.relationship === 'string' &&
        (info.direction === 'received' || info.direction === 'sent')) {
        out.push({ id: s.id, relationship: info.relationship, direction: info.direction });
      }
      if (Array.isArray(s.children)) walk(s.children);
    }
  };
  walk(streams);
  return out;
}

/**
 * The conversation children of a grant: `contribute` on a `conv-` id is the received one, `read` the sent one. A
 * contact reads its own two children this way; the person's app gets them from her streams (`conversationStreamsFor`).
 */
export function conversationStreamsOf (perms: ScopePermission[]): { received: string | null; sent: string | null } {
  let received: string | null = null;
  let sent: string | null = null;
  for (const p of perms ?? []) {
    if (!isConversationStreamId(p.streamId)) continue;
    if (p.level === 'contribute' || p.level === 'manage') received ??= p.streamId;
    else if ((p.level ?? 'read') === 'read') sent ??= p.streamId;
  }
  return { received, sent };
}

/** The label of a child (its name is never shown), from `direction` and the viewer's side. */
export function conversationStreamLabel (direction: ConversationDirection, viewer: 'person' | 'contact', locale: string = 'en'): string {
  const labels = STREAM_LABELS[direction][viewer];
  return labels[locale] ?? labels.en;
}

/** The children in the person's account. Empty when the root does not exist yet. */
export async function listConversationStreams (connection: pryv.Connection, opts: { includeTrashed?: boolean } = {}): Promise<ConversationStream[]> {
  try {
    const params: Record<string, unknown> = { parentId: CONVERSATION_ROOT_ID };
    if (opts.includeTrashed === true) params.state = 'all';
    const streams = await connection.apiOne('streams.get', params, 'streams') as any[];
    return conversationStreamsIn(streams);
  } catch (e) {
    if (pryvErrorCode(e) === 'unknown-referenced-resource') return [];
    throw e;
  }
}

/** The relationship's two children in the person's account, or null when either is missing. */
export async function conversationStreamsFor (connection: pryv.Connection, relationship: string): Promise<ConversationStreams | null> {
  const base = relationshipIdOf(relationship);
  const mine = (await listConversationStreams(connection)).filter(s => s.relationship === base);
  const received = mine.find(s => s.direction === 'received')?.id;
  const sent = mine.find(s => s.direction === 'sent')?.id;
  return received != null && sent != null ? { received, sent } : null;
}

/** Create the `conversation-items` root (with its model name) if missing. Idempotent. */
export async function ensureConversationRoot (connection: pryv.Connection): Promise<void> {
  let name = 'Conversation items';
  try { name = getModel().streams.getDataById(CONVERSATION_ROOT_ID).name ?? name; } catch { /* model not loaded */ }
  try {
    await connection.apiOne('streams.create', { id: CONVERSATION_ROOT_ID, name });
  } catch (e) {
    if (pryvErrorCode(e) !== 'item-already-exists') throw e;
  }
}

/**
 * The relationship's two children, created when missing (root first), and the contact granted `contribute` on
 * `received` and `read` on `sent`, one child at a time, never the root, in one scope update waited for. Call it when
 * she accepts a contact that declares the conversation, or before its first item. Pass a freshly read relationship
 * (the scope update writes the whole permission set from `rel.grantedPermissions`).
 */
export async function ensureConversationStreams (
  connection: pryv.Connection,
  rel: ConversationRelationship,
  opts: ScopeChangeOptions = {}
): Promise<ConversationStreams & { scopeUpdate: ScopeChangeResult | null }> {
  if (!rel?.accessId) throw new HDSLibError('ensureConversationStreams: the relationship\'s accessId is required');
  const relationship = relationshipIdOf(rel.accessId);
  const granted = conversationStreamsOf(rel.grantedPermissions);
  const existing = (await listConversationStreams(connection)).filter(s => s.relationship === relationship);
  const ids: Partial<ConversationStreams> = {};
  for (const direction of ['received', 'sent'] as const) {
    const fromGrant = granted[direction];
    ids[direction] = (fromGrant != null && existing.some(s => s.id === fromGrant)) ? fromGrant : existing.find(s => s.direction === direction)?.id;
    if (ids[direction] == null) {
      await ensureConversationRoot(connection);
      const id = newConversationStreamId();
      // pryv's typings take flat clientData values only
      await connection.apiOne('streams.create', {
        id,
        name: id,
        parentId: CONVERSATION_ROOT_ID,
        clientData: { hdsConversationItems: { relationship, direction } }
      } as any, 'stream');
      ids[direction] = id;
    }
  }
  const streams = ids as ConversationStreams;
  const levels: Record<string, string> = { [streams.received]: 'contribute', [streams.sent]: 'read' };
  const missing = Object.keys(levels).filter(id => !(rel.grantedPermissions ?? []).some(p => p.streamId === id && p.level === levels[id]));
  if (missing.length === 0) return { ...streams, scopeUpdate: null };
  const scopeUpdate = await shareStreamsAgain(connection, rel, missing, { ...opts, levels, waitForCompletion: true });
  return { ...streams, scopeUpdate };
}

/** When a relationship ends: both children deleted with `mergeEventsWithParent: false`. The values she wrote stay. */
export async function cleanupConversationStreams (connection: pryv.Connection, relationship: string): Promise<string[]> {
  const base = relationshipIdOf(relationship);
  const mine = (await listConversationStreams(connection, { includeTrashed: true })).filter(s => s.relationship === base);
  for (const s of mine) await deleteTwice(connection, 'streams.delete', { id: s.id, mergeEventsWithParent: false });
  return mine.map(s => s.id);
}

/**
 * Delete every child whose relationship no longer exists (after a restore, accesses are not restored). Without
 * `liveRelationships` they are read from the accounts' accesses, which needs a personal token.
 */
export async function cleanupOrphanConversationStreams (connection: pryv.Connection, liveRelationships?: string[]): Promise<string[]> {
  const children = await listConversationStreams(connection, { includeTrashed: true });
  if (children.length === 0) return [];
  if (liveRelationships == null) {
    const info = await connection.accessInfo() as { type?: string };
    if (info?.type !== 'personal') throw new HDSLibError('cleanupOrphanConversationStreams: reading the live relationships needs a personal token', { reason: 'not-personal' });
    const accesses = await connection.apiOne('accesses.get', { includeExpired: true }, 'accesses') as Array<{ id: string }>;
    liveRelationships = accesses.map(a => a.id);
  }
  const live = new Set(liveRelationships.map(relationshipIdOf));
  const deleted: string[] = [];
  for (const r of [...new Set(children.map(s => s.relationship))].filter(r => !live.has(r))) {
    deleted.push(...await cleanupConversationStreams(connection, r));
  }
  return deleted;
}

// ---- items: reading ---- //

/**
 * Pure part of `listConversationItems`: the items a reader keeps (R2): a `question` or `proposed-value` only on a
 * `received` child, an `answer` only on a `sent` child, each of `streams` (one relationship's children, or several).
 * Trashed events, other types, unknown kinds (R8) and items without `about` are skipped. Oldest first.
 */
export function parseConversationItems (events: any[], streams: ConversationStream[] | ConversationStreams): ConversationItem[] {
  const children = Array.isArray(streams)
    ? streams
    : [{ id: streams.received, direction: 'received' as const, relationship: '' }, { id: streams.sent, direction: 'sent' as const, relationship: '' }];
  const direction = new Map(children.map(s => [s.id, s.direction]));
  const out: ConversationItem[] = [];
  for (const e of events ?? []) {
    if (e?.type !== ET_CONVERSATION || e.trashed === true) continue;
    const c = e.content;
    if (c == null || typeof c !== 'object' || typeof c.about !== 'string') continue;
    const on = (e.streamIds ?? []).filter((id: string) => direction.has(id));
    if (on.length !== 1) continue;
    const dir = direction.get(on[0])!;
    const allowed = dir === 'received' ? (c.kind === 'question' || c.kind === 'proposed-value' || c.kind === 'proposed-document') : c.kind === 'answer';
    if (!allowed) continue;
    out.push({
      id: e.id,
      streamId: on[0],
      direction: dir,
      kind: c.kind,
      about: c.about,
      time: e.time ?? 0,
      created: e.created ?? e.time ?? 0,
      modified: e.modified ?? e.created ?? e.time ?? 0,
      content: c,
      ...(typeof e.createdBy === 'string' ? { createdBy: e.createdBy } : {})
    });
  }
  return out.sort((a, b) => a.created - b.created || a.time - b.time);
}

/**
 * The items of one relationship's children (either side, through a grant or her token), of one document when
 * `about`, of those documents when `abouts` (both: the union). Every page is read: her answers stay on `sent` for the
 * life of the relationship, and an answer left out would let a written candidate be proposed again (R5).
 *
 * 2.110.0: a document's items are asked of the platform by their `clientData.related.<about>` (R1, an `events.get`
 * content query), one query per document, the documents together; a platform that refuses content queries is read
 * whole, as before, and filtered here. Pages are read 1000 at a time, the pages after the first together.
 *
 * 2.120.0: `cache` (`createReadCache`, kept by the caller): the first read is whole, the next ones read only the items changed,
 * trashed or deleted since (one request each when nothing changed), with the same result; `whole: true` reads whole again.
 */
export async function listConversationItems (
  connection: pryv.Connection,
  streams: ConversationStreams,
  opts: { about?: string; abouts?: readonly string[] } & IncrementalRead = {}
): Promise<ConversationItem[]> {
  const base = { streams: [streams.received, streams.sent], types: [ET_CONVERSATION] };
  // 2.121.1: items the contact deletes, unseen by an access with no deletion records: read whole after an alert changed
  const read: IncrementalRead & { role: 'deletable' } = { cache: opts.cache, whole: opts.whole, role: 'deletable' };
  const wanted = opts.about == null && opts.abouts == null ? null : [...new Set([...(opts.about != null ? [opts.about] : []), ...(opts.abouts ?? [])])];
  if (wanted == null) return parseConversationItems(await readAllPages(connection, base, read), streams);
  if (wanted.length === 0) return [];
  let events: any[] | null = null;
  if (!noContentQueries.has(connection) && wanted.every(id => RELATED_PATH_ID.test(id))) {
    try {
      events = (await inBatches(wanted, PARALLEL_READS, about => readAllPages(connection, { ...base, clientData: [{ path: `related.${about}`, exists: true }] }, read))).flat();
    } catch (e) {
      if (!CONTENT_QUERY_REFUSED.has(pryvErrorCode(e) as string)) throw e;
      noContentQueries.add(connection);
    }
  }
  events ??= await readAllPages(connection, base, read);
  const keep = new Set(wanted);
  return parseConversationItems(uniqueById(events), streams).filter(i => keep.has(i.about));
}

/** A `clientData` path segment the platform accepts (open-pryv content queries). */
const RELATED_PATH_ID = /^[a-zA-Z0-9_:-]+$/;
/** An older platform (unknown parameter) or a store without content queries. */
const CONTENT_QUERY_REFUSED = new Set(['invalid-parameters-format', 'invalid-operation']);
/** Connections whose platform refused a content query: read whole from then on. */
const noContentQueries = new WeakSet<object>();

/** `fn` over `list`, at most `size` at a time, results in the order of `list`. */
async function inBatches<T, R> (list: readonly T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < list.length; i += size) out.push(...await Promise.all(list.slice(i, i + size).map(fn)));
  return out;
}

/** Every page of an `events.get` (`readEvents`); with `cache`, only what changed since the last read. */
async function readAllPages (connection: pryv.Connection, params: Record<string, unknown>, opts: IncrementalRead & { role?: 'signal' | 'deletable' } = {}): Promise<any[]> {
  return await readEvents(connection, params, opts);
}

/** 2.120.0: what a read takes to be incremental (`createReadCache`). */
export interface IncrementalRead {
  /** Kept by the caller between reads: the first read is whole, the next ones read only what changed (`createReadCache`). */
  cache?: ReadCache | null;
  /** With `cache`: read whole now (what a read of changes cannot see: an event moved out, one deleted unseen). */
  whole?: boolean;
}

export type ProposedValueState = 'open' | 'confirmed' | 'corrected' | 'skipped' | 'requested' | 'duplicate' | 'replaced';

export interface ProposedValueView {
  item: ConversationItem;
  candidateId: string;
  state: ProposedValueState;
  /** The answer that settled it (the one that wrote it, else the latest that counts). */
  answer: ConversationItem | null;
  /** The value event her app wrote for it (`answer.written`), when confirmed or corrected. */
  writtenEventId: string | null;
  /** The candidate that replaces it (`replaces`), when re-proposed after a question. */
  replacedBy: string | null;
  /**
   * 2.130.0 (data-model 4.87.0, B-2026-12-09-15): `skipped` by a professional's hand-over, the value sent to the person as proposed
   * (`basis: handed-over`) or corrected (`handed-over-corrected`); null otherwise (a plain `skip` included). The state stays
   * `skipped`. Set by `conversationOf`; a view built elsewhere (a Reader session's draft) may leave it out.
   */
  handedOver?: 'as-proposed' | 'corrected' | null;
}

export interface QuestionView {
  item: ConversationItem;
  code: string;
  /** A bare HDS code this version knows; an unknown or `x-` code is shown, not answerable (R8). */
  answerable: boolean;
  /** The latest answer that counts (not void, its action allowed for the code), a `skip` only when nothing else. */
  answer: ConversationItem | null;
  /** `skipped`: only `skip` answers, which settle nothing (§ Answers). */
  state: 'open' | 'answered' | 'skipped';
}

/** The date an answer to `which-date` gave: `time` absent when `timePrecision` is `unknown`. */
export interface AnsweredDate { time?: number; timePrecision: string }

/** 4.26.0: `confirmed` / `corrected` (her app wrote `applied`), `skipped` (her tap), `not-pending` (nothing left to apply). */
export type ProposedDocumentState = 'open' | 'confirmed' | 'corrected' | 'skipped' | 'not-pending' | 'replaced';

/** A `proposed-document` (4.26.0): a document's date and kind proposed by the contact. */
export interface ProposedDocumentView {
  item: ConversationItem;
  candidateId: string;
  state: ProposedDocumentState;
  /** The answer that settled it (an answer whose `inReplyTo` is it), or the latest that counts. */
  answer: ConversationItem | null;
  /** The fields her app wrote (`answer.applied`), when confirmed or corrected. */
  applied: DocumentField[] | null;
  replacedBy: string | null;
}

/** What her answers to `which-document-kind` and `which-document-date` supplied for one proposed document. */
export interface DocumentFieldsAnswered { documentKind?: string; date?: AnsweredDate }

/** One document's conversation, settled from its items (R3, R5, § Answers). */
export interface DocumentConversation {
  about: string;
  proposedValues: ProposedValueView[];
  questions: QuestionView[];
  /** Every answer, those that do not count included (void, or an action not allowed for what they answer). */
  answers: ConversationItem[];
  /** Every item of the document on the `received` child, duplicates included (R10 deletes them all). */
  received: ConversationItem[];
  /**
   * Every candidate her app wrote (the `written` entries of her `confirm` and `correct` answers), by candidateId → the
   * value's event id, also when its proposed value was deleted since (R10): never proposed again (R5).
   */
  writtenCandidates: Record<string, string>;
  /**
   * `is-this-yours`: none asked, asked and not confirmed, every one confirmed, or `not-mine` (the latest wins). A
   * `not-mine` stays `not-mine` once its question is deleted (R10).
   */
  identity: 'not-asked' | 'open' | 'confirmed' | 'not-mine';
  /** The `which-date` answer about the whole document. */
  documentDate: AnsweredDate | null;
  /** `which-date` answers about one candidate, by candidateId. */
  candidateDates: Record<string, AnsweredDate>;
  /** 4.26.0: the document's proposed date and kind, by candidate (the latest item of each). */
  proposedDocuments: ProposedDocumentView[];
  /** 4.26.0: her `which-document-kind` / `which-document-date` answers, by the proposed document's candidateId. */
  documentAnswers: Record<string, DocumentFieldsAnswered>;
}

const PV_ACTIONS = new Set(['confirm', 'correct', 'skip', 'request-item', 'duplicate']);
const PD_ACTIONS = new Set(['confirm', 'correct', 'skip']);
const CHOOSE_CODES = new Set<string>([QUESTION_CODES.WHICH_SPECIMEN, QUESTION_CODES.WHICH_UNIT, QUESTION_CODES.WHICH_ANALYTE, QUESTION_CODES.IS_FASTING]);
const DOCUMENT_CODES = new Set<string>([QUESTION_CODES.WHICH_DOCUMENT_KIND, QUESTION_CODES.WHICH_DOCUMENT_DATE]);
const KNOWN_CODES = new Set<string>(Object.values(QUESTION_CODES));

/** The actions an answer to a question with `code` may carry (§ Answers, by what they answer). */
function questionActions (code: string): Set<string> {
  if (CHOOSE_CODES.has(code) || code === QUESTION_CODES.WHICH_DOCUMENT_KIND) return new Set(['choose', 'skip']);
  if (code === QUESTION_CODES.WHICH_DATE || code === QUESTION_CODES.WHICH_DOCUMENT_DATE || code === QUESTION_CODES.WHICH_ROW_DATE || code === QUESTION_CODES.WHICH_COLUMN_DATE || code === QUESTION_CODES.WHICH_PAGE_DATE) return new Set(['confirm', 'skip']);
  if (code === QUESTION_CODES.IS_THIS_YOURS) return new Set(['confirm', 'not-mine', 'skip']);
  return new Set(['skip']);
}

/**
 * Settle one document's conversation from its items (either side). An answer counts when its action is allowed for
 * what it answers and it is not void (R3: no event it covers was modified after the answer was created). A proposed
 * value with a `written` entry is confirmed or corrected for good; otherwise its latest counting answer decides, and
 * a later proposed value naming it in `replaces` makes it `replaced`.
 */
export function conversationOf (items: ConversationItem[], about: string): DocumentConversation {
  const mine = (items ?? []).filter(i => i.about === about);
  const byId = new Map(mine.map(i => [i.id, i]));
  const latestByCandidate = (kind: string): Map<string, ConversationItem> => {
    const out = new Map<string, ConversationItem>();
    for (const i of mine) {
      if (i.kind !== kind || typeof i.content.candidateId !== 'string') continue;
      const prev = out.get(i.content.candidateId);
      if (prev == null || i.modified > prev.modified) out.set(i.content.candidateId, i);
    }
    return out;
  };
  const pvByCandidate = latestByCandidate('proposed-value');
  const pdByCandidate = latestByCandidate('proposed-document');
  const answers = mine.filter(i => i.kind === 'answer');

  const covered = (a: ConversationItem): ConversationItem[] => {
    const out: ConversationItem[] = [];
    const target = byId.get(a.content.inReplyTo);
    if (target) out.push(target);
    for (const c of [...(a.content.candidateIds ?? []), target?.content.candidateId]) {
      const pv = typeof c === 'string' ? (pvByCandidate.get(c) ?? pdByCandidate.get(c)) : undefined;
      if (pv && !out.includes(pv)) out.push(pv);
    }
    return out;
  };
  const counts = (a: ConversationItem): boolean => {
    const target = byId.get(a.content.inReplyTo);
    if (target == null) return false;
    const allowed = target.kind === 'question' ? questionActions(target.content.code) : target.kind === 'proposed-document' ? PD_ACTIONS : PV_ACTIONS;
    if (!allowed.has(a.content.action)) return false;
    if (a.content.basis != null && !basisFits(a.content, target)) return false;
    return !covered(a).some(c => c.modified > a.created);
  };
  const counting = answers.filter(counts);

  const replacedBy = new Map<string, string>();
  for (const pv of [...pvByCandidate.values(), ...pdByCandidate.values()]) {
    if (typeof pv.content.replaces === 'string') replacedBy.set(pv.content.replaces, pv.content.candidateId);
  }

  // 4.26.0: answered means an answer whose inReplyTo is the proposed document (a which-document-date answer naming it
  // in candidateIds answers its question, not the proposal)
  const proposedDocuments: ProposedDocumentView[] = [...pdByCandidate.values()].map(item => {
    const candidateId = item.content.candidateId;
    const onIt = counting.filter(a => byId.get(a.content.inReplyTo)?.kind === 'proposed-document' && (a.content.candidateIds ?? []).includes(candidateId));
    const writing = onIt.filter(a => WRITING_ACTIONS.has(a.content.action) && Array.isArray(a.content.applied)).at(-1);
    if (writing) {
      const applied = (writing.content.applied as unknown[]).filter((f): f is DocumentField => f === 'time' || f === 'kind');
      return { item, candidateId, state: writing.content.action === 'correct' ? 'corrected' : 'confirmed', answer: writing, applied, replacedBy: null };
    }
    const latest = onIt.filter(a => a.content.action === 'skip').at(-1) ?? null;
    const replacement = replacedBy.get(candidateId) ?? null;
    let state: ProposedDocumentState = 'open';
    if (replacement != null) state = 'replaced';
    else if (latest != null) state = latest.content.basis === BASES.NOT_PENDING ? 'not-pending' : 'skipped';
    return { item, candidateId, state, answer: latest, applied: null, replacedBy: replacement };
  });

  const proposedValues: ProposedValueView[] = [...pvByCandidate.values()].map(item => {
    const candidateId = item.content.candidateId;
    const onIt = counting.filter(a => byId.get(a.content.inReplyTo)?.kind === 'proposed-value' && (a.content.candidateIds ?? []).includes(candidateId));
    const writing = onIt.find(a => WRITING_ACTIONS.has(a.content.action) && (a.content.written ?? []).some((w: any) => w?.candidateId === candidateId));
    if (writing) {
      const w = writing.content.written.find((x: any) => x?.candidateId === candidateId);
      return { item, candidateId, state: writing.content.action === 'correct' ? 'corrected' : 'confirmed', answer: writing, writtenEventId: w.eventId, replacedBy: null, handedOver: null };
    }
    const latest = onIt.filter(a => a.content.action !== 'confirm' && a.content.action !== 'correct').at(-1) ?? null;
    const replacement = replacedBy.get(candidateId) ?? null;
    let state: ProposedValueState = 'open';
    if (replacement != null) state = 'replaced';
    else if (latest?.content.action === 'skip') state = 'skipped';
    // 4.93.0: an app before it may request a `not-visible` box (any unmapped value): read as a skip
    else if (latest?.content.action === 'request-item') state = isNotVisible(item.content) ? 'skipped' : 'requested';
    else if (latest?.content.action === 'duplicate') state = 'duplicate';
    // 4.87.0 (Fable, data-model#200): among its counting skips, the latest with a hand-over basis says it; a later plain
    // skip (an end-of-check sweep, an older device) does not take it back
    const handOverSkip = onIt.filter(a => a.content.action === 'skip' && isHandedOverBasis(a.content.basis)).at(-1);
    const handedOver = state === 'skipped' && handOverSkip != null ? HANDED_OVER_OF[handOverSkip.content.basis] : null;
    return { item, candidateId, state, answer: latest, writtenEventId: null, replacedBy: replacement, handedOver };
  });

  const questions: QuestionView[] = mine.filter(i => i.kind === 'question').map(item => {
    const answer = counting.filter(a => a.content.inReplyTo === item.id && a.content.action !== 'skip').at(-1) ??
      counting.filter(a => a.content.inReplyTo === item.id).at(-1) ?? null;
    const state = answer == null ? 'open' : answer.content.action === 'skip' ? 'skipped' : 'answered';
    return { item, code: item.content.code, answerable: KNOWN_CODES.has(item.content.code), answer, state };
  });

  let identity: DocumentConversation['identity'] = 'not-asked';
  const identityQuestions = questions.filter(q => q.code === QUESTION_CODES.IS_THIS_YOURS);
  if (identityQuestions.length > 0) {
    const settled = identityQuestions.map(q => counting.filter(a => a.content.inReplyTo === q.item.id && a.content.action !== 'skip').at(-1)?.content.action);
    if (settled.includes('not-mine')) identity = 'not-mine';
    else identity = settled.every(a => a === 'confirm') ? 'confirmed' : 'open';
  }
  // a `not-mine` whose question was deleted since (R10) still holds, unless a later identity confirmation counts
  const orphanNotMine = answers.filter(a => a.content.action === 'not-mine' && !byId.has(a.content.inReplyTo)).at(-1);
  if (orphanNotMine != null) {
    const laterConfirm = counting.some(a => a.content.action === 'confirm' && a.created > orphanNotMine.created &&
      byId.get(a.content.inReplyTo)?.content.code === QUESTION_CODES.IS_THIS_YOURS);
    if (!laterConfirm) identity = 'not-mine';
  }

  let documentDate: AnsweredDate | null = null;
  const candidateDates: Record<string, AnsweredDate> = {};
  for (const q of questions) {
    if (q.code !== QUESTION_CODES.WHICH_DATE || q.answer?.content.action !== 'confirm') continue;
    const { time, timePrecision } = q.answer.content;
    // R8: an unknown precision is read as absent, so the answer gives no date
    if (!TIME_PRECISIONS.has(timePrecision) || (timePrecision !== 'unknown' && typeof time !== 'number')) continue;
    const date: AnsweredDate = timePrecision === 'unknown' ? { timePrecision } : { time, timePrecision };
    if (typeof q.item.content.candidateId === 'string') candidateDates[q.item.content.candidateId] = date;
    else documentDate = date;
  }

  const documentAnswers: Record<string, DocumentFieldsAnswered> = {};
  for (const q of questions) {
    const cid = q.item.content.candidateId;
    if (!DOCUMENT_CODES.has(q.code) || typeof cid !== 'string' || q.answer == null) continue;
    const a = q.answer.content;
    const into = documentAnswers[cid] ??= {};
    if (q.code === QUESTION_CODES.WHICH_DOCUMENT_KIND && a.action === 'choose' && typeof a.option === 'string') into.documentKind = a.option;
    if (q.code === QUESTION_CODES.WHICH_DOCUMENT_DATE && a.action === 'confirm' && TIME_PRECISIONS.has(a.timePrecision) &&
      (a.timePrecision === 'unknown' || typeof a.time === 'number')) {
      into.date = a.timePrecision === 'unknown' ? { timePrecision: a.timePrecision } : { time: a.time, timePrecision: a.timePrecision };
    }
  }

  const writtenCandidates: Record<string, string> = {};
  for (const a of answers) {
    if (!WRITING_ACTIONS.has(a.content.action)) continue;
    for (const w of a.content.written ?? []) {
      if (typeof w?.candidateId === 'string' && typeof w.eventId === 'string') writtenCandidates[w.candidateId] = w.eventId;
    }
  }
  const received = mine.filter(i => i.direction === 'received');
  return { about, proposedValues, questions, answers, received, writtenCandidates, identity, documentDate, candidateDates, proposedDocuments, documentAnswers };
}

const WRITING_ACTIONS = new Set(['confirm', 'correct']);
const TIME_PRECISIONS = new Set(['day', 'month', 'year', 'unknown']);

/**
 * The answers' bases (R3): `profile-match` confirms `is-this-yours`, `existing-value` marks proposed values `duplicate`,
 * `not-pending` skips a proposed document; 2.130.0 (data-model 4.87.0, B-2026-12-09-15): `handed-over` / `handed-over-corrected`
 * skip proposed values a professional's hand-over sent to the person, as proposed or corrected (§ A value handed over).
 */
export const BASES = {
  PROFILE_MATCH: 'profile-match',
  EXISTING_VALUE: 'existing-value',
  NOT_PENDING: 'not-pending',
  HANDED_OVER: 'handed-over',
  HANDED_OVER_CORRECTED: 'handed-over-corrected'
} as const;

/** The hand-over bases (4.87.0), by what they say of the value sent. */
const HANDED_OVER_OF: Record<string, 'as-proposed' | 'corrected'> = { [BASES.HANDED_OVER]: 'as-proposed', [BASES.HANDED_OVER_CORRECTED]: 'corrected' };
const isHandedOverBasis = (basis: unknown): boolean => basis === BASES.HANDED_OVER || basis === BASES.HANDED_OVER_CORRECTED;

/** R3 / R8: an answer's `basis` fits what it answers; an unknown one, or one on the wrong target, never counts. */
function basisFits (answer: Record<string, any>, target: ConversationItem): boolean {
  if (answer.basis === BASES.PROFILE_MATCH) return answer.action === 'confirm' && target.kind === 'question' && target.content.code === QUESTION_CODES.IS_THIS_YOURS;
  if (answer.basis === BASES.EXISTING_VALUE) return answer.action === 'duplicate' && target.kind === 'proposed-value';
  if (answer.basis === BASES.NOT_PENDING) return answer.action === 'skip' && target.kind === 'proposed-document';
  if (isHandedOverBasis(answer.basis)) return answer.action === 'skip' && target.kind === 'proposed-value';
  return false;
}

/**
 * 2.130.0: whether the loaded pack lists the hand-over bases (data-model 4.87.0): a `skip` of a proposed value with each passes the
 * pack's schema. False on an older pack (or none loaded): a hand-over then answers a plain `skip`, still conformant.
 */
export function handOverBasesKnown (): boolean {
  const probe = { kind: 'answer', inReplyTo: 'probe', about: 'probe', action: 'skip', candidateIds: ['probe'] };
  return [BASES.HANDED_OVER, BASES.HANDED_OVER_CORRECTED].every(basis => checkConversationItem({ ...probe, basis }).length === 0);
}

/**
 * R10, on her account, once the work on the document is `done`: the item ids the contact deletes. Proposed values
 * written, skipped, marked duplicate or requested, and replaced; questions answered; an `is-this-yours` question
 * carrying `context.identity` always; and any other proposed-value event of the document (a duplicate of a candidate
 * written twice by a racing retry). Open and kept-aside proposed values stay.
 */
export function itemsToDeleteAtDone (conv: DocumentConversation): string[] {
  const out = new Set<string>();
  const shown = new Set(conv.proposedValues.map(p => p.item.id));
  // 4.66.0: an undated value can never be confirmed once its row's question goes; it goes with it
  for (const pv of conv.proposedValues) if (pv.state !== 'open' || isUndatedGridValue(pv.item.content)) out.add(pv.item.id);
  for (const i of conv.received) if (i.kind === 'proposed-value' && !shown.has(i.id)) out.add(i.id);
  // B-2026-12-01-29: a row's answered first day stays while a box of the row is still open (a not-read box she, or a
  // professional checking for her, may still fill): without it the row's days cannot be saved
  const openRows = new Set(conv.proposedValues.filter(p => p.state === 'open').map(p => gridRowKeyOf(p.item.content.anchor, p.item.content.grid)).filter((k): k is string => k != null));
  for (const q of conv.questions) {
    // the two document questions go with their proposed document (`proposedDocumentItemsToDelete`), which outlives `done`
    if (DOCUMENT_CODES.has(q.code)) continue;
    if (q.code === QUESTION_CODES.WHICH_ROW_DATE && q.state === 'answered' && openRows.has(gridRowKeyOf(q.item.content.context?.anchor, q.item.content.context?.grid) ?? '')) continue;
    if (q.state !== 'open' || (q.code === QUESTION_CODES.IS_THIS_YOURS && q.item.content.context?.identity != null)) out.add(q.item.id);
  }
  return [...out];
}

/**
 * R10, 4.26.0, whenever it happens (not only at `done`): a proposed document answered `confirm`, `correct` or `skip`
 * with `basis: not-pending`, or replaced, with the `which-document-kind` / `which-document-date` questions about it,
 * and any other `proposed-document` event of the document left by a racing retry. One she skipped herself, or open,
 * stays.
 */
export function proposedDocumentItemsToDelete (conv: DocumentConversation): string[] {
  const out = new Set<string>();
  const shown = new Set(conv.proposedDocuments.map(p => p.item.id));
  const gone = new Set<string>();
  for (const pd of conv.proposedDocuments) {
    if (pd.state === 'open' || pd.state === 'skipped') continue;
    out.add(pd.item.id);
    gone.add(pd.candidateId);
  }
  for (const i of conv.received) if (i.kind === 'proposed-document' && !shown.has(i.id)) out.add(i.id);
  for (const q of conv.questions) if (DOCUMENT_CODES.has(q.code) && gone.has(q.item.content.candidateId)) out.add(q.item.id);
  return [...out];
}

/** R10: every item of the document on the `received` child (on `not-mine`, `document-unshared` or a document gone). */
export function itemsOfDocument (conv: DocumentConversation): string[] {
  return conv.received.map(i => i.id);
}

// ---- items: what a writer MUST include ---- //

/**
 * The issues of one `message/hds-conversation-v1` content, before it is written: the pack's schema (the model must
 * be loaded, data-model >= 4.22.0) and the conditions of § What a writer MUST include that hold on the event alone.
 * The conditions between events are checked by the write helpers (`checkAnswerFor`, `writeQuestion`,
 * `writeProposedValues`).
 */
export function checkConversationItem (content: Record<string, any>): string[] {
  let def: any = null;
  try { def = getModel().eventTypes.getEventTypeDefinition(ET_CONVERSATION); } catch { /* model not loaded */ }
  if (def == null) return [`the loaded data model has no ${ET_CONVERSATION} (data-model 4.22.0 or later)`];
  const issues = schemaIssues(def, content, 'content');
  if (issues.length > 0) return issues;
  const c = content;
  if (c.kind === 'question') {
    const code = c.code;
    const has = (k: string): boolean => c[k] != null;
    if (CHOOSE_CODES.has(code)) {
      if (!has('candidateId')) issues.push(`question ${code}: candidateId is required`);
      if (!has('options')) issues.push(`question ${code}: options are required`);
      if (has('context')) issues.push(`question ${code}: no context`);
      if (code === QUESTION_CODES.IS_FASTING && has('options') && [...c.options].sort().join(',') !== 'no,yes') issues.push('question is-fasting: options must be exactly yes, no');
    } else if (code === QUESTION_CODES.WHICH_DATE) {
      if (has('options')) issues.push('question which-date: no options');
      if (c.context != null && Object.keys(c.context).some(k => k !== 'dates')) issues.push('question which-date: context holds dates only');
    } else if (code === QUESTION_CODES.IS_THIS_YOURS) {
      if (has('candidateId') || has('options')) issues.push('question is-this-yours: no candidateId, no options');
      if (c.context?.dates != null || c.context?.grid != null || c.context?.column != null) issues.push('question is-this-yours: context holds identity and anchor only');
    } else if (code === QUESTION_CODES.WHICH_DOCUMENT_KIND) {
      if (!has('candidateId')) issues.push('question which-document-kind: candidateId (a proposed-document) is required');
      if (!has('options') || c.options.length < 2 || c.options.length > 8) issues.push('question which-document-kind: 2 to 8 options');
      else for (const o of c.options) if (documentKindRefusal(o) != null) issues.push(`question which-document-kind: ${o} is not a document kind of the pack`);
      if (has('context')) issues.push('question which-document-kind: no context');
    } else if (code === QUESTION_CODES.WHICH_DOCUMENT_DATE) {
      if (!has('candidateId')) issues.push('question which-document-date: candidateId (a proposed-document) is required');
      if (has('options')) issues.push('question which-document-date: no options');
      if (c.context != null && Object.keys(c.context).some(k => k !== 'dates')) issues.push('question which-document-date: context holds dates only');
    } else if (code === QUESTION_CODES.WHICH_ROW_DATE) {
      if (has('candidateId') || has('options')) issues.push('question which-row-date: no candidateId, no options');
      if (c.context?.grid == null || c.context?.anchor?.bbox == null) issues.push('question which-row-date: context.grid and context.anchor with its bbox are required');
      // 4.69.0: the asked box's printed day and month, and once handed back the boxes whose written date disagrees
      if (c.context != null && Object.keys(c.context).some(k => k !== 'grid' && k !== 'anchor' && k !== 'printedDate' && k !== 'mismatches')) issues.push('question which-row-date: context holds grid, anchor, printedDate and mismatches only');
      const cols = Array.isArray(c.context?.mismatches) ? c.context.mismatches.map((m: any) => m?.column) : [];
      if (new Set(cols).size !== cols.length) issues.push('question which-row-date: one mismatch per column');
    } else if (code === QUESTION_CODES.WHICH_COLUMN_DATE) {
      if (has('candidateId') || has('options')) issues.push('question which-column-date: no candidateId, no options');
      if (c.context?.column == null || c.context?.anchor?.bbox == null) issues.push('question which-column-date: context.column and context.anchor with the heading\'s bbox are required');
      if (c.context != null && Object.keys(c.context).some(k => k !== 'column' && k !== 'anchor')) issues.push('question which-column-date: context holds column and anchor only (no date a model read)');
    } else if (code === QUESTION_CODES.WHICH_PAGE_DATE) {
      if (has('candidateId') || has('options')) issues.push('question which-page-date: no candidateId, no options');
      if (c.context?.anchor?.attachmentId == null || c.context?.anchor?.page == null) issues.push('question which-page-date: context.anchor with its attachmentId and page is required');
      if (c.context != null && Object.keys(c.context).some(k => k !== 'anchor')) issues.push('question which-page-date: context holds anchor only (no date)');
    } else if (typeof code === 'string' && code.startsWith('x-')) {
      if (has('context')) issues.push(`question ${code}: context is for is-this-yours and the date questions only`);
    } else {
      issues.push(`question: unknown code "${code}" (bare codes are HDS's; a third party's start with x-<vendor>-)`);
    }
    // 4.47.0: a date not copied from a text layer carries its anchor, with its bbox and eventId = about, and no label
    // (that it was not copied from a text layer is the writer's to know: a date with an anchor is held to it)
    const dates: any[] = Array.isArray(c.context?.dates) ? c.context.dates : [];
    dates.forEach((d, i) => {
      if (d?.anchor == null) return;
      if (d.anchor.bbox == null) issues.push(`question ${code}: context.dates[${i}].anchor needs its bbox`);
      if (d.anchor.eventId !== c.about) issues.push(`question ${code}: context.dates[${i}].anchor.eventId must be about`);
      if (d.label != null) issues.push(`question ${code}: context.dates[${i}] with an anchor carries no label`);
    });
    if (c.context?.anchor?.eventId != null && c.context.anchor.eventId !== c.about) issues.push(`question ${code}: context.anchor.eventId must be about`);
  } else if (c.kind === 'proposed-value') {
    if (c.anchor?.eventId != null && c.anchor.eventId !== c.about) issues.push('proposed-value: anchor.eventId must be about');
    if ((c.status === 'kept-aside' || c.status === 'unmapped') && c.reason == null) issues.push(`proposed-value ${c.status}: reason is required`);
    if (c.reason === REASON_NOT_READ) {
      if (c.status !== 'unmapped') issues.push('proposed-value not-read: status is unmapped');
      if (c.grid == null || c.anchor?.bbox == null) issues.push('proposed-value not-read: grid and anchor with its bbox are required');
      if (c.printed?.value != null || c.proposal != null || c.requestKey != null) issues.push('proposed-value not-read: no printed.value, no proposal, no requestKey');
    }
    if (c.mismatch != null && c.reason !== REASON_NOT_READ) issues.push('proposed-value: mismatch on a not-read box only (4.69.0)');
    // 4.93.0: a box outside the picture, nothing read in it, nothing proposed
    if (isNotVisible(c)) {
      if (c.status !== 'unmapped') issues.push('proposed-value not-visible: status is unmapped');
      if (c.grid == null || c.anchor == null) issues.push('proposed-value not-visible: grid and anchor are required');
      if (c.printed == null || Object.keys(c.printed).some(k => k !== 'label')) issues.push('proposed-value not-visible: printed.label only');
      for (const k of Object.keys(c)) if (!NOT_VISIBLE_KEYS.has(k)) issues.push(`proposed-value not-visible: no ${k}`);
    }
    // 4.77.0: a value the document marks unsure
    if (c.status === STATUS_ASK) {
      if (c.reason == null) issues.push('proposed-value ask: reason is required');
      if (typeof c.printed?.value !== 'string') issues.push('proposed-value ask: printed.value, as written, is required');
      if (c.requestKey != null) issues.push('proposed-value ask: no requestKey');
      if (c.grid != null && c.anchor?.bbox == null) issues.push('proposed-value ask: on a dated grid, anchor with its bbox is required');
    }
    if (c.reason === REASON_MARKED_UNSURE && c.status !== STATUS_ASK) issues.push('proposed-value marked-unsure: status is ask');
    // 4.78.0: a box whose stamp and writing differ, and a box's stamp
    if (c.reason === REASON_STAMP_DIFFERS) {
      if (c.status !== STATUS_ASK) issues.push('proposed-value stamp-differs: status is ask');
      if (c.grid == null || c.anchor?.bbox == null) issues.push('proposed-value stamp-differs: grid and anchor with its bbox are required');
      if (c.proposal == null) issues.push('proposed-value stamp-differs: proposal is required');
    }
    if (isStamp(c)) {
      const stamp = c.proposal?.content?.stamp;
      if (c.grid == null || c.anchor?.bbox == null) issues.push('proposed-value stamp: on a dated grid, grid and anchor with its bbox are required');
      if (typeof stamp !== 'string' || c.printed?.value !== stamp) issues.push('proposed-value stamp: printed.value is the stamp\'s id (proposal.content.stamp)');
      if (!(c.status === 'check' || (c.status === STATUS_ASK && c.reason === REASON_STAMP_DIFFERS))) issues.push('proposed-value stamp: status check, or ask with stamp-differs (never clear)');
    }
    const p = c.proposal;
    if (p?.time != null && p.clientData?.hdsTimePrecision == null) issues.push('proposed-value: proposal with time needs clientData.hdsTimePrecision');
    if (p?.clientData?.hdsTimePrecision === 'unknown' && c.replaces == null) issues.push('proposed-value: hdsTimePrecision unknown only on a re-proposal (replaces)');
    // 4.101.0: a rescaled value names an entry of its item's list, type its `to`, content the printed figure shifted
    if (p?.clientData?.[RESCALED_FROM_KEY] != null && !rescaledFromHolds(p)) issues.push('proposed-value: proposal.clientData.hdsRescaledFrom fails the check (an entry of the item\'s number.rescale whose from reads as its unit, type its to, content its value shifted)');
  } else if (c.kind === 'proposed-document') {
    const p = c.proposal ?? {};
    if (p.documentKind != null) {
      const refusal = documentKindRefusal(p.documentKind);
      if (refusal != null) issues.push(`proposed-document: documentKind ${p.documentKind} is ${refusal}`);
    }
    if ((p.time == null) !== (p.timePrecision == null)) issues.push('proposed-document: proposal.time and proposal.timePrecision go together');
    if (typeof p.time === 'number' && ((p.time % DAY) + DAY) % DAY !== 12 * HOUR) issues.push('proposed-document: proposal.time at 12:00 UTC at the start of its period');
    if (c.anchor?.eventId != null && c.anchor.eventId !== c.about) issues.push('proposed-document: anchor.eventId must be about');
  } else if (c.kind === 'answer') {
    const n = c.candidateIds?.length ?? 0;
    if (c.action === 'choose' && c.option == null) issues.push('answer choose: option is required');
    if (c.action !== 'choose' && c.option != null) issues.push('answer: option only with choose');
    if (c.written != null && c.action !== 'confirm' && c.action !== 'correct') issues.push(`answer ${c.action}: no written`);
    if (c.applied != null && c.action !== 'confirm' && c.action !== 'correct') issues.push(`answer ${c.action}: no applied`);
    if (c.applied != null && c.written != null) issues.push('answer: applied (a proposed document) never with written');
    if (c.applied != null && n !== 1) issues.push('answer: applied names exactly one proposed document');
    if (c.action === 'correct' && c.applied == null && (n !== 1 || c.written?.length !== 1)) issues.push('answer correct: exactly one candidateIds entry and its written entry');
    if (c.basis === BASES.NOT_PENDING && (c.action !== 'skip' || n !== 1)) issues.push('answer: basis not-pending only with skip, on one proposed document');
    for (const w of c.written ?? []) if (!(c.candidateIds ?? []).includes(w.candidateId)) issues.push(`answer: written ${w.candidateId} is not in candidateIds`);
    if (c.basis === BASES.PROFILE_MATCH && c.action !== 'confirm') issues.push('answer: basis profile-match only with confirm');
    if (c.basis === BASES.EXISTING_VALUE && (c.action !== 'duplicate' || n === 0)) issues.push('answer: basis existing-value only with duplicate, on candidates');
    if (isHandedOverBasis(c.basis) && (c.action !== 'skip' || n === 0)) issues.push(`answer: basis ${c.basis} only with skip, on candidates`);
    if (c.timePrecision === 'unknown' && c.time != null) issues.push('answer: no time with timePrecision unknown');
    if (c.time != null && c.timePrecision == null) issues.push('answer: time needs timePrecision');
  }
  return issues;
}

/**
 * The issues of an answer given what it answers (`target`: the question or the first proposed value it replies to)
 * and the document's conversation: § Answers, by what they answer, and § What a writer MUST include.
 */
export function checkAnswerFor (content: Record<string, any>, target: ConversationItem, conv: DocumentConversation): string[] {
  const issues = checkConversationItem(content);
  if (issues.length > 0) return issues;
  const c = content;
  if (c.inReplyTo !== target.id) issues.push('answer: inReplyTo is not the target');
  if (c.about !== target.about) issues.push('answer: about is not the target\'s document');
  const ids: string[] = c.candidateIds ?? [];
  if (target.kind === 'question') {
    const code = target.content.code;
    if (!questionActions(code).has(c.action)) issues.push(`answer: ${c.action} does not answer ${code}`);
    if (c.written != null) issues.push('answer to a question: no written (it writes no value)');
    const qc = target.content.candidateId;
    if (qc != null && !(ids.length === 1 && ids[0] === qc)) issues.push('answer: candidateIds must name the question\'s candidate');
    if (qc == null && ids.length > 0) issues.push('answer: the question has no candidate');
    if (c.action === 'choose' && !(target.content.options ?? []).includes(c.option)) issues.push('answer choose: option is not one of the question\'s options');
    if ((code === QUESTION_CODES.WHICH_DATE || code === QUESTION_CODES.WHICH_DOCUMENT_DATE) && c.action === 'confirm') {
      if (c.timePrecision == null) issues.push(`answer ${code}: timePrecision is required`);
      else if (c.timePrecision !== 'unknown' && c.time == null) issues.push(`answer ${code}: time is required`);
    }
    if ((code === QUESTION_CODES.WHICH_ROW_DATE || code === QUESTION_CODES.WHICH_COLUMN_DATE || code === QUESTION_CODES.WHICH_PAGE_DATE) && c.action === 'confirm' && (c.timePrecision !== 'day' || typeof c.time !== 'number' || ((c.time % DAY) + DAY) % DAY !== 12 * HOUR)) {
      issues.push(`answer ${code}: a day at 12:00 UTC, with timePrecision day`);
    }
    // 4.49.0: her app refuses a day later than today; the lib knows no zone, so it refuses a day that has begun nowhere
    // yet (UTC+14), and her app checks her own today
    if (code === QUESTION_CODES.WHICH_PAGE_DATE && c.action === 'confirm' && typeof c.time === 'number' && utcDay(c.time) > utcDay(Date.now() / 1000 + 14 * HOUR)) {
      issues.push(`answer ${code}: a day later than today`);
    }
    if (c.applied != null) issues.push('answer to a question: no applied');
    if (c.basis != null && (c.basis !== BASES.PROFILE_MATCH || code !== QUESTION_CODES.IS_THIS_YOURS)) issues.push('answer: on a question, basis is profile-match on is-this-yours only');
  } else if (target.kind === 'proposed-document') {
    if (!PD_ACTIONS.has(c.action)) issues.push(`answer: ${c.action} does not answer a proposed document`);
    if (!(ids.length === 1 && ids[0] === target.content.candidateId)) issues.push('answer: candidateIds must name the proposed document');
    if (c.written != null) issues.push('answer to a proposed document: no written (applied)');
    if ((c.action === 'confirm' || c.action === 'correct') && !(Array.isArray(c.applied) && c.applied.length > 0)) issues.push(`answer ${c.action}: applied is required`);
    if (c.basis != null && c.basis !== BASES.NOT_PENDING) issues.push('answer to a proposed document: basis not-pending only');
  } else if (target.kind === 'proposed-value') {
    if (!PV_ACTIONS.has(c.action)) issues.push(`answer: ${c.action} does not answer a proposed value`);
    if (c.applied != null) issues.push('answer to a proposed value: no applied');
    if (ids.length === 0) issues.push('answer to a proposed value: candidateIds is required');
    if (ids[0] !== target.content.candidateId) issues.push('answer: a batch starts with the candidate it replies to');
    if ((c.action === 'confirm' || c.action === 'correct') && (c.written == null || c.written.length === 0)) issues.push(`answer ${c.action}: written is required`);
    if (c.basis != null && c.basis !== BASES.EXISTING_VALUE && !isHandedOverBasis(c.basis)) issues.push('answer to a proposed value: basis existing-value, handed-over or handed-over-corrected only');
    for (const id of ids) {
      const pv = conv.proposedValues.find(p => p.candidateId === id);
      if (pv == null) { issues.push(`answer: candidate ${id} is not a proposed value of the document`); continue; }
      // 4.93.0: a box outside the picture is answered `skip` only (never confirmed, corrected, requested or a duplicate)
      if (isNotVisible(pv.item.content) && c.action !== 'skip') issues.push(`answer ${c.action}: candidate ${id} is not visible on the picture, skip only (4.93.0)`);
      else if (c.action === 'request-item' && (!['kept-aside', 'unmapped'].includes(pv.item.content.status) || pv.item.content.reason === REASON_NOT_READ)) issues.push(`answer request-item: candidate ${id} is not kept-aside or unmapped`);
      // 4.87.0: a hand-over sends an ask the professional checked (its box whole), so its skip names it
      if (c.basis != null && !isHandedOverBasis(c.basis) && isAsk(pv.item.content)) issues.push(`answer: candidate ${id} is an ask, never answered by her app (4.77.0)`);
    }
    // 4.77.0: a confirm or correct that covers an ask names the asks of one box only, each with a proposal
    if (c.action === 'confirm' || c.action === 'correct') {
      const refusal = askCoverRefusal(conv, ids, { action: c.action });
      if (refusal === 'ask-not-alone') issues.push(`answer ${c.action}: an ask is answered with the asks of its own box only (4.77.0)`);
      if (refusal === 'no-proposal') issues.push(`answer ${c.action}: an ask without proposal is never confirmed or corrected (4.77.0)`);
      if (refusal === 'not-whole-box') issues.push(`answer ${c.action}: a box whose stamp and writing differ is confirmed whole, every open part named (4.78.0)`);
    }
  } else {
    issues.push('answer: the target is not a question, a proposed value or a proposed document');
  }
  return issues;
}

// ---- R9: the proposal, before it is shown and before it is written ---- //

/** 2.145.0: `rescaled-from`, a `clientData.hdsRescaledFrom` that fails the reader's check (data-model 4.101.0, R9). */
export type ProposalRefusal =
  | 'answered' | 'replaced' | 'status' | 'no-proposal' | 'unknown-item' | 'item-not-allowed' | 'type-not-of-item'
  | 'unknown-type' | 'invalid-content' | 'comparator' | 'rescaled-from' | 'engine-not-vouched';

const COMPARATORS = new Set(['<', '<=', '>', '>=']);

/** The loaded pack's item, or null (model not loaded, unknown key). */
function itemDefOf (itemKey: unknown): any {
  if (typeof itemKey !== 'string') return null;
  try {
    return getModel().itemsDefs.forKey(itemKey, false) ?? null;
  } catch {
    return null;
  }
}

/**
 * R9, a rescaled value (data-model 4.101.0, § A value rescaled by its item): true when the value carries no
 * `clientData.hdsRescaledFrom`, or one that passes the reader's check on its item (`checkRescaledFrom`: an entry of the
 * item's `number.rescale` whose `from` reads as its `unit`, `to` the type, the content its `value` shifted by k).
 */
function rescaledFromHolds (p: { itemKey?: string; type?: string; content?: unknown; clientData?: Record<string, any> } | null | undefined): boolean {
  const key = p?.clientData?.[RESCALED_FROM_KEY];
  if (key == null) return true;
  return checkRescaledFrom(itemDefOf(p!.itemKey), p!.type as string, p!.content, key);
}

/**
 * Her `correct` typed in the printed unit (4.101.0): the correction's key passes the check on the proposal's item, and
 * keeps the proposal's printed unit as given (only her figure is rewritten). Any other key on a correction fails.
 */
function printedUnitCorrectionHolds (proposal: Record<string, any>, correction: ValueCorrection): boolean {
  const mine = correction.clientData?.[RESCALED_FROM_KEY] as RescaledFrom | undefined;
  const theirs = proposal?.clientData?.[RESCALED_FROM_KEY] as RescaledFrom | undefined;
  if (mine == null || theirs == null || correction.itemKey !== proposal.itemKey || mine.unit !== theirs.unit) return false;
  return rescaledFromHolds(proposal) && rescaledFromHolds(correction);
}

/**
 * Her `correct` of a rescaled proposed value, typed in the printed unit (data-model 4.101.0, CONVERSATION.md § A value
 * rescaled by its item): `value` is her figure as on her document (dot decimal, "1.85" for a print of `1,85 g/L`); the
 * item's entry for the printed unit is applied to it on its digits (`rescalePrinted`). Returns the `ValueCorrection` to
 * pass as `Decision.correction` (`action: 'correct'`): the proposal's item and type, her figure shifted as `content`,
 * the proposal's other clientData keys, and `hdsRescaledFrom` rewritten to her figure with the printed unit kept as
 * given. Her app writes it with `hdsExtraction.corrected: true` (`acceptProposedValues`). Null when the proposal is not
 * a rescaled value whose key passes the check (a correction on the stored scale is a plain `ValueCorrection`, written
 * with no key). Throws an `HDSLibError` (`rescale-not-a-decimal`) on a figure that is not a dot-decimal number. Pure; the
 * pack must be loaded.
 */
export function correctionInPrintedUnit (pv: ConversationItem, value: string | number): ValueCorrection | null {
  const p = pv?.content?.proposal;
  const key = p?.clientData?.[RESCALED_FROM_KEY] as RescaledFrom | undefined;
  if (p == null || key == null || !rescaledFromHolds(p)) return null;
  const r = rescalePrinted(itemDefOf(p.itemKey), value, key.unit);
  if (r == null || r.eventType !== p.type) return null;
  const { [RESCALED_FROM_KEY]: _proposed, ...rest } = p.clientData ?? {};
  return { itemKey: p.itemKey, type: r.eventType, content: r.content, clientData: { ...rest, [RESCALED_FROM_KEY]: r.hdsRescaledFrom } };
}

/**
 * R9, the value alone: `itemKey` an item of the loaded pack on `type`, whose own `type` is neither `system` nor
 * `attachments` and whose stream is not under an `explicitGrantOnly` root (an `imported` item is allowed), and
 * `content` valid for `type`. Also used for a correction. Null when it may be written.
 */
export function checkValueProposal (p: { itemKey?: string; type?: string; content?: unknown } | null | undefined): ProposalRefusal | null {
  if (p == null || typeof p.itemKey !== 'string' || typeof p.type !== 'string') return 'no-proposal';
  let itemDef: any = null;
  let typeDef: any = null;
  try {
    itemDef = getModel().itemsDefs.forKey(p.itemKey, false);
    typeDef = getModel().eventTypes.getEventTypeDefinition(p.type);
  } catch { /* model not loaded */ }
  if (itemDef == null) return 'unknown-item';
  if (itemDef.isSystem || itemDef.isAttachments) return 'item-not-allowed';
  try {
    if (getModel().streams.isExplicitGrantOnly(itemDef.data.streamId)) return 'item-not-allowed';
  } catch { return 'item-not-allowed'; }
  if (!itemDef.eventTypes.includes(p.type)) return 'type-not-of-item';
  if (typeDef == null) return 'unknown-type';
  if (schemaIssues(typeDef, p.content, 'content').length > 0) return 'invalid-content';
  return null;
}

/**
 * Whether her app may offer to confirm a proposed value (R8, R9): open, a confirmable `status`, a proposal that
 * passes `checkValueProposal`, a known comparator, and an `extraction.engine` among `engines` (the ones vouched for
 * this relationship's app, `vouchedEnginesFor`). Null when confirmable; else why it is shown, not confirmable. Its
 * date is checked when it is written (`acceptProposedValues`).
 *
 * An `ask` (4.77.0) is `status` unless `opts.ask` is true: only the card that asks its one box passes it (never a row's, a
 * day's or a batch's confirm, never an automatic answer); with it, an `ask` without `proposal` is `no-proposal`.
 *
 * A box's stamp (2.122.0, 4.78.0) proposed `clear` is `status`. A stamp that passes is still confirmed only from an act
 * that showed it (`stampsShown` of `acceptProposedValues`). 2.123.0 (4.79.0): a `yellow` or `yellow-baby` stamp passes as
 * any other.
 *
 * 2.145.0 (data-model 4.101.0): a proposal carrying `clientData.hdsRescaledFrom` that fails the reader's check
 * (`checkRescaledFrom` on its item, type and content) is `rescaled-from`.
 */
export function proposalRefusal (pv: ProposedValueView, engines: readonly string[], opts: { ask?: boolean } = {}): ProposalRefusal | null {
  if (pv.state === 'replaced') return 'replaced';
  // a skip settles nothing, and a duplicate (automatic or tapped) may be added anyway: both may still be confirmed
  if (pv.state !== 'open' && pv.state !== 'skipped' && pv.state !== 'duplicate') return 'answered';
  const c = pv.item.content;
  // 4.93.0: a box outside the picture is never confirmed (also from a writer that set another status: R8)
  if (isNotVisible(c)) return 'status';
  if (c.status === STATUS_ASK ? opts?.ask !== true : !CONFIRMABLE_STATUSES.includes(c.status)) return 'status';
  // 4.78.0: a stamp is never `clear` (never confirmed with the written values); 4.79.0: a yellow one as any other
  if (isStamp(c) && c.status === 'clear') return 'status';
  const issue = checkValueProposal(c.proposal);
  if (issue != null) return issue;
  const comparator = c.proposal.clientData?.hdsComparator;
  if (comparator != null && !COMPARATORS.has(comparator)) return 'comparator';
  // 4.101.0: a rescaled value is confirmable only when its key passes the reader's check
  if (!rescaledFromHolds(c.proposal)) return 'rescaled-from';
  if (!(engines ?? []).includes(c.extraction?.engine)) return 'engine-not-vouched';
  return null;
}

// ---- R3: profile match ---- //

/**
 * One of her other names (data-model 4.47.0, PROFILE.md § Other names): FHIR HumanName, `contact/other-name-v1`. A
 * missing part is her profile's.
 */
export interface OtherNameForMatch { given?: string | null; family?: string | null; use?: string | null }

/**
 * The person's profile as the match reads it (`HDSProfile` values fit: `name` is the given name, `surname` the family
 * one), with her other names (4.47.0, `otherNamesOf`).
 */
export interface ProfileForMatch { name?: string | null; surname?: string | null; dateOfBirth?: string | null; otherNames?: OtherNameForMatch[] | null }

/** `contact/other-name-v1.use` values her app matches (4.47.0); `nickname`, or a value it does not know, never matches. */
export const OTHER_NAME_USES_MATCHED: readonly string[] = ['official', 'usual', 'maiden', 'old'];
/** 4.47.0: the `explicitGrantOnly` root holding her other names, its item and eventType (PROFILE.md § Other names). */
export const OTHER_NAMES_STREAM_ID = 'other-names';
export const OTHER_NAME_ITEM_KEY = 'other-name';
export const ET_OTHER_NAME = 'contact/other-name-v1';

function nameTokens (s: string): string[] {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[\s,-]+/).filter(t => t.length > 0).sort();
}

/** The given and family pairs she may be printed as: her profile's, then each other name matched (R3, 4.47.0). */
function namePairs (profile: ProfileForMatch): Array<[unknown, unknown]> {
  const pairs: Array<[unknown, unknown]> = [[profile.name, profile.surname]];
  for (const o of profile.otherNames ?? []) {
    if (o == null || typeof o !== 'object') continue;
    if (o.use != null && !OTHER_NAME_USES_MATCHED.includes(o.use)) continue;
    pairs.push([o.given ?? profile.name, o.family ?? profile.surname]);
  }
  return pairs;
}

/**
 * R3, `basis: profile-match`: true only when the printed name holds exactly her full given and family names (case,
 * accents, hyphens, commas, spaces and order aside: "DUPONT, MARIE"; an initial never matches), or those of one of her
 * `otherNames` (4.47.0: its `given` else her profile's, with its `family` else her profile's; `nickname` or an unknown
 * `use` never matches, an absent `use` does), and `birthDay` equals her birth date. A pair with a part empty after
 * normalisation never matches; a profile without a birth date never matches.
 */
export function profileMatch (identity: { name?: string; birthDay?: string } | null | undefined, profile: ProfileForMatch | null | undefined): boolean {
  const born = profile?.dateOfBirth?.trim().slice(0, 10);
  if (profile == null || !born || !identity?.name || !identity.birthDay) return false;
  if (identity.birthDay !== born) return false;
  const printed = nameTokens(identity.name);
  return namePairs(profile).some(([given, family]) => {
    if (typeof given !== 'string' || typeof family !== 'string') return false;
    if (nameTokens(given).length === 0 || nameTokens(family).length === 0) return false;
    const mine = nameTokens(given + ' ' + family);
    return printed.length === mine.length && printed.every((t, i) => t === mine[i]);
  });
}

/**
 * Her other names, for `profileMatch` (4.47.0): the non-trashed `contact/other-name-v1` events of the `other-names`
 * root, as `{ given?, family?, use? }`. None (not an error) when the root does not exist or the connection is not
 * granted it; an event that holds neither a given nor a family name is left out.
 */
export async function otherNamesOf (connection: pryv.Connection): Promise<OtherNameForMatch[]> {
  let events: any[];
  try {
    events = await connection.apiOne('events.get', { streams: [OTHER_NAMES_STREAM_ID], types: [ET_OTHER_NAME], limit: 1000 } as any, 'events') as any[];
  } catch (e) {
    if (['unknown-referenced-resource', 'unknown-resource', 'forbidden'].includes(pryvErrorCode(e) as string)) return [];
    throw e;
  }
  const out: OtherNameForMatch[] = [];
  for (const e of events ?? []) {
    const c = e?.content;
    if (e?.trashed === true || e?.type !== ET_OTHER_NAME || c == null || typeof c !== 'object') continue;
    const name: OtherNameForMatch = {};
    if (typeof c.given === 'string') name.given = c.given;
    if (typeof c.family === 'string') name.family = c.family;
    if (name.given == null && name.family == null) continue;
    if (c.use != null) name.use = String(c.use);
    out.push(name);
  }
  return out;
}

// ---- 4.26.0: a document's date and kind (DOCUMENTS.md § A document waiting for its date and kind) ---- //

/** Why a kind key cannot be proposed: unknown to the loaded pack, or deprecated; null when it can. */
export function documentKindRefusal (key: unknown): 'unknown-kind' | 'deprecated-kind' | null {
  if (typeof key !== 'string') return 'unknown-kind';
  let kind: { deprecated?: true } | null = null;
  try { kind = getModel().documentKinds.forKey(key); } catch { /* model not loaded */ }
  if (kind == null) return 'unknown-kind';
  return kind.deprecated ? 'deprecated-kind' : null;
}

/**
 * The fields of a document still waiting for her: `clientData.hdsDocumentPending`, less a stale entry (an older app
 * set the field and left the flag): `time` counts only while the event has no `hdsTimePrecision`, `kind` only while its
 * kind is still `other`. Empty for a document that is not a `file/xds-v1` event, trashed, or carries no flag.
 */
export function pendingFieldsOf (document: { type?: string; trashed?: boolean; content?: any; clientData?: Record<string, any> } | null | undefined): DocumentField[] {
  if (document?.type !== 'file/xds-v1' || document.trashed === true) return [];
  const flag = document.clientData?.[DOCUMENT_PENDING_KEY];
  if (!Array.isArray(flag)) return [];
  const out: DocumentField[] = [];
  if (flag.includes('time') && document.clientData?.hdsTimePrecision == null) out.push('time');
  if (flag.includes('kind')) {
    let kind: { key: string } | null = null;
    try { kind = getModel().documentKinds.forContent(document.content); } catch { /* model not loaded */ }
    if (kind?.key === 'other') out.push('kind');
  }
  return out;
}

/** The fields a proposed document proposes: `kind` with `documentKind`, `time` with `time`. */
export function proposedFieldsOf (pd: { content: Record<string, any> }): DocumentField[] {
  const p = pd.content?.proposal ?? {};
  const out: DocumentField[] = [];
  if (typeof p.time === 'number') out.push('time');
  if (typeof p.documentKind === 'string') out.push('kind');
  return out;
}

export type DocumentProposalRefusal = 'answered' | 'replaced' | 'not-mine' | 'unknown-kind' | 'deprecated-kind' | 'not-a-document' | 'nothing-pending';

/**
 * R9 for a proposed document (4.26.0), before it is shown and before it is applied: not answered nor replaced, the
 * document hers (`identity` not `not-mine`), its kind a non-deprecated kind of the pack, `document` a `file/xds-v1`
 * event, not trashed, with at least one field still pending (her answers to the two document questions count as
 * proposed fields). No engine binding applies. Null when she may confirm it.
 */
export function documentProposalRefusal (
  pd: ProposedDocumentView,
  document: { type?: string; trashed?: boolean; content?: any; clientData?: Record<string, any> } | null | undefined,
  conv?: DocumentConversation
): DocumentProposalRefusal | null {
  if (pd.state === 'replaced') return 'replaced';
  if (pd.state !== 'open' && pd.state !== 'skipped') return 'answered';
  if (conv?.identity === 'not-mine') return 'not-mine';
  const kind = pd.item.content.proposal?.documentKind;
  if (kind != null) {
    const refusal = documentKindRefusal(kind);
    if (refusal != null) return refusal;
  }
  if (document?.type !== 'file/xds-v1' || document.trashed === true) return 'not-a-document';
  const pending = pendingFieldsOf(document);
  const answered = conv?.documentAnswers[pd.candidateId];
  const fields = new Set<DocumentField>([...proposedFieldsOf(pd.item), ...(answered?.documentKind ? ['kind' as const] : []), ...(answered?.date ? ['time' as const] : [])]);
  return pending.some(f => fields.has(f)) ? null : 'nothing-pending';
}

/** What she confirms or corrects for a proposed document: a kind key, a date (`timePrecision` `unknown`: no time). */
export interface DocumentFields { documentKind?: string; time?: number; timePrecision?: string }

/**
 * The `events.update` of the document (CONVERSATION.md § Writing a document's date and kind) for `fields`, applied
 * only where pending: the whole `content` with `class` and `type` from the pack's kind (`codingsFor`), `time`
 * and `clientData.hdsTimePrecision` (with `unknown`, the time stays), and `hdsDocumentPending` reduced (`null` when
 * empty; `events.update` merges `clientData`). Null `update` when nothing is applied.
 */
export function documentUpdateOf (
  document: { type?: string; trashed?: boolean; time?: number; content?: any; clientData?: Record<string, any> },
  fields: DocumentFields
): { update: Record<string, any> | null; applied: DocumentField[] } {
  const pending = pendingFieldsOf(document);
  const applied: DocumentField[] = [];
  const update: Record<string, any> = {};
  const clientData: Record<string, any> = {};
  if (pending.includes('kind') && typeof fields.documentKind === 'string' && documentKindRefusal(fields.documentKind) == null) {
    update.content = { ...document.content, ...getModel().documentKinds.codingsFor(fields.documentKind)! };
    applied.push('kind');
  }
  if (pending.includes('time') && TIME_PRECISIONS.has(fields.timePrecision as string) && (fields.timePrecision === 'unknown' || typeof fields.time === 'number')) {
    if (fields.timePrecision !== 'unknown') update.time = fields.time;
    clientData.hdsTimePrecision = fields.timePrecision;
    applied.push('time');
  }
  if (applied.length === 0) return { update: null, applied };
  const rest = pending.filter(f => !applied.includes(f));
  clientData[DOCUMENT_PENDING_KEY] = rest.length > 0 ? rest : null;
  update.clientData = clientData;
  return { update, applied: (['time', 'kind'] as DocumentField[]).filter(f => applied.includes(f)) };
}

/**
 * The `events.create` params of a document her app adds without its date or kind (DOCUMENTS.md § A document waiting
 * for its date and kind): the fields she gives are written, the others pending. With neither, kind `other`, `time` the
 * moment she adds it (`now`), no `hdsTimePrecision`, `hdsDocumentPending: ['time', 'kind']`. No `creation` (never the
 * upload date). The file is attached by the caller (`createEventWithFile…`).
 */
export function pendingDocumentEvent (params: {
  title: string;
  language?: string;
  streamIds?: string[];
  documentKind?: string;
  time?: number;
  timePrecision?: string;
  now?: number;
}): { streamIds: string[]; type: string; time: number; content: Record<string, any>; clientData: Record<string, any> } {
  const kind = params.documentKind != null && documentKindRefusal(params.documentKind) == null ? params.documentKind : null;
  const dated = params.timePrecision != null && TIME_PRECISIONS.has(params.timePrecision) && (params.timePrecision === 'unknown' || typeof params.time === 'number');
  const codings = getModel().documentKinds.codingsFor(kind ?? 'other');
  if (codings == null) throw new HDSLibError('pendingDocumentEvent: the loaded data model has no document kinds (data-model 4.17.0 or later)');
  const now = params.now ?? Math.floor(Date.now() / 1000);
  const pending: DocumentField[] = [...(dated ? [] : ['time' as const]), ...(kind != null ? [] : ['kind' as const])];
  const clientData: Record<string, any> = {};
  if (dated) clientData.hdsTimePrecision = params.timePrecision;
  if (pending.length > 0) clientData[DOCUMENT_PENDING_KEY] = pending;
  return {
    streamIds: params.streamIds ?? ['documents'],
    type: 'file/xds-v1',
    time: dated && params.timePrecision !== 'unknown' ? params.time! : now,
    content: { ...codings, title: params.title, language: params.language ?? 'und' },
    clientData
  };
}

/**
 * Her own edit of a document's date or kind (her document viewer, 4.26.0): the `events.update` that writes them, and
 * removes each written field from `hdsDocumentPending` (a stale entry too; `null` when none is left), so no contact's
 * proposal overrides it. Unlike `documentUpdateOf`, it writes the fields whether pending or not. Null when `fields`
 * holds nothing to write.
 */
export function documentEditOf (
  document: { content?: any; clientData?: Record<string, any> },
  fields: DocumentFields
): Record<string, any> | null {
  const update: Record<string, any> = {};
  const clientData: Record<string, any> = {};
  const written: DocumentField[] = [];
  if (typeof fields.documentKind === 'string') {
    const refusal = documentKindRefusal(fields.documentKind);
    if (refusal != null) throw new HDSLibError(`documentEditOf: ${fields.documentKind} is ${refusal}`, { reason: refusal });
    update.content = { ...document.content, ...getModel().documentKinds.codingsFor(fields.documentKind)! };
    written.push('kind');
  }
  if (fields.timePrecision != null) {
    if (!TIME_PRECISIONS.has(fields.timePrecision) || (fields.timePrecision !== 'unknown' && typeof fields.time !== 'number')) {
      throw new HDSLibError('documentEditOf: timePrecision day, month, year or unknown, with time unless unknown', { reason: 'invalid-time' });
    }
    if (fields.timePrecision !== 'unknown') update.time = fields.time;
    clientData.hdsTimePrecision = fields.timePrecision;
    written.push('time');
  }
  if (written.length === 0) return null;
  const flag = document.clientData?.[DOCUMENT_PENDING_KEY];
  if (Array.isArray(flag)) {
    const rest = flag.filter((f: unknown) => (f === 'time' || f === 'kind') && !written.includes(f));
    clientData[DOCUMENT_PENDING_KEY] = rest.length > 0 ? rest : null;
  }
  update.clientData = clientData;
  return update;
}

/** A document's values (PROVENANCE.md): read from it (`source`), and already in her record and printed in it (`matched`). */
export interface DocumentValues { source: any[]; matched: any[] }

/**
 * The value events tied to a document, for its view (4.26.0): `source`, the values read from it, from its
 * `hdsDocumentValues` index and from the events whose `clientData.related` names it (an item value, not a
 * conversation item, an alert or another document); `matched`, the values she already had that it prints, from their
 * `hdsPrintedIn`. Dangling ids, trashed events and events the connection cannot read are skipped. Sorted by time.
 */
export async function listDocumentValues (connection: pryv.Connection, documentId: string): Promise<DocumentValues> {
  const isValue = (e: any): boolean => {
    if (e == null || e.trashed === true || e.id === documentId) return false;
    if (e.type === ET_CONVERSATION || e.type === ET_ALERT || e.type === 'file/xds-v1') return false;
    try { return getModel().itemsDefs.forEvent(e, false) != null; } catch { return false; }
  };
  const query = async (path: string): Promise<any[]> =>
    (await bestEffort(async () => await connection.apiOne('events.get', { clientData: [{ path, eq: true }], limit: 1000 } as any, 'events') as any[])) ?? [];
  const source = new Map<string, any>();
  for (const e of await query(`related.${documentId}`)) if (isValue(e)) source.set(e.id, e);
  const doc = await readEvent(connection, documentId).catch(() => null);
  for (const [id, role] of Object.entries(doc?.clientData?.[DOCUMENT_VALUES_KEY] ?? {})) {
    if (role !== 'source' || source.has(id)) continue;
    const e = await readEvent(connection, id).catch(() => null);
    if (isValue(e) && e.clientData?.related?.[documentId] === true) source.set(id, e);
  }
  const matched = (await query(`${PRINTED_IN_KEY}.${documentId}`)).filter(e => isValue(e) && !source.has(e.id));
  const byTime = (a: any, b: any): number => (a.time ?? 0) - (b.time ?? 0);
  return { source: [...source.values()].sort(byTime), matched: matched.sort(byTime) };
}

// ---- writing a value (her app) ---- //

/** The `clientData.sourceKey` of a value written from a proposal: `<engine>:document:<document event id>:<candidateId>`. */
export function sourceKeyOf (engine: string, about: string, candidateId: string): string {
  return `${engine}:document:${about}:${candidateId}`;
}

/**
 * The proposal's clientData keys her app copies onto the value. 4.101.0: `hdsRescaledFrom` too, but apart (in
 * `valueEventOf`): only under the reader's check, and after her `correct` only her figure in the printed unit.
 */
const PROPOSAL_CLIENT_DATA_KEYS = ['hdsRefRange', 'hdsFlag', 'hdsInterpretation', 'hdsComparator', 'hdsTimePrecision'];
const INTERPRETATIONS = new Set(['H', 'L', 'N', 'A', 'HH', 'LL']);

function knownClientDataValue (key: string, value: unknown): boolean {
  if (key === 'hdsInterpretation') return INTERPRETATIONS.has(value as string);
  if (key === 'hdsComparator') return COMPARATORS.has(value as string);
  if (key === 'hdsTimePrecision') return TIME_PRECISIONS.has(value as string);
  return true;
}

/** A correction she made: the value written instead of the proposal's (checked like a proposal, R9). */
export interface ValueCorrection {
  itemKey: string;
  type: string;
  content: unknown;
  /**
   * Replaces the proposal's clientData keys (hdsRefRange, hdsFlag, ...) when given. 4.101.0: `hdsRescaledFrom` only
   * from `correctionInPrintedUnit` (her figure in the printed unit); the proposal's key is never carried over a
   * correction.
   */
  clientData?: Record<string, unknown>;
}

/**
 * The value event her app writes for a proposed value (§ Writing a value): the item's stream, the proposal's (or her
 * correction's) type and content, the time from the proposal or from `date` (her `which-date` answer; `unknown`:
 * no time), the proposal's clientData keys, `related`, `sourceKey`, `hdsSourceAnchor` (with `hdsSourceGrid`, the box of
 * a dated grid, data-model 4.51.0) and `hdsExtraction`. 2.145.0 (data-model 4.101.0): `hdsRescaledFrom`, the proposal's
 * when it passes the reader's check; after her `correct`, only the correction's own key (`correctionInPrintedUnit`: her
 * figure in the printed unit, same item and unit) when it passes the check, else none (a correction on the stored scale,
 * or of the item or type, drops it).
 */
export function valueEventOf (pv: ConversationItem, opts: { correction?: ValueCorrection; date?: AnsweredDate | null; actingAs?: ActingAs; now?: number } = {}): Record<string, any> {
  const c = pv.content;
  const p = c.proposal;
  const source = opts.correction ?? p;
  const itemDef = getModel().itemsDefs.forKey(source.itemKey);
  const clientData: Record<string, any> = {};
  const carried = opts.correction?.clientData ?? p.clientData ?? {};
  // R8: a value this version does not know is read as absent, never written on
  for (const k of PROPOSAL_CLIENT_DATA_KEYS) if (carried[k] != null && knownClientDataValue(k, carried[k])) clientData[k] = carried[k];
  // 4.101.0: the printed figure and unit, only under the reader's check (R9); after her correct, only her figure typed
  // in the printed unit, never the proposal's key
  const rescaled = opts.correction != null
    ? (printedUnitCorrectionHolds(p, opts.correction) ? opts.correction.clientData![RESCALED_FROM_KEY] as RescaledFrom : null)
    : (p.clientData?.[RESCALED_FROM_KEY] != null && rescaledFromHolds(p) ? p.clientData[RESCALED_FROM_KEY] as RescaledFrom : null);
  if (rescaled != null) clientData[RESCALED_FROM_KEY] = { value: rescaled.value, unit: rescaled.unit };
  const event: Record<string, any> = { streamIds: [itemDef!.data.streamId], type: source.type, content: source.content };
  if (p.time != null) {
    event.time = p.time;
    const precision = p.clientData?.hdsTimePrecision;
    if (TIME_PRECISIONS.has(precision)) clientData.hdsTimePrecision = precision;
    else delete clientData.hdsTimePrecision;
  } else if (opts.date != null) {
    if (opts.date.time != null && opts.date.timePrecision !== 'unknown') event.time = opts.date.time;
    clientData.hdsTimePrecision = opts.date.timePrecision;
  }
  clientData.related = { [c.about]: true };
  clientData.sourceKey = sourceKeyOf(c.extraction.engine, c.about, c.candidateId);
  // the anchor is self-contained (PROVENANCE.md, 4.25.0): it names its document even when the contact left it out;
  // one naming another document is dropped, never rewritten (R11)
  if (c.anchor != null && (c.anchor.eventId == null || c.anchor.eventId === c.about)) {
    clientData.hdsSourceAnchor = { ...c.anchor, eventId: c.about };
    // 4.51.0: the box of a dated grid it was read from, only beside its anchor
    const grid = validGrid(c.grid);
    if (grid != null) clientData.hdsSourceGrid = grid;
  }
  // 4.63.0: confirmed in a managed session, `delegate` with the role it declared; `person` is hers only
  clientData.hdsExtraction = { ...c.extraction, confirmedBy: opts.actingAs != null ? 'delegate' : 'person', ...(opts.correction ? { corrected: true } : {}) };
  if (opts.actingAs != null) clientData[CURATION_KEY] = confirmCurationOf(opts.actingAs.role, opts.actingAs.accessId, opts.now);
  event.clientData = clientData;
  return event;
}

/**
 * Who confirms in a managed session (data-model 4.63.0, CONVERSATION.md § A delegate in the conversation): the role the
 * account delegate declared, and the delegate's access id (the written event's `createdBy`).
 */
export interface ActingAs {
  role: ProfessionalRole;
  accessId: string;
}

/**
 * The account delegate acting through this connection (the platform's `access-info.delegation`), or null when it is
 * her own access (or an app's). A connection without `accessInfo` (a test double) is never delegated.
 */
export async function delegatedAccessOf (connection: pryv.Connection): Promise<{ accessId: string; delegate: string | null } | null> {
  if (typeof (connection as any)?.accessInfo !== 'function') return null;
  const info = await connection.accessInfo() as { id?: string; delegation?: { isDelegatedAccess?: boolean; delegate?: { username?: string } } };
  if (info?.delegation?.isDelegatedAccess !== true) return null;
  if (typeof info.id !== 'string') throw new HDSLibError('a delegated access with no id', { reason: 'no-access-id' });
  return { accessId: info.id, delegate: info.delegation.delegate?.username ?? null };
}

/**
 * Whether a delegate can work with this contact on its own (4.63.0): the contact is granted its conversation children
 * (`received` at `contribute`, `sent` at `read`) and reads her documents (its `shared` child at `read`, or every
 * document). Each missing grant is a `consent/scope-update-cmc` only she writes (the platform refuses it from a
 * delegated token): `prepareForDelegates`, in her own session.
 */
export function delegatesReady (rel: ConversationRelationship): boolean {
  const perms = rel?.grantedPermissions ?? [];
  const conv = conversationStreamsOf(perms);
  const level = (id: string | null): string | undefined => perms.find(p => p.streamId === id)?.level;
  return conv.received != null && conv.sent != null && level(conv.received) === 'contribute' && level(conv.sent) === 'read' &&
    (sharesAllDocuments(perms) || shareStreamsOf(perms).shared != null);
}

/**
 * Her one-time step before a delegate works with this contact (4.63.0, "Let my delegates work with {contact}"): the
 * conversation children and the `shared` child, created when missing, granted in one scope update, waited for. With her
 * own token: a delegate's is refused (`owner-grant-required`). Returns null for the scope update when nothing was missing.
 */
export async function prepareForDelegates (
  connection: pryv.Connection,
  rel: ConversationRelationship,
  opts: ScopeChangeOptions = {}
): Promise<{ streams: ConversationStreams; shareStreamId: string | null; scopeUpdate: ScopeChangeResult | null }> {
  if (!rel?.accessId) throw new HDSLibError('prepareForDelegates: the relationship\'s accessId is required');
  if (await delegatedAccessOf(connection) != null) throw new HDSLibError('prepareForDelegates: only the account owner grants this', { reason: 'owner-grant-required' });
  const perms = rel.grantedPermissions ?? [];
  const relationship = relationshipIdOf(rel.accessId);
  const granted = conversationStreamsOf(perms);
  const existing = (await listConversationStreams(connection)).filter(s => s.relationship === relationship);
  const ids: Partial<ConversationStreams> = {};
  for (const direction of ['received', 'sent'] as const) {
    const fromGrant = granted[direction];
    ids[direction] = (fromGrant != null && existing.some(s => s.id === fromGrant)) ? fromGrant : existing.find(s => s.direction === direction)?.id;
    if (ids[direction] == null) {
      await ensureConversationRoot(connection);
      const id = newConversationStreamId();
      await connection.apiOne('streams.create', { id, name: id, parentId: CONVERSATION_ROOT_ID, clientData: { hdsConversationItems: { relationship, direction } } } as any, 'stream');
      ids[direction] = id;
    }
  }
  const streams = ids as ConversationStreams;
  const levels: Record<string, string> = { [streams.received]: 'contribute', [streams.sent]: 'read' };
  let shareStreamId = shareStreamsOf(perms).shared;
  if (shareStreamId == null && !sharesAllDocuments(perms)) {
    shareStreamId = await ensureShareStream(connection, rel as any, 'shared');
    levels[shareStreamId] = 'read';
  }
  const missing = Object.keys(levels).filter(id => !perms.some(p => p.streamId === id && p.level === levels[id]));
  if (missing.length === 0) return { streams, shareStreamId, scopeUpdate: null };
  const scopeUpdate = await shareStreamsAgain(connection, rel, missing, { ...opts, levels, waitForCompletion: true });
  return { streams, shareStreamId, scopeUpdate };
}

/** A dated grid's box `{ row, column }` (integers from 1), or null. */
function validGrid (g: any): { row: number; column: number } | null {
  if (g == null || typeof g !== 'object' || !Number.isInteger(g.row) || !Number.isInteger(g.column) || g.row < 1 || g.column < 1) return null;
  return { row: g.row, column: g.column };
}

/**
 * The box of a dated grid a value was read from (`clientData.hdsSourceGrid`, data-model 4.51.0), or null: none on a value
 * without `hdsSourceAnchor` (it never stands without one) or with a malformed box.
 */
export function sourceGridOf (event: { clientData?: Record<string, any> } | null | undefined): { row: number; column: number } | null {
  if (event?.clientData?.hdsSourceAnchor == null) return null;
  return validGrid(event.clientData.hdsSourceGrid);
}

/** The value already written for `sourceKey` on `streamId` (trashed included, left as it is), or null. */
async function findBySourceKey (connection: pryv.Connection, streamId: string, sourceKey: string, time?: number): Promise<string | null> {
  const params: Record<string, unknown> = { streams: [streamId], state: 'all', limit: 500 };
  if (time != null) { params.fromTime = time - 1; params.toTime = time + 1; }
  const events = await connection.apiOne('events.get', params as any, 'events') as Array<{ id: string; clientData?: any }>;
  return events.find(e => e.clientData?.sourceKey === sourceKey)?.id ?? null;
}

/** Whether the document is a dated grid (4.36.0): a `which-row-date` was asked, so a value's day is its `proposal.time` only. */
export function isDatedGrid (conv: DocumentConversation): boolean {
  return conv.questions.some(q => q.code === QUESTION_CODES.WHICH_ROW_DATE) || conv.proposedValues.some(p => p.item.content.grid != null);
}

/**
 * Whether the document is a table read per column on a picture (4.39.0): a `which-column-date` was asked, or a value names its
 * column, so a value's day is its `proposal.time` only.
 */
export function isTableByColumn (conv: DocumentConversation): boolean {
  return conv.questions.some(q => q.code === QUESTION_CODES.WHICH_COLUMN_DATE) || conv.proposedValues.some(p => p.item.content.column != null);
}

/**
 * Whether the document is dated per page (4.49.0): a `which-page-date` was asked, so a value's day is its `proposal.time`
 * only. (Its values carry an ordinary anchor, so once the questions are deleted at `done` (R10) nothing tells; no
 * `which-date` is asked on such a document, so none dates a value then either.)
 */
export function isDatedPerPage (conv: DocumentConversation): boolean {
  return conv.questions.some(q => q.code === QUESTION_CODES.WHICH_PAGE_DATE);
}

/** The row of a dated grid a proposed value or a `which-row-date` names: `attachmentId|page|row`, or null. */
function gridRowKeyOf (anchor: any, grid: any): string | null {
  return grid != null && Number.isInteger(grid.row) ? [anchor?.attachmentId, anchor?.page, grid.row].join('|') : null;
}

/** The page a `which-page-date` question or a proposed value's anchor names: `attachmentId|page`. */
function pageKeyOf (anchor: any): string {
  return [anchor?.attachmentId, anchor?.page].join('|');
}

// ---- 4.66.0: a dated grid read in one pass (CONVERSATION.md § A dated grid) ---- //

/** Whether a proposed value is an undated value of a dated grid (4.66.0): a box read, its row's day not given yet. */
export function isUndatedGridValue (content: Record<string, any> | null | undefined): boolean {
  return content?.grid != null && content.reason !== REASON_NOT_READ && content.proposal != null && content.proposal.time == null;
}

/** Her `confirm` answers to a `which-row-date` that count (not void, R3: given after the question's last change), their `time`s. */
function confirmedRowDays (conv: DocumentConversation, q: QuestionView): number[] {
  return conv.answers.filter(a => isCountingRowConfirm(q, a)).map(a => a.content.time as number);
}

/** Whether an answer is her `confirm` on a `which-row-date` that counts (not void, R3), with its day. */
function isCountingRowConfirm (q: QuestionView, a: ConversationItem): boolean {
  return a.content.inReplyTo === q.item.id && a.content.action === 'confirm' && !(q.item.modified > a.created) &&
    typeof a.content.time === 'number' && a.content.timePrecision === 'day';
}

const isoDay = (t: number): string => new Date(t * 1000).toISOString().slice(0, 10);
const dayOffset = (day: string, n: number): string => new Date(Date.parse(day + 'T12:00:00Z') + n * DAY * 1000).toISOString().slice(0, 10);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A row's state (4.66.0): `asked` (its question waits, its values undated), `checking` (her day given, the contact has not
 * dated the row yet), `dated` (its values carry their days), `day-not-kept` (the contact handed her day back: the question
 * was rewritten after her `confirm`, or, from a contact before 4.66.0, the row's boxes became `not-read` after it),
 * `set-aside` (she skipped it), `unasked` (no question: nothing to date, or the question is gone after `done`).
 */
export type GridRowState = 'asked' | 'checking' | 'dated' | 'day-not-kept' | 'set-aside' | 'unasked';

export interface GridRow {
  /** `attachmentId|page|row` */
  key: string;
  attachmentId: string | null;
  page: number | null;
  row: number;
  question: QuestionView | null;
  state: GridRowState;
  /** The column of the box her day is asked for. */
  askedColumn: number | null;
  /**
   * The highest column among the row's proposed values (not replaced), any state; and whether a part of that box was read (an
   * `ask` is one, 4.77.0, and so is a stamp the contact proposed, 4.78.0; a stamp it does not propose is not on the wire).
   * 4.93.0: a `not-visible` box is left out of both (it is in `values`, for her app to show that day as not visible).
   */
  lastColumn: number | null;
  lastRead: boolean;
  /** Her day for the asked box (`YYYY-MM-DD`), from her latest `confirm` that counts. */
  day: string | null;
  /** With `day-not-kept`: the day she gave that the contact did not keep. */
  notKeptDay: string | null;
  values: ProposedValueView[];
}

/** The rows of a dated grid (4.66.0), ordered by attachment, page and row; pure, from the conversation only. */
export function gridRows (conv: DocumentConversation): GridRow[] {
  const rows = new Map<string, GridRow>();
  const rowOf = (anchor: any, grid: any): GridRow | null => {
    const key = gridRowKeyOf(anchor, grid);
    if (key == null) return null;
    let r = rows.get(key);
    if (r == null) {
      r = { key, attachmentId: anchor?.attachmentId ?? null, page: anchor?.page ?? null, row: grid.row, question: null, state: 'unasked', askedColumn: null, lastColumn: null, lastRead: false, day: null, notKeptDay: null, values: [] };
      rows.set(key, r);
    }
    return r;
  };
  for (const q of conv.questions) {
    if (q.code !== QUESTION_CODES.WHICH_ROW_DATE) continue;
    const r = rowOf(q.item.content.context?.anchor, q.item.content.context?.grid);
    if (r == null) continue;
    r.question = q;
    r.askedColumn = Number.isInteger(q.item.content.context?.grid?.column) ? q.item.content.context.grid.column : null;
  }
  for (const pv of conv.proposedValues) {
    if (pv.state === 'replaced') continue;
    const r = rowOf(pv.item.content.anchor, pv.item.content.grid);
    if (r != null) r.values.push(pv);
  }
  for (const r of rows.values()) {
    // 4.93.0: a box outside the picture (`not-visible`) is no box of its row: not its last box
    const columns = r.values.filter(v => !isNotVisible(v.item.content)).map(v => v.item.content.grid.column).filter((n: unknown): n is number => Number.isInteger(n));
    r.lastColumn = columns.length === 0 ? null : Math.max(...columns);
    r.lastRead = r.values.some(v => v.item.content.grid.column === r.lastColumn && v.item.content.reason !== REASON_NOT_READ && !isNotVisible(v.item.content));
    const dated = r.values.some(v => typeof v.item.content.proposal?.time === 'number');
    const q = r.question;
    if (q == null) { r.state = dated ? 'dated' : 'unasked'; continue; }
    const days = confirmedRowDays(conv, q);
    if (q.state === 'answered' && days.length > 0) {
      r.day = isoDay(q.answer?.content.time ?? days[days.length - 1]);
      if (dated) r.state = 'dated';
      else if (r.values.some(v => isUndatedGridValue(v.item.content))) r.state = 'checking';
      // a contact before 4.66.0: the row's boxes written `not-read` after her answer. A kept row turns one box at most
      // (its own day in doubt), and keeps it after `done` once its dated values are gone: two or more is a refused row
      else if (r.values.filter(v => v.item.content.reason === REASON_NOT_READ && v.item.created > (q.answer?.created ?? Infinity)).length >= 2) { r.state = 'day-not-kept'; r.notKeptDay = r.day; r.day = null; } else r.state = 'checking';
      continue;
    }
    if (q.state === 'skipped') { r.state = 'set-aside'; continue; }
    const voided = conv.answers.filter(a => a.content.inReplyTo === q.item.id && a.content.action === 'confirm' && q.item.modified > a.created && typeof a.content.time === 'number').at(-1);
    if (voided != null) { r.state = 'day-not-kept'; r.notKeptDay = isoDay(voided.content.time); } else r.state = dated ? 'dated' : 'asked';
  }
  return [...rows.values()].sort((a, b) => String(a.attachmentId).localeCompare(String(b.attachmentId)) || (a.page ?? 0) - (b.page ?? 0) || a.row - b.row);
}

/** The day of a row's box at `column`, from its asked box's day. */
function boxDay (r: GridRow, day: string, column: number): string {
  return dayOffset(day, column - (r.askedColumn ?? 1));
}

/**
 * 4.72.0: a printed day and month more than this many days after her day for the row above's asked box is not pre-filled;
 * 4.73.0: after the day that gives the year, whichever it is (a row before it, or `firstDay`).
 */
const MAX_PRINTED_GAP_DAYS = 100;

/** A `which-row-date`'s `context.printedDate` (4.69.0), null when absent or not a day and month. */
function printedDateOf (q: QuestionView): { dayOfMonth: number; month: number } | null {
  const p = q.item.content.context?.printedDate;
  if (p == null || !Number.isInteger(p.dayOfMonth) || !Number.isInteger(p.month) || p.dayOfMonth < 1 || p.dayOfMonth > 31 || p.month < 1 || p.month > 12) return null;
  return { dayOfMonth: p.dayOfMonth, month: p.month };
}

/** A row's first and last boxes (its asked box and its proposed values), for her day of its asked box. */
function rowSpan (r: GridRow, day: string): [string, string] {
  // 4.93.0: a `not-visible` box is no box of its row (not after today, not part of an overlap)
  const columns = [r.askedColumn ?? 1, ...r.values.filter(v => !isNotVisible(v.item.content)).map(v => v.item.content.grid.column as number)];
  return [boxDay(r, day, Math.min(...columns)), boxDay(r, day, Math.max(...columns))];
}

/**
 * The day of a printed day and month (4.69.0, § A dated grid, "The printed day and month"): the first such date on or after
 * `from` (4.73.0: the day that gives the year, the nearest row before it with a day, else the chart's `firstDay`); null
 * when that day does not exist in the year found (a 29.02 in a year that is not a leap year, a misread 31.02). Never
 * another year, never today's year.
 */
function printedRowDay (p: { dayOfMonth: number; month: number }, from: string): string | null {
  const monthDay = String(p.month).padStart(2, '0') + '-' + String(p.dayOfMonth).padStart(2, '0');
  let year = Number(from.slice(0, 4));
  if (monthDay < from.slice(5)) year++;
  const d = new Date(Date.UTC(year, p.month - 1, p.dayOfMonth));
  if (d.getUTCMonth() !== p.month - 1 || d.getUTCDate() !== p.dayOfMonth) return null;
  return String(year).padStart(4, '0') + '-' + monthDay;
}

/**
 * The day to pre-fill in each open `which-row-date` (4.66.0, § A row's pre-filled day), by question id: the day after the
 * last box of the row above, at the asked box; `firstDay` (`YYYY-MM-DD`, the day of column 1 that her app was given for
 * the chart) for the first asked row of the first page. Only when the row above, on the same attachment and page, has her
 * `confirm` that counts and was kept (`checking` or `dated`), its last box has a part that was read, and the row would not
 * end after `today` (its asked box when it has no proposed value); never the day that was not kept. A pre-filled day is
 * never an answer: she saves it (4.73.0, R3: her app never sends a `which-row-date` `confirm` by itself, whatever gave
 * the day). With `answered` (2.102.0), also an answered row (`checking` or `dated`) none of whose values is confirmed or
 * written, when the rule now gives another day than hers (the row above changed): her app may then offer the new day for
 * her to save, never send it by itself; a row with a written value keeps its day.
 *
 * 2.106.0 (4.69.0, "The printed day and month"): a question with `context.printedDate` is pre-filled from it instead, and
 * only from it (it wins over the row above and over `firstDay`): its day and month in the year of the first such date on
 * or after her day for the row above's asked box (same attachment and page, her `confirm` that counts and was kept), else
 * (2.107.1) on or after `firstDay`; nothing when that day does not exist in that year, or when it is the day that was not
 * kept. No other year is ever inferred.
 *
 * 2.107.0 (4.72.0, never a day her app would refuse): nothing is pre-filled from it either when, with that day, a box of
 * the row (its asked box or one with a proposed value) would fall after `today`, the row would overlap the nearest row
 * above or below that has her day (same attachment and page), or the date is more than 100 days after her day for the row
 * above's asked box. No other year is tried, and the day after the row above is not pre-filled in its place: the
 * question stays asked. Every day returned, printed or deduced, is one `rowDayRefusal` accepts.
 *
 * 2.107.1 (never today's year): with no kept row above, the year of a printed day and month comes from `firstDay`: the
 * first such date on or after it, and only when within 366 days of it (then the same drops). Without `firstDay`, nothing
 * is pre-filled from the printed date. Before, the latest such date not after `today` gave an older chart this year's dates.
 *
 * 2.108.0 (4.73.0, the year never from today): the year of a printed day and month comes from the nearest row before it
 * that has a day, on the same attachment, the rows in order (page, then row), whichever its page: her day when its
 * `confirm` counts and was kept, else the day pre-filled for it in this same pass (printed or deduced); a row with no day
 * is passed over. With no such row, from `firstDay`, on the attachment of the first asked row only; else nothing. The 100
 * days apply to whichever day gives the year, and the row must start after the last box of the row that gives it (its
 * asked box and its proposed values). After a drop, no other year and no row further up.
 *
 * 2.108.1: the first asked row, the one `firstDay` pre-fills and whose attachment `firstDay` gives the year on, is the
 * first asked row of page 1, the rows in order (page, then row) whatever their attachment (on one row of two attachments,
 * the attachment id decides). When page 1 of no attachment has an asked row, `firstDay` gives nothing.
 */
export function suggestedRowDays (conv: DocumentConversation, opts: { today: string; firstDay?: string | null; answered?: boolean }): Record<string, string> {
  const out: Record<string, string> = {};
  const rows = gridRows(conv);
  // 2.108.1: the first asked row of the first page, the rows taken in order (page, then row) whatever their attachment
  // (before, the first asked row of the attachment whose id sorts first, on whichever page); none when page 1 has none
  const first = rows.filter(r => r.question != null).sort((a, b) => (a.page ?? 1) - (b.page ?? 1) || a.row - b.row)
    .find(r => (r.page ?? 1) === 1);
  const firstDay = opts.firstDay != null && ISO_DAY.test(opts.firstDay) ? opts.firstDay : null;
  // `answered` (2.102.0): also an answered row none of whose values is written, when the rule now gives another day (the row
  // above changed); a row with a written value keeps its day
  const resuggest = (r: GridRow): boolean => opts.answered === true && (r.state === 'checking' || r.state === 'dated') &&
    !r.values.some(v => v.writtenEventId != null || v.state === 'confirmed' || v.state === 'corrected');
  const kept = (x: GridRow): boolean => (x.state === 'checking' || x.state === 'dated') && x.day != null;
  // 4.73.0: per attachment, the nearest row so far that has a day (hers, else pre-filled in this pass), and that day
  const lastWithDay = new Map<string, { row: GridRow; day: string }>();
  const suggest = (r: GridRow): string | null => {
    if (r.question == null || r.askedColumn == null) return null;
    if (r.state !== 'asked' && r.state !== 'day-not-kept' && !resuggest(r)) return null;
    const above = rows.find(x => x.attachmentId === r.attachmentId && x.page === r.page && x.row === r.row - 1);
    const printed = printedDateOf(r.question as QuestionView);
    let day: string | null = null;
    if (printed != null) {
      // 4.69.0: the printed day and month; it wins over the deduction. 4.73.0: the year from the nearest row before it that
      // has a day (same attachment, whichever its page), else firstDay on the first asked row's attachment; never today's
      const prior = lastWithDay.get(String(r.attachmentId));
      const anchor = prior?.day ?? (r.attachmentId === first?.attachmentId ? firstDay : null);
      if (anchor == null) return null;
      day = printedRowDay(printed, anchor);
      if (day == null || day === r.notKeptDay) return null;
      // 4.72.0, 4.73.0: a row is one cycle: a date more than 100 days after the day that gives the year is misread
      if (Date.parse(day + 'T12:00:00Z') - Date.parse(anchor + 'T12:00:00Z') > MAX_PRINTED_GAP_DAYS * DAY * 1000) return null;
      // 4.73.0: the row starts after the last box of the row that gives the year
      if (prior != null && rowSpan(r, day)[0] <= rowSpan(prior.row, prior.day)[1]) return null;
    } else {
      if (r === first && firstDay != null) day = dayOffset(firstDay, r.askedColumn - 1);
      else {
        if (above == null || !kept(above) || above.day == null || above.lastColumn == null || !above.lastRead) return null;
        day = dayOffset(boxDay(above, above.day, above.lastColumn), 1 + r.askedColumn - 1);
      }
      if (day == null || !ISO_DAY.test(day) || day === r.notKeptDay || boxDay(r, day, r.lastColumn ?? r.askedColumn) > opts.today) return null;
    }
    // an answered row: only when the rule gives another day than hers
    if (r.state !== 'asked' && r.state !== 'day-not-kept' && day === r.day) return null;
    // 4.72.0: never a day her app would refuse (a box after today, a row overlapping the nearest dated row above or below)
    if (dayRefusal(conv, (r.question as QuestionView).item.id, day, opts.today, true) != null) return null;
    return day;
  };
  for (const r of rows) {
    const day = suggest(r);
    if (day != null) out[(r.question as QuestionView).item.id] = day;
    // her day gives the year to the rows after it, else the day pre-filled now (an answered row re-suggested: still hers)
    const has = kept(r) ? r.day as string : day;
    if (has != null) lastWithDay.set(String(r.attachmentId), { row: r, day: has });
  }
  return out;
}

export type RowDayRefusal = 'unknown-question' | 'invalid-day' | 'after-today' | 'overlaps-row-above' | 'overlaps-row-below';

/**
 * Why a day for a `which-row-date` would not be kept (4.66.0), null when it can be sent: a day that is not `YYYY-MM-DD`, a
 * box of the row after `today`, or a row that does not start after the nearest dated row above it starts, or a nearest dated
 * row below it that does not start after it starts (same attachment and page; a row's start is the day of its column 1).
 * Her app says so before sending; the contact checks again, with the dates written on the row, which only it sees.
 *
 * B-2026-12-02-17: rows may overlap on paper (a chart row run on past the next row's first days). Before, a row that did not
 * start after the row above ends, or end before the row below starts, was refused here; now the contact judges such an
 * overlap from the rows' written dates, and hands the day back when they do not back it. The pre-fill of `suggestedRowDays`
 * still never offers a day that overlaps a neighbour (4.72.0).
 */
export function rowDayRefusal (conv: DocumentConversation, questionId: string, day: string, today: string): RowDayRefusal | null {
  return dayRefusal(conv, questionId, day, today, false);
}

/**
 * `rowDayRefusal`; with `strict` (the pre-fill, 4.72.0), a row that does not start after the nearest dated row above it ends,
 * or end before the nearest dated row below it starts, is refused too.
 */
function dayRefusal (conv: DocumentConversation, questionId: string, day: string, today: string, strict: boolean): RowDayRefusal | null {
  const rows = gridRows(conv);
  const r = rows.find(x => x.question?.item.id === questionId);
  if (r == null || r.askedColumn == null) return 'unknown-question';
  if (typeof day !== 'string' || !ISO_DAY.test(day) || Number.isNaN(Date.parse(day + 'T12:00:00Z'))) return 'invalid-day';
  const [from, to] = rowSpan(r, day);
  if (to > today) return 'after-today';
  // 2.108.0: a dated row's span is its asked box and its proposed values, as the row's own (before, its values only)
  const span = (x: GridRow): [string, string] | null => x.day == null || x.askedColumn == null ? null : rowSpan(x, x.day);
  const same = rows.filter(x => x !== r && x.attachmentId === r.attachmentId && x.page === r.page && (x.state === 'checking' || x.state === 'dated'));
  const above = same.filter(x => x.row < r.row).at(-1);
  const below = same.find(x => x.row > r.row);
  // B-2026-12-02-17: a row's start, the day of its column 1
  const start = (x: GridRow, d: string): string => boxDay(x, d, 1);
  const a = above == null ? null : span(above);
  if (above != null && a != null && (strict ? from <= a[1] : start(r, day) <= start(above, above.day as string))) return 'overlaps-row-above';
  const b = below == null ? null : span(below);
  if (below != null && b != null && (strict ? to >= b[0] : start(below, below.day as string) <= start(r, day))) return 'overlaps-row-below';
  return null;
}

/** The `which-date` answer that dates a proposed value without `proposal.time`; never one on a dated grid, a table read per column or a document dated per page. */
export function answeredDateOf (conv: DocumentConversation, candidateId: string): AnsweredDate | null {
  if (isDatedGrid(conv) || isTableByColumn(conv) || isDatedPerPage(conv)) return null;
  return conv.candidateDates[candidateId] ?? conv.documentDate;
}

export interface Decision {
  candidateId: string;
  action: 'confirm' | 'correct';
  /** With `correct`: the value as she corrected it. */
  correction?: ValueCorrection;
}

export interface AnswerWritten {
  answerEventId: string;
  alertEventId: string;
  action: AnswerAction;
  written: Array<{ candidateId: string; eventId: string }>;
}

/**
 * `ask-not-alone` (2.121.0, data-model 4.77.0): an `ask` among decisions of another box or another kind. 2.122.0 (4.78.0):
 * `stamp-not-shown`, a stamp the caller did not name in `stampsShown`; `not-whole-box`, a confirm of a box asked
 * `stamp-differs` that does not name every open part of it.
 */
export type AcceptRefusal = ProposalRefusal | 'unknown-candidate' | 'changed-since-shown' | 'not-mine' | 'identity-not-confirmed' | 'no-date' | 'no-correction' | 'ask-not-alone' | 'stamp-not-shown' | 'not-whole-box' | 'stream-unavailable';

/**
 * Her app writes the values she confirmed or corrected (§ Writing a value, R3, R9), then the answers, then their
 * alerts, 20 decisions at a time. For each batch: the document's items read again; a candidate is refused when it
 * changed since `shownAt` (Unix seconds, when the cards were shown), when an `is-this-yours` question is not confirmed
 * (or answered `not-mine`), when it has no date (its `proposal.time` or a `which-date` answer), or when R9 refuses it
 * (or the correction); each accepted value is looked up by `sourceKey` and written only when missing; one answer
 * carries the batch's confirmations (`inReplyTo` the first), each correction its own; each answer's alert on the
 * relationship's collectors stream. Refused candidates are returned, the others written. A value whose stream she does not
 * have (an opt-in item she never turned on) or her app may not write is refused `stream-unavailable` alone (2.127.0,
 * B-2026-12-11-19: it used to stop the call, and every call after it, at that value). Any other failure throws with
 * `reason: 'write-failed'`: the values already written are answered (so `not-mine` still deletes them), and calling
 * again finds them answered and writes the rest, none twice (`sourceKey`). A failed alert leaves its answer written: the
 * rest goes on, then it throws `alert-not-posted`, whose `innerObject` carries `answers`, `refused` and `notPosted` (the
 * answers to post again with `postConversationAlert`).
 *
 * An `ask` (2.121.0, data-model 4.77.0) is written only when every decision is an `ask` of its one box (outside a grid,
 * exactly one), with its `proposal`: her answer on its own card. Among other decisions each `ask` is refused
 * `ask-not-alone` and the rest is written; without `proposal` it is refused `no-proposal`.
 *
 * A box's stamp (2.122.0, data-model 4.78.0) is written only when the caller names it in `stampsShown`: the stamps her app
 * showed her, each with its colour and its box's crop, in the act this call answers. Any other is refused `stamp-not-shown`
 * (a row's or a day's confirm of the codes never covers one) and the rest is written. A box asked `stamp-differs` is
 * confirmed whole: confirm decisions that leave one of its open parts out are refused `not-whole-box` (all its decisions).
 *
 * In a managed session (data-model 4.63.0, the connection is an account delegate's), `actingAs.role` is required: each
 * value is written `confirmedBy: 'delegate'` with `hdsCuration` `confirm` (the role, the delegate's access id); without
 * a role it throws `managed-session` and writes nothing. `actingAs` on her own access throws `not-delegated`: nobody
 * but her is stamped `person`, and she is never stamped `delegate`.
 */
export async function acceptProposedValues (
  connection: pryv.Connection,
  rel: ConversationRelationship,
  params: { about: string; decisions: Decision[]; shownAt: number; engines: readonly string[]; note?: string; actingAs?: { role: ProfessionalRole }; stampsShown?: readonly string[] }
): Promise<{ answers: AnswerWritten[]; refused: Array<{ candidateId: string; reason: AcceptRefusal }> }> {
  const { streams, collectorStreamId } = await personSide(connection, rel, 'acceptProposedValues');
  if (typeof params?.shownAt !== 'number') throw new HDSLibError('acceptProposedValues: shownAt is required');
  const delegated = await delegatedAccessOf(connection);
  if (delegated != null && params.actingAs == null) throw new HDSLibError('acceptProposedValues: a delegate confirms only with a declared role', { reason: 'managed-session' });
  if (delegated == null && params.actingAs != null) throw new HDSLibError('acceptProposedValues: actingAs on an access that is not a delegate\'s', { reason: 'not-delegated' });
  if (params.actingAs != null && !(PROFESSIONAL_ROLES as readonly string[]).includes(params.actingAs.role)) {
    throw new HDSLibError(`acceptProposedValues: unknown role ${params.actingAs.role}`, { reason: 'invalid-role' });
  }
  const actingAs: ActingAs | undefined = delegated != null && params.actingAs != null ? { role: params.actingAs.role, accessId: delegated.accessId } : undefined;
  let decisions = [...(params.decisions ?? [])];
  const read = async (): Promise<DocumentConversation> => conversationOf(await listConversationItems(connection, streams, { about: params.about }), params.about);
  let conv = await read();
  const refused: Array<{ candidateId: string; reason: AcceptRefusal }> = [];
  // 4.78.0: a stamp is confirmed or corrected only from an act that showed it
  const unseen = new Set(stampsNotShown(conv, decisions.map(d => d.candidateId), params.stampsShown));
  for (const d of decisions) if (unseen.has(d.candidateId)) refused.push({ candidateId: d.candidateId, reason: 'stamp-not-shown' });
  decisions = decisions.filter(d => !unseen.has(d.candidateId));
  // 4.77.0: an `ask` is confirmed with the asks of its own box only, never in a batch: mixed with anything else, the asks
  // are refused (`ask-not-alone`) and the rest is written
  const asks = decisions.filter(d => { const pv = conv.proposedValues.find(p => p.candidateId === d.candidateId); return pv != null && isAsk(pv.item.content); });
  const askAllowed = new Set<string>();
  if (asks.length > 0) {
    const confirms = decisions.filter(d => d.action === 'confirm').map(d => d.candidateId);
    const alone = askCoverRefusal(conv, decisions.map(d => d.candidateId)) === 'ask-not-alone';
    // 4.78.0: a box asked stamp-differs is confirmed whole
    const whole = alone || confirms.length === 0 || askCoverRefusal(conv, confirms, { action: 'confirm' }) !== 'not-whole-box';
    if (alone || !whole) {
      for (const d of asks) refused.push({ candidateId: d.candidateId, reason: alone ? 'ask-not-alone' : 'not-whole-box' });
      decisions = decisions.filter(d => !asks.includes(d));
    } else for (const d of asks) askAllowed.add(d.candidateId);
  }
  // a candidate already skipped or marked a duplicate may be confirmed: first, because once the open ones are answered
  // the contact may settle the document and delete the rest between two batches (R10)
  const settled = new Set(conv.proposedValues.filter(p => p.state === 'skipped' || p.state === 'duplicate').map(p => p.candidateId));
  if (decisions.length > ACCEPT_BATCH) decisions.sort((a, b) => Number(settled.has(b.candidateId)) - Number(settled.has(a.candidateId)));
  const answers: AnswerWritten[] = [];
  const written = new Map<string, string>();
  const notPosted: string[] = [];
  // 4.26.0: the document lists the values written from it (best effort, after the answers)
  const finish = async (): Promise<void> => {
    const earlier = conv.answers.flatMap(a => (a.content.written ?? []).map((w: any) => w?.eventId)).filter((id: unknown): id is string => typeof id === 'string');
    await indexDocumentValues(connection, params.about, [...written.values()], { written: earlier });
  };
  for (let start = 0; start < decisions.length; start += ACCEPT_BATCH) {
    // R3: what an answer covers is read again just before writing
    if (start > 0) {
      try {
        conv = await read();
      } catch (e) {
        await finish();
        throw writeFailed(written, e);
      }
    }
    const accepted: AcceptedDecision[] = [];
    for (const decision of decisions.slice(start, start + ACCEPT_BATCH)) {
      const reason = acceptRefusal(conv, decision, { ...params, actingAs, ask: askAllowed.has(decision.candidateId) });
      if (typeof reason === 'string') refused.push({ candidateId: decision.candidateId, reason });
      else accepted.push(reason);
    }
    const done: AcceptedDecision[] = [];
    let failure: unknown = null;
    for (const a of accepted) {
      try {
        const found = await findBySourceKey(connection, a.event.streamIds[0], a.event.clientData.sourceKey, a.event.time);
        written.set(a.pv.candidateId, found ?? (await connection.apiOne('events.create', a.event as any, 'event') as { id: string }).id);
        done.push(a);
      } catch (e) {
        // 2.127.0: a stream she does not have (an opt-in item she never turned on, e.g. fertility-sexual-activity) or her app
        // may not write refuses that value alone; the rest of the batch, and every batch after it, is written
        if (STREAM_UNAVAILABLE.has(pryvErrorCode(e) ?? '')) {
          refused.push({ candidateId: a.pv.candidateId, reason: 'stream-unavailable' });
          continue;
        }
        failure = e;
        break;
      }
    }
    // the values of this batch are answered even when it stopped: one that no answer lists would stay after `not-mine`
    for (const g of answerGroups(done)) {
      const w = g.pvs.map(pv => ({ candidateId: pv.candidateId, eventId: written.get(pv.candidateId)! }));
      const content: Record<string, any> = { kind: 'answer', inReplyTo: g.pvs[0].item.id, about: params.about, action: g.action, candidateIds: g.pvs.map(p => p.candidateId), written: w };
      if (answers.length === 0 && params.note != null) content.note = params.note;
      try {
        answers.push({ ...await writeAnswer(connection, streams.sent, collectorStreamId, content, g.pvs[0].item, conv), action: g.action, written: w });
      } catch (e) {
        const inner = (e as any)?.innerObject;
        if (inner?.reason !== 'alert-not-posted') {
          await finish();
          throw written.size > 0 ? writeFailed(written, failure ?? e) : e;
        }
        // the answer is written: the rest goes on, and what was not announced is told at the end
        notPosted.push(inner.answerEventId);
        answers.push({ answerEventId: inner.answerEventId, alertEventId: '', action: g.action, written: w });
      }
    }
    if (failure != null) {
      await finish();
      throw writeFailed(written, failure);
    }
  }
  await finish();
  if (notPosted.length > 0) {
    throw new HDSLibError('an answer was written, its alert was not posted', { reason: 'alert-not-posted', answerEventId: notPosted[0], notPosted, answers, refused });
  }
  return { answers, refused };
}

/** Values written and answered together: a failure leaves at most one batch's values behind an answer not written. */
const ACCEPT_BATCH = 20;

/** (2.127.0) The platform's answers that concern one value's stream only: that value is refused `stream-unavailable`. */
const STREAM_UNAVAILABLE = new Set(['unknown-referenced-resource', 'forbidden']);

type AcceptedDecision = { pv: ProposedValueView; decision: Decision; event: Record<string, any> };

function writeFailed (written: Map<string, string>, error: unknown): HDSLibError {
  return new HDSLibError('acceptProposedValues: a value was not written', { reason: 'write-failed', written: Object.fromEntries(written), error });
}

/** One answer for the batch's confirmations (`inReplyTo` the first), each correction its own. */
function answerGroups (done: AcceptedDecision[]): Array<{ action: 'confirm' | 'correct'; pvs: ProposedValueView[] }> {
  const confirms = done.filter(a => a.decision.action === 'confirm').map(a => a.pv);
  return [
    ...(confirms.length > 0 ? [{ action: 'confirm' as const, pvs: confirms }] : []),
    ...done.filter(a => a.decision.action === 'correct').map(a => ({ action: 'correct' as const, pvs: [a.pv] }))
  ];
}

function acceptRefusal (
  conv: DocumentConversation,
  decision: Decision,
  params: { shownAt: number; engines: readonly string[]; actingAs?: ActingAs; ask?: boolean }
): AcceptRefusal | AcceptedDecision {
  const pv = conv.proposedValues.find(p => p.candidateId === decision.candidateId);
  if (pv == null) return 'unknown-candidate';
  if (pv.item.modified > params.shownAt) return 'changed-since-shown';
  if (conv.identity === 'not-mine') return 'not-mine';
  if (conv.identity === 'open') return 'identity-not-confirmed';
  const refusal = proposalRefusal(pv, params.engines, { ask: params.ask === true });
  if (refusal != null) return refusal;
  if (decision.action === 'correct') {
    if (decision.correction == null) return 'no-correction';
    const issue = checkValueProposal(decision.correction);
    if (issue != null) return issue;
    const comparator = decision.correction.clientData?.hdsComparator;
    if (comparator != null && !COMPARATORS.has(comparator as string)) return 'comparator';
    // 4.101.0: a key on her correction is her figure in the printed unit, and passes the check
    if (decision.correction.clientData?.[RESCALED_FROM_KEY] != null && !printedUnitCorrectionHolds(pv.item.content.proposal, decision.correction)) return 'rescaled-from';
  }
  const date = answeredDateOf(conv, pv.candidateId);
  if (pv.item.content.proposal.time == null && date == null) return 'no-date';
  return { pv, decision, event: valueEventOf(pv.item, { correction: decision.action === 'correct' ? decision.correction : undefined, date, actingAs: params.actingAs }) };
}

/**
 * Answer one question (her tap, or her app on a profile match with `basis`): `choose` (+ `option`), `confirm` on
 * `which-date` (+ `timePrecision`, `time` unless `unknown`), `confirm` or `not-mine` on `is-this-yours`, `skip` on
 * any. Refused when the question, or the proposed value it is about, changed since `shownAt`. An answer to a question
 * writes no value; after `not-mine` the values written from the document are deleted (R3), returned in
 * `deletedValueIds`, before the alert is posted (so a failed alert never leaves them). A delegate's `not-mine` once a
 * value of the document is written throws `delegate-not-mine` and writes nothing (4.63.0: a third party never removes
 * her values).
 */
export async function answerQuestion (
  connection: pryv.Connection,
  rel: ConversationRelationship,
  params: { questionId: string; action: AnswerAction; option?: string; time?: number; timePrecision?: string; basis?: 'profile-match'; shownAt: number; note?: string }
): Promise<AnswerWritten & { deletedValueIds: string[] }> {
  const { streams, collectorStreamId } = await personSide(connection, rel, 'answerQuestion');
  if (typeof params?.shownAt !== 'number') throw new HDSLibError('answerQuestion: shownAt is required');
  const question = await receivedItem(connection, streams, params.questionId, 'question', 'answerQuestion');
  const conv = conversationOf(await listConversationItems(connection, streams, { about: question.about }), question.about);
  const current = conv.questions.find(q => q.item.id === question.id)?.item ?? question;
  const cid = question.content.candidateId;
  const about = (conv.proposedValues.find(p => p.candidateId === cid) ?? conv.proposedDocuments.find(p => p.candidateId === cid))?.item;
  if (current.modified > params.shownAt || (about != null && about.modified > params.shownAt)) {
    throw new HDSLibError('answerQuestion: the question changed since it was shown', { reason: 'changed-since-shown' });
  }
  if (params.action === 'not-mine' && writtenValueIdsOf(conv).length > 0 && await delegatedAccessOf(connection) != null) {
    throw new HDSLibError('answerQuestion: a delegate does not answer not-mine once values are written', { reason: 'delegate-not-mine' });
  }
  const content: Record<string, any> = { kind: 'answer', inReplyTo: question.id, about: question.about, action: params.action };
  if (cid != null) content.candidateIds = [cid];
  for (const k of ['option', 'time', 'timePrecision', 'basis', 'note'] as const) if (params[k] != null) content[k] = params[k];
  const answerEventId = await writeAnswerEvent(connection, streams.sent, content, current, conv);
  let deletedValueIds: string[] = [];
  if (params.action === 'not-mine') deletedValueIds = await deleteWrittenValues(connection, conv);
  const { alertEventId } = await announceAnswer(connection, collectorStreamId, answerEventId, content);
  return { answerEventId, alertEventId, action: params.action, written: [], deletedValueIds };
}

/**
 * Answer proposed values without writing one: `skip`, `request-item` (a kept-aside or unmapped one) or `duplicate`.
 * One answer, `inReplyTo` the first candidate. With `shownAt`, refused when one of them changed since it was shown.
 *
 * Over `ANSWER_MAX` candidates (2.115.0; the contract's limit): one answer for each `ANSWER_MAX`, in order, her `note` on the first,
 * the items read again before each (one the contact deleted meanwhile is left out); the first is returned, the others in `more`.
 * **Never half written in silence (2.115.1):** a batch that fails stops the run and rejects, `innerObject.reason` `partly-answered`
 * (when an earlier batch was written; the first batch's own failure is thrown as it is), with `answered` (each answer written and its
 * `candidateIds`), `left` (the candidates not answered) and `cause`. **Calling again with the same candidates is safe:** those
 * already answered with this action are left out, the rest is answered; nothing left: the last answer is returned. An alert that could not be
 * posted does not stop the run: `alert-not-posted` at the end, with `answers` and `notPosted` (to post again), as `acceptProposedValues`.
 */
export async function answerProposedValues (
  connection: pryv.Connection,
  rel: ConversationRelationship,
  params: { about: string; candidateIds: string[]; action: 'skip' | 'request-item' | 'duplicate'; shownAt?: number; basis?: 'existing-value' | 'handed-over' | 'handed-over-corrected'; note?: string }
): Promise<AnswerWritten & { more?: AnswerWritten[] }> {
  const { streams, collectorStreamId } = await personSide(connection, rel, 'answerProposedValues');
  const read = async (): Promise<DocumentConversation> => conversationOf(await listConversationItems(connection, streams, { about: params.about }), params.about);
  let conv = await read();
  const changed = (ids: readonly string[]): boolean => params.shownAt != null && conv.proposedValues.some(p => ids.includes(p.candidateId) && p.item.modified > params.shownAt!);
  const answerOne = async (candidateIds: string[], target: ConversationItem, note: string | undefined): Promise<AnswerWritten> => {
    const content: Record<string, any> = { kind: 'answer', inReplyTo: target.id, about: params.about, action: params.action, candidateIds };
    if (params.basis != null) content.basis = params.basis;
    if (note != null) content.note = note;
    return { ...await writeAnswer(connection, streams.sent, collectorStreamId, content, target, conv), action: params.action, written: [] };
  };
  const first = conv.proposedValues.find(p => p.candidateId === params.candidateIds?.[0]);
  const wanted = params.candidateIds ?? [];
  if (wanted.length <= ANSWER_MAX) {
    if (first == null) throw new HDSLibError('answerProposedValues: unknown candidate', { reason: 'unknown-candidate' });
    if (changed(wanted)) throw new HDSLibError('answerProposedValues: a proposed value changed since it was shown', { reason: 'changed-since-shown' });
    return await answerOne([...wanted], first.item, params.note);
  }

  if (changed(wanted)) throw new HDSLibError('answerProposedValues: a proposed value changed since it was shown', { reason: 'changed-since-shown' });
  // a run stopped before: what it answered (the latest answer that counts, with this action) is not answered again
  const doneBy = (id: string): ConversationItem | undefined => {
    const pv = conv.proposedValues.find(p => p.candidateId === id);
    if (pv == null || pv.state !== ANSWERED_STATE[params.action]) return undefined;
    // 4.87.0: with its basis too (a plain skip is not a hand-over's)
    return [...conv.answers].reverse().find(a => a.content.action === params.action && (a.content.basis ?? null) === (params.basis ?? null) && (a.content.candidateIds ?? []).includes(id));
  };
  const present = (id: string): boolean => conv.proposedValues.some(p => p.candidateId === id);
  const todo = wanted.filter(id => present(id) && doneBy(id) == null);
  if (todo.length === 0) {
    const last = wanted.map(doneBy).find(a => a != null);
    if (last == null) throw new HDSLibError('answerProposedValues: unknown candidate', { reason: 'unknown-candidate' });
    return { answerEventId: last.id, alertEventId: '', action: params.action, written: [] };
  }
  const noted = params.note != null && !conv.answers.some(a => a.content.note === params.note && wanted.some(id => (a.content.candidateIds ?? []).includes(id)));
  const answers: AnswerWritten[] = [];
  const answered: Array<{ answerEventId: string; candidateIds: string[] }> = [];
  const notPosted: string[] = [];
  for (let start = 0; start < todo.length; start += ANSWER_MAX) {
    let ids = todo.slice(start, start + ANSWER_MAX);
    try {
      // R3: what an answer covers is read again just before it is written
      if (start > 0) conv = await read();
      ids = ids.filter(present);
      if (ids.length === 0) continue;
      if (changed(ids)) throw new HDSLibError('answerProposedValues: a proposed value changed since it was shown', { reason: 'changed-since-shown' });
      const a = await answerOne(ids, conv.proposedValues.find(p => p.candidateId === ids[0])!.item, start === 0 && noted ? params.note : undefined);
      answers.push(a);
      answered.push({ answerEventId: a.answerEventId, candidateIds: ids });
    } catch (e) {
      const inner = (e as any)?.innerObject;
      if (inner?.reason === 'alert-not-posted') {
        // the answer is written: the rest goes on, and what was not announced is told at the end
        notPosted.push(inner.answerEventId);
        answers.push({ answerEventId: inner.answerEventId, alertEventId: '', action: params.action, written: [] });
        answered.push({ answerEventId: inner.answerEventId, candidateIds: ids });
        continue;
      }
      if (answered.length === 0) throw e;
      const told = new Set(answered.flatMap(x => x.candidateIds));
      throw new HDSLibError(`answerProposedValues: ${answered.length} of ${Math.ceil(todo.length / ANSWER_MAX)} answers written, then: ${(e as Error)?.message ?? 'failed'}`,
        { reason: 'partly-answered', answered, left: todo.filter(id => !told.has(id)), notPosted, cause: inner?.reason ?? pryvErrorCode(e) ?? 'failed', causeError: e });
    }
  }
  if (notPosted.length > 0) throw new HDSLibError('an answer was written, its alert was not posted', { reason: 'alert-not-posted', answerEventId: notPosted[0], notPosted, answers });
  if (answers.length === 0) throw new HDSLibError('answerProposedValues: unknown candidate', { reason: 'unknown-candidate' });
  return { ...answers[0], ...(answers.length > 1 ? { more: answers.slice(1) } : {}) };
}

/** The most candidates one answer covers (`message/hds-conversation-v1`, `answer.candidateIds`). */
export const ANSWER_MAX = 200;
const ANSWERED_STATE = { skip: 'skipped', duplicate: 'duplicate', 'request-item': 'requested' } as const;

/**
 * R3, the answer her app gives without a tap: `confirm` with `basis: profile-match` on the document's open
 * `is-this-yours` question when `profileMatch` holds, at most one automatic answer per document. Returns null when
 * nothing was answered. Pass her other names in `profile.otherNames` (4.47.0, `otherNamesOf`): the answer is the same
 * whichever name matched, and nothing of them reaches the contact.
 */
export async function autoConfirmIdentity (
  connection: pryv.Connection,
  rel: ConversationRelationship,
  params: { about: string; profile: ProfileForMatch }
): Promise<AnswerWritten | null> {
  const { streams } = await personSide(connection, rel, 'autoConfirmIdentity');
  const conv = conversationOf(await listConversationItems(connection, streams, { about: params.about }), params.about);
  if (conv.answers.some(a => a.content.basis === BASES.PROFILE_MATCH)) return null;
  const q = conv.questions.find(x => x.code === QUESTION_CODES.IS_THIS_YOURS && x.state === 'open');
  if (q == null || !profileMatch(q.item.content.context?.identity, params.profile)) return null;
  const res = await answerQuestion(connection, rel, { questionId: q.item.id, action: 'confirm', basis: 'profile-match', shownAt: q.item.modified });
  return { answerEventId: res.answerEventId, alertEventId: res.alertEventId, action: res.action, written: [] };
}

// ---- R3, `basis: existing-value`: a value she already has (CONVERSATION.md § A value she already has) ---- //

const HOUR = 3600;
const DAY = 24 * HOUR;
const utcDay = (t: number): string => new Date(t * 1000).toISOString().slice(0, 10);
const dayStart = (day: string): number => Date.parse(day + 'T00:00:00Z') / 1000;

/** The day D a proposed value is compared on: its `proposal.time` at `day` precision, or her `which-date` answer at `day`. */
function comparedDay (pv: ProposedValueView, conv: DocumentConversation): string | null {
  const p = pv.item.content.proposal;
  if (typeof p?.time === 'number') return p.clientData?.hdsTimePrecision === 'day' ? utcDay(p.time) : null;
  const date = answeredDateOf(conv, pv.candidateId);
  return date?.timePrecision === 'day' && typeof date.time === 'number' ? utcDay(date.time) : null;
}

/** Her event lies on day D: at `day` precision on that UTC day; with an exact time, while D runs in some zone (or in its own). */
export function onComparedDay (e: { time: number; clientData?: Record<string, any> }, day: string): boolean {
  const precision = e.clientData?.hdsTimePrecision;
  if (precision === 'day') return utcDay(e.time) === day;
  if (precision != null && precision !== 'minute') return false;
  const zone = e.clientData?.hdsTimeZone;
  if (typeof zone === 'string') {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(e.time * 1000)) === day;
    } catch { /* an unknown zone: the window below */ }
  }
  const start = dayStart(day);
  return e.time >= start - 14 * HOUR && e.time < start + DAY + 12 * HOUR;
}

/** `printed.value` as a plain number with one decimal separator (comma or point) and its last digit's half unit; else null. */
function printedNumber (value: unknown): { n: number; halfUnit: number } | null {
  if (typeof value !== 'string') return null;
  const m = /^\s*([+-]?\d+)(?:[.,](\d+))?\s*$/.exec(value);
  if (m == null) return null;
  const decimals = m[2]?.length ?? 0;
  return { n: Number(m[1] + (m[2] != null ? '.' + m[2] : '')), halfUnit: 0.5 * 10 ** -decimals };
}

const sig12 = (n: number): number => Number(n.toPrecision(12));
const same = (a: unknown, b: unknown): boolean => (a ?? null) === (b ?? null);

/** JSON of a value with its keys in order, undefined ones left out. */
function orderedJson (v: any): string {
  if (Array.isArray(v)) return '[' + v.map(orderedJson).join(',') + ']';
  if (v != null && typeof v === 'object') {
    return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + orderedJson(v[k])).join(',') + '}';
  }
  return JSON.stringify(v) ?? 'null';
}

/** A reading that says something: a text or a number, an object or an array that is not empty. */
function isReading (v: unknown): boolean {
  if (typeof v === 'string') return v.trim() !== '';
  if (typeof v === 'number') return Number.isFinite(v);
  return v != null && typeof v === 'object' && Object.keys(v).length > 0;
}

/**
 * What a convertible content (cervical fluid, mood) says: its method, what was read and its annotations (a Creighton
 * frequency), and any other field it carries. Only its vectors and its engine and model versions are left out: derived,
 * a newer converter writes other ones for the same reading. Null when it has no method or no reading to compare on (the
 * whole content is then compared).
 */
function convertibleReading (itemKey: unknown, content: any): string | null {
  if (typeof itemKey !== 'string') return null;
  let type: unknown;
  try { type = getModel().itemsDefs.forKey(itemKey, false)?.data.type; } catch { return null; }
  const source = content?.source;
  // `_raw`: the vectors are the reading
  if (type !== 'convertible' || typeof source?.key !== 'string' || source.key === '_raw' || !isReading(source.sourceData)) return null;
  const { vectors: _vectors, source: _source, ...others } = content;
  const { engineVersion: _engine, modelVersion: _model, annotations, ...reading } = source;
  const noted = annotations != null && Object.keys(annotations).length > 0 ? annotations : null;
  return orderedJson([reading, noted, others]);
}

/**
 * Her event holds the proposed value: same type and content (of a convertible item: same method, reading and
 * annotations), a converted other type within the printed tolerance, or the same coded result.
 */
export function holdsProposedValue (e: { type: string; content?: any; clientData?: Record<string, any> }, pv: ConversationItem): boolean {
  const p = pv.content.proposal;
  if (e.type === p.type) {
    if (p.type === 'lab-result/coded-v1') {
      const codes = (c: any): string[] => (c?.analyte?.codes ?? []).map((x: any) => `${x?.system}|${x?.code}`);
      if (!codes(p.content).some(k => codes(e.content).includes(k))) return false;
      if (typeof p.content?.value === 'number' && typeof e.content?.value === 'number') {
        return sig12(p.content.value) === sig12(e.content.value) && same(p.content.unit, e.content.unit) && same(p.content.comparator, e.content.comparator);
      }
      return typeof p.content?.valueText === 'string' && p.content.valueText === e.content?.valueText;
    }
    if (typeof p.content === 'number' && typeof e.content === 'number') {
      return sig12(p.content) === sig12(e.content) && same(p.clientData?.hdsComparator, e.clientData?.hdsComparator);
    }
    const mine = convertibleReading(p.itemKey, e.content);
    if (mine != null && mine === convertibleReading(p.itemKey, p.content)) return true;
    // 4.36.0: an item without content (activity/plain): null equals absent
    return JSON.stringify(p.content ?? null) === JSON.stringify(e.content ?? null);
  }
  // another type of the same item: converted into the proposal's unit, within half the last printed digit (scaled)
  const printed = printedNumber(pv.content.printed?.value);
  if (printed == null || printed.n === 0 || typeof p.content !== 'number' || typeof e.content !== 'number') return false;
  if (!same(p.clientData?.hdsComparator, e.clientData?.hdsComparator)) return false;
  for (const system of ['metric', 'imperial'] as const) {
    const converted = getModel().conversions.convert(e.type, e.content, system);
    if (converted == null || converted.targetEventType !== p.type) continue;
    // the conversion rounds to 2 decimals: allow for it too
    const tolerance = printed.halfUnit * Math.abs(p.content / printed.n) + 0.005;
    return Math.abs(converted.value - p.content) <= tolerance;
  }
  return false;
}

/**
 * R3, the answer her app gives without a tap: `duplicate` with `basis: existing-value` on the document's proposed
 * values already in her record (CONVERSATION.md § A value she already has). For any contact's proposals, only those
 * she could confirm (`proposalRefusal` null for `engines`), and only while no `is-this-yours` is open or `not-mine`.
 * Her events: on the item's stream, of one of its types, not written from this document by any engine, on day D,
 * holding the value; one event per candidate over the document (candidates already answered keep theirs), an event
 * fitting several going to its own UTC day first, then the nearest, then the first candidate. One answer for the run
 * (one for each `ANSWER_MAX` values, 2.115.0), `inReplyTo` the first matched. Null when nothing matched.
 */
export async function autoMarkDuplicates (
  connection: pryv.Connection,
  rel: ConversationRelationship,
  params: { about: string; engines: readonly string[] }
): Promise<(AnswerWritten & { candidateIds: string[]; matchedEventIds: string[] }) | null> {
  const { streams } = await personSide(connection, rel, 'autoMarkDuplicates');
  const conv = conversationOf(await listConversationItems(connection, streams, { about: params.about }), params.about);
  if (conv.identity === 'open' || conv.identity === 'not-mine') return null;
  const settled = new Set(conv.answers.filter(a => a.content.basis === BASES.EXISTING_VALUE).flatMap(a => a.content.candidateIds ?? []));
  const prior = conv.proposedValues.filter(p => settled.has(p.candidateId));
  const open = conv.proposedValues.filter(p => p.state === 'open' && proposalRefusal(p, params.engines) == null);
  const all = [...prior.map(pv => ({ pv, prior: true })), ...open.map(pv => ({ pv, prior: false }))]
    .map(c => ({ ...c, day: comparedDay(c.pv, conv) }))
    .filter((c): c is { pv: ProposedValueView; prior: boolean; day: string } => c.day != null);
  if (!all.some(c => !c.prior)) return null;
  const marker = `:document:${params.about}:`;
  const cache = await herEventsByDay(connection, all.flatMap(c => {
    const streamId = getModel().itemsDefs.forKey(c.pv.item.content.proposal.itemKey, false)?.data.streamId;
    return streamId != null ? [{ streamId, day: c.day }] : [];
  }));
  const pairs: Array<{ c: number; event: string; own: number; distance: number }> = [];
  for (const [i, c] of all.entries()) {
    const itemDef = getModel().itemsDefs.forKey(c.pv.item.content.proposal.itemKey, false);
    if (itemDef == null) continue;
    const key = itemDef.data.streamId + '|' + c.day;
    for (const e of cache.get(key)!) {
      if (e.trashed === true || !itemDef.eventTypes.includes(e.type)) continue;
      if (typeof e.clientData?.sourceKey === 'string' && e.clientData.sourceKey.includes(marker)) continue;
      if (!onComparedDay(e, c.day) || !holdsProposedValue(e, c.pv.item)) continue;
      pairs.push({ c: i, event: e.id, own: utcDay(e.time) === c.day ? 0 : 1, distance: Math.abs(e.time - (dayStart(c.day) + 12 * HOUR)) });
    }
  }
  // one for one: earlier answers keep their events, then the own day first, the nearest, the first candidate
  pairs.sort((a, b) => Number(all[b.c].prior) - Number(all[a.c].prior) || a.own - b.own || a.distance - b.distance || a.c - b.c);
  const takenEvents = new Set<string>();
  const eventOf = new Map<number, string>();
  for (const p of pairs) {
    if (takenEvents.has(p.event) || eventOf.has(p.c)) continue;
    takenEvents.add(p.event);
    eventOf.set(p.c, p.event);
  }
  const fresh = [...eventOf.keys()].filter(i => !all[i].prior).sort((a, b) => a - b);
  const matched = fresh.map(i => all[i].pv);
  if (matched.length === 0) return null;
  const candidateIds = matched.map(p => p.candidateId);
  const shownAt = Math.max(...matched.map(p => p.item.modified));
  const res = await answerProposedValues(connection, rel, { about: params.about, candidateIds, action: 'duplicate', basis: BASES.EXISTING_VALUE, shownAt });
  // 4.26.0: each matched event of hers names the document in hdsPrintedIn (best effort, after the answer)
  const matchedEventIds = fresh.map(i => eventOf.get(i)!);
  await markPrintedIn(connection, params.about, matchedEventIds);
  return { ...res, candidateIds, matchedEventIds };
}

/**
 * R3, `not-mine` after values were written: every value listed in the document's answers' `written`, deleted; then
 * (4.26.0, best effort) their entries in the document's `hdsDocumentValues`, and the document in the `hdsPrintedIn` of
 * her events.
 */
/** The value events written from the document, from its answers' `written` (what `not-mine` deletes). */
export function writtenValueIdsOf (conv: DocumentConversation): string[] {
  return [...new Set(conv.answers.flatMap(a => (a.content.written ?? []).map((w: any) => w?.eventId)).filter((id: unknown): id is string => typeof id === 'string'))];
}

async function deleteWrittenValues (connection: pryv.Connection, conv: DocumentConversation): Promise<string[]> {
  const ids = writtenValueIdsOf(conv);
  for (const id of ids) await deleteTwice(connection, 'events.delete', { id });
  await bestEffort(async () => {
    await oneAtATime(connection, conv.about, async () => {
      const doc = await readEvent(connection, conv.about);
      const index = doc?.clientData?.[DOCUMENT_VALUES_KEY];
      if (index != null && typeof index === 'object') {
        const kept = Object.fromEntries(Object.entries(index).filter(([id]) => !ids.includes(id)));
        await connection.apiOne('events.update', { id: conv.about, update: { clientData: { [DOCUMENT_VALUES_KEY]: Object.keys(kept).length > 0 ? kept : null } } } as any, 'event');
      }
    });
  });
  await bestEffort(async () => {
    const printed = await connection.apiOne('events.get', { clientData: [{ path: `${PRINTED_IN_KEY}.${conv.about}`, eq: true }], limit: 1000 } as any, 'events') as any[];
    for (const e of printed ?? []) {
      const { [conv.about]: _gone, ...rest } = e.clientData?.[PRINTED_IN_KEY] ?? {};
      await connection.apiOne('events.update', { id: e.id, update: { clientData: { [PRINTED_IN_KEY]: Object.keys(rest).length > 0 ? rest : null } } } as any, 'event');
    }
  });
  return ids;
}

/** Her events on a stream, every page; none when she has no such stream yet (an item never used has none: nothing is there). */
async function eventsOnStream (connection: pryv.Connection, params: Record<string, unknown>): Promise<any[]> {
  try {
    return await readAllPages(connection, params);
  } catch (e) {
    if (pryvErrorCode(e) === 'unknown-referenced-resource') return [];
    throw e;
  }
}

/** Days of one stream at most this far apart are read in one range (2.110.0). */
const DAYS_IN_ONE_READ = 7;

/**
 * Her events around each (stream, day) as `autoMarkDuplicates` compares them: by `streamId|day`, those of the stream
 * whose time lies in [day − 14 h, day + 36 h] (the day in any zone). 2.110.0: the days of a stream at most a week apart
 * are read in one range, every page, the ranges together; before, one read per day, the newest 500 of it.
 */
async function herEventsByDay (connection: pryv.Connection, lookups: Array<{ streamId: string; day: string }>): Promise<Map<string, any[]>> {
  const daysOf = new Map<string, Set<string>>();
  for (const { streamId, day } of lookups) {
    if (!daysOf.has(streamId)) daysOf.set(streamId, new Set());
    daysOf.get(streamId)!.add(day);
  }
  const ranges: Array<{ streamId: string; days: string[] }> = [];
  for (const [streamId, days] of daysOf) {
    for (const day of [...days].sort()) {
      const last = ranges.at(-1);
      if (last?.streamId === streamId && dayStart(day) - dayStart(last.days.at(-1)!) <= DAYS_IN_ONE_READ * DAY) last.days.push(day);
      else ranges.push({ streamId, days: [day] });
    }
  }
  const from = (day: string): number => dayStart(day) - 14 * HOUR;
  const to = (day: string): number => dayStart(day) + DAY + 12 * HOUR;
  const out = new Map<string, any[]>();
  await inBatches(ranges, PARALLEL_READS, async ({ streamId, days }) => {
    const events = await eventsOnStream(connection, { streams: [streamId], fromTime: from(days[0]), toTime: to(days.at(-1)!) });
    for (const day of days) out.set(streamId + '|' + day, events.filter(e => typeof e?.time === 'number' && e.time >= from(day) && e.time <= to(day)));
  });
  return out;
}

/** A document with this many index entries at most has them all checked at a write; a longer one, a few each time. */
const INDEX_CHECKED = 20;
const INDEX_WINDOW = 5;
/** The longest an index write waits for the one before it: one that never ends holds up no other. */
const INDEX_WAIT_MS = 10_000;

const indexQueues = new WeakMap<object, Map<string, Promise<unknown>>>();
const indexCursors = new WeakMap<object, Map<string, string>>();

/**
 * A few ids of a list, the next ones at each write: it goes on after the last one it gave (per connection, `key`),
 * round and round, so each one gets its turn while the list grows. All of them when they are few.
 */
function nextOf (connection: pryv.Connection, key: string, list: string[], size: number): string[] {
  if (list.length <= size) return list;
  const cursors = indexCursors.get(connection) ?? new Map<string, string>();
  indexCursors.set(connection, cursors);
  const sorted = [...list].sort();
  const last = cursors.get(key);
  const at = last == null ? Math.floor(Math.random() * sorted.length) : sorted.findIndex(id => id > last);
  const start = at === -1 ? 0 : at;
  const given = Array.from({ length: size }, (_, i) => sorted[(start + i) % sorted.length]);
  cursors.set(key, given[given.length - 1]);
  return given;
}

/**
 * The writes of one document's index one after the other (each reads it, then writes it whole): two taps lose nothing.
 * Only within this connection: another tab or device can still lose an entry, restored by a later write. Not nested on
 * one document.
 */
async function oneAtATime<T> (connection: pryv.Connection, about: string, fn: () => Promise<T>, waitMs = INDEX_WAIT_MS): Promise<T> {
  const queues = indexQueues.get(connection) ?? new Map<string, Promise<unknown>>();
  indexQueues.set(connection, queues);
  const before = queues.get(about);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const turn = before == null
    ? Promise.resolve()
    : Promise.race([before, new Promise<void>(resolve => { timer = setTimeout(resolve, waitMs); })]).finally(() => clearTimeout(timer));
  const run = turn.then(fn, fn);
  const settled = run.catch(() => undefined);
  queues.set(about, settled);
  try {
    return await run;
  } finally {
    if (queues.get(about) === settled) queues.delete(about);
  }
}

/**
 * 4.26.0, after the answer and best effort: the values her app wrote from the document, added to its
 * `clientData.hdsDocumentValues` as `source` (PROVENANCE.md), the whole object written after a fresh read. `written`:
 * the values of the document's earlier answers, of which a missing one is restored when its event is still there
 * (CONVERSATION.md § The document lists them). Dangling entries (deleted, trashed) are dropped: all of them on an index
 * of up to 20 entries, 5 in turn on a longer one, so the cost of a write does not grow with the document. Returns the
 * index written, or null when nothing was.
 */
export async function indexDocumentValues (
  connection: pryv.Connection,
  about: string,
  eventIds: string[],
  opts: { written?: string[]; waitMs?: number } = {}
): Promise<Record<string, string> | null> {
  if (eventIds.length === 0) return null;
  return await bestEffort(async () => await oneAtATime(connection, about, async () => {
    const doc = await readEvent(connection, about);
    if (doc?.type !== 'file/xds-v1') return null;
    const index: Record<string, string> = { ...(doc.clientData?.[DOCUMENT_VALUES_KEY] ?? {}) };
    const gone = async (id: string): Promise<boolean> => {
      const e = await readEvent(connection, id);
      return e == null || e.trashed === true;
    };
    const known = Object.keys(index).filter(id => !eventIds.includes(id));
    const checked = known.length <= INDEX_CHECKED ? known : nextOf(connection, about + '|known', known, INDEX_WINDOW);
    for (const id of checked) if (await gone(id)) delete index[id];
    // a value an answer lists that the index lost (a write that failed, or two at once): back, if it is still there
    const missing = [...new Set(opts.written ?? [])].filter(id => index[id] == null && !eventIds.includes(id) && !known.includes(id));
    for (const id of nextOf(connection, about + '|missing', missing, INDEX_WINDOW)) if (!await gone(id)) index[id] = 'source';
    for (const id of eventIds) index[id] = 'source';
    await connection.apiOne('events.update', { id: about, update: { clientData: { [DOCUMENT_VALUES_KEY]: index } } } as any, 'event');
    return index;
  }, opts.waitMs));
}

/**
 * 4.26.0, best effort: the document added to the `clientData.hdsPrintedIn` of her events an automatic `duplicate`
 * matched (PROVENANCE.md): found in the document, not read from it. Nothing is written on the document.
 */
export async function markPrintedIn (connection: pryv.Connection, about: string, eventIds: string[]): Promise<string[]> {
  const done: string[] = [];
  for (const id of eventIds) {
    await bestEffort(async () => {
      const e = await readEvent(connection, id);
      // 4.64.0: never the document the value is related to (a contact's checked add she applied names it)
      if (e == null || e.trashed === true || e.clientData?.[PRINTED_IN_KEY]?.[about] === true || e.clientData?.related?.[about] === true) return;
      await connection.apiOne('events.update', { id, update: { clientData: { [PRINTED_IN_KEY]: { ...(e.clientData?.[PRINTED_IN_KEY] ?? {}), [about]: true } } } } as any, 'event');
      done.push(id);
    });
  }
  return done;
}

/**
 * Her app confirms (or corrects) a proposed document (CONVERSATION.md § Writing a document's date and kind, 4.26.0):
 * the conversation and the document read again; refused when the proposal or a question about it changed since
 * `shownAt`, or by `documentProposalRefusal`; each field from her `correction`, else the proposal, else her answers to
 * the two document questions; applied only where still pending (one `events.update`); then the answer, `applied`
 * listing the fields, and its alert. When nothing is applied: `nothing-pending`, except on a retry after the update
 * went through (the document already holds every field), which writes the answer. With `file`, a document whose kind was
 * applied is then filed under the kind's stream (`documents.ts` `fileDocument`; `filed` is that stream, null when it
 * was not): the app passes it only once she was told who will newly read it.
 */
export async function acceptProposedDocument (
  connection: pryv.Connection,
  rel: ConversationRelationship,
  params: { about: string; candidateId: string; correction?: DocumentFields; shownAt: number; note?: string; file?: boolean }
): Promise<AnswerWritten & { applied: DocumentField[]; filed: string | null }> {
  const { streams, collectorStreamId } = await personSide(connection, rel, 'acceptProposedDocument');
  if (typeof params?.shownAt !== 'number') throw new HDSLibError('acceptProposedDocument: shownAt is required');
  const conv = conversationOf(await listConversationItems(connection, streams, { about: params.about }), params.about);
  const pd = conv.proposedDocuments.find(p => p.candidateId === params.candidateId);
  if (pd == null) throw new HDSLibError('acceptProposedDocument: unknown candidate', { reason: 'unknown-candidate' });
  const asked = conv.questions.filter(q => DOCUMENT_CODES.has(q.code) && q.item.content.candidateId === pd.candidateId);
  if (pd.item.modified > params.shownAt || asked.some(q => q.item.modified > params.shownAt)) {
    throw new HDSLibError('acceptProposedDocument: the proposal changed since it was shown', { reason: 'changed-since-shown' });
  }
  const document = await readEvent(connection, params.about);
  const fields = documentFieldsOf(pd, conv, params.correction);
  const refusal = documentProposalRefusal(pd, document, conv);
  let applied: DocumentField[] = [];
  if (refusal === 'nothing-pending' && document != null && holdsDocumentFields(document, fields)) {
    applied = proposedOrAnswered(fields); // a retry: the update went through, the answer did not
  } else if (refusal != null) {
    throw new HDSLibError('acceptProposedDocument: ' + refusal, { reason: refusal });
  } else {
    const { update, applied: written } = documentUpdateOf(document!, fields);
    if (update == null) throw new HDSLibError('acceptProposedDocument: nothing to apply', { reason: 'nothing-pending' });
    await connection.apiOne('events.update', { id: params.about, update } as any, 'event');
    applied = written;
  }
  let filed: string | null = null;
  if (params.file === true && applied.includes('kind') && typeof fields.documentKind === 'string') {
    const target = getModel().documentKinds.streamFor(fields.documentKind);
    // best effort: a document that could not be filed stays where it is, read by no one new
    if (target !== DOCUMENTS_STREAM_ID) {
      await bestEffort(async () => { await fileDocument(connection, params.about, target); });
      // re-read: a `concurrent-update` is thrown after the filing write, which may hold
      const after = await bestEffort(async () => await readEvent(connection, params.about));
      if (after?.streamIds?.includes(target)) filed = target;
    }
  }
  const action = params.correction != null ? 'correct' : 'confirm';
  const content: Record<string, any> = { kind: 'answer', inReplyTo: pd.item.id, about: params.about, action, candidateIds: [pd.candidateId], applied };
  if (params.note != null) content.note = params.note;
  return { ...await writeAnswer(connection, streams.sent, collectorStreamId, content, pd.item, conv), action, written: [], applied, filed };
}

/**
 * Her tapped `skip` on a proposed document ("Later"), or her comment alone on it (`note`: a `skip` with a note, with
 * every effect of a skip). Refused when the proposal changed since `shownAt`. It writes nothing on the document; the
 * proposal stays and she may confirm it later.
 */
export async function skipProposedDocument (
  connection: pryv.Connection,
  rel: ConversationRelationship,
  params: { about: string; candidateId: string; shownAt?: number; note?: string }
): Promise<AnswerWritten> {
  const { streams, collectorStreamId } = await personSide(connection, rel, 'skipProposedDocument');
  const conv = conversationOf(await listConversationItems(connection, streams, { about: params.about }), params.about);
  const pd = conv.proposedDocuments.find(p => p.candidateId === params.candidateId);
  if (pd == null) throw new HDSLibError('skipProposedDocument: unknown candidate', { reason: 'unknown-candidate' });
  if (params.shownAt != null && pd.item.modified > params.shownAt) {
    throw new HDSLibError('skipProposedDocument: the proposal changed since it was shown', { reason: 'changed-since-shown' });
  }
  const content: Record<string, any> = { kind: 'answer', inReplyTo: pd.item.id, about: params.about, action: 'skip', candidateIds: [pd.candidateId] };
  if (params.note != null) content.note = params.note;
  return { ...await writeAnswer(connection, streams.sent, collectorStreamId, content, pd.item, conv), action: 'skip', written: [] };
}

/**
 * R3, the answer her app gives without a tap (4.26.0): `skip` with `basis: not-pending` on each open proposed
 * document none of whose fields is pending on the document any more (she set them, or confirmed another contact's).
 * Returns the answers written.
 */
export async function autoSettleProposedDocuments (
  connection: pryv.Connection,
  rel: ConversationRelationship,
  params: { about: string }
): Promise<AnswerWritten[]> {
  const { streams, collectorStreamId } = await personSide(connection, rel, 'autoSettleProposedDocuments');
  const conv = conversationOf(await listConversationItems(connection, streams, { about: params.about }), params.about);
  const open = conv.proposedDocuments.filter(p => p.state === 'open');
  if (open.length === 0) return [];
  const document = await readEvent(connection, params.about);
  const out: AnswerWritten[] = [];
  for (const pd of open) {
    if (documentProposalRefusal(pd, document, conv) !== 'nothing-pending') continue;
    const content = { kind: 'answer', inReplyTo: pd.item.id, about: params.about, action: 'skip', candidateIds: [pd.candidateId], basis: BASES.NOT_PENDING };
    out.push({ ...await writeAnswer(connection, streams.sent, collectorStreamId, content, pd.item, conv), action: 'skip', written: [] });
  }
  return out;
}

/** The fields to apply for a proposed document: her correction, else the proposal, else her answers to its questions. */
function documentFieldsOf (pd: ProposedDocumentView, conv: DocumentConversation, correction?: DocumentFields): DocumentFields {
  const p = pd.item.content.proposal ?? {};
  const answered = conv.documentAnswers[pd.candidateId] ?? {};
  const out: DocumentFields = {};
  const kind = correction?.documentKind ?? p.documentKind ?? answered.documentKind;
  if (kind != null) out.documentKind = kind;
  if (correction?.timePrecision != null) { out.time = correction.time; out.timePrecision = correction.timePrecision; } else if (typeof p.time === 'number') { out.time = p.time; out.timePrecision = p.timePrecision; } else if (answered.date != null) { out.time = answered.date.time; out.timePrecision = answered.date.timePrecision; }
  return out;
}

function proposedOrAnswered (fields: DocumentFields): DocumentField[] {
  return (['time', 'kind'] as DocumentField[]).filter(f => f === 'time' ? fields.timePrecision != null : fields.documentKind != null);
}

/** The document already holds every field of `fields` (the update of a confirmation went through). */
function holdsDocumentFields (document: { time?: number; content?: any; clientData?: Record<string, any> }, fields: DocumentFields): boolean {
  const wanted = proposedOrAnswered(fields);
  if (wanted.length === 0) return false;
  if (wanted.includes('kind')) {
    let kind: { key: string } | null = null;
    try { kind = getModel().documentKinds.forContent(document.content); } catch { /* model not loaded */ }
    if (kind?.key !== fields.documentKind) return false;
  }
  if (wanted.includes('time')) {
    if (document.clientData?.hdsTimePrecision !== fields.timePrecision) return false;
    if (fields.timePrecision !== 'unknown' && document.time !== fields.time) return false;
  }
  return true;
}

// ---- 4.26.0: her note (CONVERSATION.md § Her note) ---- //

/**
 * The answers whose `note` her app removes now: once a `done` of the contact (`done`: the latest one, `latestDoneOf`) is
 * later than the answer, whatever status follows that `done` (a document shared again, on hold for days); or 24 h after
 * the answer when the work is done now (`current`: the latest status, `taskStatusOf`; left out, `done` is taken as the
 * latest), when she answered `not-mine`, or when the document was unshared (`unshared`). An answer written while the work
 * is in progress again waits for the next `done`.
 *
 * A final `error` ends the work as a `done` does (B-2026-11-25-2): an `error` still the latest status 24 h after it was
 * sent (a retry would have posted a later status), then each answer's own 24 h. A later status supersedes it.
 */
export function notesToRemove (
  conv: DocumentConversation,
  done: ConversationAlert | null,
  opts: { now?: number; unshared?: boolean; current?: ConversationAlert | null } = {}
): ConversationItem[] {
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const doneAt = done?.hds?.status === 'done' ? done.time : null;
  const current = opts.current === undefined ? done : opts.current;
  const idle = current?.hds?.status === 'done' || (current?.hds?.status === 'error' && now - current.time >= DAY);
  return conv.answers.filter(a => {
    if (typeof a.content.note !== 'string') return false;
    if (doneAt != null && doneAt > a.created) return true;
    return now - a.created >= DAY && (idle || conv.identity === 'not-mine' || opts.unshared === true);
  });
}

/**
 * Remove `note` from her answers about a document when `notesToRemove` says so (an `events.update` of the answer,
 * writing nothing else). Returns the answer ids updated.
 */
export async function removeNotes (
  connection: pryv.Connection,
  rel: ConversationRelationship,
  params: { about: string; now?: number; unshared?: boolean }
): Promise<string[]> {
  const { streams, collectorStreamId } = await personSide(connection, rel, 'removeNotes');
  const conv = conversationOf(await listConversationItems(connection, streams, { about: params.about }), params.about);
  if (!conv.answers.some(a => typeof a.content.note === 'string')) return [];
  const alerts = await listConversationAlerts(connection, collectorStreamId);
  const out: string[] = [];
  for (const a of notesToRemove(conv, latestDoneOf(alerts, params.about), { ...params, current: taskStatusOf(alerts, params.about) })) {
    const { note: _note, ...content } = a.content;
    await connection.apiOne('events.update', { id: a.id, update: { content } } as any, 'event');
    out.push(a.id);
  }
  return out;
}

async function readEvent (connection: pryv.Connection, id: string): Promise<any | null> {
  try {
    return await connection.apiOne('events.getOne', { id } as any, 'event');
  } catch (e) {
    if (pryvErrorCode(e) === 'unknown-resource') return null;
    throw e;
  }
}

async function bestEffort<T> (fn: () => Promise<T>): Promise<T | null> {
  try { return await fn(); } catch { return null; }
}

async function personSide (connection: pryv.Connection, rel: ConversationRelationship, fn: string): Promise<{ streams: ConversationStreams; collectorStreamId: string }> {
  if (!rel?.accessId) throw new HDSLibError(`${fn}: the relationship's accessId is required`);
  if (!rel.localCollectorStreamId) throw new HDSLibError(`${fn}: the relationship has no collectors stream (no system channel)`, { reason: 'no-collector-stream' });
  const streams = await conversationStreamsFor(connection, rel.accessId);
  if (streams == null) throw new HDSLibError(`${fn}: the relationship has no conversation children`, { reason: 'no-conversation' });
  return { streams, collectorStreamId: rel.localCollectorStreamId };
}

/** R11: a pointer resolves only on the relationship's `received` child, to the expected kind. */
async function receivedItem (connection: pryv.Connection, streams: ConversationStreams, eventId: string, kind: ConversationItemKind, fn: string): Promise<ConversationItem> {
  let event: any = null;
  try {
    event = await connection.apiOne('events.getOne', { id: eventId }, 'event');
  } catch (e) {
    if (pryvErrorCode(e) !== 'unknown-resource') throw e;
  }
  const item = parseConversationItems(event ? [event] : [], streams)[0];
  if (item == null || item.direction !== 'received' || item.kind !== kind) throw new HDSLibError(`${fn}: no ${kind} ${eventId} in this conversation`, { reason: 'not-in-conversation', eventId });
  return item;
}

async function writeAnswer (
  connection: pryv.Connection,
  sentStreamId: string,
  collectorStreamId: string,
  content: Record<string, any>,
  target: ConversationItem,
  conv: DocumentConversation
): Promise<{ answerEventId: string; alertEventId: string }> {
  const answerEventId = await writeAnswerEvent(connection, sentStreamId, content, target, conv);
  return { answerEventId, ...await announceAnswer(connection, collectorStreamId, answerEventId, content) };
}

/** The answer event on the `sent` child, checked first, with `related` mirroring every id it names (R1). */
async function writeAnswerEvent (
  connection: pryv.Connection,
  sentStreamId: string,
  content: Record<string, any>,
  target: ConversationItem,
  conv: DocumentConversation
): Promise<string> {
  const issues = checkAnswerFor(content, target, conv);
  if (issues.length > 0) throw new HDSLibError('invalid answer: ' + issues.join('; '), { reason: 'invalid-answer', issues });
  const related: Record<string, boolean> = { [content.about]: true, [content.inReplyTo]: true };
  for (const w of content.written ?? []) related[w.eventId] = true;
  const answer = await connection.apiOne('events.create', { streamIds: [sentStreamId], type: ET_CONVERSATION, content, clientData: { related } } as any, 'event') as { id: string };
  return answer.id;
}

async function announceAnswer (connection: pryv.Connection, collectorStreamId: string, answerEventId: string, content: Record<string, any>): Promise<{ alertEventId: string }> {
  try {
    return await postConversationAlert(connection, collectorStreamId, { kind: 'answer', eventId: answerEventId, inReplyTo: content.inReplyTo, about: content.about });
  } catch (e) {
    // written, not announced: post the alert again (`postConversationAlert`), never the answer
    throw new HDSLibError('the answer was written, its alert was not posted', { reason: 'alert-not-posted', answerEventId, error: e });
  }
}

// ---- both sides: alerts ---- //

/** Post a conversation alert on the own collectors stream (the plugin delivers it to the peer). `hds` is checked. */
export async function postConversationAlert (connection: pryv.Connection, collectorStreamId: string, hds: Record<string, unknown>): Promise<{ alertEventId: string }> {
  if (!collectorStreamId) throw new HDSLibError('postConversationAlert: collectorStreamId is required', { reason: 'no-collector-stream' });
  const content = buildConversationAlertContent(hds);
  const event = await connection.apiOne('events.create', { streamIds: [collectorStreamId], type: ET_ALERT, content }, 'event') as { id: string };
  return { alertEventId: event.id };
}

/**
 * The conversation alerts on one collectors stream (either side), as `parseConversationAlerts` returns them. 2.111.0:
 * every alert, page after page as `listConversationItems` reads (before: the newest 500 only, so an older `task-status`
 * or notice was silently left out). `limit`: one request of that many, the newest (as before). `fromTime` /
 * `modifiedSince`: only the alerts from that time / changed since (seconds), for a caller that needs the recent ones.
 *
 * 2.120.0: `cache` (`createReadCache`, kept by the caller, e.g. a page that reads again on each alert or on a timer): the
 * first read is whole, the next ones read only the alerts changed, trashed or deleted since (one request when nothing
 * changed), with the same result; every hour, or on `whole: true`, whole again. Not with `limit`, `fromTime` or `modifiedSince`.
 */
export async function listConversationAlerts (
  connection: pryv.Connection,
  collectorStreamId: string,
  opts: { limit?: number; fromTime?: number; modifiedSince?: number } & IncrementalRead = {}
): Promise<ConversationAlert[]> {
  const params: Record<string, unknown> = { streams: [collectorStreamId], types: [ET_ALERT] };
  if (opts.fromTime != null) params.fromTime = opts.fromTime;
  if (opts.modifiedSince != null) params.modifiedSince = opts.modifiedSince;
  const events = opts.limit != null
    ? await connection.apiOne('events.get', { ...params, limit: opts.limit } as any, 'events') as any[]
    : await readAllPages(connection, params, { cache: opts.cache, whole: opts.whole, role: 'signal' });
  return parseConversationAlerts(events);
}

// ---- the contact's side (through its grant on the person's children) ---- //

/**
 * Write one question on the person's `received` child, checked (schema, § Question codes; a `candidateId` must name
 * a proposed value of the same document on that child), with `clientData.related.<about>` (R1). The contact then
 * posts its `question` alert (`postConversationAlert`). Returns the event id. 2.108.0 (4.73.0): a second `is-this-yours`
 * for the document is refused while one exists, answered or not, as a second `which-row-date` for one row is.
 */
export async function writeQuestion (personConnection: pryv.Connection, streams: ConversationStreams, content: Record<string, any>): Promise<string> {
  const issues = checkConversationItem(content);
  if (content?.kind !== 'question') issues.push('writeQuestion: kind must be question');
  if (issues.length === 0) {
    const items = await listConversationItems(personConnection, streams, { about: content.about });
    if (conversationOf(items, content.about).identity === 'not-mine') notMine('writeQuestion');
    const conv = conversationOf(items, content.about);
    if (content.code === QUESTION_CODES.WHICH_DATE && isDatedGrid(conv)) issues.push('question which-date: never on a dated grid');
    if (content.code === QUESTION_CODES.WHICH_DATE && isTableByColumn(conv)) issues.push('question which-date: never on a table read per column');
    if (content.code === QUESTION_CODES.WHICH_DATE && isDatedPerPage(conv)) issues.push('question which-date: never on a document dated per page');
    if ((content.code === QUESTION_CODES.WHICH_ROW_DATE || content.code === QUESTION_CODES.WHICH_COLUMN_DATE) && isDatedPerPage(conv)) issues.push(`question ${content.code}: the document has a which-page-date`);
    if (content.code === QUESTION_CODES.WHICH_PAGE_DATE) {
      const other = conv.questions.find(q => q.code === QUESTION_CODES.WHICH_DATE || q.code === QUESTION_CODES.WHICH_ROW_DATE || q.code === QUESTION_CODES.WHICH_COLUMN_DATE);
      if (other != null) issues.push(`question which-page-date: the document has a ${other.code}`);
      if (conv.questions.some(q => q.code === QUESTION_CODES.WHICH_PAGE_DATE && pageKeyOf(q.item.content.context?.anchor) === pageKeyOf(content.context?.anchor))) issues.push('question which-page-date: the page was asked');
    }
    if (content.code === QUESTION_CODES.WHICH_COLUMN_DATE) {
      if (conv.questions.some(q => q.code === QUESTION_CODES.WHICH_DATE)) issues.push('question which-column-date: the document has a which-date');
      const columnOf = (c: any): string => [c.context?.anchor?.attachmentId, c.context?.anchor?.page, c.context?.column?.index].join('|');
      if (conv.questions.some(q => q.code === QUESTION_CODES.WHICH_COLUMN_DATE && columnOf(q.item.content) === columnOf(content))) issues.push('question which-column-date: the column was asked');
    }
    if (content.code === QUESTION_CODES.WHICH_ROW_DATE) {
      if (conv.questions.some(q => q.code === QUESTION_CODES.WHICH_DATE)) issues.push('question which-row-date: the document has a which-date');
      const rowOf = (c: any): string => [c.context?.anchor?.attachmentId, c.context?.anchor?.page, c.context?.grid?.row].join('|');
      if (conv.questions.some(q => q.code === QUESTION_CODES.WHICH_ROW_DATE && rowOf(q.item.content) === rowOf(content))) issues.push('question which-row-date: the row was asked');
    }
    // 4.73.0: one is-this-yours per document while one exists, answered or not (asked again once R10 deleted it)
    if (content.code === QUESTION_CODES.IS_THIS_YOURS && conv.questions.some(q => q.code === QUESTION_CODES.IS_THIS_YOURS)) issues.push('question is-this-yours: the document has one');
    const documentCode = DOCUMENT_CODES.has(content.code);
    const kind = documentCode ? 'proposed-document' : 'proposed-value';
    if (content.candidateId != null && !items.some(i => i.kind === kind && i.content.candidateId === content.candidateId)) {
      issues.push(`question: candidate ${content.candidateId} is not a ${documentCode ? 'proposed document' : 'proposed value'} of the document`);
    }
    // 4.26.0: a document question only while the document waits for that field
    if (documentCode) {
      const field: DocumentField = content.code === QUESTION_CODES.WHICH_DOCUMENT_KIND ? 'kind' : 'time';
      if (!pendingFieldsOf(await readEvent(personConnection, content.about)).includes(field)) issues.push(`question ${content.code}: the document's ${field} is not pending`);
    }
  }
  if (issues.length > 0) throw new HDSLibError('writeQuestion: ' + issues.join('; '), { reason: 'invalid-item', issues });
  const event = await personConnection.apiOne('events.create', {
    streamIds: [streams.received], type: ET_CONVERSATION, content, clientData: { related: { [content.about]: true } }
  } as any, 'event') as { id: string };
  return event.id;
}

/**
 * 4.66.0, § A dated grid, a day handed back: the contact rewrites a `which-row-date` in place, its content unchanged, so
 * her `confirm` on it is void (R3: the question was modified after the answer) and the question waits again. Only a
 * `which-row-date` of the document on the `received` child. `judged.answerId` is her answer on it the contact read and
 * could not keep (2.109.0, required): the contact rewrites only after reading her latest answer on the question
 * (data-model 4.73.2), so the conversation is read again here and the rewrite is refused (`invalid-item`) when that
 * answer is not hers on this question or a later answer of hers on it exists (she answered again since the contact
 * read: the contact reads the row again instead of voiding an answer it never judged). Returns false (nothing written)
 * when the judged answer is not a `confirm` that counts (void already, or another action): nothing to hand back.
 * 2.112.0: refused (`invalid-item`, `written`: the row's written candidateIds) when a value of the row is written (in an
 * answer's `written`): her day is kept for good once a value of the row was saved.
 */
export async function rewriteQuestion (personConnection: pryv.Connection, streams: ConversationStreams, about: string, questionId: string, judged: RewriteJudged, mismatches?: RowMismatch[] | null): Promise<boolean> {
  const answerId = judged?.answerId;
  if (typeof answerId !== 'string' || answerId === '') throw new HDSLibError('rewriteQuestion: judged.answerId is required (her answer the contact read)', { reason: 'invalid-item', questionId });
  const items = await listConversationItems(personConnection, streams, { about });
  const conv = conversationOf(items, about);
  if (conv.identity === 'not-mine') notMine('rewriteQuestion');
  const q = conv.questions.find(x => x.item.id === questionId);
  if (q == null || q.item.direction !== 'received') throw new HDSLibError('rewriteQuestion: not a question of the document on the received child', { reason: 'invalid-item', questionId });
  if (q.code !== QUESTION_CODES.WHICH_ROW_DATE) throw new HDSLibError('rewriteQuestion: only a which-row-date is handed back', { reason: 'invalid-item', questionId });
  const onIt = conv.answers.filter(a => a.content.inReplyTo === q.item.id);
  const answer = onIt.find(a => a.id === answerId);
  if (answer == null) throw new HDSLibError('rewriteQuestion: the judged answer is not an answer on the question', { reason: 'invalid-item', questionId, answerId });
  const newer = onIt.filter(a => a.id !== answerId && a.created >= answer.created).map(a => a.id);
  if (newer.length > 0) throw new HDSLibError('rewriteQuestion: she answered again since the judged answer; read her latest answer first', { reason: 'invalid-item', questionId, answerId, newer });
  if (!isCountingRowConfirm(q, answer)) return false;
  // 2.112.0 (CONVERSATION.md § A day handed back): never on a row with a written value, its question is not rewritten
  const rowKey = gridRowKeyOf(q.item.content.context?.anchor, q.item.content.context?.grid);
  const written = conv.proposedValues.filter(pv => rowKey != null && gridRowKeyOf(pv.item.content.anchor, pv.item.content.grid) === rowKey &&
    (pv.writtenEventId != null || conv.writtenCandidates[pv.candidateId] != null)).map(pv => pv.candidateId);
  if (written.length > 0) throw new HDSLibError('rewriteQuestion: a value of the row is written; its question is not rewritten', { reason: 'invalid-item', questionId, written });
  // 4.69.0: the content unchanged but for `context.mismatches`, set to the boxes whose written date disagrees, or left out
  const { mismatches: _old, ...context } = (q.item.content.context ?? {}) as Record<string, any>;
  const content = { ...q.item.content, context: { ...context, ...(mismatches != null && mismatches.length > 0 ? { mismatches } : {}) } };
  const issues = checkConversationItem(content);
  if (issues.length > 0) throw new HDSLibError('rewriteQuestion: invalid question: ' + issues.join('; '), { reason: 'invalid-item', issues });
  await personConnection.apiOne('events.update', { id: q.item.id, update: { content } } as any, 'event');
  return true;
}

/** The answer the contact read before handing a row's day back (`rewriteQuestion`, 2.109.0): her answer's event id. */
export interface RewriteJudged { answerId: string }

/** A box of a dated row whose written date is not the day an answer gives it (data-model 4.69.0, `context.mismatches`, `mismatch`). */
export interface RowMismatch { column: number; printedDate: { dayOfMonth: number; month: number }; day: string }

/**
 * `context.mismatches` of a `which-row-date` to show (4.69.0): only while the `confirm` they speak of is her latest answer
 * on the question, voided by the rewrite (no answer later than the question's `modified`); else none (stale, never cleared
 * by the contact).
 */
export function rowMismatchesOf (conv: DocumentConversation, questionId: string): RowMismatch[] {
  const q = conv.questions.find(x => x.item.id === questionId);
  const list = q?.item.content.context?.mismatches;
  if (q == null || q.code !== QUESTION_CODES.WHICH_ROW_DATE || !Array.isArray(list)) return [];
  const later = conv.answers.some(a => a.content.inReplyTo === q.item.id && a.created > q.item.modified);
  return later ? [] : list;
}

export interface ProposedValuesWritten {
  created: Array<{ candidateId: string; eventId: string }>;
  /** Unanswered candidates written again in place (R5). */
  updated: Array<{ candidateId: string; eventId: string }>;
  /** `written`: in an answer's `written`, never proposed again; `answered`: an answered item is never updated. */
  skipped: Array<{ candidateId: string; reason: 'written' | 'answered' }>;
}

/**
 * Write the proposed values of one document on the person's `received` child (R5: idempotent per `candidateId`): a
 * new candidate is created, an unanswered one rewritten in place, one already answered or written left alone. Each
 * is checked first (schema, § What a writer MUST include, `replaces` naming a proposed value of the document that she
 * answered a question about and that was not written); nothing is written when one fails. The contact then posts one
 * `proposed-values` alert for the batch (`count`: created + updated). A candidate her app wrote is never proposed
 * again, also once its proposed value was deleted (R5, from her answers); a document she answered `not-mine` is refused.
 * 4.77.0: the items of one box in the batch are all `ask` when one is, and an `ask` without `proposal` is alone in its box.
 * 4.78.0: one stamp per box of the batch; `stamp-differs` only in a box with a stamp, on every part of it; no stamp in a box
 * asked `marked-unsure`.
 * 4.79.0 (2.123.0): a `yellow` or `yellow-baby` stamp (`STAMPS_PER_RELATIONSHIP`) only with `opts.stampsYellow: true`, the
 * writer's setting for this relationship (off unless set); otherwise the batch is refused `stamp-not-on`, with an error
 * that names no box and no colour (a log of it never tells a day). A writer leaves such a stamp out before it calls.
 * 4.93.0: a `not-visible` box is the only item of its box in the batch, and counts in the `proposed-values` alert's `count`.
 */
export async function writeProposedValues (personConnection: pryv.Connection, streams: ConversationStreams, about: string, contents: Array<Record<string, any>>, opts: { stampsYellow?: boolean } = {}): Promise<ProposedValuesWritten> {
  if (opts?.stampsYellow !== true && (contents ?? []).some(c => isStamp(c) && STAMPS_PER_RELATIONSHIP.includes(c.proposal?.content?.stamp))) {
    throw new HDSLibError('writeProposedValues: a stamp this relationship has not turned on', { reason: 'stamp-not-on' });
  }
  const conv = conversationOf(await listConversationItems(personConnection, streams, { about }), about);
  if (conv.identity === 'not-mine') notMine('writeProposedValues');
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const c of contents ?? []) {
    const own = checkConversationItem(c);
    if (c?.kind !== 'proposed-value') own.push('kind must be proposed-value');
    if (c?.about !== about) own.push('about is not the document of the batch');
    if (seen.has(c?.candidateId)) own.push('candidateId listed twice');
    seen.add(c?.candidateId);
    if (own.length === 0 && c.replaces != null) {
      const old = conv.proposedValues.find(p => p.candidateId === c.replaces);
      const asked = conv.questions.some(q => q.item.content.candidateId === c.replaces && q.state === 'answered');
      if (old == null || old.writtenEventId != null || !asked) own.push(`replaces ${c.replaces}: not a proposed value of the document answered by a question and not written`);
    }
    if (own.length === 0 && c.reason !== REASON_NOT_READ && !isNotVisible(c) && (c.grid != null || isDatedGrid(conv))) {
      const p = c.proposal;
      if (c.grid == null) own.push('grid is required on a dated grid');
      // 4.66.0: undated (no time, no precision) before her confirm of its row; dated only after it, with her day by column
      else if (p != null && p.time == null) {
        if (p.clientData?.hdsTimePrecision != null) own.push('an undated value of a dated grid has no hdsTimePrecision');
      } else if (p != null && (typeof p.time !== 'number' || ((p.time % DAY) + DAY) % DAY !== 12 * HOUR || p.clientData?.hdsTimePrecision !== 'day')) {
        own.push('a value of a dated grid has its day: proposal.time at 12:00 UTC, hdsTimePrecision day');
      } else if (p != null) {
        const asked = conv.questions.find(q => q.code === QUESTION_CODES.WHICH_ROW_DATE && gridRowKeyOf(q.item.content.context?.anchor, q.item.content.context?.grid) === gridRowKeyOf(c.anchor, c.grid));
        if (asked != null) {
          // her days that count (a later answer changes nothing once a value of the row is written, so any of them)
          const column = asked.item.content.context?.grid?.column;
          const days = confirmedRowDays(conv, asked).map(t => t + (c.grid.column - column) * DAY);
          if (days.length === 0) own.push('its row is asked (which-row-date) and not confirmed');
          else if (!days.includes(p.time)) own.push('a value of an asked row takes her day by its column');
        }
      }
    }
    if (own.length === 0 && (c.column != null || isTableByColumn(conv))) {
      const p = c.proposal;
      if (c.column == null) own.push('column is required on a table read per column');
      if (c.grid != null) own.push('a value has a column or a box, never both');
      if (p != null && (typeof p.time !== 'number' || ((p.time % DAY) + DAY) % DAY !== 12 * HOUR || p.clientData?.hdsTimePrecision !== 'day')) own.push('a value of a table read per column has its day: proposal.time at 12:00 UTC, hdsTimePrecision day');
    }
    if (own.length === 0 && isDatedPerPage(conv)) {
      const p = c.proposal;
      if (c.anchor?.attachmentId == null || c.anchor?.page == null) own.push('anchor (attachmentId, page) is required on a document dated per page');
      if (c.grid != null || c.column != null) own.push('a value of a document dated per page has no grid and no column');
      if (p != null && (typeof p.time !== 'number' || ((p.time % DAY) + DAY) % DAY !== 12 * HOUR || p.clientData?.hdsTimePrecision !== 'day')) own.push('a value of a document dated per page has its day: proposal.time at 12:00 UTC, hdsTimePrecision day');
      // on an asked page: only after her confirm, with her day
      const asked = conv.questions.find(q => q.code === QUESTION_CODES.WHICH_PAGE_DATE && pageKeyOf(q.item.content.context?.anchor) === pageKeyOf(c.anchor));
      // (her latest day, or an earlier one she gave: once a value of the page is written, a later answer changes nothing)
      if (asked != null) {
        const days = conv.answers.filter(a => a.content.inReplyTo === asked.item.id && a.content.action === 'confirm').map(a => a.content.time);
        if (asked.answer?.content.action !== 'confirm') own.push('its page is asked (which-page-date) and not confirmed');
        else if (p != null && !days.includes(p.time)) own.push('a value of an asked page takes her day');
      }
    }
    issues.push(...own.map(i => `${c?.candidateId ?? '?'}: ${i}`));
  }
  // 4.77.0: a box is asked whole (the batch's items of one box): every part an ask, no not-read beside it, and an ask
  // without proposal alone in its box
  const boxes = new Map<string, Array<Record<string, any>>>();
  for (const c of contents ?? []) {
    const key = boxKeyOf(c);
    if (key != null) boxes.set(key, [...(boxes.get(key) ?? []), c]);
  }
  for (const parts of boxes.values()) {
    const where = `box ${parts[0].grid.row}/${parts[0].grid.column}`;
    // 4.93.0: a box outside the picture is the only item of its box
    if (parts.length > 1 && parts.some(isNotVisible)) issues.push(`${where}: a not-visible box is the only item of its box`);
    // 4.78.0: one stamp per box; stamp-differs only in a box that holds one, every part of it; none in a box marked unsure
    const stamps = parts.filter(isStamp);
    if (stamps.length > 1) issues.push(`${where}: one stamp per box`);
    if (parts.some(p => p.reason === REASON_STAMP_DIFFERS) && (stamps.length === 0 || !parts.every(p => isAsk(p) && p.reason === REASON_STAMP_DIFFERS))) {
      issues.push(`${where}: stamp-differs only in a box with a stamp, every part of it asked stamp-differs`);
    }
    if (stamps.length > 0 && parts.some(p => p.reason === REASON_MARKED_UNSURE)) issues.push(`${where}: a box asked marked-unsure carries no stamp`);
    if (!parts.some(isAsk)) continue;
    if (!parts.every(isAsk)) issues.push(`${where}: a box with an ask is asked whole (no check, clear or not-read beside it)`);
    if (parts.length > 1 && parts.some(p => isAsk(p) && p.proposal == null)) issues.push(`${where}: an ask without proposal is alone in its box`);
  }
  if (issues.length > 0) throw new HDSLibError('writeProposedValues: ' + issues.join('; '), { reason: 'invalid-item', issues });
  const out: ProposedValuesWritten = { created: [], updated: [], skipped: [] };
  for (const c of contents) {
    const existing = conv.proposedValues.find(p => p.candidateId === c.candidateId);
    if (existing?.writtenEventId != null || Object.hasOwn(conv.writtenCandidates, c.candidateId)) {
      out.skipped.push({ candidateId: c.candidateId, reason: 'written' });
      continue;
    }
    if (existing != null && (existing.state !== 'open' || conv.answers.some(a => (a.content.candidateIds ?? []).includes(c.candidateId)))) {
      out.skipped.push({ candidateId: c.candidateId, reason: 'answered' });
      continue;
    }
    const clientData = { related: { [about]: true } };
    if (existing != null) {
      await personConnection.apiOne('events.update', { id: existing.item.id, update: { content: c, clientData } } as any, 'event');
      out.updated.push({ candidateId: c.candidateId, eventId: existing.item.id });
    } else {
      const event = await personConnection.apiOne('events.create', { streamIds: [streams.received], type: ET_CONVERSATION, content: c, clientData } as any, 'event') as { id: string };
      out.created.push({ candidateId: c.candidateId, eventId: event.id });
    }
  }
  return out;
}

export interface ProposedDocumentWritten {
  /** `created`, `updated` (the same candidate, unanswered, rewritten in place), or `skipped`. */
  outcome: 'created' | 'updated' | 'skipped';
  eventId: string | null;
  /** With `skipped`: `answered` (never updated), `nothing-pending` (the document waits for none of its fields). */
  reason?: 'answered' | 'nothing-pending';
  /** The stale unanswered proposed documents of the contact deleted (one open at a time). */
  deleted: string[];
}

/**
 * Write the contact's proposed date and kind for a document on the person's `received` child (4.26.0, CONVERSATION.md
 * § A document's date and kind): checked first (schema, the kind a non-deprecated pack kind, the time at 12:00 UTC),
 * written only while the document's `hdsDocumentPending` holds a proposed field (read through the contact's grant on
 * the shared document), idempotent per `candidateId` (an unanswered one rewritten in place, an answered one left
 * alone). One open at a time: a new candidate gets `replaces` = the open one it supersedes, which is deleted at once.
 * The contact then posts a `proposed-values` alert (`count` 1). A document she answered `not-mine` is refused.
 */
export async function writeProposedDocument (personConnection: pryv.Connection, streams: ConversationStreams, content: Record<string, any>): Promise<ProposedDocumentWritten> {
  const issues = checkConversationItem(content);
  if (content?.kind !== 'proposed-document') issues.push('kind must be proposed-document');
  if (issues.length > 0) throw new HDSLibError('writeProposedDocument: ' + issues.join('; '), { reason: 'invalid-item', issues });
  const about = content.about;
  const conv = conversationOf(await listConversationItems(personConnection, streams, { about }), about);
  if (conv.identity === 'not-mine') notMine('writeProposedDocument');
  const pending = pendingFieldsOf(await readEvent(personConnection, about));
  if (!proposedFieldsOf({ content }).some(f => pending.includes(f))) return { outcome: 'skipped', eventId: null, reason: 'nothing-pending', deleted: [] };
  const answeredIds = new Set(conv.answers.filter(a => (a.content.candidateIds ?? []).length > 0).flatMap(a => a.content.candidateIds));
  const existing = conv.proposedDocuments.find(p => p.candidateId === content.candidateId);
  if (existing != null && (existing.state !== 'open' || answeredIds.has(existing.candidateId))) {
    return { outcome: 'skipped', eventId: existing.item.id, reason: 'answered', deleted: [] };
  }
  const clientData = { related: { [about]: true } };
  if (existing != null) {
    await personConnection.apiOne('events.update', { id: existing.item.id, update: { content, clientData } } as any, 'event');
    return { outcome: 'updated', eventId: existing.item.id, deleted: [] };
  }
  const stale = conv.proposedDocuments.filter(p => p.state === 'open' && !conv.answers.some(a => a.content.inReplyTo === p.item.id));
  const body = stale.length > 0 && content.replaces == null ? { ...content, replaces: stale.at(-1)!.candidateId } : content;
  const event = await personConnection.apiOne('events.create', { streamIds: [streams.received], type: ET_CONVERSATION, content: body, clientData } as any, 'event') as { id: string };
  const deleted: string[] = [];
  for (const p of stale) {
    const questions = conv.questions.filter(q => DOCUMENT_CODES.has(q.code) && q.item.content.candidateId === p.candidateId).map(q => q.item.id);
    for (const id of [p.item.id, ...questions]) { await deleteTwice(personConnection, 'events.delete', { id }); deleted.push(id); }
  }
  return { outcome: 'created', eventId: event.id, deleted };
}

/** R10: delete items on the person's `received` child (trashed, then deleted). An item already gone is skipped. */
export async function deleteConversationItems (personConnection: pryv.Connection, eventIds: string[]): Promise<void> {
  for (const id of eventIds ?? []) await deleteTwice(personConnection, 'events.delete', { id });
}

// ---- internals ---- //

/** R3 / R10: once she answered `not-mine`, the contact writes nothing more about the document. */
function notMine (fn: string): never {
  throw new HDSLibError(`${fn}: the person answered that this document is not hers`, { reason: 'not-mine' });
}

/** Pryv trashes on the first delete and deletes on the second: both, a resource already gone counting as done. */
async function deleteTwice (connection: pryv.Connection, method: 'events.delete' | 'streams.delete', params: Record<string, unknown>): Promise<void> {
  for (let i = 0; i < 2; i++) {
    try {
      await connection.apiOne(method, params as any);
    } catch (e) {
      if (pryvErrorCode(e) !== 'unknown-resource') throw e;
      return;
    }
  }
}

const ALERT_TEXT: Record<ConversationAlertKind, { title: Record<string, string>; body: Record<string, string> }> = {
  'task-status': {
    title: { en: 'Document update', fr: 'Suivi du document', es: 'Actualización del documento', it: 'Aggiornamento del documento', 'pt-BR': 'Atualização do documento' },
    body: { en: 'Your contact updated the status of a document.', fr: 'Votre contact a mis à jour l\'état d\'un document.', es: 'Su contacto ha actualizado el estado de un documento.', it: 'Il suo contatto ha aggiornato lo stato di un documento.', 'pt-BR': 'Seu contato atualizou o status de um documento.' }
  },
  notice: {
    title: { en: 'Message', fr: 'Message', es: 'Mensaje', it: 'Messaggio', 'pt-BR': 'Mensagem' },
    body: { en: 'Your contact sent you a message.', fr: 'Votre contact vous a envoyé un message.', es: 'Su contacto le ha enviado un mensaje.', it: 'Il suo contatto le ha inviato un messaggio.', 'pt-BR': 'Seu contato enviou uma mensagem para você.' }
  },
  question: {
    title: { en: 'Question', fr: 'Question', es: 'Pregunta', it: 'Domanda', 'pt-BR': 'Pergunta' },
    body: { en: 'Your contact asks you a question.', fr: 'Votre contact vous pose une question.', es: 'Su contacto le hace una pregunta.', it: 'Il suo contatto le pone una domanda.', 'pt-BR': 'Seu contato faz uma pergunta a você.' }
  },
  'proposed-values': {
    title: { en: 'Proposed values', fr: 'Valeurs proposées', es: 'Valores propuestos', it: 'Valori proposti', 'pt-BR': 'Valores propostos' },
    body: { en: 'Your contact proposes values read from a document. Please check them.', fr: 'Votre contact propose des valeurs lues dans un document. Merci de les vérifier.', es: 'Su contacto propone valores leídos en un documento. Compruébelos, por favor.', it: 'Il suo contatto propone valori letti in un documento. Li controlli, per favore.', 'pt-BR': 'Seu contato propõe valores lidos em um documento. Confira-os.' }
  },
  answer: {
    title: { en: 'Answer', fr: 'Réponse', es: 'Respuesta', it: 'Risposta', 'pt-BR': 'Resposta' },
    body: { en: 'The person answered.', fr: 'La personne a répondu.', es: 'La persona ha respondido.', it: 'La persona ha risposto.', 'pt-BR': 'A pessoa respondeu.' }
  },
  'service-state': {
    title: { en: 'Service update', fr: 'État du service', es: 'Estado del servicio', it: 'Stato del servizio', 'pt-BR': 'Estado do serviço' },
    body: { en: 'Your contact updated what it can do now.', fr: 'Votre contact a mis à jour ce qu\'il peut faire en ce moment.', es: 'Su contacto ha actualizado lo que puede hacer ahora.', it: 'Il suo contatto ha aggiornato ciò che può fare ora.', 'pt-BR': 'Seu contato atualizou o que pode fazer agora.' }
  }
};

const STREAM_LABELS: Record<ConversationDirection, Record<'person' | 'contact', Record<string, string>>> = {
  received: {
    person: { en: 'Received in conversations', fr: 'Reçu dans les conversations', es: 'Recibido en las conversaciones', it: 'Ricevuto nelle conversazioni', 'pt-BR': 'Recebido nas conversas' },
    contact: { en: 'Items you send', fr: 'Éléments que vous envoyez', es: 'Elementos que usted envía', it: 'Elementi che invia', 'pt-BR': 'Itens que você envia' }
  },
  sent: {
    person: { en: 'Your answers', fr: 'Vos réponses', es: 'Sus respuestas', it: 'Le sue risposte', 'pt-BR': 'Suas respostas' },
    contact: { en: 'Answers shared with you', fr: 'Réponses partagées avec vous', es: 'Respuestas compartidas con usted', it: 'Risposte condivise con lei', 'pt-BR': 'Respostas compartilhadas com você' }
  }
};
