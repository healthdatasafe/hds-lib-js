/**
 * The Reader session client (plan 128 phase S, S4-MIGRATION.md § "The hds-lib session client"): a partner's backend or an
 * application drives the Reader's sessions server (hds-reader-engine, README § Sessions server) and shows a session's
 * draft with the conversation components it already has.
 *
 * - `partnerClient`: the partner service, with a partner key and, per request, the partner's own CMC grant on her account
 *   (`source.apiEndpoint`, never kept here): `state` (what may be asked for her now), `openCheck` (`POST /partner/v1/checks`, then its GET polled while `reading`),
 *   `check`, `read` (another document of the check's file), `answer`, `close`.
 * - `sessionClient`: the session API with an application key: `open`, `submit`, `read`, `draft`, `answer`, `identify`,
 *   `settleIdentity`, `status`, `close`.
 * - `toDocumentConversation(view, about)`: a session's draft as hds-lib's `DocumentConversation`, so hds-forms' review
 *   components and `cmcHandOver.handOverProposedValues({ conversation })` take it as they take today's conversation.
 *
 * A step runs in the background on the server (202 / 201 with status `reading`): the verbs that start one poll the draft
 * every `pollMs` (5 s) until the step is over, at most `timeoutMs` (10 min), then throw `still-reading` with the last
 * envelope (poll `draft` / `check` later). A refusal throws `HDSLibError` with `innerObject.reason` the server's code
 * (`key-refused`, `busy`, `person-consent-required`, …) and `status` the HTTP status. Keys go in the `Authorization`
 * header only, never in a URL or an error; keep them on a backend.
 */
import { HDSLibError } from '../errors.ts';
import { fromEnvelope, unknown as unknownQuota } from './quota.ts';
import type { QuotaState, ReaderIntake } from './quota.ts';
import type { ConversationItem, DocumentConversation, ProposedDocumentView, ProposedValueState, ProposedValueView, QuestionView } from '../cmc/conversation.ts';

// ---- the engine's contract (hds-reader-engine src/session/contract.ts, session.ts), as the client sees it ---- //

/** One content-free cost record (D31): `chf` absent when unpriced, never 0. */
export interface CostRecord { task: string; calls: number; arm?: string; backend?: string; model?: string; ms?: number; device?: string; chf?: number; [key: string]: unknown }

/** A document's state in its session. */
export type DocumentStatus = 'prepared' | 'awaiting-answers' | 'read' | 'identity-pending' | 'on-hold' | 'error' | 'not-mine';
/**
 * `reading`: a step runs on the server; the draft's GET says when it is over. `preparing`: a submission is being prepared (its
 * answer took longer than the server waits); the session's `status` lists its documents when it is over.
 */
export type SessionStatus = 'opened' | DocumentStatus | 'reading' | 'preparing' | 'closed';

/** Every answer of the server. */
export interface Envelope<R> {
  session: string;
  status: SessionStatus;
  /** With `on-hold`: `needs-document`, `daily-limit`, `monthly-limit`, `busy`, `paused`, `identity-mismatch`. */
  holdCode?: string;
  /** With `error`: the conversation's `errorCode`. */
  errorCode?: string;
  /**
   * With `reading`, while a chart is read (engine 0.57.0, data model 4.69.0 C-9): how far, coalesced (`grid-found` with
   * `total` rows, `rows-read` with `done` of `total`, or another step code); absent until the first is said, and never once
   * the step is over.
   */
  progress?: { step: string; done?: number; total?: number };
  /** 2.113.0: the quota state for the session's subject (engine plan 128 Q1; read it with `readerQuota.fromEnvelope`); absent before, and on `close`. */
  quota?: QuotaState;
  results: R;
  cost: CostRecord[];
}

export interface DraftQuestion {
  questionId: string;
  code: string;
  state: 'open' | 'answered' | 'skipped';
  answerable: boolean;
  candidateId?: string;
  options?: string[];
  context?: Record<string, unknown>;
}

