import { assert } from './test-utils/deps-node.js';
import { cmcConversation as cv } from '../ts/index.ts';
import { getModel } from '../ts/HDSModel/HDSModelInitAndSingleton.ts';
import { schemaIssues } from '../ts/utils/schemaCheck.ts';

// HDS_TEST_MODEL_BASE: a data-model build served locally, to test against a model before it is published
const MODEL_BASE = globalThis.process?.env?.HDS_TEST_MODEL_BASE ?? 'https://model.datasafe.dev';
const modelURL = `${MODEL_BASE}/pack.json`;
const ALERT_SCHEMA_URL = `${MODEL_BASE}/json-schemas/hds-conversation-alert.json`;
const COLLECTORS = ':_cmc:apps:hds-patient:collectors:reader--api-x';
const CONTACT_COLLECTORS = ':_cmc:apps:hds-bridge-reader:collectors:anna--api-x';
const CHANNEL = [
  { streamId: ':_cmc:inbox', level: 'create-only' },
  { streamId: COLLECTORS, level: 'contribute' }
];
const ENGINES = cv.vouchedEnginesFor('hds-bridge-reader');
const DOC = 'ckdoc0000001';

function apiError (id) {
  const e = new Error(id);
  e.innerObject = { id };
  return e;
}

/** An account as the platform keeps it, with a clock: `created` / `modified` in seconds, scope updates applied. */
function account ({ streams = [], events = [], accesses = [], tokenType = 'personal' } = {}) {
  const state = { streams: [...streams], events: new Map(events.map(e => [e.id, { ...e }])), calls: [], grant: null, n: 0, clock: 1000 };
  const tick = () => ++state.clock;
  state.accessInfo = async () => ({ type: tokenType });
  state.apiOne = async function (method, params, key) {
    state.calls.push({ method, params });
    const out = (k, v) => key ? v : { [k]: v };
    switch (method) {
      case 'streams.get':
        if (params.parentId && !state.streams.find(s => s.id === params.parentId)) throw apiError('unknown-referenced-resource');
        return out('streams', state.streams.filter(s => s.parentId === (params.parentId ?? null)).filter(s => params.state === 'all' || !s.trashed));
      case 'streams.create': {
        if (state.streams.find(s => s.id === params.id)) throw apiError('item-already-exists');
        const s = { parentId: null, ...params };
        state.streams.push(s);
        return out('stream', s);
      }
      case 'streams.delete': {
        const s = state.streams.find(x => x.id === params.id);
        if (!s) throw apiError('unknown-resource');
        if (!s.trashed) { s.trashed = true; return out('stream', s); }
        state.streams = state.streams.filter(x => x.id !== params.id);
        for (const [id, e] of state.events) {
          if (!e.streamIds.includes(params.id)) continue;
          e.streamIds = e.streamIds.filter(x => x !== params.id);
          if (e.streamIds.length === 0) state.events.delete(id);
        }
        return out('streamDeletion', { id: params.id });
      }
      case 'events.create': {
        const now = tick();
        const e = { id: 'ev-' + (++state.n), time: now, ...structuredClone(params), created: now, modified: now };
        state.events.set(e.id, e);
        return out('event', structuredClone(e));
      }
      case 'events.getOne': {
        const e = state.events.get(params.id);
        if (!e) throw apiError('unknown-resource');
        if (e.type === 'consent/scope-update-cmc' && e.content.applied == null) {
          e.content = { ...e.content, applied: true, status: 'completed' };
          state.grant = e.content.newPermissions;
        }
        return out('event', structuredClone(e));
      }
      case 'events.update': {
        const e = state.events.get(params.id);
        if (!e) throw apiError('unknown-resource');
        Object.assign(e, structuredClone(params.update), { modified: tick() });
        return out('event', structuredClone(e));
      }
      case 'events.delete': {
        const e = state.events.get(params.id);
        if (!e) throw apiError('unknown-resource');
        if (!e.trashed) { e.trashed = true; return out('event', e); }
        state.events.delete(params.id);
        return out('eventDeletion', { id: params.id });
      }
      case 'accesses.get':
        return out('accesses', accesses);
      case 'events.get': {
        // open-pryv content queries (`clientData` conditions, `exists` / `eq`); an older platform refuses the parameter
        if (params.clientData != null && state.contentQueries === false) throw apiError('invalid-parameters-format');
        const at = (obj, path) => path.split('.').reduce((o, k) => (o != null && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined), obj);
        const meets = (e) => (params.clientData ?? []).every(c => 'exists' in c ? (at(e.clientData, c.path) !== undefined) === c.exists : at(e.clientData, c.path) === c.eq);
        const inTree = (id) => params.streams.includes(id) || params.streams.some(p => state.streams.find(s => s.id === id)?.parentId === p);
        return out('events', [...state.events.values()]
          .filter(e => params.state === 'all' || !e.trashed)
          .filter(e => e.streamIds.some(inTree))
          .filter(meets)
          .filter(e => !params.types || params.types.includes(e.type))
          .filter(e => params.fromTime == null || e.time >= params.fromTime)
          .filter(e => params.toTime == null || e.time <= params.toTime)
          .map(e => structuredClone(e))
          .slice(params.skip ?? 0, (params.skip ?? 0) + (params.limit ?? Infinity)));
      }
      default:
        throw new Error('unexpected ' + method);
    }
  };
  return state;
}

const rel = (grant = [{ streamId: 'body-weight', level: 'read' }]) => ({ accessId: 'acc-1:2', localCollectorStreamId: COLLECTORS, grantedPermissions: [...grant, ...CHANNEL] });
const alertsOf = (conn) => [...conn.events.values()].filter(e => e.type === 'notification/alert-cmc');
const extraction = { engine: 'hds-reader', engineVersion: '0.3.0', kbVersion: '0.4.0', backend: 'text-layer' };

function pv (candidateId, over = {}) {
  return {
    kind: 'proposed-value',
    about: DOC,
    candidateId,
    printed: { label: 'Ferritine', value: '48', unit: 'ng/mL', refRange: '30 - 400' },
    anchor: { attachmentId: 'att1', page: 1, bbox: [8.5, 41.2, 83, 2.1] },
    proposal: {
      itemKey: 'body-blood-serum-ferritin',
      type: 'concentration/ug-l',
      content: 48,
      time: 1773316800,
      clientData: { hdsTimePrecision: 'day', hdsRefRange: { lowerLimit: 30, upperLimit: 400, text: '30 - 400' } }
    },
    status: 'clear',
    extraction,
    ...over
  };
}
const noProposal = ({ proposal, ...rest }) => rest;
const identityQuestion = { kind: 'question', about: DOC, code: 'is-this-yours', context: { identity: { name: 'DUPONT Marie-Claire', birthDate: '14.03.1985', birthDay: '1985-03-14' } } };
const PROFILE = { name: 'Marie Claire', surname: 'Dupont', dateOfBirth: '1985-03-14' };

/** The person's account with the relationship's two children granted, and the contact's view of them. */
async function setup () {
  const person = account();
  const contact = account();
  const r = rel();
  const ensured = await cv.ensureConversationStreams(person, r);
  const streams = cv.conversationStreamsOf(person.grant);
  return { person, contact, rel: { ...r, grantedPermissions: person.grant.concat(CHANNEL) }, streams, ensured };
}