/** A document's draft as the session gives it: the conversation items' content (message/hds-conversation-v1). */
export interface DraftView {
  documentId: string;
  /** Each proposed value's content without `kind` and `about`, plus its `state`. */
  values: Array<Record<string, any>>;
  questions: DraftQuestion[];
  /** The proposed document's `proposal` (its date and kind), when the engine proposes them. */
  document?: Record<string, any>;
  notices: string[];
  /**
   * After `answer`: the candidates and questions the step added; `handedBack` (engine 0.82.0): the `which-row-date` questions this
   * answer confirmed that are open again, her day not kept (`context.mismatches` says which boxes disagreed, when that was why).
   */
  changes?: { values: string[]; questions: string[]; handedBack?: string[] };
  /** (engine 0.86.0) A trainer read served from the engine's stored reads: `calls` answered from them, `live` made; absent otherwise. */
  cache?: { calls: number; live: number };
  /** With an identity mode: the document's identity state, and how many values wait for `mine`. */
  identity?: 'pending' | 'mismatch' | 'mine' | 'not-mine';
  withheld?: number;
}

/** An answer to one question: `day` (YYYY-MM-DD) answers a date question, `option` a line question. */
export interface AnswerIn { questionId: string; action: 'confirm' | 'choose' | 'skip' | 'not-mine'; day?: string; option?: string }

/** What `open` is told: `subject` is an opaque key for the person, the engine keeps only its hash. */
export interface Profile { subject: string; kinds?: string[]; lang?: string; identityMode?: 'none' | 'return' | 'match'; training?: boolean }

export interface ExpectedIdentity { name?: string; surname?: string; dateOfBirth?: string; otherNames?: Array<{ given?: string; family?: string; use?: string }> }

export interface IdentityResults {
  documentId: string;
  outcome: 'printed' | 'box-only' | 'none-found' | 'already-returned' | 'match' | 'mismatch' | 'not-found';
  name?: string;
  birthDate?: string;
  anchor?: Record<string, unknown>;
}

export interface OpenResults { session: string; expiresAt: number; idleS: number; allowed: { kinds: string[]; scopes: string[] }; /** 2.113.0: what the engine takes. */ intake?: ReaderIntake }
/** `wouldHold` (2.113.0): read now, this picture would wait, and why (a hold code). */
export interface SubmitResults { documents: Array<{ documentId: string; mediaType: string; size: number; wouldHold?: string }> }
export interface StatusResults { documents: Array<{ documentId: string; status: DocumentStatus | 'reading' | 'preparing'; holdCode?: string; errorCode?: string; wouldHold?: string }>; expiresAt: number; idleUntil: number }
export interface CloseResults { records: number; total?: CostRecord }

/** Where her document is, through the partner's own CMC grant on her account (passed per request, never kept). */
export interface Source { apiEndpoint: string; eventId: string }

export interface WaitOptions {
  /** How long a verb that starts a step polls its draft (default 600 000 ms; 0: no polling, the `reading` envelope as is). */
  timeoutMs?: number;
  /** Between two polls (default 5000 ms). */
  pollMs?: number;
  /**
   * 2.106.0: called with each `reading` envelope a verb that starts a step receives while it polls (the first one
   * included), before it polls again, e.g. to show its `progress`. Not called with the envelope it returns, nor with
   * `timeoutMs` 0. A callback that throws (or rejects) never breaks the wait.
   */
  onPoll?: (envelope: Envelope<any>) => void;
}

export interface ClientOptions extends WaitOptions {
  /** The sessions server, e.g. `https://demo-reader-s.datasafe.dev`. */
  baseUrl: string;
  /** Default `globalThis.fetch`. */
  fetch?: typeof fetch;
}

// ---- transport ---- //

interface Caller { (method: string, path: string, body?: unknown, mediaType?: string): Promise<any> }