describe('[CNV] cmcConversation', function () {
  before(async function () {
    this.timeout(20000);
    await getModel().load(modelURL);
  });

  describe('[CNV-S] schemaCheck', () => {
    it('[CNV1] the portable subset: types, required, additionalProperties, patterns, tuples, oneOf by kind', () => {
      const schema = {
        type: 'object',
        required: ['kind'],
        oneOf: [
          { type: 'object', additionalProperties: false, required: ['kind', 'n'], properties: { kind: { type: 'string', enum: ['a'] }, n: { type: 'integer', minimum: 1 } } },
          { type: 'object', additionalProperties: false, required: ['kind', 'b'], properties: { kind: { type: 'string', enum: ['b'] }, b: { type: 'array', items: [{ type: 'number' }, { type: 'number' }], additionalItems: false, minItems: 2 } } }
        ]
      };
      assert.deepStrictEqual(schemaIssues(schema, { kind: 'a', n: 2 }), []);
      assert.deepStrictEqual(schemaIssues(schema, { kind: 'a', n: 0 }), ['n: below 1']);
      assert.deepStrictEqual(schemaIssues(schema, { kind: 'b', b: [1, 2, 3] }), ['b[2]: not allowed']);
      assert.deepStrictEqual(schemaIssues(schema, { kind: 'a', n: 1, x: 1 }), ['x: not allowed']);
      assert.deepStrictEqual(schemaIssues(schema, { kind: 'c' }), ['(root): matches none of the allowed shapes']);
      assert.deepStrictEqual(schemaIssues({ type: 'string', pattern: '^[!-~]{1,4}$' }, 'été'), ['(root): does not match ^[!-~]{1,4}$']);
      assert.deepStrictEqual(schemaIssues({ type: ['number', 'object'] }, 'x'), ['(root): must be number or object']);
    });
  });

  describe('[CNV-A] alerts', () => {
    it('[CNV10p] 2.111.0: every alert is read, page after page (1,200: those past the first 500 returned still parsed); `limit` one request; `fromTime` / `modifiedSince` passed on', async () => {
      const person = account();
      const from = { username: 'reader', host: 'x' };
      const post = (hds, time) => person.apiOne('events.create', { streamIds: [COLLECTORS], type: 'notification/alert-cmc', time, content: { hds, from } }, 'event');
      for (let i = 0; i < 1197; i++) await post({ kind: 'task-status', about: 'd' + i, status: 'thinking', attempt: 1 }, 5000 + i);
      // returned after the first 1,197 (as a platform returns the oldest last)
      await post({ kind: 'task-status', about: 'old', status: 'thinking', attempt: 1 }, 1000);
      await post({ kind: 'task-status', about: 'old', status: 'done', attempt: 1 }, 1001);
      await post({ kind: 'notice', code: 'typed-text-not-read' }, 1002);
      person.calls.length = 0;
      const alerts = await cv.listConversationAlerts(person, COLLECTORS);
      assert.strictEqual(alerts.length, 1200);
      assert.strictEqual(cv.taskStatusOf(alerts, 'old')?.hds.status, 'done');
      assert.ok(alerts.some(a => a.kind === 'notice' && a.hds.code === 'typed-text-not-read'));
      assert.deepStrictEqual(alerts.map(a => a.time), [...alerts.map(a => a.time)].sort((a, b) => a - b), 'oldest first');
      assert.deepStrictEqual(person.calls.map(c => [c.params.skip, c.params.limit]), [[0, 1000], [1000, 1000], [2000, 1000], [3000, 1000], [4000, 1000]]);
      person.calls.length = 0;
      assert.strictEqual((await cv.listConversationAlerts(person, COLLECTORS, { limit: 10 })).length, 10);
      assert.deepStrictEqual(person.calls.map(c => [c.params.skip, c.params.limit]), [[undefined, 10]]);
      person.calls.length = 0;
      await cv.listConversationAlerts(person, COLLECTORS, { fromTime: 1001, modifiedSince: 7 });
      assert.ok(person.calls.length > 0 && person.calls.every(c => c.params.fromTime === 1001 && c.params.modifiedSince === 7));
    });

    it('[CNV10] the mirrored hds schema equals the published one (descriptions aside)', async () => {
      const published = await (await fetch(ALERT_SCHEMA_URL)).json();
      const strip = (o) => Array.isArray(o)
        ? o.map(strip)
        : (o && typeof o === 'object')
            ? Object.fromEntries(Object.entries(o).filter(([k]) => !['description', 'title', '$id', '$schema'].includes(k)).map(([k, v]) => [k, strip(v)]))
            : o;
      assert.deepStrictEqual(strip(cv.CONVERSATION_ALERT_HDS_SCHEMA), strip(published));
    });

    it('[CNV10h] holdCode on on-hold only (4.60.0); holdCodeOf reads it tolerantly', () => {
      const hold = { kind: 'task-status', about: DOC, status: 'on-hold', attempt: 1, holdCode: cv.HOLD_CODES.DAILY_LIMIT };
      assert.deepStrictEqual(cv.checkConversationAlertHds(hold), []);
      assert.deepStrictEqual(cv.buildConversationAlertContent(hold).hds, hold);
      assert.deepStrictEqual(cv.checkConversationAlertHds({ ...hold, status: 'reading' }), ['hds: holdCode only with status on-hold']);
      assert.ok(cv.checkConversationAlertHds({ ...hold, holdCode: 'Daily limit' }).length > 0, 'a code, never a message');
      assert.equal(cv.holdCodeOf({ hds: hold }), 'daily-limit');
      assert.equal(cv.holdCodeOf({ hds: { ...hold, holdCode: 'x-acme-queue' } }), 'x-acme-queue');
      assert.equal(cv.holdCodeOf({ hds: { ...hold, status: 'reading' } }), null, 'ignored on any other status');
      assert.equal(cv.holdCodeOf({ hds: { kind: 'task-status', about: DOC, status: 'on-hold', attempt: 1 } }), null);
      assert.equal(cv.holdCodeOf(null), null);
      assert.deepStrictEqual([...cv.HOLD_CODE_ORDER], ['paused', 'monthly-limit', 'daily-limit', 'busy']);
      // 4.67.0: monthly-limit, a code like the others
      const monthly = { ...hold, holdCode: cv.HOLD_CODES.MONTHLY_LIMIT };
      assert.deepStrictEqual(cv.checkConversationAlertHds(monthly), []);
      assert.equal(cv.holdCodeOf({ hds: monthly }), 'monthly-limit');
    });

    it('[CNV10c] notRead is a count a contact may post (4.36.0)', () => {
      const hds = { kind: 'task-status', about: DOC, status: 'awaiting-answers', attempt: 1, counts: { proposed: 140, questions: 6, notRead: 11 } };
      assert.deepStrictEqual(cv.buildConversationAlertContent(hds).hds, hds);
    });

    it('[CNV10b] on-hold is a status a contact may post (4.33.0)', () => {
      const hds = { kind: 'task-status', about: DOC, status: 'on-hold', attempt: 2 };
      assert.deepStrictEqual(cv.buildConversationAlertContent(hds).hds, hds);
    });

    it('[CNV11] alert content: fixed words in each language, `pt-BR` sent as `pt`, code, checked hds; never a value', () => {
      assert.deepStrictEqual(cv.buildConversationAlertContent({ kind: 'proposed-values', about: DOC, count: 2 }), {
        level: 'info',
        title: { en: 'Proposed values', fr: 'Valeurs proposées', es: 'Valores propuestos', it: 'Valori proposti', pt: 'Valores propostos' },
        body: { en: 'Your contact proposes values read from a document. Please check them.', fr: 'Votre contact propose des valeurs lues dans un document. Merci de les vérifier.', es: 'Su contacto propone valores leídos en un documento. Compruébelos, por favor.', it: 'Il suo contatto propone valori letti in un documento. Li controlli, per favore.', pt: 'Seu contato propõe valores lidos em um documento. Confira-os.' },
        code: 'hds-proposed-values',
        hds: { kind: 'proposed-values', about: DOC, count: 2 }
      });
      assert.throws(() => cv.buildConversationAlertContent({ kind: 'proposed-values', about: DOC, count: 2, value: 48 }), (e) => e.innerObject?.reason === 'invalid-alert');
      assert.throws(() => cv.buildConversationAlertContent({ kind: 'task-status', about: DOC, status: 'error', attempt: 1 }), /errorCode is required/);
      assert.throws(() => cv.buildConversationAlertContent({ kind: 'notice', code: 'Not A Code' }));
      assert.throws(() => cv.buildConversationAlertContent({ kind: 'job' }));
    });

    it('[CNV12] parse: duplicates kept once per key, direction from `from`; the state is the latest task-status by time', () => {
      const a = (id, time, hds, from) => ({ id, time, type: 'notification/alert-cmc', content: { hds, ...(from ? { from: { username: 'reader', host: 'x' } } : {}) } });
      const parsed = cv.parseConversationAlerts([
        a('t2', 2, { kind: 'task-status', about: DOC, status: 'reading', attempt: 1 }, true),
        a('t1', 1, { kind: 'task-status', about: DOC, status: 'received', attempt: 1 }, true),
        a('t2b', 2, { kind: 'task-status', about: DOC, status: 'reading', attempt: 1 }, true), // second device
        a('p1', 3, { kind: 'proposed-values', about: DOC, count: 2 }, true),
        a('p2', 4, { kind: 'proposed-values', about: DOC, count: 1 }, true),
        a('q1', 5, { kind: 'question', eventId: 'q', about: DOC }, true),
        a('x1', 6, { kind: 'answer', eventId: 'ans', inReplyTo: 'q', about: DOC }),
        a('d1', 7, { kind: 'document-shared', eventId: DOC }, true)
      ]);
      // of two alerts with one key the latest by time is kept (4.69.0): p2, not p1
      assert.deepStrictEqual(parsed.map(p => [p.alertEventId, p.direction]), [['t1', 'received'], ['t2b', 'received'], ['p2', 'received'], ['q1', 'received'], ['x1', 'sent']]);
      assert.strictEqual(cv.taskStatusOf(parsed, DOC).hds.status, 'reading');
      assert.strictEqual(cv.taskStatusOf(parsed, 'other'), null);
      // a restarted contact reuses attempt 1: its later `reading` is the state, not the earlier `done` (R4)
      const restarted = cv.parseConversationAlerts([
        a('r1', 1, { kind: 'task-status', about: DOC, status: 'reading', attempt: 1 }, true),
        a('r2', 2, { kind: 'task-status', about: DOC, status: 'done', attempt: 1 }, true),
        a('r3', 3, { kind: 'task-status', about: DOC, status: 'reading', attempt: 1 }, true)
      ]);
      assert.strictEqual(cv.taskStatusOf(restarted, DOC).hds.status, 'reading');
    });

    it('[CNV12b] parse: a reading\'s progress is part of the task-status key (4.69.0); a true duplicate still shows once, the latest', () => {
      const a = (id, time, hds) => ({ id, time, type: 'notification/alert-cmc', content: { hds, from: { username: 'reader', host: 'x' } } });
      const reading = (progress) => ({ kind: 'task-status', about: DOC, status: 'reading', attempt: 1, ...(progress ? { progress } : {}) });
      const parsed = cv.parseConversationAlerts([
        a('r0', 1, reading()),
        a('g1', 2, reading({ step: 'grid-found', total: 12 })),
        a('g1b', 3, reading({ step: 'grid-found', total: 12 })), // second device
        a('p3', 4, reading({ step: 'rows-read', done: 3, total: 12 })),
        a('p6', 5, reading({ step: 'rows-read', done: 6, total: 12 })),
        a('p6b', 6, reading({ step: 'rows-read', done: 6, total: 12 })), // second device
        a('r0b', 7, reading()) // the plain reading again: one key with r0, the latest kept
      ]);
      assert.deepStrictEqual(parsed.map(p => p.alertEventId), ['g1b', 'p3', 'p6b', 'r0b']);
      assert.strictEqual(cv.taskStatusOf(parsed, DOC).alertEventId, 'r0b');
      // a document shared again after an error is read from attempt 1: its new `received` does not fold into the first
      const again = cv.parseConversationAlerts([
        a('x1', 1, { kind: 'task-status', about: DOC, status: 'received', attempt: 1 }),
        a('x2', 2, { kind: 'task-status', about: DOC, status: 'error', attempt: 1, errorCode: 'unreadable' }),
        a('x3', 3, { kind: 'task-status', about: DOC, status: 'received', attempt: 1 })
      ]);
      assert.deepStrictEqual(again.map(p => p.alertEventId), ['x2', 'x3']);
      assert.strictEqual(cv.taskStatusOf(again, DOC).hds.status, 'received');
    });

    it('[CNV13] parse: a notice speaks of one read (4.45.0): a later read drops the earlier read\'s notices, a repeated one is the latest', () => {
      const a = (id, time, hds, from = true) => ({ id, time, type: 'notification/alert-cmc', content: { hds, ...(from ? { from: { username: 'reader', host: 'x' } } : {}) } });
      const N = cv.NOTICE_CODES;
      const parsed = cv.parseConversationAlerts([
        a('ready', 0, { kind: 'notice', code: N.READY }),
        a('r1', 1, { kind: 'task-status', about: DOC, status: 'received', attempt: 1 }),
        a('n1', 2, { kind: 'notice', code: N.LINES_MAY_BE_MISSING, about: DOC }),
        a('n2', 2, { kind: 'notice', code: N.COLUMNS_NOT_READ, about: DOC }),
        a('o1', 2, { kind: 'notice', code: N.KIND_NOT_READ, about: 'other' }),
        a('r2', 5, { kind: 'task-status', about: DOC, status: 'received', attempt: 1 }),
        a('n3', 6, { kind: 'notice', code: N.LINES_MAY_BE_MISSING, about: DOC }),
        a('n4', 6, { kind: 'notice', code: N.LINES_MAY_BE_MISSING, about: DOC }) // second device
      ]);
      assert.deepStrictEqual(parsed.filter(p => p.kind === 'notice').map(p => p.alertEventId), ['ready', 'o1', 'n4']);
      // the same notice sent by her app (direction sent) is not dropped by the contact's `received`
      const sent = cv.parseConversationAlerts([
        a('s1', 1, { kind: 'notice', code: N.GRID_NOT_LOCATED, about: DOC }, false),
        a('r3', 2, { kind: 'task-status', about: DOC, status: 'received', attempt: 1 })
      ]);
      assert.deepStrictEqual(sent.map(p => p.alertEventId), ['s1', 'r3']);
      assert.deepStrictEqual(Object.values(N).filter(c => !/^[a-z0-9][a-z0-9-]{0,63}$/.test(c)), []);
    });

    it('[CNV13b] pages-not-read (4.47.0): a notice a contact may post about a document', () => {
      assert.strictEqual(cv.NOTICE_CODES.PAGES_NOT_READ, 'pages-not-read');
      const hds = { kind: 'notice', code: cv.NOTICE_CODES.PAGES_NOT_READ, about: DOC };
      assert.deepStrictEqual(cv.buildConversationAlertContent(hds).hds, hds);
    });
  });

  describe('[CNV-R] writer rules', () => {
    it('[CNV20] the pack schema and the conditions on one event', () => {
      assert.deepStrictEqual(cv.checkConversationItem(pv('c1')), []);
      assert.deepStrictEqual(cv.checkConversationItem(identityQuestion), []);
      assert.match(cv.checkConversationItem({ ...pv('c1'), confidence: 0.9 }).join(), /confidence: not allowed/);
      assert.match(cv.checkConversationItem(pv('c1', { status: 'kept-aside' })).join(), /reason is required/);
      const noPrecision = pv('c1');
      delete noPrecision.proposal.clientData.hdsTimePrecision;
      assert.match(cv.checkConversationItem(noPrecision).join(), /hdsTimePrecision/);
      assert.match(cv.checkConversationItem({ kind: 'question', about: DOC, code: 'which-unit', candidateId: 'c1' }).join(), /options are required/);
      assert.match(cv.checkConversationItem({ kind: 'question', about: DOC, code: 'is-fasting', candidateId: 'c1', options: ['yes', 'maybe'] }).join(), /exactly yes, no/);
      assert.match(cv.checkConversationItem({ ...identityQuestion, candidateId: 'c1' }).join(), /no candidateId/);
      assert.match(cv.checkConversationItem({ kind: 'question', about: DOC, code: 'which-date', context: { identity: { name: 'X' } } }).join(), /dates only/);
      assert.match(cv.checkConversationItem({ kind: 'question', about: DOC, code: 'what-colour' }).join(), /unknown code/);
      assert.deepStrictEqual(cv.checkConversationItem({ kind: 'question', about: DOC, code: 'x-acme-consent' }), []);
      assert.match(cv.checkConversationItem({ kind: 'answer', inReplyTo: 'q', about: DOC, action: 'skip', written: [{ candidateId: 'c', eventId: 'e' }], candidateIds: ['c'] }).join(), /no written/);
      assert.match(cv.checkConversationItem({ kind: 'answer', inReplyTo: 'q', about: DOC, action: 'correct', candidateIds: ['a', 'b'], written: [{ candidateId: 'a', eventId: 'e' }] }).join(), /exactly one/);
      assert.match(cv.checkConversationItem({ kind: 'answer', inReplyTo: 'q', about: DOC, action: 'choose' }).join(), /option is required/);
    });

    it('[CNV20b] a date\'s anchor (4.47.0): with its bbox and eventId = about, and no label; the other anchors name their document', () => {
      const anchor = { eventId: DOC, attachmentId: 'att1', page: 1, bbox: [60.2, 9.1, 18.5, 2.4] };
      const whichDate = (date, code = 'which-date', extra = {}) => ({ kind: 'question', about: DOC, code, context: { dates: [date] }, ...extra });
      const read = { day: '2026-03-12', text: '12.03.2026', role: 'sampling', anchor };
      assert.deepStrictEqual(cv.checkConversationItem(whichDate(read)), []);
      assert.deepStrictEqual(cv.checkConversationItem(whichDate(read, 'which-document-date', { candidateId: 'd1' })), []);
      // a date copied from a text layer: a label, and an anchor or none
      assert.deepStrictEqual(cv.checkConversationItem(whichDate({ day: '2026-03-12', text: '12.03.2026', label: 'Prélevé le', role: 'sampling' })), []);
      const { bbox: _b, ...noBox } = anchor;
      assert.match(cv.checkConversationItem(whichDate({ ...read, anchor: noBox })).join(), /dates\[0\]\.anchor needs its bbox/);
      assert.match(cv.checkConversationItem(whichDate({ ...read, anchor: { ...anchor, eventId: 'other' } })).join(), /dates\[0\]\.anchor\.eventId must be about/);
      const { eventId: _e, ...noEventId } = anchor;
      assert.match(cv.checkConversationItem(whichDate({ ...read, anchor: noEventId })).join(), /dates\[0\]\.anchor\.eventId must be about/);
      assert.match(cv.checkConversationItem(whichDate({ ...read, label: 'Prélevé le' })).join(), /carries no label/);
      assert.match(cv.checkConversationItem(whichDate({ ...read, anchor: { ...anchor, text: '12.03.2026' } })).join(), /not allowed/, 'the anchor shape is closed');
      // the second date of two is checked too
      assert.match(cv.checkConversationItem({ ...whichDate(read), context: { dates: [read, { ...read, day: '2026-03-13', anchor: noBox }] } }).join(), /dates\[1\]/);
      // is-this-yours on a picture: the identity block's box, no identity; its anchor names its document
      assert.deepStrictEqual(cv.checkConversationItem({ kind: 'question', about: DOC, code: 'is-this-yours', context: { anchor } }), []);
      assert.match(cv.checkConversationItem({ kind: 'question', about: DOC, code: 'is-this-yours', context: { anchor: { ...anchor, eventId: 'other' } } }).join(), /context\.anchor\.eventId must be about/);
      assert.match(cv.checkConversationItem(pv('c1', { anchor: { ...anchor, eventId: 'other' } })).join(), /anchor\.eventId must be about/);
      assert.deepStrictEqual(cv.checkConversationItem(pv('c1', { anchor })), []);
    });

    it('[CNV21] R9: the value alone', () => {
      assert.strictEqual(cv.checkValueProposal({ itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content: 48 }), null);
      assert.strictEqual(cv.checkValueProposal({ itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content: '48' }), 'invalid-content');
      assert.strictEqual(cv.checkValueProposal({ itemKey: 'body-blood-serum-ferritin', type: 'mass/kg', content: 48 }), 'type-not-of-item');
      assert.strictEqual(cv.checkValueProposal({ itemKey: 'no-such-item', type: 'mass/kg', content: 48 }), 'unknown-item');
      assert.strictEqual(cv.checkValueProposal({ itemKey: 'sync-status', type: 'x/y', content: {} }), 'item-not-allowed');
      assert.strictEqual(cv.checkValueProposal({ itemKey: 'document', type: 'file/xds-v1', content: {} }), 'item-not-allowed');
      assert.strictEqual(cv.checkValueProposal({ itemKey: 'genetics-variant', type: 'x/y', content: {} }), 'item-not-allowed');
      assert.strictEqual(cv.checkValueProposal(null), 'no-proposal');
    });

    it('[CNV22] profile match: full names in any order, accents, hyphens; an initial or no birth date never matches', () => {
      const id = { name: 'DUPONT Marie-Claire', birthDay: '1985-03-14' };
      assert.strictEqual(cv.profileMatch(id, PROFILE), true);
      assert.strictEqual(cv.profileMatch({ name: 'Dupônt marie claire', birthDay: '1985-03-14' }, PROFILE), true);
      assert.strictEqual(cv.profileMatch({ name: 'DUPONT M.', birthDay: '1985-03-14' }, PROFILE), false);
      assert.strictEqual(cv.profileMatch({ name: 'DUPONT Marie', birthDay: '1985-03-14' }, PROFILE), false);
      assert.strictEqual(cv.profileMatch({ name: 'DUPONT Marie-Claire' }, PROFILE), false);
      assert.strictEqual(cv.profileMatch(id, { ...PROFILE, dateOfBirth: null }), false);
      assert.strictEqual(cv.profileMatch(id, { ...PROFILE, dateOfBirth: '1985-03-15' }), false);
    });

    it('[CNV22b] profile match with her other names (4.47.0): a missing part is her profile\'s; nickname, an unknown use or a blank part never matches', () => {
      const born = '1985-03-14';
      const maiden = { name: 'MARTIN Marie-Claire', birthDay: born };
      const match = (identity, otherNames, profile = PROFILE) => cv.profileMatch(identity, { ...profile, otherNames });
      // family only: her profile's given name with it; absent use matches
      assert.strictEqual(match(maiden, [{ family: 'Martin', use: 'maiden' }]), true);
      assert.strictEqual(match(maiden, [{ family: 'Martin' }]), true, 'absent use matches');
      assert.strictEqual(match(maiden, [{ family: 'Martin', use: null }]), true, 'null use is absent');
      assert.strictEqual(match(maiden, []), false);
      assert.strictEqual(match(maiden, null), false);
      // given only: with her profile's family name
      assert.strictEqual(match({ name: 'DUPONT Claire', birthDay: born }, [{ given: 'Claire', use: 'usual' }]), true);
      // both parts, the profile's names not needed
      assert.strictEqual(match({ name: 'Martin, Anne', birthDay: born }, [{ given: 'Anne', family: 'MARTIN', use: 'old' }], { dateOfBirth: born }), true);
      assert.strictEqual(match({ name: 'Martin, Anne', birthDay: born }, [{ given: 'Anne', use: 'old' }], { dateOfBirth: born }), false, 'a part missing on both sides never matches');
      // nickname, an unknown use
      assert.strictEqual(match(maiden, [{ family: 'Martin', use: 'nickname' }]), false);
      assert.strictEqual(match(maiden, [{ family: 'Martin', use: 'anonymous' }]), false);
      // a blank part after normalisation never matches, nor falls back to the profile's
      assert.strictEqual(match({ name: 'MARTIN', birthDay: born }, [{ given: ' - ', family: 'Martin', use: 'official' }]), false);
      assert.strictEqual(match({ name: 'Marie Claire', birthDay: born }, [{ family: '', given: 'Marie Claire' }]), false);
      assert.strictEqual(match({ name: 'Marie Claire', birthDay: born }, [{ family: ' ', given: 'Marie Claire' }]), false);
      // whole token-set equality, as for the profile: an initial, a missing or an extra token never matches
      assert.strictEqual(match({ name: 'MARTIN M.', birthDay: born }, [{ family: 'Martin' }]), false);
      assert.strictEqual(match({ name: 'MARTIN Marie-Claire Anne', birthDay: born }, [{ family: 'Martin' }]), false);
      assert.strictEqual(match({ name: 'Märtin marie claire', birthDay: born }, [{ family: 'MARTIN' }]), true);
      // the birth date condition is unchanged; the profile's own names still match beside other names
      assert.strictEqual(match({ ...maiden, birthDay: '1985-03-15' }, [{ family: 'Martin' }]), false);
      assert.strictEqual(match(maiden, [{ family: 'Martin' }], { ...PROFILE, dateOfBirth: null }), false);
      assert.strictEqual(match({ name: 'DUPONT Marie-Claire', birthDay: born }, [{ family: 'Martin', use: 'nickname' }]), true);
      assert.strictEqual(match(maiden, [{ family: 'Durand' }, { family: 'Martin', use: 'nickname' }, { family: 'Martin', use: 'maiden' }]), true, 'any one of them');
    });

    it('[CNV22c] otherNamesOf: her non-trashed other names; none when the root is absent or not granted', async () => {
      const person = account({
        streams: [{ id: 'other-names', name: 'Other names', parentId: null }],
        events: [
          { id: 'o1', streamIds: ['other-names'], type: 'contact/other-name-v1', time: 1, content: { family: 'Martin', use: 'maiden' } },
          { id: 'o2', streamIds: ['other-names'], type: 'contact/other-name-v1', time: 2, content: { given: 'Claire' } },
          { id: 'o3', streamIds: ['other-names'], type: 'contact/other-name-v1', time: 3, content: { family: 'Durand' }, trashed: true },
          { id: 'o4', streamIds: ['other-names'], type: 'note/txt', time: 4, content: 'Martin' }
        ]
      });
      assert.deepStrictEqual(await cv.otherNamesOf(person), [{ family: 'Martin', use: 'maiden' }, { given: 'Claire' }]);
      const call = person.calls.find(c => c.method === 'events.get');
      assert.deepStrictEqual([call.params.streams, call.params.types], [['other-names'], ['contact/other-name-v1']]);
      assert.deepStrictEqual(await cv.otherNamesOf(account()), []);
      for (const id of ['unknown-referenced-resource', 'forbidden', 'unknown-resource']) {
        assert.deepStrictEqual(await cv.otherNamesOf({ apiOne: async () => { throw apiError(id); } }), [], id);
      }
      await assert.rejects(cv.otherNamesOf({ apiOne: async () => { throw apiError('invalid-access-token'); } }));
    });

    it('[CNV23] labels from direction and viewer, never the name; ids conv- and 12 base36', () => {
      assert.strictEqual(cv.conversationStreamLabel('received', 'person', 'fr'), 'Reçu dans les conversations');
      assert.strictEqual(cv.conversationStreamLabel('sent', 'contact', 'de'), 'Answers shared with you');
      const id = cv.newConversationStreamId();
      assert.match(id, /^conv-[a-z0-9]{12}$/);
      assert.ok(cv.isConversationStreamId(id) && !cv.isConversationStreamId('conv-x'));
    });
  });

  describe('[CNV-P] streams and reading', () => {
    it('[CNV30] first time: root and two children created, contribute on received and read on sent in one scope update', async () => {
      const { person, ensured, streams } = await setup();
      assert.deepStrictEqual(person.streams.find(s => s.id === 'conversation-items'), { parentId: null, id: 'conversation-items', name: 'Conversation items' });
      assert.deepStrictEqual(streams, { received: ensured.received, sent: ensured.sent });
      assert.deepStrictEqual(person.streams.find(s => s.id === ensured.received).clientData, { hdsConversationItems: { relationship: 'acc-1', direction: 'received' } });
      assert.deepStrictEqual(person.grant, [{ streamId: 'body-weight', level: 'read' }, { streamId: ensured.received, level: 'contribute' }, { streamId: ensured.sent, level: 'read' }]);
      assert.strictEqual([...person.events.values()].filter(e => e.type === 'consent/scope-update-cmc').length, 1);
      const again = await cv.ensureConversationStreams(person, { ...rel(), grantedPermissions: person.grant.concat(CHANNEL) });
      assert.deepStrictEqual([again.received, again.sent, again.scopeUpdate], [ensured.received, ensured.sent, null]);
    });

    it('[CNV31] R2: a kind on the wrong child, another type, a trashed item or one outside the children is not read', () => {
      const streams = { received: 'conv-rrrrrrrrrrrr', sent: 'conv-ssssssssssss' };
      const e = (id, streamIds, content, extra = {}) => ({ id, streamIds, type: 'message/hds-conversation-v1', content, time: 1, created: 1, modified: 1, ...extra });
      const items = cv.parseConversationItems([
        e('a', [streams.received], pv('c1')),
        e('b', [streams.sent], pv('c2')),
        e('c', [streams.received], { kind: 'answer', about: DOC, inReplyTo: 'a', action: 'skip' }),
        e('d', ['conv-oooooooooooo'], pv('c3')),
        e('f', [streams.received], pv('c4'), { trashed: true }),
        e('g', [streams.received], { kind: 'summary', about: DOC }),
        { ...e('h', [streams.received], pv('c5')), type: 'message/hds-reader-v1' }
      ], streams);
      assert.deepStrictEqual(items.map(i => i.id), ['a']);
    });

    it('[CNV32] R3 void: an answer is void once an event it covers was modified after it', () => {
      const streams = { received: 'conv-rrrrrrrrrrrr', sent: 'conv-ssssssssssss' };
      const e = (id, streamIds, content, t) => ({ id, streamIds, type: 'message/hds-conversation-v1', content, time: t, created: t, modified: t });
      const items = cv.parseConversationItems([
        e('p1', [streams.received], pv('c1'), 1),
        e('a1', [streams.sent], { kind: 'answer', about: DOC, inReplyTo: 'p1', action: 'skip', candidateIds: ['c1'] }, 2)
      ], streams);
      assert.strictEqual(cv.conversationOf(items, DOC).proposedValues[0].state, 'skipped');
      items[0].modified = 3;
      assert.strictEqual(cv.conversationOf(items, DOC).proposedValues[0].state, 'open');
    });

    it('[CNV33] R10 sets hold every received item (a duplicate candidate included); a written entry counts only on confirm or correct', () => {
      const streams = { received: 'conv-rrrrrrrrrrrr', sent: 'conv-ssssssssssss' };
      const e = (id, streamIds, content, t) => ({ id, streamIds, type: 'message/hds-conversation-v1', content, time: t, created: t, modified: t });
      const items = cv.parseConversationItems([
        e('p1', [streams.received], pv('c1'), 1),
        e('p1b', [streams.received], pv('c1'), 2), // a racing retry created it twice
        e('a1', [streams.sent], { kind: 'answer', about: DOC, inReplyTo: 'p1b', action: 'skip', candidateIds: ['c1'], written: [{ candidateId: 'c1', eventId: 'v' }] }, 3)
      ], streams);
      const conv = cv.conversationOf(items, DOC);
      assert.strictEqual(conv.proposedValues[0].state, 'skipped', 'a skip carrying written is not a confirmation');
      assert.deepStrictEqual(conv.writtenCandidates, {});
      assert.deepStrictEqual(cv.itemsOfDocument(conv).sort(), ['p1', 'p1b']);
      assert.deepStrictEqual(cv.itemsToDeleteAtDone(conv).sort(), ['p1', 'p1b']);
    });

    it('[CNV34] R8 on writing: unknown clientData values are dropped; an unknown which-date precision gives no date', () => {
      const item = { id: 'p1', about: DOC, content: pv('c1', { proposal: { ...pv('c1').proposal, clientData: { hdsTimePrecision: 'week', hdsInterpretation: 'Z', hdsFlag: 'H' } } }) };
      const ev = cv.valueEventOf(item);
      assert.deepStrictEqual([ev.clientData.hdsTimePrecision, ev.clientData.hdsInterpretation, ev.clientData.hdsFlag], [undefined, undefined, 'H']);
      const streams = { received: 'conv-rrrrrrrrrrrr', sent: 'conv-ssssssssssss' };
      const e = (id, streamIds, content, t) => ({ id, streamIds, type: 'message/hds-conversation-v1', content, time: t, created: t, modified: t });
      const conv = cv.conversationOf(cv.parseConversationItems([
        e('q', [streams.received], { kind: 'question', about: DOC, code: 'which-date' }, 1),
        e('a', [streams.sent], { kind: 'answer', about: DOC, inReplyTo: 'q', action: 'confirm', time: 5, timePrecision: 'fortnight' }, 2)
      ], streams), DOC);
      assert.strictEqual(conv.documentDate, null);
    });
  });

  describe('[CNV-RS] a value rescaled by its item (data-model 4.101.0)', () => {
    // total cholesterol printed `1,85 g/L`, stored 185 mg/dL by the item's entry g/L -> mg/dL x 100
    const RESCALED = { value: 1.85, unit: 'g/L' };
    const cholesterol = (candidateId, over = {}, cd = {}) => pv(candidateId, {
      printed: { label: 'Cholestérol total', value: '1,85', unit: 'g/L', refRange: '1,50 - 2,00' },
      proposal: {
        itemKey: 'body-blood-serum-cholesterol-total',
        type: 'concentration/mg-dl',
        content: 185,
        time: 1773316800,
        clientData: { hdsTimePrecision: 'day', hdsRefRange: { lowerLimit: 150, upperLimit: 200, text: '1,50 - 2,00' }, hdsRescaledFrom: RESCALED, ...cd }
      },
      ...over
    });
    const misapplied = (candidateId) => cholesterol(candidateId, { proposal: { ...cholesterol(candidateId).proposal, content: 18500 } });
    const streams = { received: 'conv-rrrrrrrrrrrr', sent: 'conv-ssssssssssss' };
    const viewOf = (content) => {
      const e = { id: 'p-' + content.candidateId, streamIds: [streams.received], type: 'message/hds-conversation-v1', content, time: 1, created: 1, modified: 1 };
      return cv.conversationOf(cv.parseConversationItems([e], streams), DOC).proposedValues[0];
    };

    it('[CNVRS1] R9: a proposal with hdsRescaledFrom is confirmable only when the key passes the check (x100 misapplied, a wrong type or unit, an item stored as printed)', () => {
      assert.strictEqual(cv.proposalRefusal(viewOf(cholesterol('c1')), ENGINES), null);
      assert.strictEqual(cv.proposalRefusal(viewOf(misapplied('c2')), ENGINES), 'rescaled-from', 'the factor applied twice');
      assert.strictEqual(cv.proposalRefusal(viewOf(cholesterol('c3', {}, { hdsRescaledFrom: { value: 1.85, unit: 'mg/L' } })), ENGINES), 'rescaled-from', 'a unit the item does not list');
      assert.strictEqual(cv.proposalRefusal(viewOf(cholesterol('c4', { proposal: { ...cholesterol('c4').proposal, type: 'concentration/mmol-l', content: 185 } })), ENGINES), 'rescaled-from', 'not the entry\'s to');
      assert.strictEqual(cv.proposalRefusal(viewOf(pv('c5', { proposal: { ...pv('c5').proposal, clientData: { hdsTimePrecision: 'day', hdsRescaledFrom: { value: 48, unit: 'ug/L' } } } })), ENGINES), 'rescaled-from', 'an item with no list: stored as printed, never a key');
      assert.strictEqual(cv.proposalRefusal(viewOf(cholesterol('c6', {}, { hdsRescaledFrom: { value: '1.85', unit: 'g/L' } })), ENGINES), 'rescaled-from', 'not the schema\'s shape');
      assert.strictEqual(cv.proposalRefusal(viewOf(cholesterol('c7', {}, { hdsRescaledFrom: { value: 1.85, unit: 'g/l' } })), ENGINES), null, 'the unit compared by reading');
      // the contact's writer check (§ What a writer MUST include)
      assert.deepStrictEqual(cv.checkConversationItem(cholesterol('c1')), []);
      assert.match(cv.checkConversationItem(misapplied('c2')).join(), /hdsRescaledFrom fails the check/);
    });

    it('[CNVRS2] writing: the key copied under the check; her correct in the printed unit rewrites it; a correct on the stored scale drops it', () => {
      const item = (content) => ({ id: 'p-' + content.candidateId, about: DOC, content });
      const confirmed = cv.valueEventOf(item(cholesterol('c1')));
      assert.deepStrictEqual([confirmed.type, confirmed.content, confirmed.clientData.hdsRescaledFrom], ['concentration/mg-dl', 185, RESCALED]);
      assert.deepStrictEqual(confirmed.clientData.hdsRefRange, { lowerLimit: 150, upperLimit: 200, text: '1,50 - 2,00' });
      assert.strictEqual(confirmed.clientData.hdsExtraction.corrected, undefined);
      assert.strictEqual(cv.valueEventOf(item(misapplied('c2'))).clientData.hdsRescaledFrom, undefined, 'a key that fails is never written');
      // her figure, typed as printed: the same entry applied, the key rewritten, the printed unit kept
      const printed = cv.correctionInPrintedUnit(item(cholesterol('c1')), '1.9');
      assert.deepStrictEqual(printed, {
        itemKey: 'body-blood-serum-cholesterol-total',
        type: 'concentration/mg-dl',
        content: 190,
        clientData: { hdsTimePrecision: 'day', hdsRefRange: { lowerLimit: 150, upperLimit: 200, text: '1,50 - 2,00' }, hdsRescaledFrom: { value: 1.9, unit: 'g/L' } }
      });
      assert.strictEqual(cv.correctionInPrintedUnit(item(cholesterol('c1')), '1.15').content, 115, 'on the digits, never 114.99999999999999');
      const corrected = cv.valueEventOf(item(cholesterol('c1')), { correction: printed });
      assert.deepStrictEqual([corrected.content, corrected.clientData.hdsRescaledFrom, corrected.clientData.hdsExtraction.corrected], [190, { value: 1.9, unit: 'g/L' }, true]);
      // a correct on the stored scale: no key (none carried over from the proposal), the other keys as before
      const stored = cv.valueEventOf(item(cholesterol('c1')), { correction: { itemKey: 'body-blood-serum-cholesterol-total', type: 'concentration/mg-dl', content: 190 } });
      assert.deepStrictEqual([stored.content, stored.clientData.hdsRescaledFrom, stored.clientData.hdsRefRange?.upperLimit], [190, undefined, 200]);
      const toMmol = cv.valueEventOf(item(cholesterol('c1')), { correction: { itemKey: 'body-blood-serum-cholesterol-total', type: 'concentration/mmol-l', content: 4.9, clientData: { ...cholesterol('c1').proposal.clientData } } });
      assert.strictEqual(toMmol.clientData.hdsRescaledFrom, undefined, 'the proposal\'s key spread onto another unit is dropped');
      // not a rescaled proposal, or one whose key fails: nothing to type in a printed unit; a comma figure throws
      assert.strictEqual(cv.correctionInPrintedUnit(item(pv('c3')), '50'), null);
      assert.strictEqual(cv.correctionInPrintedUnit(item(misapplied('c2')), '1.9'), null);
      assert.throws(() => cv.correctionInPrintedUnit(item(cholesterol('c1')), '1,9'), (e) => e.innerObject?.code === 'rescale-not-a-decimal');
    });

    it('[CNVRS3] acceptProposedValues: confirm and a printed-unit correct keep the key; a misapplied proposal and a forged correction key are refused rescaled-from', async () => {
      const { person, rel: r, streams: s } = await setup();
      await cv.writeProposedValues(person, s, DOC, [cholesterol('c1'), cholesterol('c2'), cholesterol('c3'), cholesterol('c4')]);
      await assert.rejects(cv.writeProposedValues(person, s, DOC, [misapplied('c5')]), /hdsRescaledFrom fails the check/, 'the contact\'s writer refuses it');
      // a contact that wrote it anyway (an older hds-lib, R8)
      await person.apiOne('events.create', { streamIds: [s.received], type: 'message/hds-conversation-v1', content: misapplied('c5'), clientData: { related: { [DOC]: true } } }, 'event');
      await cv.writeQuestion(person, s, identityQuestion);
      await cv.autoConfirmIdentity(person, r, { about: DOC, profile: PROFILE });
      const shown = cv.conversationOf(await cv.listConversationItems(person, s, { about: DOC }), DOC);
      const c2 = shown.proposedValues.find(p => p.candidateId === 'c2').item;
      const res = await cv.acceptProposedValues(person, r, {
        about: DOC,
        shownAt: person.clock,
        engines: ENGINES,
        decisions: [
          { candidateId: 'c1', action: 'confirm' },
          { candidateId: 'c2', action: 'correct', correction: cv.correctionInPrintedUnit(c2, '1.92') },
          { candidateId: 'c3', action: 'correct', correction: { itemKey: 'body-blood-serum-cholesterol-total', type: 'concentration/mg-dl', content: 190, clientData: { hdsRescaledFrom: { value: 1.85, unit: 'g/L' } } } },
          { candidateId: 'c4', action: 'correct', correction: { itemKey: 'body-blood-serum-cholesterol-total', type: 'concentration/mg-dl', content: 190 } },
          { candidateId: 'c5', action: 'confirm' }
        ]
      });
      assert.deepStrictEqual(res.refused, [{ candidateId: 'c3', reason: 'rescaled-from' }, { candidateId: 'c5', reason: 'rescaled-from' }]);
      const written = Object.fromEntries(res.answers.flatMap(a => a.written).map(w => [w.candidateId, person.events.get(w.eventId)]));
      assert.deepStrictEqual(Object.keys(written).sort(), ['c1', 'c2', 'c4']);
      assert.deepStrictEqual([written.c1.content, written.c1.clientData.hdsRescaledFrom], [185, RESCALED]);
      assert.deepStrictEqual([written.c2.content, written.c2.clientData.hdsRescaledFrom, written.c2.clientData.hdsExtraction.corrected], [192, { value: 1.92, unit: 'g/L' }, true]);
      assert.deepStrictEqual([written.c4.content, written.c4.clientData.hdsRescaledFrom], [190, undefined]);
    });
  });

  describe('[CNV-T] a round trip', () => {
    it('[CNV40] the contact proposes and asks; her app reads, confirms her identity from her profile, confirms one value, corrects one, writes them; the contact reads the answers', async () => {
      const { person, contact, rel: r, streams } = await setup();

      // the contact, through its grant on her children, then its own collectors stream
      const pvs = await cv.writeProposedValues(person, streams, DOC, [pv('c1'), pv('c2', { printed: { label: 'Ferritine', value: '84' }, proposal: { ...pv('c2').proposal, content: 84 }, status: 'check' })]);
      assert.deepStrictEqual(pvs.created.map(c => c.candidateId), ['c1', 'c2']);
      await cv.postConversationAlert(contact, CONTACT_COLLECTORS, { kind: 'proposed-values', about: DOC, count: 2 });
      const qId = await cv.writeQuestion(person, streams, identityQuestion);
      await cv.postConversationAlert(contact, CONTACT_COLLECTORS, { kind: 'question', eventId: qId, about: DOC });
      await cv.postConversationAlert(contact, CONTACT_COLLECTORS, { kind: 'task-status', about: DOC, status: 'awaiting-answers', attempt: 1, counts: { proposed: 2, questions: 1, keptAside: 0, dropped: 4 } });
      for (const a of alertsOf(contact)) assert.ok(!JSON.stringify(a.content).includes('48'), 'R6: no value over CMC');
      for (const id of [...pvs.created.map(c => c.eventId), qId]) assert.deepStrictEqual(person.events.get(id).clientData, { related: { [DOC]: true } });

      // her app shows them
      const shown = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      const shownAt = person.clock;
      assert.deepStrictEqual(shown.proposedValues.map(p => [p.candidateId, p.state, cv.proposalRefusal(p, ENGINES)]), [['c1', 'open', null], ['c2', 'open', null]]);
      assert.strictEqual(cv.proposalRefusal(shown.proposedValues[0], ['other-engine']), 'engine-not-vouched');
      assert.strictEqual(shown.identity, 'open');

      // R3: nothing written before her identity is confirmed
      const early = await cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt, engines: ENGINES });
      assert.deepStrictEqual(early, { answers: [], refused: [{ candidateId: 'c1', reason: 'identity-not-confirmed' }] });
      const auto = await cv.autoConfirmIdentity(person, r, { about: DOC, profile: PROFILE });
      assert.ok(auto?.answerEventId);
      assert.strictEqual(await cv.autoConfirmIdentity(person, r, { about: DOC, profile: PROFILE }), null, 'at most one automatic answer');

      const res = await cv.acceptProposedValues(person, r, {
        about: DOC,
        shownAt,
        engines: ENGINES,
        decisions: [
          { candidateId: 'c1', action: 'confirm' },
          { candidateId: 'c2', action: 'correct', correction: { itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content: 48 } },
          { candidateId: 'nope', action: 'confirm' }
        ]
      });
      assert.deepStrictEqual(res.refused, [{ candidateId: 'nope', reason: 'unknown-candidate' }]);
      assert.deepStrictEqual(res.answers.map(a => [a.action, a.written.map(w => w.candidateId)]), [['confirm', ['c1']], ['correct', ['c2']]]);

      // the values: on the item's stream, written by her app, with their provenance
      const v1 = person.events.get(res.answers[0].written[0].eventId);
      assert.deepStrictEqual([v1.streamIds, v1.type, v1.content, v1.time], [['body-blood-serum-ferritin'], 'concentration/ug-l', 48, 1773316800]);
      assert.deepStrictEqual(v1.clientData, {
        hdsRefRange: { lowerLimit: 30, upperLimit: 400, text: '30 - 400' },
        hdsTimePrecision: 'day',
        related: { [DOC]: true },
        sourceKey: 'hds-reader:document:' + DOC + ':c1',
        hdsSourceAnchor: { attachmentId: 'att1', page: 1, bbox: [8.5, 41.2, 83, 2.1], eventId: DOC },
        hdsExtraction: { ...extraction, confirmedBy: 'person' }
      });
      assert.strictEqual(person.events.get(res.answers[1].written[0].eventId).clientData.hdsExtraction.corrected, true);
      const answer = person.events.get(res.answers[0].answerEventId);
      assert.deepStrictEqual(answer.streamIds, [streams.sent]);
      assert.deepStrictEqual(Object.keys(answer.clientData.related).sort(), [DOC, answer.content.inReplyTo, v1.id].sort());
      const herAlerts = alertsOf(person).map(a => a.content.hds);
      assert.deepStrictEqual(herAlerts.map(h => h.kind), ['answer', 'answer', 'answer']);
      assert.ok(alertsOf(person).every(a => a.streamIds[0] === COLLECTORS));

      // the contact reads her answers (through its read grant on sent)
      const seen = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      assert.deepStrictEqual(seen.proposedValues.map(p => [p.candidateId, p.state, p.writtenEventId]), [['c1', 'confirmed', v1.id], ['c2', 'corrected', res.answers[1].written[0].eventId]]);
      assert.strictEqual(seen.identity, 'confirmed');
      assert.deepStrictEqual(cv.itemsToDeleteAtDone(seen).sort(), [...pvs.created.map(c => c.eventId), qId].sort());

      // R5: written candidates are never proposed again; R3: nothing written twice
      const again = await cv.writeProposedValues(person, streams, DOC, [pv('c1')]);
      assert.deepStrictEqual(again.skipped, [{ candidateId: 'c1', reason: 'written' }]);
      const twice = await cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: person.clock, engines: ENGINES });
      assert.deepStrictEqual(twice.refused, [{ candidateId: 'c1', reason: 'answered' }]);
    });

    it('[CNV40b] autoConfirmIdentity on her other name (4.47.0): the same profile-match confirm; never on a nickname', async () => {
      const { person, rel: r, streams } = await setup();
      const maidenQuestion = { ...identityQuestion, context: { identity: { ...identityQuestion.context.identity, name: 'MARTIN Marie-Claire' } } };
      const qId = await cv.writeQuestion(person, streams, maidenQuestion);
      assert.strictEqual(await cv.autoConfirmIdentity(person, r, { about: DOC, profile: PROFILE }), null);
      assert.strictEqual(await cv.autoConfirmIdentity(person, r, { about: DOC, profile: { ...PROFILE, otherNames: [{ family: 'Martin', use: 'nickname' }] } }), null);
      const auto = await cv.autoConfirmIdentity(person, r, { about: DOC, profile: { ...PROFILE, otherNames: [{ family: 'Martin', use: 'maiden' }] } });
      assert.ok(auto?.answerEventId);
      const answer = person.events.get(auto.answerEventId).content;
      assert.deepStrictEqual([answer.inReplyTo, answer.action, answer.basis], [qId, 'confirm', 'profile-match']);
      assert.ok(!JSON.stringify(answer).includes('aiden') && !JSON.stringify(alertsOf(person)).toLowerCase().includes('martin'), 'nothing of her other names reaches the contact');
    });

    it('[CNV41] a write that failed half-way is retried without writing a value twice (sourceKey)', async () => {
      const { person, rel: r, streams } = await setup();
      await cv.writeProposedValues(person, streams, DOC, [pv('c1'), pv('c2')]);
      const shownAt = person.clock;
      const apiOne = person.apiOne;
      let creates = 0;
      person.apiOne = async (method, params, key) => {
        if (method === 'events.create' && params.type === 'concentration/ug-l' && ++creates === 2) throw new Error('offline');
        return apiOne(method, params, key);
      };
      const decisions = [{ candidateId: 'c1', action: 'confirm' }, { candidateId: 'c2', action: 'confirm' }];
      await assert.rejects(cv.acceptProposedValues(person, r, { about: DOC, decisions, shownAt, engines: ENGINES }), (e) => e.innerObject?.reason === 'write-failed');
      const res = await cv.acceptProposedValues(person, r, { about: DOC, decisions, shownAt, engines: ENGINES });
      assert.strictEqual([...person.events.values()].filter(e => e.type === 'concentration/ug-l').length, 2);
      assert.strictEqual(res.answers.length, 1);
    });

    it('[CNV41b] many values: one answer per 20, each listing its own values; the note on the first; every value answered', async () => {
      const { person, rel: r, streams } = await setup();
      const ids = Array.from({ length: 45 }, (_, i) => 'c' + (i + 1));
      await cv.writeProposedValues(person, streams, DOC, ids.map(id => pv(id)));
      const res = await cv.acceptProposedValues(person, r, { about: DOC, decisions: ids.map(candidateId => ({ candidateId, action: 'confirm' })), shownAt: person.clock, engines: ENGINES, note: 'all mine' });
      assert.deepStrictEqual(res.refused, []);
      assert.deepStrictEqual(res.answers.map(a => a.written.length), [20, 20, 5]);
      const sent = [...person.events.values()].filter(e => e.content?.kind === 'answer');
      assert.deepStrictEqual(sent.map(e => e.content.inReplyTo), [0, 20, 40].map(i => {
        const c = [...person.events.values()].find(e => e.content?.kind === 'proposed-value' && e.content.candidateId === ids[i]);
        return c.id;
      }));
      assert.deepStrictEqual(sent.map(e => e.content.note ?? null), ['all mine', null, null]);
      const seen = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      assert.deepStrictEqual(new Set(seen.proposedValues.map(p => p.state)), new Set(['confirmed']));
    });

    it('[CNV41c] a write that fails in the middle: what was written is answered, not-mine deletes it, a retry writes the rest once', async () => {
      const { person, rel: r, streams } = await setup();
      const ids = Array.from({ length: 25 }, (_, i) => 'c' + (i + 1));
      await cv.writeProposedValues(person, streams, DOC, ids.map(id => pv(id)));
      const qId = await cv.writeQuestion(person, streams, identityQuestion);
      await cv.answerQuestion(person, r, { questionId: qId, action: 'confirm', shownAt: person.clock });
      const values = () => [...person.events.values()].filter(e => e.type === 'concentration/ug-l');
      const shownAt = person.clock;
      const apiOne = person.apiOne;
      let creates = 0;
      person.apiOne = async (method, params, key) => {
        if (method === 'events.create' && params.type === 'concentration/ug-l' && ++creates === 23) throw new Error('offline');
        return apiOne(method, params, key);
      };
      const decisions = ids.map(candidateId => ({ candidateId, action: 'confirm' }));
      await assert.rejects(cv.acceptProposedValues(person, r, { about: DOC, decisions, shownAt, engines: ENGINES }),
        (e) => e.innerObject?.reason === 'write-failed' && Object.keys(e.innerObject.written).length === 22);
      person.apiOne = apiOne;
      const seen = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      assert.strictEqual(seen.proposedValues.filter(p => p.state === 'confirmed').length, 22, 'every value written is answered');
      const rest = await cv.acceptProposedValues(person, r, { about: DOC, decisions, shownAt: person.clock, engines: ENGINES });
      assert.strictEqual(rest.refused.length, 22, 'the answered ones are not asked twice');
      assert.deepStrictEqual(rest.answers.map(a => a.written.length), [3]);
      assert.strictEqual(values().length, 25);
      const no = await cv.answerQuestion(person, r, { questionId: qId, action: 'not-mine', shownAt: person.clock });
      assert.strictEqual(no.deletedValueIds.length, 25);
      assert.strictEqual(values().length, 0);
    });

    it('[CNV41d] not-mine before the retry deletes the values of a failed write', async () => {
      const { person, rel: r, streams } = await setup();
      const ids = ['c1', 'c2', 'c3'];
      await cv.writeProposedValues(person, streams, DOC, ids.map(id => pv(id)));
      const qId = await cv.writeQuestion(person, streams, identityQuestion);
      await cv.answerQuestion(person, r, { questionId: qId, action: 'confirm', shownAt: person.clock });
      const apiOne = person.apiOne;
      let creates = 0;
      person.apiOne = async (method, params, key) => {
        if (method === 'events.create' && params.type === 'concentration/ug-l' && ++creates === 3) throw new Error('offline');
        return apiOne(method, params, key);
      };
      await assert.rejects(cv.acceptProposedValues(person, r, { about: DOC, decisions: ids.map(candidateId => ({ candidateId, action: 'confirm' })), shownAt: person.clock, engines: ENGINES }),
        (e) => e.innerObject?.reason === 'write-failed');
      person.apiOne = apiOne;
      const no = await cv.answerQuestion(person, r, { questionId: qId, action: 'not-mine', shownAt: person.clock });
      assert.strictEqual(no.deletedValueIds.length, 2);
      assert.strictEqual([...person.events.values()].filter(e => e.type === 'concentration/ug-l').length, 0);
    });

    it('[CNV41e] a first batch written, its alert not posted: the next batches still written, then alert-not-posted', async () => {
      const { person, rel: r, streams } = await setup();
      const ids = Array.from({ length: 25 }, (_, i) => 'c' + (i + 1));
      await cv.writeProposedValues(person, streams, DOC, ids.map(id => pv(id)));
      const apiOne = person.apiOne;
      let alerts = 0;
      person.apiOne = async (method, params, key) => {
        if (method === 'events.create' && params.type === 'notification/alert-cmc' && ++alerts === 1) throw new Error('offline');
        return apiOne(method, params, key);
      };
      const err = await cv.acceptProposedValues(person, r, { about: DOC, decisions: [...ids.map(candidateId => ({ candidateId, action: 'confirm' })), { candidateId: 'zz', action: 'confirm' }], shownAt: person.clock, engines: ENGINES })
        .then(() => null, (e) => e);
      person.apiOne = apiOne;
      const sent = [...person.events.values()].filter(e => e.content?.kind === 'answer');
      assert.deepStrictEqual(sent.map(e => e.content.written.length), [20, 5], 'both batches are answered');
      assert.strictEqual(err.innerObject.reason, 'alert-not-posted');
      assert.deepStrictEqual(err.innerObject.notPosted, [sent[0].id]);
      assert.deepStrictEqual(err.innerObject.refused, [{ candidateId: 'zz', reason: 'unknown-candidate' }]);
      assert.strictEqual(alertsOf(person).length, 1, 'the second answer is announced');
      const seen = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      assert.strictEqual(seen.proposedValues.filter(p => p.state === 'confirmed').length, 25);
    });

    it('[CNV41g] the answer itself fails after values were written: write-failed lists them, a retry heals and not-mine then deletes them', async () => {
      const { person, rel: r, streams } = await setup();
      await cv.writeProposedValues(person, streams, DOC, [pv('c1'), pv('c2')]);
      const qId = await cv.writeQuestion(person, streams, identityQuestion);
      await cv.answerQuestion(person, r, { questionId: qId, action: 'confirm', shownAt: person.clock });
      const apiOne = person.apiOne;
      let answers = 0;
      person.apiOne = async (method, params, key) => {
        if (method === 'events.create' && params.content?.kind === 'answer' && ++answers === 1) throw new Error('offline');
        return apiOne(method, params, key);
      };
      const decisions = ['c1', 'c2'].map(candidateId => ({ candidateId, action: 'confirm' }));
      await assert.rejects(cv.acceptProposedValues(person, r, { about: DOC, decisions, shownAt: person.clock, engines: ENGINES }),
        (e) => e.innerObject?.reason === 'write-failed' && Object.keys(e.innerObject.written).length === 2);
      person.apiOne = apiOne;
      const res = await cv.acceptProposedValues(person, r, { about: DOC, decisions, shownAt: person.clock, engines: ENGINES });
      assert.deepStrictEqual(res.answers.map(a => a.written.length), [2]);
      assert.strictEqual([...person.events.values()].filter(e => e.type === 'concentration/ug-l').length, 2);
      const no = await cv.answerQuestion(person, r, { questionId: qId, action: 'not-mine', shownAt: person.clock });
      assert.strictEqual(no.deletedValueIds.length, 2);
    });

    it('[CNV41h] a conversation that cannot be read between two batches: write-failed, the first batch answered', async () => {
      const { person, rel: r, streams } = await setup();
      const ids = Array.from({ length: 21 }, (_, i) => 'c' + (i + 1));
      await cv.writeProposedValues(person, streams, DOC, ids.map(id => pv(id)));
      const apiOne = person.apiOne;
      let answered = false;
      person.apiOne = async (method, params, key) => {
        if (answered && method === 'events.get') throw new Error('offline');
        const out = await apiOne(method, params, key);
        if (method === 'events.create' && params.content?.kind === 'answer') answered = true;
        return out;
      };
      await assert.rejects(cv.acceptProposedValues(person, r, { about: DOC, decisions: ids.map(candidateId => ({ candidateId, action: 'confirm' })), shownAt: person.clock, engines: ENGINES }),
        (e) => e.innerObject?.reason === 'write-failed' && Object.keys(e.innerObject.written).length === 20);
      person.apiOne = apiOne;
      const seen = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      assert.strictEqual(seen.proposedValues.filter(p => p.state === 'confirmed').length, 20);
    });

    it('[CNV41u] a value on a stream she does not have, or may not write, is refused alone: the rest and the next batch are written (B-2026-12-11-19)', async () => {
      const { person, rel: r, streams } = await setup();
      const ids = Array.from({ length: 25 }, (_, i) => 'c' + (i + 1));
      await cv.writeProposedValues(person, streams, DOC, ids.map(id => pv(id)));
      const shownAt = person.clock;
      const apiOne = person.apiOne;
      let lookups = 0;
      let creates = 0;
      person.apiOne = async (method, params, key) => {
        // the 3rd value's stream is unknown to her account (an opt-in item never turned on); the 21st create (c22's) is forbidden
        if (method === 'events.get' && params.state === 'all' && params.limit === 500 && ++lookups === 3) throw apiError('unknown-referenced-resource');
        if (method === 'events.create' && params.type === 'concentration/ug-l' && ++creates === 21) throw apiError('forbidden');
        return apiOne(method, params, key);
      };
      const res = await cv.acceptProposedValues(person, r, { about: DOC, decisions: ids.map(candidateId => ({ candidateId, action: 'confirm' })), shownAt, engines: ENGINES });
      person.apiOne = apiOne;
      assert.deepStrictEqual(res.refused, [{ candidateId: 'c3', reason: 'stream-unavailable' }, { candidateId: 'c22', reason: 'stream-unavailable' }]);
      assert.deepStrictEqual(res.answers.map(a => a.written.length), [19, 4]);
      assert.strictEqual([...person.events.values()].filter(e => e.type === 'concentration/ug-l').length, 23);
      const seen = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      assert.deepStrictEqual(seen.proposedValues.filter(p => p.state !== 'confirmed').map(p => p.candidateId).sort(), ['c22', 'c3']);
    });

    it('[CNV41v] any other failure still stops the call: write-failed, as before', async () => {
      const { person, rel: r, streams } = await setup();
      await cv.writeProposedValues(person, streams, DOC, [pv('c1'), pv('c2')]);
      const apiOne = person.apiOne;
      person.apiOne = async (method, params, key) => {
        if (method === 'events.create' && params.type === 'concentration/ug-l') throw apiError('invalid-operation');
        return apiOne(method, params, key);
      };
      await assert.rejects(cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }, { candidateId: 'c2', action: 'confirm' }], shownAt: person.clock, engines: ENGINES }),
        (e) => e.innerObject?.reason === 'write-failed');
    });

    it('[CNV41i] corrections keep their own answer across batches; a first batch wholly refused leaves the note for the next', async () => {
      const { person, rel: r, streams } = await setup();
      const ids = Array.from({ length: 21 }, (_, i) => 'c' + (i + 1));
      await cv.writeProposedValues(person, streams, DOC, ids.map(id => pv(id)));
      const correction = { itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content: 50 };
      const mixed = [...ids.slice(0, 20).map(candidateId => ({ candidateId, action: 'confirm' })), { candidateId: 'c21', action: 'correct', correction }];
      const res = await cv.acceptProposedValues(person, r, { about: DOC, decisions: mixed, shownAt: person.clock, engines: ENGINES });
      assert.deepStrictEqual(res.answers.map(a => [a.action, a.written.length]), [['confirm', 20], ['correct', 1]]);
      const D4 = 'ckdoc0000004';
      await cv.writeProposedValues(person, streams, D4, [pv('k1', { about: D4 })]);
      const unknown = Array.from({ length: 20 }, (_, i) => ({ candidateId: 'x' + i, action: 'confirm' }));
      const late = await cv.acceptProposedValues(person, r, { about: D4, decisions: [...unknown, { candidateId: 'k1', action: 'confirm' }], shownAt: person.clock, engines: ENGINES, note: 'mine' });
      assert.strictEqual(late.refused.length, 20);
      const noted = [...person.events.values()].filter(e => e.content?.kind === 'answer' && e.content.about === D4);
      assert.deepStrictEqual(noted.map(e => e.content.note ?? null), ['mine']);
    });

    it('[CNV41k] answerProposedValues over 200 candidates (2.115.0): one answer for each 200, her note on the first, each with its alert; every box set aside', async () => {
      const { person, rel: r, streams } = await setup();
      const ids = Array.from({ length: 237 }, (_, i) => 'b' + (i + 1));
      for (let i = 0; i < ids.length; i += 50) await cv.writeProposedValues(person, streams, DOC, ids.slice(i, i + 50).map(id => pv(id)));
      const res = await cv.answerProposedValues(person, r, { about: DOC, candidateIds: ids, action: 'skip', shownAt: person.clock, note: 'mine' });
      const answers = [...person.events.values()].filter(e => e.content?.kind === 'answer');
      assert.deepStrictEqual(answers.map(e => [e.content.candidateIds.length, e.content.note ?? null]), [[200, 'mine'], [37, null]]);
      assert.deepStrictEqual([res.answerEventId, res.more.map(a => a.answerEventId)], [answers[0].id, [answers[1].id]]);
      assert.deepStrictEqual(alertsOf(person).map(e => e.content.hds.eventId), answers.map(e => e.id));
      const conv = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      assert.ok(conv.proposedValues.length === 237 && conv.proposedValues.every(p => p.state === 'skipped'));
      const one = await cv.answerProposedValues(person, r, { about: DOC, candidateIds: ids.slice(0, 200), action: 'skip' });
      assert.strictEqual(one.more, undefined, 'up to 200: one answer, as before');
    });

    it('[CNV41l] answerProposedValues over 200: a candidate gone meanwhile is left out; a changed one, or a failure, names the answers written', async () => {
      const { person, rel: r, streams } = await setup();
      const ids = Array.from({ length: 202 }, (_, i) => 'b' + (i + 1));
      for (let i = 0; i < ids.length; i += 50) await cv.writeProposedValues(person, streams, DOC, ids.slice(i, i + 50).map(id => pv(id)));
      const items = new Map([...person.events.values()].filter(e => e.content?.kind === 'proposed-value').map(e => [e.content.candidateId, e]));
      const shownAt = person.clock;
      const apiOne = person.apiOne;
      let after = null;
      person.apiOne = async function (method, params, key) {
        const out = await apiOne.call(this, method, params, key);
        if (method === 'events.create' && params.content?.kind === 'answer' && after != null) { const f = after; after = null; f(); }
        return out;
      };
      after = () => person.events.delete(items.get('b201').id);
      const res = await cv.answerProposedValues(person, r, { about: DOC, candidateIds: ids, action: 'skip', shownAt });
      assert.deepStrictEqual(person.events.get(res.more[0].answerEventId).content.candidateIds, ['b202']);
      const D7 = 'ckdoc0000007';
      for (let i = 0; i < 202; i += 50) await cv.writeProposedValues(person, streams, D7, ids.slice(i, Math.min(i + 50, 202)).map(id => pv(id, { about: D7 })));
      after = () => { for (const e of person.events.values()) if (e.content?.about === D7 && e.content.candidateId === 'b202') e.modified = person.clock + 100; };
      const shown7 = person.clock;
      await assert.rejects(cv.answerProposedValues(person, r, { about: D7, candidateIds: ids, action: 'skip', shownAt: shown7 }),
        (e) => e.innerObject?.reason === 'partly-answered' && e.innerObject.cause === 'changed-since-shown' && e.innerObject.answered[0].candidateIds.length === 200 && e.innerObject.left.length === 2);
    });

    it('[CNV41m] 200 is one answer, 201 two; a failure at batch 2 says what is written and what is left, and calling again answers the rest only', async () => {
      const { person, rel: r, streams } = await setup();
      const ids = Array.from({ length: 237 }, (_, i) => 'b' + (i + 1));
      for (let i = 0; i < ids.length; i += 50) await cv.writeProposedValues(person, streams, DOC, ids.slice(i, i + 50).map(id => pv(id)));
      const shownAt = person.clock;
      const answersNow = () => [...person.events.values()].filter(e => e.content?.kind === 'answer').map(e => e.content.candidateIds.length);
      const apiOne = person.apiOne;
      let n = 0; let failAt = 2;
      person.apiOne = async function (method, params, key) {
        if (method === 'events.create' && params.content?.kind === 'answer' && ++n === failAt) throw Object.assign(new Error('core down'), { innerObject: { id: 'unexpected-error' } });
        return apiOne.call(this, method, params, key);
      };
      let error = null;
      await assert.rejects(cv.answerProposedValues(person, r, { about: DOC, candidateIds: ids, action: 'skip', shownAt, note: 'mine' }), (e) => { error = e.innerObject; return true; });
      assert.deepStrictEqual([error.reason, error.answered.map(a => a.candidateIds.length), error.left], ['partly-answered', [200], ids.slice(200)]);
      assert.strictEqual(error.answered[0].answerEventId, [...person.events.values()].find(e => e.content?.kind === 'answer').id);
      assert.deepStrictEqual(answersNow(), [200]);
      failAt = -1;
      const again = await cv.answerProposedValues(person, r, { about: DOC, candidateIds: ids, action: 'skip', shownAt, note: 'mine' });
      assert.deepStrictEqual(answersNow(), [200, 37], 'the first 200 are not answered again');
      assert.strictEqual(again.more, undefined);
      assert.deepStrictEqual([...person.events.values()].filter(e => e.content?.note != null).length, 1, 'her note once');
      const third = await cv.answerProposedValues(person, r, { about: DOC, candidateIds: ids, action: 'skip', shownAt });
      assert.deepStrictEqual([answersNow(), third.alertEventId], [[200, 37], ''], 'nothing left: nothing written');
      const conv = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      assert.ok(conv.proposedValues.every(p => p.state === 'skipped'));
      // the first batch's own failure: nothing written, thrown as it is
      n = 0; failAt = 1;
      const D5 = 'ckdoc0000005';
      for (let i = 0; i < 201; i += 50) await cv.writeProposedValues(person, streams, D5, ids.slice(i, Math.min(i + 50, 201)).map(id => pv(id, { about: D5 })));
      await assert.rejects(cv.answerProposedValues(person, r, { about: D5, candidateIds: ids.slice(0, 201), action: 'skip' }), /core down/);
      failAt = -1;
      await cv.answerProposedValues(person, r, { about: D5, candidateIds: ids.slice(0, 201), action: 'skip' });
      assert.deepStrictEqual(answersNow().slice(2), [200, 1]);
      const D6 = 'ckdoc0000006';
      for (let i = 0; i < 200; i += 50) await cv.writeProposedValues(person, streams, D6, ids.slice(i, i + 50).map(id => pv(id, { about: D6 })));
      await cv.answerProposedValues(person, r, { about: D6, candidateIds: ids.slice(0, 200), action: 'skip' });
      assert.deepStrictEqual(answersNow().slice(4), [200]);
    });

    it('[CNV41j] a run over several batches confirms the skipped and duplicate candidates first', async () => {
      const { person, rel: r, streams } = await setup();
      const ids = Array.from({ length: 22 }, (_, i) => 'c' + (i + 1));
      await cv.writeProposedValues(person, streams, DOC, ids.map(id => pv(id)));
      await cv.answerProposedValues(person, r, { about: DOC, candidateIds: ['c22'], action: 'skip', shownAt: person.clock });
      const res = await cv.acceptProposedValues(person, r, { about: DOC, decisions: ids.map(candidateId => ({ candidateId, action: 'confirm' })), shownAt: person.clock, engines: ENGINES });
      assert.deepStrictEqual(res.refused, []);
      assert.ok(res.answers[0].written.some(w => w.candidateId === 'c22'), 'the skipped one is in the first batch');
    });

    it('[CNV41f] a candidate that changed between two batches is refused, not written', async () => {
      const { person, rel: r, streams } = await setup();
      const ids = Array.from({ length: 21 }, (_, i) => 'c' + (i + 1));
      await cv.writeProposedValues(person, streams, DOC, ids.map(id => pv(id)));
      const shownAt = person.clock;
      const apiOne = person.apiOne;
      let changed = false;
      person.apiOne = async (method, params, key) => {
        const out = await apiOne(method, params, key);
        if (!changed && method === 'events.create' && params.content?.kind === 'answer') {
          changed = true;
          const last = [...person.events.values()].find(e => e.content?.kind === 'proposed-value' && e.content.candidateId === 'c21');
          last.modified = shownAt + 1000;
        }
        return out;
      };
      const res = await cv.acceptProposedValues(person, r, { about: DOC, decisions: ids.map(candidateId => ({ candidateId, action: 'confirm' })), shownAt, engines: ENGINES });
      assert.deepStrictEqual(res.refused, [{ candidateId: 'c21', reason: 'changed-since-shown' }]);
      assert.strictEqual(res.answers[0].written.length, 20);
    });

    it('[CNV42] which-unit: choose writes no value, the contact re-proposes with replaces, the old one is no longer confirmable', async () => {
      const { person, rel: r, streams } = await setup();
      await cv.writeProposedValues(person, streams, DOC, [noProposal(pv('c1', { status: 'unit-missing' }))]);
      const qId = await cv.writeQuestion(person, streams, { kind: 'question', about: DOC, code: 'which-unit', candidateId: 'c1', options: ['ug/L', 'ng/mL'] });
      await assert.rejects(cv.writeQuestion(person, streams, { kind: 'question', about: DOC, code: 'which-unit', candidateId: 'zz', options: ['ug/L'] }), /not a proposed value/);
      await assert.rejects(cv.answerQuestion(person, r, { questionId: qId, action: 'choose', option: 'mmol/L', shownAt: person.clock }), (e) => e.innerObject?.reason === 'invalid-answer');
      const before = person.events.size;
      await cv.answerQuestion(person, r, { questionId: qId, action: 'choose', option: 'ng/mL', shownAt: person.clock });
      assert.strictEqual(person.events.size, before + 2, 'the answer and its alert, no value');
      await assert.rejects(cv.writeProposedValues(person, streams, DOC, [pv('c9', { replaces: 'c8' })]), /replaces c8/);
      await cv.writeProposedValues(person, streams, DOC, [pv('c1b', { replaces: 'c1' })]);
      const conv = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      assert.deepStrictEqual(conv.proposedValues.map(p => [p.candidateId, p.state, cv.proposalRefusal(p, ENGINES)]), [['c1', 'replaced', 'replaced'], ['c1b', 'open', null]]);
      assert.deepStrictEqual(conv.questions.map(q => q.state), ['answered']);
    });

    it('[CNV43] not-mine: nothing more is written, the values already written are deleted', async () => {
      const { person, rel: r, streams } = await setup();
      await cv.writeProposedValues(person, streams, DOC, [pv('c1'), pv('c2')]);
      const qId = await cv.writeQuestion(person, streams, identityQuestion);
      await cv.answerQuestion(person, r, { questionId: qId, action: 'confirm', shownAt: person.clock });
      const res = await cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: person.clock, engines: ENGINES });
      const valueId = res.answers[0].written[0].eventId;
      const no = await cv.answerQuestion(person, r, { questionId: qId, action: 'not-mine', shownAt: person.clock });
      assert.deepStrictEqual(no.deletedValueIds, [valueId]);
      assert.ok(!person.events.has(valueId));
      const after = await cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c2', action: 'confirm' }], shownAt: person.clock, engines: ENGINES });
      assert.deepStrictEqual(after.refused, [{ candidateId: 'c2', reason: 'not-mine' }]);
    });

    it('[CNV44] dates: no date, no write; a which-date answer dates the value; unknown writes it without time; changed since shown is refused', async () => {
      const { person, rel: r, streams } = await setup();
      const undated = (id) => pv(id, { proposal: { itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content: 48, clientData: {} } });
      await cv.writeProposedValues(person, streams, DOC, [undated('c1')]);
      const shownAt = person.clock;
      const r1 = await cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt, engines: ENGINES });
      assert.deepStrictEqual(r1.refused, [{ candidateId: 'c1', reason: 'no-date' }]);
      const qId = await cv.writeQuestion(person, streams, { kind: 'question', about: DOC, code: 'which-date', context: { dates: [{ day: '2026-03-12', text: '12.03.2026', role: 'sampling' }] } });
      await assert.rejects(cv.answerQuestion(person, r, { questionId: qId, action: 'confirm', timePrecision: 'day', shownAt }), (e) => e.innerObject?.reason === 'changed-since-shown');
      await cv.answerQuestion(person, r, { questionId: qId, action: 'confirm', time: 1773316800, timePrecision: 'day', shownAt: person.clock });
      const r2 = await cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: person.clock, engines: ENGINES });
      const v = person.events.get(r2.answers[0].written[0].eventId);
      assert.deepStrictEqual([v.time, v.clientData.hdsTimePrecision], [1773316800, 'day']);

      const { person: p2, rel: r2b, streams: s2 } = await setup();
      await cv.writeProposedValues(p2, s2, DOC, [undated('c1')]);
      const q2 = await cv.writeQuestion(p2, s2, { kind: 'question', about: DOC, code: 'which-date' });
      await cv.answerQuestion(p2, r2b, { questionId: q2, action: 'confirm', timePrecision: 'unknown', shownAt: p2.clock });
      const r3 = await cv.acceptProposedValues(p2, r2b, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: p2.clock, engines: ENGINES });
      const v2 = p2.events.get(r3.answers[0].written[0].eventId);
      assert.strictEqual(v2.clientData.hdsTimePrecision, 'unknown');
      assert.strictEqual(p2.calls.find(c => c.method === 'events.create' && c.params.type === 'concentration/ug-l').params.time, undefined);

      await cv.writeProposedValues(p2, s2, DOC, [pv('c3')]);
      const shown = p2.clock;
      await cv.writeProposedValues(p2, s2, DOC, [pv('c3', { printed: { label: 'Ferritine', value: '49' } })]);
      const r4 = await cv.acceptProposedValues(p2, r2b, { about: DOC, decisions: [{ candidateId: 'c3', action: 'confirm' }], shownAt: shown, engines: ENGINES });
      assert.deepStrictEqual(r4.refused, [{ candidateId: 'c3', reason: 'changed-since-shown' }]);
    });

    it('[CNV45] R11: a question id outside the relationship\'s received child is not answered; skip, request-item', async () => {
      const { person, rel: r, streams } = await setup();
      const foreign = await person.apiOne('events.create', { streamIds: ['body-weight'], type: 'message/hds-conversation-v1', content: identityQuestion }, 'event');
      await assert.rejects(cv.answerQuestion(person, r, { questionId: foreign.id, action: 'confirm', shownAt: person.clock }), (e) => e.innerObject?.reason === 'not-in-conversation');
      await cv.writeProposedValues(person, streams, DOC, [noProposal(pv('k1', { status: 'kept-aside', reason: 'no-item', requestKey: 'body-blood-x' })), pv('c2')]);
      await assert.rejects(cv.answerProposedValues(person, r, { about: DOC, candidateIds: ['c2'], action: 'request-item' }), /not kept-aside/);
      await cv.answerProposedValues(person, r, { about: DOC, candidateIds: ['k1'], action: 'request-item' });
      await cv.answerProposedValues(person, r, { about: DOC, candidateIds: ['c2'], action: 'skip' });
      const conv = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      assert.deepStrictEqual(conv.proposedValues.map(p => [p.candidateId, p.state, cv.proposalRefusal(p, ENGINES)]), [['k1', 'requested', 'answered'], ['c2', 'skipped', null]]);
    });
  });

  describe('[CNV-DLG] a delegate in the conversation (data-model 4.63.0)', () => {
    const asDelegate = (conn) => { conn.accessInfo = async () => ({ type: 'personal', id: 'acc-dlg', delegation: { isDelegatedAccess: true, controlledUsername: 'her', delegate: { username: 'dlg' } } }); return conn; };
    const ready = async () => {
      const s = await setup();
      await cv.writeProposedValues(s.person, s.streams, DOC, [pv('c1'), pv('c2'), pv('c3')]);
      const qId = await cv.writeQuestion(s.person, s.streams, identityQuestion);
      return { ...s, qId };
    };

    it('[CNV-DLG1] a delegate confirms only with a declared role: delegate and hdsCuration confirm on each value, corrected kept', async () => {
      const { person, rel: r, qId } = await ready();
      asDelegate(person);
      await cv.answerQuestion(person, r, { questionId: qId, action: 'confirm', shownAt: person.clock });
      const before = person.events.size;
      await assert.rejects(cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: person.clock, engines: ENGINES }),
        (e) => e.innerObject?.reason === 'managed-session');
      await assert.rejects(cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: person.clock, engines: ENGINES, actingAs: { role: 'researcher' } }),
        (e) => e.innerObject?.reason === 'invalid-role');
      assert.equal(person.events.size, before, 'nothing written');
      const res = await cv.acceptProposedValues(person, r, {
        about: DOC,
        decisions: [{ candidateId: 'c1', action: 'confirm' }, { candidateId: 'c2', action: 'correct', correction: { itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content: 49 } }],
        shownAt: person.clock,
        engines: ENGINES,
        actingAs: { role: 'health-educator' }
      });
      const values = res.answers.flatMap(a => a.written).map(w => person.events.get(w.eventId));
      assert.equal(values.length, 2);
      for (const v of values) {
        assert.equal(v.clientData.hdsExtraction.confirmedBy, 'delegate');
        const c = v.clientData.hdsCuration;
        assert.deepEqual({ ...c, recorded: 0 }, { activity: 'confirm', role: 'health-educator', appliedBy: 'curator', accessId: 'acc-dlg', recorded: 0, changed: [] });
        assert.equal(typeof c.recorded, 'number');
      }
      assert.equal(values.find(v => v.content === 49).clientData.hdsExtraction.corrected, true);
    });

    it('[CNV-DLG2] her own access: actingAs is refused (not-delegated), and without it she is person with no curation', async () => {
      const { person, rel: r, qId } = await ready();
      await cv.answerQuestion(person, r, { questionId: qId, action: 'confirm', shownAt: person.clock });
      await assert.rejects(cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: person.clock, engines: ENGINES, actingAs: { role: 'other' } }),
        (e) => e.innerObject?.reason === 'not-delegated');
      const res = await cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: person.clock, engines: ENGINES });
      const v = person.events.get(res.answers[0].written[0].eventId);
      assert.equal(v.clientData.hdsExtraction.confirmedBy, 'person');
      assert.equal(v.clientData.hdsCuration, undefined);
    });

    it('[CNV-DLG3] a delegate\'s not-mine: allowed before a value is written, refused after (nothing deleted, nothing answered)', async () => {
      const { person, rel: r, qId } = await ready();
      await cv.answerQuestion(person, r, { questionId: qId, action: 'confirm', shownAt: person.clock });
      const res = await cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: person.clock, engines: ENGINES });
      const valueId = res.answers[0].written[0].eventId;
      asDelegate(person);
      const answers = [...person.events.values()].filter(e => e.type === 'message/hds-conversation-v1').length;
      await assert.rejects(cv.answerQuestion(person, r, { questionId: qId, action: 'not-mine', shownAt: person.clock }), (e) => e.innerObject?.reason === 'delegate-not-mine');
      assert.ok(person.events.has(valueId));
      assert.equal([...person.events.values()].filter(e => e.type === 'message/hds-conversation-v1').length, answers);

      const fresh = await ready();
      asDelegate(fresh.person);
      const no = await cv.answerQuestion(fresh.person, fresh.rel, { questionId: fresh.qId, action: 'not-mine', shownAt: fresh.person.clock });
      assert.deepStrictEqual(no.deletedValueIds, []);
    });

    it('[CNV-DLG4] prepareForDelegates: hers only, grants the children and a shared child in one update; then delegatesReady', async () => {
      const person = account();
      const r = rel();
      assert.equal(cv.delegatesReady(r), false);
      asDelegate(person);
      await assert.rejects(cv.prepareForDelegates(person, r), (e) => e.innerObject?.reason === 'owner-grant-required');
      person.accessInfo = async () => ({ type: 'personal', id: 'acc-her' });
      const out = await cv.prepareForDelegates(person, r);
      assert.ok(out.scopeUpdate?.applied);
      assert.equal(person.calls.filter(c => c.method === 'events.create' && c.params.type === 'consent/scope-update-cmc').length, 1);
      const after = { ...r, grantedPermissions: person.grant.concat(CHANNEL) };
      assert.equal(cv.delegatesReady(after), true);
      assert.ok(person.grant.some(p => p.streamId === out.shareStreamId && p.level === 'read'));
      const again = await cv.prepareForDelegates(person, after);
      assert.equal(again.scopeUpdate, null);
    });

    it('[CNV-DLG6] an item keeps who wrote it; delegateOfAccess tells a delegate\'s access from any other', () => {
      const S = { received: 'r', sent: 's' };
      const [withBy, without] = cv.parseConversationItems([
        { id: 'a1', type: cv.ET_CONVERSATION, streamIds: ['s'], time: 1, createdBy: 'acc-dlg', content: { kind: 'answer', about: DOC, inReplyTo: 'q', action: 'confirm' } },
        { id: 'a2', type: cv.ET_CONVERSATION, streamIds: ['s'], time: 2, content: { kind: 'answer', about: DOC, inReplyTo: 'q', action: 'confirm' } }
      ], S);
      assert.equal(withBy.createdBy, 'acc-dlg');
      assert.ok(!('createdBy' in without));
      assert.deepEqual(cv.delegateOfAccess({ clientData: { delegation: { kind: 'delegate-pat', relId: 'x', delegate: { hostSlug: 'h', username: 'dlg' } } } }), { username: 'dlg' });
      for (const a of [null, {}, { clientData: null }, { clientData: { delegation: { kind: 'other', delegate: { username: 'dlg' } } } }, { clientData: { delegation: { kind: 'delegate-pat' } } }]) {
        assert.equal(cv.delegateOfAccess(a), null);
      }
    });

    it('[CNV-DLG5] a grant the platform refuses to a delegated token is owner-grant-required', async () => {
      const person = account();
      const apiOne = person.apiOne;
      person.apiOne = async (method, params, key) => {
        if (method === 'events.create' && params.type === 'consent/scope-update-cmc') {
          const e = new Error('Error for api method: "events.create" >> invalid-operation: Writing "consent/scope-update-cmc" with a token obtained through account delegation is not allowed');
          e.innerObject = { id: 'invalid-operation' };
          throw e;
        }
        return apiOne(method, params, key);
      };
      await assert.rejects(cv.ensureConversationStreams(person, rel()), (e) => e.innerObject?.reason === 'owner-grant-required');
    });
  });

  describe('[CNV-K] after R10 deleted items', () => {
    it('[CNV46] a written candidate is never proposed again once its proposed value is gone; a not-mine holds once its question is gone', async () => {
      const { person, rel: r, streams } = await setup();
      await cv.writeProposedValues(person, streams, DOC, [pv('c1')]);
      await cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: person.clock, engines: ENGINES });
      await cv.deleteConversationItems(person, cv.itemsToDeleteAtDone(cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC)));
      const again = await cv.writeProposedValues(person, streams, DOC, [pv('c1')]);
      assert.deepStrictEqual([again.created, again.skipped], [[], [{ candidateId: 'c1', reason: 'written' }]]);

      const DOC2 = 'ckdoc0000002';
      const q = await cv.writeQuestion(person, streams, { ...identityQuestion, about: DOC2 });
      await cv.answerQuestion(person, r, { questionId: q, action: 'not-mine', shownAt: person.clock });
      await cv.deleteConversationItems(person, cv.itemsOfDocument(cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC2 }), DOC2)));
      assert.strictEqual(cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC2 }), DOC2).identity, 'not-mine');
      await assert.rejects(cv.writeProposedValues(person, streams, DOC2, [pv('c1', { about: DOC2 })]), (e) => e.innerObject?.reason === 'not-mine');
      await assert.rejects(cv.writeQuestion(person, streams, { ...identityQuestion, about: DOC2 }), (e) => e.innerObject?.reason === 'not-mine');
    });

    it('[CNV47] not-mine deletes the written values even when its alert fails; answers bind to the candidate shown', async () => {
      const { person, rel: r, streams } = await setup();
      await cv.writeProposedValues(person, streams, DOC, [pv('c1'), pv('c2')]);
      const res = await cv.acceptProposedValues(person, r, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: person.clock, engines: ENGINES });
      const valueId = res.answers[0].written[0].eventId;
      const q = await cv.writeQuestion(person, streams, identityQuestion);
      const apiOne = person.apiOne;
      person.apiOne = async (method, params, key) => {
        if (method === 'events.create' && params.type === 'notification/alert-cmc') throw new Error('offline');
        return apiOne(method, params, key);
      };
      await assert.rejects(cv.answerQuestion(person, r, { questionId: q, action: 'not-mine', shownAt: person.clock }), (e) => e.innerObject?.reason === 'alert-not-posted');
      assert.ok(!person.events.has(valueId), 'deleted before the alert');
      person.apiOne = apiOne;

      const D3 = 'ckdoc0000003';
      await cv.writeProposedValues(person, streams, D3, [pv('c2', { about: D3 })]);
      const shown = person.clock;
      await cv.writeProposedValues(person, streams, D3, [pv('c2', { about: D3, printed: { label: 'Ferritine', value: '50' } })]);
      await assert.rejects(cv.answerProposedValues(person, r, { about: D3, candidateIds: ['c2'], action: 'skip', shownAt: shown }), (e) => e.innerObject?.reason === 'changed-since-shown');
      const qu = await cv.writeQuestion(person, streams, { kind: 'question', about: D3, code: 'which-unit', candidateId: 'c2', options: ['ug/L'] });
      const shown2 = person.clock;
      await cv.writeProposedValues(person, streams, D3, [pv('c2', { about: D3, printed: { label: 'Ferritine', value: '51' } })]);
      await assert.rejects(cv.answerQuestion(person, r, { questionId: qu, action: 'choose', option: 'ug/L', shownAt: shown2 }), (e) => e.innerObject?.reason === 'changed-since-shown');
    });

    it('[CNV48] items are read page by page', async () => {
      const { person, streams } = await setup();
      const many = Array.from({ length: 1200 }, (_, i) => pv('c' + i));
      await cv.writeProposedValues(person, streams, DOC, many);
      person.calls.length = 0;
      assert.strictEqual((await cv.listConversationItems(person, streams, { about: DOC })).length, 1200);
      assert.strictEqual((await cv.listConversationItems(person, streams)).length, 1200);
      const reads = person.calls.filter(c => c.method === 'events.get' && c.params.types?.[0] === 'message/hds-conversation-v1');
      // 2.110.0: 1000 a page, the first alone, then 4 together
      assert.deepStrictEqual(reads.map(c => c.params.skip), [0, 1000, 2000, 3000, 4000, 0, 1000, 2000, 3000, 4000]);
    });

    it('[CNV48b] 2.110.0: one document, or several (`abouts`), asked of the platform by clientData.related (R1): the items a whole read gives', async () => {
      const { person, streams, rel: r } = await setup();
      const D2 = 'ckdoc0000002';
      await cv.writeProposedValues(person, streams, DOC, [pv('c1'), pv('c2')]);
      await cv.writeProposedValues(person, streams, D2, [pv('c3', { about: D2 })]);
      await cv.writeQuestion(person, streams, { kind: 'question', about: D2, code: 'which-unit', candidateId: 'c3', options: ['ug/L'] });
      await cv.answerProposedValues(person, r, { about: DOC, candidateIds: ['c1'], action: 'skip', shownAt: person.clock });
      const whole = await cv.listConversationItems(person, streams);
      assert.deepStrictEqual(new Set(whole.map(i => i.about)), new Set([DOC, D2]));
      assert.ok(whole.some(i => i.kind === 'answer'));
      person.calls.length = 0;
      assert.deepStrictEqual(await cv.listConversationItems(person, streams, { about: DOC }), whole.filter(i => i.about === DOC));
      assert.deepStrictEqual(person.calls.map(c => c.params.clientData), [[{ path: `related.${DOC}`, exists: true }]]);
      person.calls.length = 0;
      assert.deepStrictEqual(await cv.listConversationItems(person, streams, { abouts: [DOC, D2] }), whole);
      assert.deepStrictEqual(person.calls.map(c => c.params.clientData[0].path).sort(), [`related.${DOC}`, `related.${D2}`]);
      assert.deepStrictEqual(await cv.listConversationItems(person, streams, { about: DOC, abouts: [D2] }), whole);
      person.calls.length = 0;
      assert.deepStrictEqual(await cv.listConversationItems(person, streams, { abouts: [] }), []);
      assert.strictEqual(person.calls.length, 0);
    });

    it('[CNV48c] 2.110.0: a platform without content queries is read whole and filtered here, then never asked again', async () => {
      const { person, streams } = await setup();
      const D2 = 'ckdoc0000002';
      await cv.writeProposedValues(person, streams, DOC, [pv('c1')]);
      await cv.writeProposedValues(person, streams, D2, [pv('c3', { about: D2 })]);
      const whole = await cv.listConversationItems(person, streams);
      person.contentQueries = false;
      person.calls.length = 0;
      assert.deepStrictEqual(await cv.listConversationItems(person, streams, { about: D2 }), whole.filter(i => i.about === D2));
      assert.strictEqual(person.calls.filter(c => c.params.clientData != null).length, 1);
      person.calls.length = 0;
      assert.deepStrictEqual(await cv.listConversationItems(person, streams, { abouts: [DOC] }), whole.filter(i => i.about === DOC));
      assert.strictEqual(person.calls.filter(c => c.params.clientData != null).length, 0);
      // an id no clientData path can name: read whole
      const other = account();
      other.events = person.events;
      other.streams = person.streams;
      assert.deepStrictEqual(await cv.listConversationItems(other, streams, { about: 'not.an.id' }), []);
      assert.strictEqual(other.calls.filter(c => c.params.clientData != null).length, 0);
    });
  });

  describe('[CNV-C] cleanup', () => {
    it('[CNV50] a relationship ends: both children deleted without merging; orphans after a restore', async () => {
      const { person, streams } = await setup();
      const value = await person.apiOne('events.create', { streamIds: ['body-blood-serum-ferritin'], type: 'concentration/ug-l', content: 48 }, 'event');
      await cv.writeProposedValues(person, streams, DOC, [pv('c1')]);
      assert.deepStrictEqual(await cv.cleanupOrphanConversationStreams(person, ['acc-1:3']), []);
      assert.deepStrictEqual((await cv.cleanupOrphanConversationStreams(person, ['acc-9'])).sort(), [streams.received, streams.sent].sort());
      assert.deepStrictEqual(person.streams.map(s => s.id), ['conversation-items']);
      assert.ok(person.events.has(value.id), 'her values stay');
      for (const c of person.calls.filter(c => c.method === 'streams.delete')) assert.strictEqual(c.params.mergeEventsWithParent, false);
      assert.deepStrictEqual(await cv.listConversationStreams(account()), []);
    });
  });

  describe('[CNV-T] a table read per column on a picture (4.39.0)', () => {
    const X = { engine: 'hds-reader', engineVersion: '0.11.0', kbVersion: '0.4.0', backend: 'bedrock:sonnet' };
    const DAY1 = Date.parse('2026-03-12T12:00:00Z') / 1000;
    const heading = (index) => ({ column: { index }, anchor: { eventId: DOC, attachmentId: 'att1', page: 1, bbox: [30 + index * 10, 18.3, 9, 4.2] } });
    const columnDate = (index = 2) => ({ kind: 'question', about: DOC, code: 'which-column-date', context: heading(index) });
    const value = (index, over = {}) => ({ kind: 'proposed-value', about: DOC, candidateId: 'c-t' + index, printed: { label: 'Ferritine', value: '48', unit: 'ng/mL' }, column: { index }, anchor: { eventId: DOC, attachmentId: 'att1', page: 1 }, proposal: { itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content: 48, time: DAY1, clientData: { hdsTimePrecision: 'day' } }, status: 'clear', extraction: X, ...over });
    const item = (id, kind, content, created = 10) => ({ id, kind, about: DOC, direction: kind === 'answer' ? 'sent' : 'received', content, created, modified: created, time: created });

    it('[CNVT1] a column question: its column and heading box, no candidate, no date; answered with a day at 12:00 UTC', () => {
      assert.deepStrictEqual(cv.checkConversationItem(columnDate()), []);
      for (const b of [{ ...columnDate(), candidateId: 'c-1' }, { ...columnDate(), context: { column: { index: 2 } } }, { ...columnDate(), context: { anchor: heading(2).anchor } },
        { ...columnDate(), context: { ...heading(2), anchor: { attachmentId: 'att1', page: 1 } } }, { ...columnDate(), context: { ...heading(2), dates: [{ day: '2026-03-12', text: '12.03.26' }] } }]) {
        assert.notDeepEqual(cv.checkConversationItem(JSON.parse(JSON.stringify(b))), [], JSON.stringify(b));
      }
      const q = item('q1', 'question', columnDate());
      const conv = cv.conversationOf([q], DOC);
      assert.strictEqual(conv.questions[0].answerable, true);
      const answer = (over) => ({ kind: 'answer', inReplyTo: 'q1', about: DOC, action: 'confirm', time: DAY1, timePrecision: 'day', ...over });
      assert.deepStrictEqual(cv.checkAnswerFor(answer({}), q, conv), []);
      assert.deepStrictEqual(cv.checkAnswerFor({ kind: 'answer', inReplyTo: 'q1', about: DOC, action: 'skip' }, q, conv), []);
      for (const over of [{ time: DAY1 + 3600 }, { timePrecision: 'month' }, { time: undefined, timePrecision: undefined }]) {
        assert.notDeepEqual(cv.checkAnswerFor(JSON.parse(JSON.stringify(answer(over))), q, conv), [], JSON.stringify(over));
      }
    });

    it('[CNVT2] a value names its column; a which-date answer never dates a value of such a table', () => {
      assert.deepStrictEqual(cv.checkConversationItem(value(2)), []);
      const undated = { ...value(2), proposal: { itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content: 48 } };
      const whole = [item('q0', 'question', { kind: 'question', about: DOC, code: 'which-date' }), item('a0', 'answer', { kind: 'answer', inReplyTo: 'q0', about: DOC, action: 'confirm', time: DAY1, timePrecision: 'day' }, 20)];
      assert.strictEqual(cv.answeredDateOf(cv.conversationOf([...whole, item('v1', 'proposed-value', undated)], DOC), 'c-t2'), null);
      const { column: _c, ...plain } = undated;
      assert.strictEqual(cv.answeredDateOf(cv.conversationOf([...whole, item('q1', 'question', columnDate()), item('v1', 'proposed-value', plain)], DOC), 'c-t2'), null);
      assert.deepStrictEqual(cv.answeredDateOf(cv.conversationOf([...whole, item('v1', 'proposed-value', plain)], DOC), 'c-t2'), { time: DAY1, timePrecision: 'day' });
    });
  });

  describe('[CNV-PG] a document dated per page (4.49.0)', () => {
    const X = { engine: 'hds-reader', engineVersion: '0.12.0', kbVersion: '0.4.0', backend: 'bedrock:sonnet' };
    const DAY1 = Date.parse('2026-03-12T12:00:00Z') / 1000;
    const DAY2 = Date.parse('2026-03-19T12:00:00Z') / 1000;
    const pageAnchor = (page, bbox) => ({ eventId: DOC, attachmentId: 'att1', page, ...(bbox ? { bbox } : {}) });
    const pageDate = (page = 2, bbox) => ({ kind: 'question', about: DOC, code: 'which-page-date', context: { anchor: pageAnchor(page, bbox) } });
    const value = (page, over = {}) => ({ kind: 'proposed-value', about: DOC, candidateId: 'c-p' + page, printed: { label: 'Ferritine', value: '48', unit: 'ng/mL' }, anchor: { ...pageAnchor(page), bbox: [8.5, 41.2, 83, 2.1] }, proposal: { itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content: 48, time: DAY1, clientData: { hdsTimePrecision: 'day' } }, status: 'clear', extraction: X, ...over });
    const item = (id, kind, content, created = 10) => ({ id, kind, about: DOC, direction: kind === 'answer' ? 'sent' : 'received', content, created, modified: created, time: created });

    it('[CNVPG1] a page question: its page anchor (bbox optional), no candidate, no date; answered with a day at 12:00 UTC, never a day to come', () => {
      assert.strictEqual(cv.QUESTION_CODES.WHICH_PAGE_DATE, 'which-page-date');
      assert.deepStrictEqual(cv.checkConversationItem(pageDate()), []);
      assert.deepStrictEqual(cv.checkConversationItem(pageDate(2, [0, 0, 100, 12])), []);
      for (const b of [{ ...pageDate(), candidateId: 'c-1' }, { ...pageDate(), options: ['yes', 'no'] }, { ...pageDate(), context: undefined },
        { ...pageDate(), context: { anchor: { ...pageAnchor(2), eventId: 'other' } } },
        { ...pageDate(), context: { ...pageDate().context, dates: [{ day: '2026-03-12', text: '12.03.26' }] } },
        { ...pageDate(), context: { ...pageDate().context, column: { index: 1 } } }]) {
        assert.notDeepEqual(cv.checkConversationItem(JSON.parse(JSON.stringify(b))), [], JSON.stringify(b));
      }
      const q = item('q1', 'question', pageDate());
      const conv = cv.conversationOf([q], DOC);
      assert.strictEqual(conv.questions[0].answerable, true);
      const answer = (over) => ({ kind: 'answer', inReplyTo: 'q1', about: DOC, action: 'confirm', time: DAY1, timePrecision: 'day', ...over });
      assert.deepStrictEqual(cv.checkAnswerFor(answer({}), q, conv), []);
      assert.deepStrictEqual(cv.checkAnswerFor({ kind: 'answer', inReplyTo: 'q1', about: DOC, action: 'skip' }, q, conv), []);
      const today = Math.floor(Date.now() / 86400000) * 86400 + 43200;
      assert.deepStrictEqual(cv.checkAnswerFor(answer({ time: today }), q, conv), [], 'today');
      assert.match(cv.checkAnswerFor(answer({ time: today + 2 * 86400 }), q, conv).join(), /later than today/);
      for (const over of [{ time: DAY1 + 3600 }, { timePrecision: 'month' }, { timePrecision: 'unknown', time: undefined }, { time: undefined, timePrecision: undefined }, { action: 'not-mine', time: undefined, timePrecision: undefined }]) {
        assert.notDeepEqual(cv.checkAnswerFor(JSON.parse(JSON.stringify(answer(over))), q, conv), [], JSON.stringify(over));
      }
    });

    it('[CNVPG2] a which-date answer never dates a value of a document dated per page', () => {
      const undated = { ...value(2), proposal: { itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content: 48 } };
      const whole = [item('q0', 'question', { kind: 'question', about: DOC, code: 'which-date' }), item('a0', 'answer', { kind: 'answer', inReplyTo: 'q0', about: DOC, action: 'confirm', time: DAY1, timePrecision: 'day' }, 20)];
      const perPage = cv.conversationOf([...whole, item('q1', 'question', pageDate()), item('v1', 'proposed-value', undated)], DOC);
      assert.strictEqual(cv.isDatedPerPage(perPage), true);
      assert.strictEqual(cv.answeredDateOf(perPage, 'c-p2'), null);
      const plain = cv.conversationOf([...whole, item('v1', 'proposed-value', undated)], DOC);
      assert.strictEqual(cv.isDatedPerPage(plain), false);
      assert.deepStrictEqual(cv.answeredDateOf(plain, 'c-p2'), { time: DAY1, timePrecision: 'day' });
    });

    it('[CNVPG3] the contact asks one question per page, never beside which-date, row or column questions; proposes an asked page only after her confirm, with her day; R10 deletes it answered or skipped', async () => {
      const { person, rel: r, streams } = await setup();
      const q2 = await cv.writeQuestion(person, streams, pageDate(2));
      await assert.rejects(cv.writeQuestion(person, streams, pageDate(2, [0, 0, 100, 10])), /the page was asked/);
      const q3 = await cv.writeQuestion(person, streams, pageDate(3));
      await assert.rejects(cv.writeQuestion(person, streams, { kind: 'question', about: DOC, code: 'which-date' }), /never on a document dated per page/);
      await assert.rejects(cv.writeQuestion(person, streams, { kind: 'question', about: DOC, code: 'which-column-date', context: { column: { index: 1 }, anchor: { ...pageAnchor(1), bbox: [1, 1, 1, 1] } } }), /has a which-page-date/);
      // a page whose day the contact holds: proposed with it at once; an asked page: not before her answer
      assert.deepStrictEqual((await cv.writeProposedValues(person, streams, DOC, [value(1)])).created.map(c => c.candidateId), ['c-p1']);
      await assert.rejects(cv.writeProposedValues(person, streams, DOC, [value(2)]), /not confirmed/);
      await assert.rejects(cv.writeProposedValues(person, streams, DOC, [value(1, { candidateId: 'c-x', column: { index: 1 } })]), /no grid and no column/);
      await assert.rejects(cv.writeProposedValues(person, streams, DOC, [value(1, { candidateId: 'c-y', proposal: { ...value(1).proposal, time: DAY1 + 3600 } })]), /has its day/);
      await cv.answerQuestion(person, r, { questionId: q2, action: 'confirm', time: DAY2, timePrecision: 'day', shownAt: person.clock });
      await cv.answerQuestion(person, r, { questionId: q3, action: 'skip', shownAt: person.clock });
      await assert.rejects(cv.writeProposedValues(person, streams, DOC, [value(2)]), /takes her day/);
      await assert.rejects(cv.writeProposedValues(person, streams, DOC, [value(3, { proposal: { ...value(3).proposal, time: DAY2 } })]), /not confirmed/);
      assert.deepStrictEqual((await cv.writeProposedValues(person, streams, DOC, [value(2, { proposal: { ...value(2).proposal, time: DAY2 } })])).created.map(c => c.candidateId), ['c-p2']);
      const conv = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      assert.deepStrictEqual(conv.questions.map(q => [q.item.id, q.state]), [[q2, 'answered'], [q3, 'skipped']]);
      assert.deepStrictEqual(cv.itemsToDeleteAtDone(conv).sort(), [q2, q3].sort());
    });
  });

  describe('[CNV-G] a dated grid (4.36.0)', () => {
    const X = { engine: 'hds-reader', engineVersion: '0.9.0', kbVersion: '0.4.0', backend: 'bedrock:sonnet' };
    const box = (column, row = 2) => ({ grid: { row, column }, anchor: { eventId: DOC, attachmentId: 'att1', page: 1, bbox: [column * 2.5, 22.4, 2.5, 12.9] } });
    const DAY1 = Date.parse('2026-03-12T12:00:00Z') / 1000;
    const value = (column, over = {}) => ({ kind: 'proposed-value', about: DOC, candidateId: 'c-' + column, printed: { label: String(column), value: 'P' }, ...box(column), proposal: { itemKey: 'fertility-cycles-peak-day', type: 'activity/plain', content: null, time: DAY1, clientData: { hdsTimePrecision: 'day' } }, status: 'check', extraction: X, ...over });
    const notRead = (column) => ({ kind: 'proposed-value', about: DOC, candidateId: 'n-' + column, printed: { label: String(column) }, ...box(column), status: 'unmapped', reason: 'not-read', extraction: X });
    const rowDate = (row = 2) => ({ kind: 'question', about: DOC, code: 'which-row-date', context: box(1, row) });
    const item = (id, kind, content, created = 10) => ({ id, kind, about: DOC, direction: kind === 'answer' ? 'sent' : 'received', content, created, modified: created, time: created });

    it('[CNVG1] a peak mark (null content), a box not read and a row question are valid', () => {
      assert.deepStrictEqual(cv.checkConversationItem(value(14)), []);
      assert.deepStrictEqual(cv.checkConversationItem(notRead(15)), []);
      assert.deepStrictEqual(cv.checkConversationItem(rowDate()), []);
      assert.strictEqual(cv.checkValueProposal(value(14).proposal), null);
    });

    it('[CNVG2] a box not read carries its box and nothing read; a value read carries what is written', () => {
      const bad = [
        { ...notRead(15), printed: { label: '15', value: '10KL' } }, { ...notRead(15), proposal: value(15).proposal }, { ...notRead(15), requestKey: 'x' },
        { ...notRead(15), status: 'check' }, { ...notRead(15), grid: undefined }, { ...notRead(15), anchor: { attachmentId: 'att1', page: 1 } },
        { ...value(14), printed: { label: '14' } }
      ];
      for (const b of bad) assert.notDeepEqual(cv.checkConversationItem(JSON.parse(JSON.stringify(b))), [], JSON.stringify(b));
    });

    it('[CNVG3] a row question: its box and anchor, no candidate, no dates; answered with a day at 12:00 UTC', () => {
      for (const b of [{ ...rowDate(), candidateId: 'c-1' }, { ...rowDate(), context: { grid: box(1).grid } }, { ...rowDate(), context: { anchor: box(1).anchor } }, { ...rowDate(), context: { ...box(1), dates: [{ day: '2026-03-12', text: '12/3' }] } }]) {
        assert.notDeepEqual(cv.checkConversationItem(b), [], JSON.stringify(b));
      }
      const q = item('q1', 'question', rowDate());
      const conv = cv.conversationOf([q], DOC);
      assert.strictEqual(conv.questions[0].answerable, true);
      const answer = (over) => ({ kind: 'answer', inReplyTo: 'q1', about: DOC, action: 'confirm', time: DAY1, timePrecision: 'day', ...over });
      assert.deepStrictEqual(cv.checkAnswerFor(answer({}), q, conv), []);
      assert.deepStrictEqual(cv.checkAnswerFor({ kind: 'answer', inReplyTo: 'q1', about: DOC, action: 'skip' }, q, conv), []);
      for (const over of [{ time: DAY1 + 3600 }, { timePrecision: 'month' }, { timePrecision: 'unknown', time: undefined }, { time: undefined, timePrecision: undefined }]) {
        assert.notDeepEqual(cv.checkAnswerFor(JSON.parse(JSON.stringify(answer(over))), q, conv), [], JSON.stringify(over));
      }
    });

    it('[CNVG4] a which-date answer never dates a value of a dated grid', () => {
      const undated = { ...value(14), proposal: { itemKey: 'fertility-cycles-peak-day', type: 'activity/plain', content: null } };
      const whole = [item('q0', 'question', { kind: 'question', about: DOC, code: 'which-date' }), item('a0', 'answer', { kind: 'answer', inReplyTo: 'q0', about: DOC, action: 'confirm', time: DAY1, timePrecision: 'day' }, 20)];
      const grid = cv.conversationOf([...whole, item('v1', 'proposed-value', undated)], DOC);
      assert.deepStrictEqual(grid.documentDate, { time: DAY1, timePrecision: 'day' });
      assert.strictEqual(cv.answeredDateOf(grid, 'c-14'), null);
      const { grid: _g, ...plain } = undated;
      assert.deepStrictEqual(cv.answeredDateOf(cv.conversationOf([...whole, item('v1', 'proposed-value', plain)], DOC), 'c-14'), { time: DAY1, timePrecision: 'day' });
      assert.strictEqual(cv.answeredDateOf(cv.conversationOf([...whole, item('q1', 'question', rowDate()), item('v1', 'proposed-value', plain)], DOC), 'c-14'), null);
    });

    it('[CNVG6] a value with no content she already has: null equals absent', () => {
      const pv = item('v1', 'proposed-value', value(14));
      for (const e of [{ type: 'activity/plain', content: null }, { type: 'activity/plain' }]) assert.strictEqual(cv.holdsProposedValue(e, pv), true);
    });

    it('[CNVG5] request-item does not answer a box not read; skip does', () => {
      const pv = item('v2', 'proposed-value', notRead(15));
      const conv = cv.conversationOf([pv], DOC);
      const answer = (action) => ({ kind: 'answer', inReplyTo: 'v2', about: DOC, action, candidateIds: ['n-15'] });
      assert.notDeepEqual(cv.checkAnswerFor(answer('request-item'), pv, conv), []);
      assert.deepStrictEqual(cv.checkAnswerFor(answer('skip'), pv, conv), []);
    });

    it('[CNVG7] hdsSourceGrid (4.51.0): the box beside the anchor; none without a grid, without the anchor or with a malformed box; sourceKey unchanged', () => {
      const ev = (over) => cv.valueEventOf(item('v1', 'proposed-value', value(14, over)));
      const withGrid = ev({});
      assert.deepStrictEqual(withGrid.clientData.hdsSourceGrid, { row: 2, column: 14 });
      assert.deepStrictEqual(withGrid.clientData.hdsSourceAnchor, box(14).anchor);
      assert.strictEqual(withGrid.clientData.sourceKey, 'hds-reader:document:' + DOC + ':c-14');
      assert.deepStrictEqual(cv.sourceGridOf(withGrid), { row: 2, column: 14 });
      const { grid: _g, ...noGrid } = value(14);
      const plain = cv.valueEventOf(item('v1', 'proposed-value', noGrid));
      assert.ok(!('hdsSourceGrid' in plain.clientData) && plain.clientData.hdsSourceAnchor != null);
      assert.strictEqual(cv.sourceGridOf(plain), null);
      // the anchor dropped (another document) or missing: no box either
      const dropped = ev({ anchor: { ...box(14).anchor, eventId: 'other-doc' } });
      assert.ok(!('hdsSourceAnchor' in dropped.clientData) && !('hdsSourceGrid' in dropped.clientData));
      const { anchor: _a, ...noAnchor } = value(14);
      assert.ok(!('hdsSourceGrid' in cv.valueEventOf(item('v1', 'proposed-value', noAnchor)).clientData));
      for (const grid of [{ row: 0, column: 14 }, { row: 2, column: 0 }, { row: 1.5, column: 14 }, { row: '2', column: 14 }, { row: 2 }, 'r2c14', null]) {
        assert.ok(!('hdsSourceGrid' in ev({ grid }).clientData), JSON.stringify(grid));
      }
      assert.deepStrictEqual(ev({ grid: { row: 2, column: 14, extra: 1 } }).clientData.hdsSourceGrid, { row: 2, column: 14 }, 'only row and column');
      // the reader: never without the anchor, never a malformed box
      assert.strictEqual(cv.sourceGridOf({ clientData: { hdsSourceGrid: { row: 2, column: 14 } } }), null);
      assert.strictEqual(cv.sourceGridOf({ clientData: { hdsSourceAnchor: box(14).anchor, hdsSourceGrid: { row: -1, column: 14 } } }), null);
      assert.strictEqual(cv.sourceGridOf(null), null);
    });

    it('[CNVG8] hdsSourceGrid on confirm and on correct; a retry finding an older value by sourceKey rewrites nothing', async () => {
      const { person, rel: r, streams } = await setup();
      const engines = cv.vouchedEnginesFor('hds-bridge-reader');
      await cv.writeProposedValues(person, streams, DOC, [value(14), value(15), value(16)]);
      const streamId = getModel().itemsDefs.forKey('fertility-cycles-peak-day').data.streamId;
      const older = await person.apiOne('events.create', { streamIds: [streamId], type: 'activity/plain', content: null, time: DAY1, clientData: { sourceKey: 'hds-reader:document:' + DOC + ':c-16', related: { [DOC]: true } } }, 'event');
      const res = await cv.acceptProposedValues(person, r, {
        about: DOC,
        shownAt: person.clock,
        engines,
        decisions: [
          { candidateId: 'c-14', action: 'confirm' },
          { candidateId: 'c-15', action: 'correct', correction: { itemKey: 'fertility-cycles-peak-day', type: 'activity/plain', content: null } },
          { candidateId: 'c-16', action: 'confirm' }
        ]
      });
      assert.deepStrictEqual(res.refused, []);
      const written = Object.fromEntries(res.answers.flatMap(a => a.written).map(w => [w.candidateId, person.events.get(w.eventId)]));
      assert.deepStrictEqual(written['c-14'].clientData.hdsSourceGrid, { row: 2, column: 14 });
      assert.deepStrictEqual(written['c-15'].clientData.hdsSourceGrid, { row: 2, column: 15 });
      assert.strictEqual(written['c-15'].clientData.hdsExtraction.corrected, true);
      assert.strictEqual(written['c-14'].clientData.sourceKey, 'hds-reader:document:' + DOC + ':c-14');
      assert.strictEqual(written['c-16'].id, older.id, 'found by sourceKey');
      assert.deepStrictEqual(written['c-16'].clientData, { sourceKey: 'hds-reader:document:' + DOC + ':c-16', related: { [DOC]: true } }, 'rewrites nothing');
      assert.ok(!person.calls.some(c => c.method === 'events.update' && c.params.id === older.id && c.params.update?.clientData?.hdsSourceGrid != null));
    });
  });

  describe('[CNV-Q] a value the document marks unsure (4.77.0)', () => {
    const X = { engine: 'hds-reader', engineVersion: '0.71.0', kbVersion: '0.4.0', backend: 'bedrock:sonnet' };
    const box = (column, row = 2) => ({ grid: { row, column }, anchor: { eventId: DOC, attachmentId: 'att1', page: 1, bbox: [column * 2.5, 22.4, 2.5, 12.9] } });
    const DAY1 = Date.parse('2026-03-12T12:00:00Z') / 1000;
    const peak = (column) => ({ itemKey: 'fertility-cycles-peak-day', type: 'activity/plain', content: null, time: DAY1 + (column - 1) * 86400, clientData: { hdsTimePrecision: 'day' } });
    const bleed = (column) => ({ itemKey: 'body-vulva-bleeding', type: 'ratio/proportion', content: 0.5, time: DAY1 + (column - 1) * 86400, clientData: { hdsTimePrecision: 'day' } });
    const value = (column, over = {}) => ({ kind: 'proposed-value', about: DOC, candidateId: 'c-' + column, printed: { label: String(column), value: 'P' }, ...box(column), proposal: peak(column), status: 'check', extraction: X, ...over });
    const ask = (column, over = {}) => ({ kind: 'proposed-value', about: DOC, candidateId: 'a-' + column, printed: { label: String(column), value: 'P ?' }, ...box(column), proposal: peak(column), status: 'ask', reason: 'marked-unsure', extraction: X, ...over });
    const { proposal: _p, ...askNoProposal } = ask(0);
    const disputed = (column) => ({ ...askNoProposal, candidateId: 'd-' + column, printed: { label: String(column), value: 'L ? AD' }, ...box(column) });
    const notRead = (column) => ({ kind: 'proposed-value', about: DOC, candidateId: 'n-' + column, printed: { label: String(column) }, ...box(column), status: 'unmapped', reason: 'not-read', extraction: X });
    const item = (id, content, created = 10) => ({ id, kind: content.kind, about: DOC, direction: content.kind === 'answer' ? 'sent' : 'received', content, created, modified: created, time: created });

    it('[CNVQ1] an ask carries its reason and what is written; with or without a proposal; marked-unsure only on an ask', () => {
      assert.strictEqual(cv.STATUS_ASK, 'ask');
      assert.strictEqual(cv.REASON_MARKED_UNSURE, 'marked-unsure');
      assert.ok(!cv.CONFIRMABLE_STATUSES.includes('ask'));
      assert.deepStrictEqual(cv.checkConversationItem(ask(14)), []);
      assert.deepStrictEqual(cv.checkConversationItem(disputed(15)), []);
      const { reason: _r, ...noReason } = ask(14);
      const bad = [
        noReason, { ...ask(14), printed: { label: '14' } }, { ...ask(14), requestKey: 'x' },
        { ...ask(14), anchor: { eventId: DOC, attachmentId: 'att1', page: 1 } }, { ...value(14), reason: 'marked-unsure' }
      ];
      for (const b of bad) assert.notDeepEqual(cv.checkConversationItem(JSON.parse(JSON.stringify(b))), [], JSON.stringify(b));
    });

    it('[CNVQ2] never confirmable by default (row, day, batch, automatic); on its own card with its proposal only; its box', () => {
      const conv = cv.conversationOf([
        item('v1', ask(14)), item('v2', ask(14, { candidateId: 'b-14', proposal: bleed(14), printed: { label: '14', value: 'H ?' } })),
        item('v3', ask(15)), item('v4', disputed(16)), item('v5', value(17)), item('v6', { ...ask(0), candidateId: 'plain', grid: undefined, proposal: { ...peak(1) } })
      ], DOC);
      const pv = (id) => conv.proposedValues.find(p => p.candidateId === id);
      assert.strictEqual(cv.proposalRefusal(pv('a-14'), ENGINES), 'status');
      assert.strictEqual(cv.proposalRefusal(pv('a-14'), ENGINES, { ask: true }), null);
      assert.strictEqual(cv.proposalRefusal(pv('d-16'), ENGINES, { ask: true }), 'no-proposal');
      assert.strictEqual(cv.proposalRefusal(pv('c-17'), ENGINES, { ask: true }), null, 'the flag changes nothing on another status');
      assert.ok(cv.isAsk(pv('a-14').item.content) && !cv.isAsk(pv('c-17').item.content));
      assert.deepStrictEqual(cv.askBoxOf(conv, pv('a-14')).map(p => p.candidateId), ['a-14', 'b-14']);
      assert.deepStrictEqual(cv.askBoxOf(conv, pv('b-14')).map(p => p.candidateId), ['b-14', 'a-14']);
      assert.deepStrictEqual(cv.askBoxOf(conv, pv('plain')).map(p => p.candidateId), ['plain']);
      assert.deepStrictEqual(cv.askBoxOf(conv, pv('c-17')), []);
      assert.strictEqual(cv.askCoverRefusal(conv, ['a-14', 'b-14']), null);
      assert.strictEqual(cv.askCoverRefusal(conv, ['c-17']), null);
      for (const ids of [['a-14', 'a-15'], ['a-14', 'c-17'], ['c-17', 'a-14'], ['plain', 'a-14']]) assert.strictEqual(cv.askCoverRefusal(conv, ids), 'ask-not-alone', ids.join());
      assert.strictEqual(cv.askCoverRefusal(conv, ['d-16']), 'no-proposal');
    });

    it('[CNVQ3] answers: confirm and correct on one box\'s asks with a proposal; skip always; never request-item or a duplicate by basis', () => {
      const items = [item('v1', ask(14)), item('v3', ask(15)), item('v4', disputed(16)), item('v5', value(17))];
      const conv = cv.conversationOf(items, DOC);
      const answer = (target, action, ids, over = {}) => ({ kind: 'answer', inReplyTo: target, about: DOC, action, candidateIds: ids, ...(action === 'confirm' || action === 'correct' ? { written: ids.map((c, i) => ({ candidateId: c, eventId: 'w' + i })) } : {}), ...over });
      assert.deepStrictEqual(cv.checkAnswerFor(answer('v1', 'confirm', ['a-14']), items[0], conv), []);
      assert.deepStrictEqual(cv.checkAnswerFor(answer('v1', 'correct', ['a-14']), items[0], conv), []);
      assert.deepStrictEqual(cv.checkAnswerFor(answer('v4', 'skip', ['d-16']), items[2], conv), []);
      assert.deepStrictEqual(cv.checkAnswerFor(answer('v5', 'confirm', ['c-17']), items[3], conv), []);
      for (const [target, a] of [
        [items[0], answer('v1', 'confirm', ['a-14', 'a-15'])], [items[3], answer('v5', 'confirm', ['c-17', 'a-14'])],
        [items[2], answer('v4', 'confirm', ['d-16'])], [items[0], answer('v1', 'request-item', ['a-14'])],
        [items[0], answer('v1', 'duplicate', ['a-14'], { basis: 'existing-value' })]
      ]) assert.notDeepEqual(cv.checkAnswerFor(a, target, conv), [], JSON.stringify(a));
    });

    it('[CNVQ4] a box is asked whole: no check or not-read beside an ask; an ask without proposal alone', async () => {
      const { person, streams } = await setup();
      for (const batch of [[ask(14), value(14, { candidateId: 'c-14b' })], [ask(14), notRead(14)], [disputed(14), ask(14)]]) {
        await assert.rejects(cv.writeProposedValues(person, streams, DOC, batch), (e) => e.innerObject?.reason === 'invalid-item' && /box 2\/14/.test(e.message), JSON.stringify(batch.map(b => b.candidateId)));
      }
      const res = await cv.writeProposedValues(person, streams, DOC, [ask(14), ask(14, { candidateId: 'b-14', proposal: bleed(14) }), disputed(15), value(16)]);
      assert.deepStrictEqual(res.created.map(c => c.candidateId), ['a-14', 'b-14', 'd-15', 'c-16']);
    });

    it('[CNVQ5] her app writes an ask alone with its box, corrected as any value; mixed with another box it is refused and the rest written', async () => {
      const { person, rel: r, streams } = await setup();
      await cv.writeProposedValues(person, streams, DOC, [ask(14), ask(14, { candidateId: 'b-14', proposal: bleed(14) }), ask(15), disputed(16), value(17), ask(18)]);
      const mixed = await cv.acceptProposedValues(person, r, { about: DOC, shownAt: person.clock, engines: ENGINES, decisions: [{ candidateId: 'c-17', action: 'confirm' }, { candidateId: 'a-15', action: 'confirm' }] });
      assert.deepStrictEqual(mixed.refused, [{ candidateId: 'a-15', reason: 'ask-not-alone' }]);
      assert.deepStrictEqual(mixed.answers.map(a => a.written.map(w => w.candidateId)), [['c-17']]);
      const two = await cv.acceptProposedValues(person, r, { about: DOC, shownAt: person.clock, engines: ENGINES, decisions: [{ candidateId: 'a-14', action: 'confirm' }, { candidateId: 'a-15', action: 'confirm' }] });
      assert.deepStrictEqual(two.refused.map(x => x.reason), ['ask-not-alone', 'ask-not-alone'], 'two boxes');
      assert.deepStrictEqual(two.answers, []);
      const box14 = await cv.acceptProposedValues(person, r, { about: DOC, shownAt: person.clock, engines: ENGINES, decisions: [{ candidateId: 'a-14', action: 'confirm' }, { candidateId: 'b-14', action: 'confirm' }] });
      assert.deepStrictEqual(box14.refused, []);
      assert.deepStrictEqual(box14.answers.map(a => [a.action, a.written.map(w => w.candidateId)]), [['confirm', ['a-14', 'b-14']]]);
      const written = person.events.get(box14.answers[0].written[0].eventId);
      assert.deepStrictEqual([written.clientData.hdsSourceGrid, written.clientData.hdsExtraction.confirmedBy], [{ row: 2, column: 14 }, 'person']);
      assert.ok(!JSON.stringify(written).includes('?'), 'the mark is not written');
      const corrected = await cv.acceptProposedValues(person, r, { about: DOC, shownAt: person.clock, engines: ENGINES, decisions: [{ candidateId: 'a-15', action: 'correct', correction: bleed(15) }] });
      assert.strictEqual(person.events.get(corrected.answers[0].written[0].eventId).clientData.hdsExtraction.corrected, true);
      const none = await cv.acceptProposedValues(person, r, { about: DOC, shownAt: person.clock, engines: ENGINES, decisions: [{ candidateId: 'd-16', action: 'confirm' }] });
      assert.deepStrictEqual(none, { answers: [], refused: [{ candidateId: 'd-16', reason: 'no-proposal' }] });
      // never answered by her app: no duplicate by basis, even when she holds the value
      await person.apiOne('events.create', { streamIds: [getModel().itemsDefs.forKey('fertility-cycles-peak-day').data.streamId], type: 'activity/plain', content: null, time: DAY1 + 17 * 86400, clientData: { hdsTimePrecision: 'day' } }, 'event');
      assert.strictEqual(await cv.autoMarkDuplicates(person, r, { about: DOC, engines: ENGINES }), null);
      await assert.rejects(cv.answerProposedValues(person, r, { about: DOC, candidateIds: ['a-18'], action: 'duplicate', basis: 'existing-value' }), (e) => e.innerObject?.reason === 'invalid-answer');
      await assert.rejects(cv.answerProposedValues(person, r, { about: DOC, candidateIds: ['a-18'], action: 'request-item' }), (e) => e.innerObject?.reason === 'invalid-answer');
      await cv.answerProposedValues(person, r, { about: DOC, candidateIds: ['d-16'], action: 'skip' });
      const conv = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      assert.deepStrictEqual(conv.proposedValues.map(p => [p.candidateId, p.state]), [['a-14', 'confirmed'], ['b-14', 'confirmed'], ['a-15', 'corrected'], ['d-16', 'skipped'], ['c-17', 'confirmed'], ['a-18', 'open']]);
      // R10: written or skipped deleted at done; the open one stays
      const kept = new Set(conv.proposedValues.map(p => p.item.id).filter(id => !cv.itemsToDeleteAtDone(conv).includes(id)));
      assert.deepStrictEqual(conv.proposedValues.filter(p => kept.has(p.item.id)).map(p => p.candidateId), ['a-18']);
    });

    it('[CNVQ7] 2.121.1: askBoxOf leaves out the undated twin of a box proposed on its day, the twin asked for too', () => {
      const undated = (c) => { const { time: _t, clientData: _c, ...rest } = c.proposal; return { ...c, proposal: rest }; };
      const conv = cv.conversationOf([
        item('v1', undated(ask(14, { candidateId: 'u-14' }))), item('v2', ask(14)),
        item('v3', undated(ask(15, { candidateId: 'u-15' })))
      ], DOC);
      const pv = (id) => conv.proposedValues.find(p => p.candidateId === id);
      assert.deepStrictEqual(cv.askBoxOf(conv, pv('a-14')).map(p => p.candidateId), ['a-14']);
      assert.deepStrictEqual(cv.askBoxOf(conv, pv('u-14')).map(p => p.candidateId), ['a-14']);
      assert.deepStrictEqual(cv.askBoxOf(conv, pv('u-15')).map(p => p.candidateId), ['u-15'], 'not dated yet: as before');
    });

    it('[CNVQ6] a dated grid: an ask is a part that was read; undated like any value with a proposal; one without, like a not-read box', () => {
      const undated = (c) => { const { time: _t, clientData: _c, ...rest } = c.proposal; return { ...c, proposal: rest }; };
      const q = item('q1', { kind: 'question', about: DOC, code: 'which-row-date', context: box(1) });
      const rows = cv.gridRows(cv.conversationOf([q, item('v1', undated(value(3))), item('v2', undated(ask(9)))], DOC));
      assert.deepStrictEqual([rows[0].lastColumn, rows[0].lastRead], [9, true]);
      const asNotRead = cv.gridRows(cv.conversationOf([q, item('v1', undated(value(3))), item('v2', notRead(9))], DOC));
      assert.deepStrictEqual([asNotRead[0].lastColumn, asNotRead[0].lastRead], [9, false]);
      assert.strictEqual(cv.isUndatedGridValue(undated(ask(9))), true);
      assert.strictEqual(cv.isUndatedGridValue(disputed(9)), false);
      const conv = cv.conversationOf([q, item('v2', disputed(9)), item('v3', undated(ask(10)))], DOC);
      const atDone = cv.itemsToDeleteAtDone(conv);
      assert.ok(!atDone.includes('v2') && atDone.includes('v3'), 'one without proposal stays until she answers it; an undated one goes with its row');
    });
  });

  describe('[CNV-ST] a box\'s stamp, proposed by a contact (4.78.0)', () => {
    const X = { engine: 'hds-reader', engineVersion: '0.72.0', kbVersion: '0.4.0', backend: 'pixels' };
    const box = (column, row = 2) => ({ grid: { row, column }, anchor: { eventId: DOC, attachmentId: 'att1', page: 1, bbox: [column * 2.5, 22.4, 2.5, 12.9] } });
    const DAY1 = Date.parse('2026-03-12T12:00:00Z') / 1000;
    const on = (column) => ({ time: DAY1 + (column - 1) * 86400, clientData: { hdsTimePrecision: 'day' } });
    const peakProposal = (column) => ({ itemKey: 'fertility-cycles-peak-day', type: 'activity/plain', content: null, ...on(column) });
    const stampProposal = (column, stamp) => ({ itemKey: 'fertility-cycles-chart-stamp', type: 'fertility/chart-stamp-v1', content: { method: 'creighton', stamp }, ...on(column) });
    const value = (column, over = {}) => ({ kind: 'proposed-value', about: DOC, candidateId: 'c-' + column, printed: { label: String(column), value: 'P' }, ...box(column), proposal: peakProposal(column), status: 'check', extraction: X, ...over });
    const stamp = (column, id = 'green', over = {}) => ({ kind: 'proposed-value', about: DOC, candidateId: 's-' + column, printed: { label: String(column), value: id }, ...box(column), proposal: stampProposal(column, id), status: 'check', extraction: X, ...over });
    const differs = (part) => ({ ...part, status: 'ask', reason: 'stamp-differs' });
    const notRead = (column) => ({ kind: 'proposed-value', about: DOC, candidateId: 'n-' + column, printed: { label: String(column) }, ...box(column), status: 'unmapped', reason: 'not-read', extraction: X });
    const item = (id, content, created = 10) => ({ id, kind: content.kind, about: DOC, direction: content.kind === 'answer' ? 'sent' : 'received', content, created, modified: created, time: created });

    it('[CNVST1] a stamp: check or ask stamp-differs, never clear, its id as written, yellow as any other (4.79.0); stamp-differs on an ask with its proposal and box', () => {
      assert.strictEqual(cv.REASON_STAMP_DIFFERS, 'stamp-differs');
      assert.strictEqual(cv.STAMP_ITEM_KEY, 'fertility-cycles-chart-stamp');
      assert.deepStrictEqual(cv.STAMPS_PER_RELATIONSHIP, ['yellow', 'yellow-baby']);
      assert.strictEqual(cv.STAMPS_NEVER_PROPOSED, cv.STAMPS_PER_RELATIONSHIP, 'deprecated alias');
      assert.ok(cv.isStamp(stamp(14)) && !cv.isStamp(value(14)) && !cv.isStamp(null));
      assert.deepStrictEqual(cv.checkConversationItem(stamp(14)), []);
      assert.deepStrictEqual(cv.checkConversationItem(stamp(14, 'white-baby')), []);
      assert.deepStrictEqual(cv.checkConversationItem(stamp(14, 'yellow')), [], '4.79.0: a yellow stamp as any other');
      assert.deepStrictEqual(cv.checkConversationItem(stamp(14, 'yellow-baby')), []);
      assert.deepStrictEqual(cv.checkConversationItem(differs(stamp(14, 'yellow'))), []);
      assert.deepStrictEqual(cv.checkConversationItem(differs(stamp(14))), []);
      assert.deepStrictEqual(cv.checkConversationItem(differs(value(14))), []);
      const { grid: _g, ...noGrid } = stamp(14);
      const { proposal: _p, ...noProposal } = differs(value(14));
      const bad = [
        stamp(14, 'green', { status: 'clear' }), stamp(14, 'yellow', { status: 'clear' }), stamp(14, 'green', { printed: { label: '14', value: 'red' } }),
        stamp(14, 'green', { printed: { label: '14' } }), noGrid, stamp(14, 'green', { anchor: { eventId: DOC, attachmentId: 'att1', page: 1 } }),
        stamp(14, 'green', { status: 'ask', reason: 'marked-unsure' }), stamp(14, 'green', { status: 'unmapped', reason: 'not-read' }),
        { ...value(14), reason: 'stamp-differs' }, noProposal
      ];
      for (const b of bad) assert.notDeepEqual(cv.checkConversationItem(JSON.parse(JSON.stringify(b))), [], JSON.stringify(b));
    });

    it('[CNVST2] the batch: one stamp per box; stamp-differs on every part of a box with a stamp; none in a box marked unsure; alone or beside a not-read', async () => {
      const { person, streams } = await setup();
      const unsure = (part) => ({ ...part, status: 'ask', reason: 'marked-unsure', printed: { ...part.printed, value: part.printed.value + ' ?' } });
      for (const batch of [
        [stamp(14), stamp(14, 'red', { candidateId: 's-14b' })],
        [differs(stamp(14)), value(14)],
        [differs(value(14)), stamp(14)],
        [differs(value(14))],
        [unsure(value(14)), differs(stamp(14))]
      ]) {
        await assert.rejects(cv.writeProposedValues(person, streams, DOC, batch), (e) => e.innerObject?.reason === 'invalid-item' && /box 2\/14/.test(e.message), JSON.stringify(batch.map(b => [b.candidateId, b.status, b.reason])));
      }
      const res = await cv.writeProposedValues(person, streams, DOC, [value(14), stamp(14), differs(value(15)), differs(stamp(15, 'red')), stamp(16, 'red'), notRead(17), stamp(17, 'red')]);
      assert.deepStrictEqual(res.created.map(c => c.candidateId), ['c-14', 's-14', 'c-15', 's-15', 's-16', 'n-17', 's-17']);
    });

    it('[CNVST2Y] (4.79.0) a yellow stamp is written only with the relationship\'s stampsYellow; refused naming no box and no colour', async () => {
      const { person, streams } = await setup();
      for (const batch of [[stamp(14, 'yellow')], [value(15), differs(stamp(15, 'yellow-baby'))]]) {
        await assert.rejects(cv.writeProposedValues(person, streams, DOC, batch), (e) => e.innerObject?.reason === 'stamp-not-on' && !/yellow|\b1[45]\b|box/.test(e.message), JSON.stringify(batch.map(b => b.candidateId)));
        await assert.rejects(cv.writeProposedValues(person, streams, DOC, batch, { stampsYellow: false }), (e) => e.innerObject?.reason === 'stamp-not-on');
      }
      const res = await cv.writeProposedValues(person, streams, DOC, [stamp(14, 'yellow'), differs(value(15)), differs(stamp(15, 'yellow-baby')), stamp(16)], { stampsYellow: true });
      assert.deepStrictEqual(res.created.map(c => c.candidateId), ['s-14', 'c-15', 's-15', 's-16']);
      const other = await cv.writeProposedValues(person, streams, DOC, [stamp(17, 'red')]);
      assert.deepStrictEqual(other.created.map(c => c.candidateId), ['s-17'], 'other stamps need no setting');
    });

    it('[CNVST3] confirmable alone only once shown; never clear, yellow as any other (4.79.0); a stamp-differs box confirmed whole, corrected one part at a time', () => {
      const conv = cv.conversationOf([
        item('v1', value(14)), item('v2', stamp(14)), item('v3', differs(value(15))), item('v4', differs(stamp(15, 'red'))),
        item('v5', stamp(16, 'green', { status: 'clear' })), item('v6', stamp(17, 'yellow'))
      ], DOC);
      const pv = (id) => conv.proposedValues.find(p => p.candidateId === id);
      assert.strictEqual(cv.proposalRefusal(pv('s-14'), ENGINES), null);
      assert.strictEqual(cv.proposalRefusal(pv('s-16'), ENGINES), 'status', 'a stamp is never clear');
      assert.strictEqual(cv.proposalRefusal(pv('s-17'), ENGINES), null, '4.79.0: a yellow stamp is confirmable as any other');
      assert.deepStrictEqual(cv.stampsNotShown(conv, ['s-17'], []), ['s-17'], 'and confirmed only once shown, as any stamp');
      assert.strictEqual(cv.proposalRefusal(pv('s-15'), ENGINES), 'status');
      assert.strictEqual(cv.proposalRefusal(pv('s-15'), ENGINES, { ask: true }), null);
      assert.deepStrictEqual(cv.stampsNotShown(conv, ['c-14', 's-14', 's-15'], ['s-15']), ['s-14']);
      assert.deepStrictEqual(cv.stampsNotShown(conv, ['c-14', 's-14'], undefined), ['s-14']);
      assert.deepStrictEqual(cv.askBoxOf(conv, pv('c-15')).map(p => p.candidateId), ['c-15', 's-15']);
      assert.strictEqual(cv.askCoverRefusal(conv, ['c-15', 's-15'], { action: 'confirm' }), null);
      assert.strictEqual(cv.askCoverRefusal(conv, ['s-15'], { action: 'confirm' }), 'not-whole-box');
      assert.strictEqual(cv.askCoverRefusal(conv, ['c-15'], { action: 'confirm' }), 'not-whole-box');
      assert.strictEqual(cv.askCoverRefusal(conv, ['s-15'], { action: 'correct' }), null);
      assert.strictEqual(cv.askCoverRefusal(conv, ['s-15']), null, 'without the action: as 2.121.x');
      // after a correct of one part, the other stays asked: confirmed alone
      const after = cv.conversationOf([
        item('v3', differs(value(15))), item('v4', differs(stamp(15, 'red'))),
        item('a1', { kind: 'answer', inReplyTo: 'v4', about: DOC, action: 'correct', candidateIds: ['s-15'], written: [{ candidateId: 's-15', eventId: 'w1' }] }, 20)
      ], DOC);
      assert.strictEqual(cv.askCoverRefusal(after, ['c-15'], { action: 'confirm' }), null);
      // answers: a confirm of part of the box is refused
      const answer = (target, ids) => ({ kind: 'answer', inReplyTo: target, about: DOC, action: 'confirm', candidateIds: ids, written: ids.map((c, i) => ({ candidateId: c, eventId: 'w' + i })) });
      const items = conv.proposedValues.map(p => p.item);
      assert.deepStrictEqual(cv.checkAnswerFor(answer('v3', ['c-15', 's-15']), items[2], conv), []);
      assert.notDeepEqual(cv.checkAnswerFor(answer('v3', ['c-15']), items[2], conv), []);
    });

    it('[CNVST4] her app writes a stamp only when the caller shows it; a row\'s confirm of the codes never covers one; a stamp-differs box whole', async () => {
      const { person, rel: r, streams } = await setup();
      await cv.writeProposedValues(person, streams, DOC, [value(14), stamp(14), value(15), stamp(15, 'red'), differs(value(16)), differs(stamp(16, 'red')), differs(value(17)), differs(stamp(17, 'white-baby'))]);
      const accept = (decisions, stampsShown) => cv.acceptProposedValues(person, r, { about: DOC, shownAt: person.clock, engines: ENGINES, decisions, ...(stampsShown ? { stampsShown } : {}) });
      const confirm = (...ids) => ids.map(candidateId => ({ candidateId, action: 'confirm' }));
      // a row's confirm of everything, no stamp shown: the codes written, the stamps refused
      const row = await accept(confirm('c-14', 's-14'));
      assert.deepStrictEqual(row.refused, [{ candidateId: 's-14', reason: 'stamp-not-shown' }]);
      assert.deepStrictEqual(row.answers.flatMap(a => a.written.map(w => w.candidateId)), ['c-14']);
      // the strip: the stamps shown, confirmed in one act
      const strip = await accept(confirm('s-14', 's-15'), ['s-14', 's-15']);
      assert.deepStrictEqual(strip.refused, []);
      const written = person.events.get(strip.answers[0].written[0].eventId);
      assert.deepStrictEqual([written.type, written.content, written.clientData.hdsSourceGrid], ['fertility/chart-stamp-v1', { method: 'creighton', stamp: 'green' }, { row: 2, column: 14 }]);
      // a stamp-differs box: part of it refused, whole written; its stamp shown or refused with the rest
      assert.deepStrictEqual((await accept(confirm('c-16'))).refused, [{ candidateId: 'c-16', reason: 'not-whole-box' }]);
      const unseen = await accept(confirm('c-16', 's-16'));
      assert.deepStrictEqual(unseen.refused, [{ candidateId: 's-16', reason: 'stamp-not-shown' }, { candidateId: 'c-16', reason: 'not-whole-box' }]);
      const whole = await accept(confirm('c-16', 's-16'), ['s-16']);
      assert.deepStrictEqual([whole.refused, whole.answers.map(a => a.written.map(w => w.candidateId))], [[], [['c-16', 's-16']]]);
      // correct the stamp, then confirm the writing alone; a confirm with a correct of the same box is refused
      const mixed = await accept([{ candidateId: 'c-17', action: 'confirm' }, { candidateId: 's-17', action: 'correct', correction: stampProposal(17, 'green') }], ['s-17']);
      assert.deepStrictEqual(mixed.refused.map(x => x.reason), ['not-whole-box', 'not-whole-box']);
      const corrected = await accept([{ candidateId: 's-17', action: 'correct', correction: stampProposal(17, 'green') }], ['s-17']);
      const fixed = person.events.get(corrected.answers[0].written[0].eventId);
      assert.deepStrictEqual([fixed.content.stamp, fixed.clientData.hdsExtraction.corrected], ['green', true]);
      assert.deepStrictEqual((await accept(confirm('c-17'))).refused, []);
      const conv = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      assert.deepStrictEqual(conv.proposedValues.map(p => [p.candidateId, p.state]), [
        ['c-14', 'confirmed'], ['s-14', 'confirmed'], ['c-15', 'open'], ['s-15', 'confirmed'], ['c-16', 'confirmed'], ['s-16', 'confirmed'], ['c-17', 'confirmed'], ['s-17', 'corrected']
      ]);
    });

    it('[CNVST5] a stamp is a part that was read: the row\'s last column and its pre-filled day count it', () => {
      const undated = (c) => { const { time: _t, clientData: _c, ...rest } = c.proposal; return { ...c, proposal: rest }; };
      const q = item('q1', { kind: 'question', about: DOC, code: 'which-row-date', context: box(1) });
      const rows = cv.gridRows(cv.conversationOf([q, item('v1', undated(value(3))), item('v2', undated(stamp(9)))], DOC));
      assert.deepStrictEqual([rows[0].lastColumn, rows[0].lastRead], [9, true]);
      const beside = cv.gridRows(cv.conversationOf([q, item('v1', undated(value(3))), item('v2', notRead(9)), item('v3', undated(stamp(9)))], DOC));
      assert.deepStrictEqual([beside[0].lastColumn, beside[0].lastRead], [9, true]);
    });
  });

  describe('[CNV-I] a box\'s intercourse mark, the Creighton I (data-model 4.86.0, plan 128 D118)', () => {
    const X = { engine: 'hds-reader', engineVersion: '0.84.0', kbVersion: '0.4.0', backend: 'pixels' };
    const box = (column, row = 2) => ({ grid: { row, column }, anchor: { eventId: DOC, attachmentId: 'att1', page: 1, bbox: [column * 2.5, 22.4, 2.5, 12.9] } });
    const DAY1 = Date.parse('2026-03-12T12:00:00Z') / 1000;
    const on = (column) => ({ time: DAY1 + (column - 1) * 86400, clientData: { hdsTimePrecision: 'day' } });
    const peak = (column) => ({ kind: 'proposed-value', about: DOC, candidateId: 'c-' + column, printed: { label: String(column), value: 'P' }, ...box(column), proposal: { itemKey: 'fertility-cycles-peak-day', type: 'activity/plain', content: null, ...on(column) }, status: 'check', extraction: X });
    const sexProposal = (column, content = 'unspecified') => ({ itemKey: 'fertility-sexual-activity', type: 'reproductive-sexuality/detailed', content, ...on(column) });
    const mark = (column, over = {}) => ({ kind: 'proposed-value', about: DOC, candidateId: 'i-' + column, printed: { label: String(column), value: 'I' }, ...box(column), proposal: sexProposal(column), status: 'check', extraction: X, ...over });
    const undated = (c) => { const { time: _t, clientData: _c, ...rest } = c.proposal; return { ...c, proposal: rest }; };

    it('[CNVI1] the I part passes the envelope (a code as proposal.content), dated or undated; free text or a content the type does not offer is refused', async () => {
      const streamId = getModel().itemsDefs.forKey('fertility-sexual-activity').data.streamId;
      assert.strictEqual(streamId, 'fertility-sexual-activity');
      assert.deepStrictEqual(cv.checkConversationItem(mark(14)), []);
      assert.deepStrictEqual(cv.checkConversationItem(undated(mark(14))), []);
      for (const content of ['Intercourse', 'not stated', '48']) {
        assert.notDeepEqual(cv.checkConversationItem(mark(14, { proposal: sexProposal(14, content) })), [], content);
      }
      // the envelope takes any code; her app checks it against the type before it is shown or written (R9)
      const item = (id, content) => ({ id, kind: content.kind, about: DOC, direction: 'received', content, created: 10, modified: 10, time: 10 });
      const conv = cv.conversationOf([item('v1', mark(14)), item('v2', mark(15, { candidateId: 'i-15', proposal: sexProposal(15, 'sometimes') }))], DOC);
      assert.strictEqual(cv.proposalRefusal(conv.proposedValues[0], ENGINES), null);
      assert.notStrictEqual(cv.proposalRefusal(conv.proposedValues[1], ENGINES), null);
    });

    it('[CNVI2] writeProposedValues takes the I beside the box\'s other parts (one more part, same grid and anchor), undated before the row is dated', async () => {
      const { person, streams } = await setup();
      const res = await cv.writeProposedValues(person, streams, DOC, [peak(14), mark(14), peak(15)]);
      assert.deepStrictEqual(res.created.map(c => c.candidateId), ['c-14', 'i-14', 'c-15']);
      const conv = cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
      const pv = (id) => conv.proposedValues.find(p => p.candidateId === id);
      assert.deepStrictEqual(pv('i-14').item.content.proposal.content, 'unspecified');
      assert.strictEqual(cv.proposalRefusal(pv('i-14'), ENGINES), null, 'confirmable as any part');
      // before the row's day: undated, as every part of its box
      const other = await setup();
      const early = await cv.writeProposedValues(other.person, other.streams, DOC, [undated(peak(20)), undated(mark(20))]);
      assert.deepStrictEqual(early.created.map(c => c.candidateId), ['c-20', 'i-20']);
      const conv2 = cv.conversationOf(await cv.listConversationItems(other.person, other.streams, { about: DOC }), DOC);
      assert.strictEqual(cv.isUndatedGridValue(conv2.proposedValues.find(p => p.candidateId === 'i-20').item.content), true);
    });

    it('[CNVI3] her confirm writes the I on its day: fertility-sexual-activity, unspecified, its box in hdsSourceGrid', async () => {
      const { person, rel: r, streams } = await setup();
      await cv.writeProposedValues(person, streams, DOC, [peak(14), mark(14)]);
      const out = await cv.acceptProposedValues(person, r, { about: DOC, shownAt: person.clock, engines: ENGINES, decisions: [{ candidateId: 'c-14', action: 'confirm' }, { candidateId: 'i-14', action: 'confirm' }] });
      assert.deepStrictEqual(out.refused, []);
      const written = out.answers.flatMap(a => a.written).find(w => w.candidateId === 'i-14');
      const e = person.events.get(written.eventId);
      assert.deepStrictEqual([e.streamIds, e.type, e.content, e.time, e.clientData.hdsTimePrecision, e.clientData.hdsSourceGrid], [['fertility-sexual-activity'], 'reproductive-sexuality/detailed', 'unspecified', DAY1 + 13 * 86400, 'day', { row: 2, column: 14 }]);
    });
  });
});