function caller (o: ClientOptions, key: string): Caller {
  if (typeof o?.baseUrl !== 'string' || o.baseUrl === '') throw new HDSLibError('readerSession: baseUrl is required', { reason: 'bad-options' });
  if (typeof key !== 'string' || key === '') throw new HDSLibError('readerSession: a key is required', { reason: 'bad-options' });
  const base = o.baseUrl.replace(/\/+$/, '');
  return async (method, path, body, mediaType) => {
    const headers: Record<string, string> = { authorization: `Bearer ${key}` };
    let payload: any;
    if (body instanceof Uint8Array) {
      headers['content-type'] = mediaType ?? 'application/octet-stream';
      payload = body;
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await (o.fetch ?? globalThis.fetch)(base + path, { method, headers, ...(payload === undefined ? {} : { body: payload }) });
    let json: any = null;
    try { json = await res.json(); } catch { json = null; }
    if (!res.ok || json == null || typeof json !== 'object') {
      const id = typeof json?.error?.id === 'string' ? json.error.id : 'unexpected-response';
      throw new HDSLibError(`readerSession: ${method} refused (${res.status} ${id})`, { reason: id, status: res.status });
    }
    return json;
  };
}

/**
 * The document's bytes as a `Uint8Array` of this realm, null when they are not bytes. A typed array, a `DataView` or an
 * `ArrayBuffer` made in another realm (an iframe, a worker, a test DOM's `TextEncoder`) fails `instanceof`
 * (B-2026-12-02-14): `ArrayBuffer.isView` and the `ArrayBuffer` tag hold across realms.
 */
function bytesOf (x: unknown): Uint8Array | null {
  if (x instanceof Uint8Array) return x;
  if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
  if (Object.prototype.toString.call(x) === '[object ArrayBuffer]') return new Uint8Array(x as ArrayBuffer);
  return null;
}

const sleep = async (ms: number): Promise<void> => { await new Promise(resolve => setTimeout(resolve, ms)); };

/** While the envelope says `reading`, its draft polled; `still-reading` past the time. */
async function settled<R> (first: Envelope<R>, get: () => Promise<Envelope<R>>, defaults: WaitOptions, wait: WaitOptions = {}): Promise<Envelope<R>> {
  const timeoutMs = wait.timeoutMs ?? defaults.timeoutMs ?? 600_000;
  const pollMs = wait.pollMs ?? defaults.pollMs ?? 5000;
  const onPoll = wait.onPoll ?? defaults.onPoll;
  let e = first;
  if (timeoutMs <= 0) return e;
  const t0 = Date.now();
  while (e?.status === 'reading') {
    if (typeof onPoll === 'function') {
      try {
        const r: unknown = onPoll(e);
        if (r != null && typeof (r as Promise<unknown>).then === 'function') (r as Promise<unknown>).then(undefined, () => {});
      } catch { /* the caller's callback never breaks the wait */ }
    }
    if (Date.now() - t0 >= timeoutMs) throw new HDSLibError('readerSession: the step is still running', { reason: 'still-reading', session: e.session, envelope: e });
    await sleep(pollMs);
    e = await get();
  }
  return e;
}

const seg = (s: string): string => {
  if (typeof s !== 'string' || s === '') throw new HDSLibError('readerSession: a session or document id is required', { reason: 'bad-request' });
  return encodeURIComponent(s);
};

// ---- the partner service ---- //

/** One document of a check's file (`wouldHold`: read now, this picture would wait, and why). */
export interface PartnerDocument { documentId: string; pages: number[]; readable: boolean; kind?: string; status: DocumentStatus | 'reading' | 'preparing'; holdCode?: string; errorCode?: string; wouldHold?: string }

/** 2.118.0: with more than one document read for values, all of them, and the one this answer is about (`read`). */
export type PartnerEnvelope = Envelope<DraftView> & { severalDocuments?: { documents: PartnerDocument[]; read: string } };

export interface PartnerClient {
  /**
   * `POST /partner/v1/checks` (her consent and the fetch are checked at once: 403, 404), then the draft once read: the first
   * document read for values of her file. `severalDocuments` lists the others, read with `read`.
   */
  openCheck: (source: Source, opts?: WaitOptions & { lang?: string; kinds?: string[] }) => Promise<PartnerEnvelope>;
  /** The check's draft as it is (`reading` while a step runs); 2.118.0: `documentId`, another document's. Nothing is read or fetched. */
  check: (session: string, documentId?: string) => Promise<PartnerEnvelope>;
  /**
   * 2.118.0: reads one document of the check, reads it again after a hold or an error, or goes on with a step that ended
   * `needs-document` (the service fetches it again through `source`, the one the check was opened with). Her consent is checked.
   */
  read: (session: string, documentId: string, source: Source, opts?: WaitOptions) => Promise<PartnerEnvelope>;
  /**
   * Her answers about one document of the check; the service fetches it again through `source` when a step needs it. 2.118.0: a
   * step that ends `needs-document` after the request goes on with one `read` (none with `timeoutMs` 0); still `needs-document`, or
   * the service busy (`busy`, `rate-limited`), her answers are kept: call `read` later.
   */
  answer: (session: string, documentId: string, source: Source, answers: AnswerIn[], opts?: WaitOptions) => Promise<PartnerEnvelope>;
  close: (session: string) => Promise<Envelope<CloseResults>>;
  /**
   * 2.113.0: what may be asked for her now (`POST /partner/v1/state`), before a document is chosen or copied; nothing of her
   * documents is read. No number in it. Her consent is checked (`person-consent-required`, `no-correction-child` throw as in
   * `openCheck`, and so do a wrong key or endpoint); anything else that gives no state (an engine without the route, too many
   * requests, no answer) is `unknown`: offer the check, the service holds what it must.
   */
  state: (source: Pick<Source, 'apiEndpoint'>) => Promise<QuotaState>;
}

/** The refusals `state` throws: the caller's to fix, or hers to give. The rest is a state not known. */
const STATE_REFUSALS = new Set(['partner-key-refused', 'endpoint-refused', 'person-consent-required', 'no-correction-child', 'bad-request']);

export function partnerClient (o: ClientOptions & { partnerKey: string }): PartnerClient {
  const call = caller(o, o?.partnerKey);
  const doc = (session: string, documentId: string): string => `/partner/v1/checks/${seg(session)}/documents/${seg(documentId)}`;
  const check = async (session: string, documentId?: string): Promise<PartnerEnvelope> => await call('GET', documentId === undefined ? `/partner/v1/checks/${seg(session)}` : doc(session, documentId));
  const read = async (session: string, documentId: string, source: Source, wait?: WaitOptions): Promise<PartnerEnvelope> =>
    await settled<DraftView>(await call('POST', `${doc(session, documentId)}/read`, { source }), async () => await check(session, documentId), o, wait);
  return {
    openCheck: async (source, opts = {}) => {
      const { lang, kinds, ...wait } = opts;
      const first = await call('POST', '/partner/v1/checks', { source, ...(lang === undefined ? {} : { lang }), ...(kinds === undefined ? {} : { kinds }) });
      return await settled(first, async () => await check(first.session), o, wait);
    },
    check,
    read,
    answer: async (session, documentId, source, answers, wait) => {
      const first = await call('POST', `/partner/v1/checks/${seg(session)}/answers`, { source, documentId, answers });
      const out = await settled<DraftView>(first, async () => await check(session, documentId), o, wait);
      if (out.holdCode !== 'needs-document' || (wait?.timeoutMs ?? o.timeoutMs ?? 1) <= 0) return out;
      try {
        return await read(session, documentId, source, wait);
      } catch (e) {
        // her answers are kept: the caller reads it later
        if (['busy', 'rate-limited'].includes((e as HDSLibError).innerObject?.reason)) return out;
        throw e;
      }
    },
    close: async (session) => await call('DELETE', `/partner/v1/checks/${seg(session)}`),
    state: async (source) => {
      try {
        return fromEnvelope(await call('POST', '/partner/v1/state', { source: { apiEndpoint: source?.apiEndpoint } }));
      } catch (e) {
        if (STATE_REFUSALS.has((e as HDSLibError).innerObject?.reason)) throw e;
        return unknownQuota();
      }
    }
  };
}

// ---- the session API ---- //

export interface SessionClient {
  open: (profile: Profile) => Promise<Envelope<OpenResults>>;
  /**
   * The document's bytes (`application/pdf`, `image/png`, `image/jpeg`); sent again when a step answers `needs-document`.
   * Any typed array, `DataView` or `ArrayBuffer`, from any realm (an iframe, a worker); anything else is `bad-request`.
   */
  submit: (session: string, document: { bytes: ArrayBufferView | ArrayBuffer; mediaType: string }, opts?: WaitOptions) => Promise<Envelope<SubmitResults | DraftView>>;
  /**
   * `fresh` (engine 0.86.0, a trainer key on a library document): read again with the provider, never from the engine's stored
   * reads; sent only when true. Without it, a trainer read may come from a stored read (`results.cache`).
   */
  read: (session: string, documentId: string, opts?: WaitOptions & { fresh?: boolean }) => Promise<Envelope<DraftView>>;
  /** The draft as it is (`reading` while a step runs). */
  draft: (session: string, documentId: string) => Promise<Envelope<DraftView>>;
  answer: (session: string, documentId: string, answers: AnswerIn[], opts?: WaitOptions) => Promise<Envelope<DraftView>>;
  identify: (session: string, documentId: string, expected?: ExpectedIdentity) => Promise<Envelope<IdentityResults>>;
  settleIdentity: (session: string, documentId: string, decision: 'mine' | 'not-mine', opts?: WaitOptions) => Promise<Envelope<DraftView>>;
  status: (session: string) => Promise<Envelope<StatusResults>>;
  close: (session: string) => Promise<Envelope<CloseResults>>;
}

export function sessionClient (o: ClientOptions & { key: string }): SessionClient {
  const call = caller(o, o?.key);
  const doc = (session: string, documentId: string): string => `/sessions/${seg(session)}/documents/${seg(documentId)}`;
  const draft = async (session: string, documentId: string): Promise<Envelope<DraftView>> => await call('GET', doc(session, documentId));
  const stepped = async (first: Envelope<DraftView>, session: string, documentId: string, wait?: WaitOptions): Promise<Envelope<DraftView>> =>
    await settled(first, async () => await draft(session, documentId), o, wait);
  return {
    open: async (profile) => await call('POST', '/sessions', profile),
    submit: async (session, document, wait) => {
      const bytes = bytesOf(document?.bytes);
      if (bytes == null) throw new HDSLibError('readerSession: the document\'s bytes are required', { reason: 'bad-request' });
      const first = await call('POST', `/sessions/${seg(session)}/documents`, bytes, document.mediaType);
      // the same document again resumes a step: a draft, polled like the others
      const documentId = first?.results?.documentId;
      return typeof documentId === 'string' ? await stepped(first, session, documentId, wait) : first;
    },
    read: async (session, documentId, opts) => {
      const { fresh, ...wait } = opts ?? {};
      return await stepped(await call('POST', `${doc(session, documentId)}/read`, fresh === true ? { fresh: true } : undefined), session, documentId, wait);
    },
    draft,
    answer: async (session, documentId, answers, wait) => await stepped(await call('POST', `${doc(session, documentId)}/answers`, { answers }), session, documentId, wait),
    identify: async (session, documentId, expected) => await call('POST', `${doc(session, documentId)}/identify`, expected === undefined ? {} : { expected }),
    settleIdentity: async (session, documentId, decision, wait) => await stepped(await call('POST', `${doc(session, documentId)}/identity`, { decision }), session, documentId, wait),
    status: async (session) => await call('GET', `/sessions/${seg(session)}`),
    close: async (session) => await call('DELETE', `/sessions/${seg(session)}`)
  };
}

// ---- a session's draft as a conversation ---- //

/** A session's draft as a `DocumentConversation`, with the notice codes the draft carries. */
export type SessionConversation = DocumentConversation & { notices: string[] };

const DOCUMENT_CODES = new Set(['which-document-kind', 'which-document-date']);

/**
 * A session's draft as hds-lib's `DocumentConversation` (pure), so the conversation components (hds-forms' ChartReview,
 * `nextStep`, …) and `cmcHandOver.handOverProposedValues({ conversation })` take it as they take today's conversation.
 * `about` is the caller's id of the document (for a partner, her event's id); the anchors keep the session's attachment id
 * (map it with `HandOverSource.attachments`). Every item is `received`, timed `at` (seconds, default now):
 * - values → `proposedValues` (the view's `state`, `writtenEventId: null`, `replacedBy` from a value whose `replaces` names it);
 * - questions → `questions` (`answer: null`: her answers go back through the session's `answer`, never as items);
 * - `document` → one open proposed document (its candidate from a document question's `candidateId`);
 * - `identity`: `not-asked` (a session's identity is the application's, through `identify` / `settleIdentity`), `not-mine`
 *   when the session says so; no answers, no written candidates, no answered dates.
 */
export function toDocumentConversation (view: DraftView, about: string, opts: { at?: number } = {}): SessionConversation {
  if (view == null || !Array.isArray(view.values) || !Array.isArray(view.questions)) throw new HDSLibError('toDocumentConversation: a DraftView is required', { reason: 'bad-request' });
  if (typeof about !== 'string' || about === '') throw new HDSLibError('toDocumentConversation: about is required', { reason: 'bad-request' });
  const at = opts.at ?? Math.floor(Date.now() / 1000);
  const item = (id: string, kind: ConversationItem['kind'], content: Record<string, any>): ConversationItem =>
    ({ id, streamId: '', direction: 'received', kind, about, time: at, created: at, modified: at, content });

  const replacedBy = new Map<string, string>();
  for (const v of view.values) if (typeof v.replaces === 'string' && typeof v.candidateId === 'string') replacedBy.set(v.replaces, v.candidateId);
  const proposedValues: ProposedValueView[] = view.values.filter(v => typeof v.candidateId === 'string').map(v => {
    const { state, ...rest } = v;
    return {
      item: item(v.candidateId, 'proposed-value', { ...rest, kind: 'proposed-value', about }),
      candidateId: v.candidateId,
      state: (state ?? 'open') as ProposedValueState,
      answer: null,
      writtenEventId: null,
      replacedBy: replacedBy.get(v.candidateId) ?? null
    };
  });

  const questions: QuestionView[] = view.questions.map(q => ({
    item: item(q.questionId, 'question', {
      kind: 'question',
      about,
      code: q.code,
      ...(q.candidateId === undefined ? {} : { candidateId: q.candidateId }),
      ...(q.options === undefined ? {} : { options: q.options }),
      ...(q.context === undefined ? {} : { context: q.context })
    }),
    code: q.code,
    answerable: q.answerable,
    answer: null,
    state: q.state
  }));

  const proposedDocuments: ProposedDocumentView[] = [];
  if (view.document != null) {
    const candidateId = view.questions.find(q => DOCUMENT_CODES.has(q.code) && typeof q.candidateId === 'string')?.candidateId ?? `${view.documentId}-document`;
    proposedDocuments.push({ item: item(candidateId, 'proposed-document', { kind: 'proposed-document', about, candidateId, proposal: view.document }), candidateId, state: 'open', answer: null, applied: null, replacedBy: null });
  }

  return {
    about,
    proposedValues,
    questions,
    answers: [],
    received: [...proposedValues.map(p => p.item), ...proposedDocuments.map(p => p.item), ...questions.map(q => q.item)],
    writtenCandidates: {},
    identity: view.identity === 'not-mine' ? 'not-mine' : 'not-asked',
    documentDate: null,
    candidateDates: {},
    proposedDocuments,
    documentAnswers: {},
    notices: [...(view.notices ?? [])]
  };
}
