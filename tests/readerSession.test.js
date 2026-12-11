/**
 * Plan 128 phase S: the Reader session client. A session's draft as a `DocumentConversation` (the three kinds of draft the
 * sessions server gives, test-utils/readerSessionDrafts.js), and the partner and session clients against a fake server
 * (202 / 201 `reading`, then the draft's GET polled; refusals as `HDSLibError` with the server's code, never the key).
 */
import { assert } from './test-utils/deps-node.js';
import { HDSLibError, readerSession as rs, cmcConversation as cv, cmcHandOver as ho } from '../ts/index.ts';
import { getModel } from '../ts/HDSModel/HDSModelInitAndSingleton.ts';
import { LAB, CHART, PAGED } from './test-utils/readerSessionDrafts.js';

const MODEL_BASE = globalThis.process?.env?.HDS_TEST_MODEL_BASE ?? 'https://model.datasafe.dev';
const HER = 'ckher0000001';
const AT = 1800000000;
const ENGINES = cv.vouchedEnginesFor('hds-bridge-reader');

describe('[RSN] a Reader session\'s draft as a conversation', function () {
  before(async function () {
    this.timeout(20000);
    await getModel().load(`${MODEL_BASE}/pack.json`);
  });

  it('[RSN1] a lab report: values and questions as items about her document, the line question on its candidate; answered, the re-proposal', () => {
    const conv = rs.toDocumentConversation(LAB[0].results, HER, { at: AT });
    assert.strictEqual(conv.about, HER);
    assert.deepStrictEqual(conv.proposedValues.map(p => [p.candidateId, p.state, p.item.kind, p.item.about, p.item.content.kind, p.item.content.about, p.writtenEventId]),
      [['cCzq-KiASmy8KCZlPQzOZlz', 'open', 'proposed-value', HER, 'proposed-value', HER, null]]);
    assert.strictEqual(conv.proposedValues[0].item.content.state, undefined, 'the view\'s state is not content');
    assert.strictEqual(conv.proposedValues[0].item.content.printed.label, 'Glucose');
    const fasting = conv.questions.find(q => q.code === 'is-fasting');
    assert.deepStrictEqual([fasting.item.id, fasting.state, fasting.answerable, fasting.answer, fasting.item.content.candidateId, fasting.item.content.options], ['draft-e3', 'open', true, null, 'cCzq-KiASmy8KCZlPQzOZlz', ['yes', 'no']]);
    assert.deepStrictEqual(conv.questions.find(q => q.code === 'is-this-yours').item.content.context.anchor.page, 1);
    assert.deepStrictEqual([conv.identity, conv.answers, conv.writtenCandidates, conv.documentDate, conv.proposedDocuments, conv.notices], ['not-asked', [], {}, null, [], []]);
    assert.strictEqual(conv.received.length, 3);
    assert.ok(conv.received.every(i => i.direction === 'received' && i.created === AT && i.modified === AT));
    // without a day the value cannot be handed over; after her answers, the re-proposal can
    assert.notStrictEqual(ho.handOverRefusal(conv, { candidateId: 'cCzq-KiASmy8KCZlPQzOZlz', action: 'confirm' }, { shownAt: AT, engines: ENGINES }), null);
    const answered = rs.toDocumentConversation(LAB[1].results, HER, { at: AT });
    assert.deepStrictEqual(answered.proposedValues.map(p => [p.state, p.item.content.replaces, p.item.content.proposal.itemKey]), [['open', 'cCzq-KiASmy8KCZlPQzOZlz', 'body-blood-serum-glucose-fasting']]);
    assert.deepStrictEqual(answered.questions.map(q => q.state), ['answered', 'answered']);
    assert.strictEqual(ho.handOverRefusal(answered, { candidateId: 'cUHmS_nHpq3c2k93CecMXIZ', action: 'confirm' }, { shownAt: AT, engines: ENGINES }), null);
    assert.strictEqual(ho.handOverRefusal(answered, { candidateId: 'cUHmS_nHpq3c2k93CecMXIZ', action: 'confirm' }, { shownAt: AT - 1, engines: ENGINES }), 'changed-since-shown');
    assert.strictEqual(ho.handOverRefusal(answered, { candidateId: 'cUHmS_nHpq3c2k93CecMXIZ', action: 'confirm' }, { shownAt: AT, engines: ['another'] }), 'engine-not-vouched');
  });

  it('[RSN2] a chart: a dated grid, its row questions with their box; row 1 dated gives its values; a box not read is not handed over', () => {
    const read = rs.toDocumentConversation(CHART[0].results, HER, { at: AT });
    assert.deepStrictEqual(read.questions.map(q => q.code), ['is-this-yours', 'which-row-date', 'which-row-date']);
    assert.deepStrictEqual(read.questions[1].item.content.context.grid, { row: 1, column: 1 });
    assert.strictEqual(cv.isDatedGrid(read), true);
    const dated = rs.toDocumentConversation(CHART[1].results, HER, { at: AT });
    assert.deepStrictEqual(dated.questions.map(q => q.state), ['open', 'answered', 'open']);
    const refusals = dated.proposedValues.map(p => [p.item.content.grid.column, ho.handOverRefusal(dated, { candidateId: p.candidateId, action: 'confirm' }, { shownAt: AT, engines: ENGINES })]);
    assert.deepStrictEqual(refusals, [[4, 'status'], [1, null], [2, null], [3, null]]);
    // a value of a dated grid takes the day of its box, never an answered date
    assert.strictEqual(cv.answeredDateOf(dated, dated.proposedValues[1].candidateId), null);
  });

  it('[RSN3] a report dated per page: which-page-date on its page; after the document again, the second page\'s values with her day', () => {
    const read = rs.toDocumentConversation(PAGED[0].results, HER, { at: AT });
    assert.strictEqual(cv.isDatedPerPage(read), true);
    assert.deepStrictEqual(read.questions.find(q => q.code === 'which-page-date').item.content.context.anchor.page, 2);
    assert.deepStrictEqual([PAGED[1].status, PAGED[1].holdCode], ['on-hold', 'needs-document']);
    const again = rs.toDocumentConversation(PAGED[2].results, HER, { at: AT });
    assert.deepStrictEqual(again.proposedValues.map(p => [p.item.content.anchor.page, p.item.content.status, p.item.content.proposal?.time ?? null]),
      [[1, 'clear', 1710244800], [2, 'clear', 1714651200], [2, 'kept-aside', null]]);
  });

  it('[RSN4] the proposed document, a replaced value, not-mine; a view that is not one refused', () => {
    const view = {
      documentId: 'doc-x',
      values: [
        { candidateId: 'a', status: 'clear', state: 'open', proposal: { itemKey: 'body-weight', type: 'mass/kg', content: 60, time: AT } },
        { candidateId: 'b', status: 'clear', state: 'open', replaces: 'a', proposal: { itemKey: 'body-weight', type: 'mass/kg', content: 61, time: AT } }
      ],
      questions: [{ questionId: 'q1', code: 'which-document-kind', state: 'open', answerable: true, candidateId: 'pd-1', options: ['laboratory-report'] }],
      document: { time: AT, kind: 'laboratory-report' },
      notices: ['dated-by-document']
    };
    const conv = rs.toDocumentConversation(view, HER, { at: AT });
    assert.deepStrictEqual(conv.proposedValues.map(p => [p.candidateId, p.replacedBy]), [['a', 'b'], ['b', null]]);
    assert.deepStrictEqual(conv.proposedDocuments.map(p => [p.candidateId, p.state, p.item.content.kind, p.item.content.proposal]), [['pd-1', 'open', 'proposed-document', view.document]]);
    assert.deepStrictEqual(conv.notices, ['dated-by-document']);
    const { questions: _q, ...noQuestion } = view;
    assert.strictEqual(rs.toDocumentConversation({ ...noQuestion, questions: [] }, HER).proposedDocuments[0].candidateId, 'doc-x-document');
    assert.strictEqual(rs.toDocumentConversation({ ...view, values: [], identity: 'not-mine' }, HER).identity, 'not-mine');
    assert.throws(() => rs.toDocumentConversation({ documentId: 'x' }, HER), (e) => e instanceof HDSLibError && e.innerObject.reason === 'bad-request');
    assert.throws(() => rs.toDocumentConversation(view, ''), (e) => e instanceof HDSLibError);
  });
});

/** A fake sessions server: each route answers from `routes` (a function per `METHOD path`), every request recorded. */
function fakeServer (routes) {
  const seen = [];
  const fetch = async (url, init) => {
    const u = new URL(url);
    const body = init.body instanceof Uint8Array ? init.body : init.body === undefined ? undefined : JSON.parse(init.body);
    seen.push({ method: init.method, path: u.pathname, headers: init.headers, body });
    const route = routes[`${init.method} ${u.pathname}`];
    const [status, json] = route == null ? [404, { error: { id: 'not-found' } }] : route(body, seen);
    return new Response(json === undefined ? 'not json' : JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, seen };
}

const KEY = 'app-key-0123456789abcdef';
const PARTNER_KEY = 'partner-key-0123456789abcd';
const env = (status, results, extra = {}) => ({ session: 's1', status, results, cost: [], ...extra });

describe('[RSC] the Reader session clients', function () {
  it('[RSC1] the session API: open, the raw document, a read 202 polled to the draft, an answer, close; the key in the header only', async () => {
    let polls = 0;
    const { fetch, seen } = fakeServer({
      'POST /sessions': () => [201, env('opened', { session: 's1', expiresAt: 1, idleS: 7200, allowed: { kinds: ['laboratory-report'], scopes: [] } })],
      'POST /sessions/s1/documents': () => [200, env('prepared', { documents: [{ documentId: 'd1', mediaType: 'application/pdf', size: 3 }] })],
      'POST /sessions/s1/documents/d1/read': () => [202, env('reading', { documentId: 'd1', values: [], questions: [], notices: [] })],
      'GET /sessions/s1/documents/d1': () => (++polls < 3 ? [200, env('reading', LAB[0].results)] : [200, env('awaiting-answers', LAB[0].results, { cost: [{ task: 'concept-match', calls: 0 }] })]),
      'POST /sessions/s1/documents/d1/answers': () => [200, env('read', LAB[1].results)],
      'DELETE /sessions/s1': () => [200, env('closed', { records: 2 })]
    });
    const c = rs.sessionClient({ baseUrl: 'https://reader.example/', key: KEY, fetch, pollMs: 0 });
    assert.strictEqual((await c.open({ subject: 'x' })).results.session, 's1');
    const bytes = new TextEncoder().encode('%PDF');
    assert.strictEqual((await c.submit('s1', { bytes, mediaType: 'application/pdf' })).status, 'prepared');
    const read = await c.read('s1', 'd1');
    assert.deepStrictEqual([read.status, polls, read.cost.length], ['awaiting-answers', 3, 1]);
    const answered = await c.answer('s1', 'd1', [{ questionId: 'draft-e3', action: 'choose', option: 'yes' }]);
    assert.strictEqual(answered.status, 'read');
    assert.strictEqual((await c.close('s1')).results.records, 2);
    assert.ok(seen.every(r => r.headers.authorization === `Bearer ${KEY}` && !r.path.includes(KEY)));
    const sub = seen.find(r => r.path === '/sessions/s1/documents');
    assert.deepStrictEqual([sub.headers['content-type'], sub.body], ['application/pdf', bytes]);
    assert.deepStrictEqual(seen.find(r => r.path.endsWith('/answers')).body, { answers: [{ questionId: 'draft-e3', action: 'choose', option: 'yes' }] });
  });

  it('[RSC2] the partner service: a check 201 reading polled to the draft; answers with the source; close', async () => {
    let polls = 0;
    const source = { apiEndpoint: 'https://grant@her.example/', eventId: HER };
    const { fetch, seen } = fakeServer({
      'POST /partner/v1/checks': () => [201, env('reading', { documentId: 'd1', values: [], questions: [], notices: [] })],
      'GET /partner/v1/checks/s1': () => (++polls < 2 ? [200, env('reading', CHART[0].results)] : [200, env('awaiting-answers', CHART[0].results)]),
      'POST /partner/v1/checks/s1/answers': () => [202, env('reading', CHART[0].results)],
      'GET /partner/v1/checks/s1/documents/d1': () => [200, env('awaiting-answers', CHART[1].results)],
      'DELETE /partner/v1/checks/s1': () => [200, env('closed', { records: 1 })]
    });
    const p = rs.partnerClient({ baseUrl: 'https://reader.example', partnerKey: PARTNER_KEY, fetch, pollMs: 0 });
    const checked = await p.openCheck(source, { lang: 'fr' });
    assert.deepStrictEqual([checked.status, checked.results.questions.length], ['awaiting-answers', 3]);
    assert.deepStrictEqual(seen[0].body, { source, lang: 'fr' });
    const answered = await p.answer('s1', 'd1', source, [{ questionId: 'draft-e3', action: 'confirm', day: '2026-03-01' }]);
    assert.deepStrictEqual(answered.results.changes?.values.length, 3);
    assert.deepStrictEqual(seen.find(r => r.method === 'POST' && r.path.endsWith('/answers')).body, { source, documentId: 'd1', answers: [{ questionId: 'draft-e3', action: 'confirm', day: '2026-03-01' }] });
    assert.strictEqual((await p.close('s1')).status, 'closed');
    assert.ok(seen.every(r => r.headers.authorization === `Bearer ${PARTNER_KEY}`));
  });

  it('[RSC6] 2.118.0: several documents listed while it polls, each checked, read and answered by its id', async () => {
    const source = { apiEndpoint: 'https://grant@her.example/', eventId: HER };
    const severalDocuments = { documents: [{ documentId: 'd1', pages: [1], readable: true, status: 'awaiting-answers' }, { documentId: 'd2', pages: [2], readable: true, status: 'prepared' }], read: 'd1' };
    const { fetch, seen } = fakeServer({
      'POST /partner/v1/checks': () => [201, env('reading', LAB[0].results, { severalDocuments })],
      'GET /partner/v1/checks/s1': () => [200, env('awaiting-answers', LAB[0].results, { severalDocuments })],
      'GET /partner/v1/checks/s1/documents/d2': () => [200, env('awaiting-answers', { ...LAB[1].results, documentId: 'd2' })],
      'POST /partner/v1/checks/s1/documents/d2/read': () => [202, env('reading', { documentId: 'd2', values: [], questions: [], notices: [] })],
      'POST /partner/v1/checks/s1/answers': () => [200, env('read', { ...LAB[1].results, documentId: 'd2' })]
    });
    const p = rs.partnerClient({ baseUrl: 'https://reader.example', partnerKey: PARTNER_KEY, fetch, pollMs: 0 });
    assert.deepStrictEqual((await p.openCheck(source)).severalDocuments, severalDocuments);
    const second = await p.read('s1', 'd2', source);
    assert.deepStrictEqual([second.status, second.results.documentId], ['awaiting-answers', 'd2']);
    assert.deepStrictEqual(seen.find(r => r.path.endsWith('/read')).body, { source });
    assert.strictEqual((await p.check('s1', 'd2')).results.documentId, 'd2');
    assert.strictEqual((await p.answer('s1', 'd2', source, [{ questionId: 'q', action: 'skip' }])).status, 'read');
    assert.strictEqual(seen.at(-1).body.documentId, 'd2');
    assert.ok(seen.every(r => !r.path.includes('grant') && r.headers.authorization === `Bearer ${PARTNER_KEY}`));
  });

  it('[RSC7] 2.118.0: an answer whose step ends needs-document goes on with one read; her answers kept when the service is busy; none with timeoutMs 0', async () => {
    const source = { apiEndpoint: 'https://grant@her.example/', eventId: HER };
    const held = [200, env('on-hold', PAGED[1].results, { holdCode: 'needs-document' })];
    let answered = [202, env('reading', PAGED[0].results)];
    let read = [200, env('awaiting-answers', PAGED[2].results)];
    const { fetch, seen } = fakeServer({
      'POST /partner/v1/checks/s1/answers': () => answered,
      'GET /partner/v1/checks/s1/documents/d1': () => held,
      'POST /partner/v1/checks/s1/documents/d1/read': () => read
    });
    const p = rs.partnerClient({ baseUrl: 'https://reader.example', partnerKey: PARTNER_KEY, fetch, pollMs: 0 });
    const answer = async (opts) => await p.answer('s1', 'd1', source, [{ questionId: 'q', action: 'confirm', day: '2024-05-02' }], opts);
    const reads = () => seen.filter(r => r.path.endsWith('/read')).length;
    assert.deepStrictEqual([(await answer()).status, reads()], ['awaiting-answers', 1]);
    assert.deepStrictEqual(seen.find(r => r.path.endsWith('/read')).body, { source });
    read = held;
    const still = await answer();
    assert.deepStrictEqual([still.status, still.holdCode, reads()], ['on-hold', 'needs-document', 2], 'no loop');
    for (const [status, id] of [[409, 'busy'], [429, 'rate-limited']]) {
      read = [status, { error: { id } }];
      assert.strictEqual((await answer()).holdCode, 'needs-document');
    }
    read = [409, { error: { id: 'document-changed' } }];
    await assert.rejects(answer(), (e) => e.innerObject.reason === 'document-changed');
    const before = reads();
    answered = held;
    assert.strictEqual((await answer({ timeoutMs: 0 })).holdCode, 'needs-document');
    assert.strictEqual(reads(), before);
  });

  it('[RSC3] refusals carry the server\'s code and status, never the key; still reading past the time; no polling with timeoutMs 0', async () => {
    const { fetch } = fakeServer({
      'POST /partner/v1/checks': (body) => (body.source.eventId === 'none' ? [404, { error: { id: 'document-not-found' } }] : [403, { error: { id: 'person-consent-required' } }]),
      'GET /partner/v1/checks/s1': () => [200, env('reading', LAB[0].results)],
      'DELETE /partner/v1/checks/s2': () => [502, undefined]
    });
    const p = rs.partnerClient({ baseUrl: 'https://reader.example', partnerKey: PARTNER_KEY, fetch, pollMs: 0 });
    const source = { apiEndpoint: 'https://grant@her.example/', eventId: HER };
    const refused = async (promise, reason, status) => {
      await assert.rejects(promise, (e) => e instanceof HDSLibError && e.innerObject.reason === reason && e.innerObject.status === status && !e.message.includes(PARTNER_KEY));
    };
    await refused(p.openCheck(source), 'person-consent-required', 403);
    await refused(p.openCheck({ ...source, eventId: 'none' }), 'document-not-found', 404);
    await refused(p.close('s2'), 'unexpected-response', 502);
    const slow = fakeServer({ 'POST /sessions/s1/documents/d1/read': () => [202, env('reading', LAB[0].results)], 'GET /sessions/s1/documents/d1': () => [200, env('reading', LAB[0].results)] });
    const c = rs.sessionClient({ baseUrl: 'https://reader.example', key: KEY, fetch: slow.fetch, pollMs: 1, timeoutMs: 5 });
    await assert.rejects(c.read('s1', 'd1'), (e) => e.innerObject.reason === 'still-reading' && e.innerObject.envelope.status === 'reading' && e.innerObject.session === 's1');
    const once = await c.read('s1', 'd1', { timeoutMs: 0 });
    assert.strictEqual(once.status, 'reading');
    assert.throws(() => rs.sessionClient({ baseUrl: 'https://reader.example', key: '' }), (e) => e.innerObject.reason === 'bad-options');
    await assert.rejects(c.draft('', 'd1'), (e) => e.innerObject.reason === 'bad-request');
  });

  it('[RSC5] 2.106.0: a reading envelope\'s progress; onPoll gets each reading envelope while it polls, never the last; a throwing callback never breaks the wait', async () => {
    const steps = [undefined, { step: 'grid-found', total: 12 }, { step: 'rows-read', done: 4, total: 12 }];
    let polls = 0;
    const server = () => fakeServer({
      'POST /sessions/s1/documents/d1/read': () => { polls = 0; return [202, env('reading', LAB[0].results)]; },
      'GET /sessions/s1/documents/d1': () => (++polls < 3 ? [200, env('reading', LAB[0].results, { progress: steps[polls] })] : [200, env('awaiting-answers', LAB[0].results)]),
      'POST /partner/v1/checks': () => [201, env('reading', LAB[0].results, { progress: steps[1] })],
      'GET /partner/v1/checks/s1': () => [200, env('awaiting-answers', LAB[0].results)]
    });
    const { fetch } = server();
    const seen = [];
    const c = rs.sessionClient({ baseUrl: 'https://reader.example', key: KEY, fetch, pollMs: 0, onPoll: (e) => seen.push(e.progress) });
    assert.strictEqual((await c.read('s1', 'd1')).status, 'awaiting-answers');
    assert.deepStrictEqual(seen, steps, 'the first reading envelope, then each polled one; not the one returned');
    // per call, over the client's
    const mine = [];
    await c.read('s1', 'd1', { onPoll: (e) => mine.push(e.status) });
    assert.deepStrictEqual([mine, seen.length], [['reading', 'reading', 'reading'], 3]);
    // a callback that throws, or rejects, never breaks the wait
    assert.strictEqual((await c.read('s1', 'd1', { onPoll: () => { throw new Error('boom'); } })).status, 'awaiting-answers');
    assert.strictEqual((await c.read('s1', 'd1', { onPoll: async () => { throw new Error('boom'); } })).status, 'awaiting-answers');
    // no polling, no callback
    const none = [];
    assert.strictEqual((await c.read('s1', 'd1', { timeoutMs: 0, onPoll: (e) => none.push(e) })).status, 'reading');
    assert.strictEqual(none.length, 0);
    // the partner service too
    const p = rs.partnerClient({ baseUrl: 'https://reader.example', partnerKey: PARTNER_KEY, fetch, pollMs: 0 });
    const partner = [];
    assert.strictEqual((await p.openCheck({ apiEndpoint: 'https://grant@her.example/', eventId: HER }, { onPoll: (e) => partner.push(e.progress) })).status, 'awaiting-answers');
    assert.deepStrictEqual(partner, [steps[1]]);
  });

  it('[RSC4] bytes from another realm (an iframe, a worker, a test DOM) are sent; anything that is not bytes is bad-request (B-2026-12-02-14)', async () => {
    const { fetch, seen } = fakeServer({ 'POST /sessions/s1/documents': () => [200, env('prepared', { documents: [] })] });
    const c = rs.sessionClient({ baseUrl: 'https://reader.example', key: KEY, fetch, pollMs: 0 });
    const foreign = otherRealm();
    const u8 = foreign('new Uint8Array([37, 80, 68, 70])');
    assert.ok(!(u8 instanceof Uint8Array), 'the test needs a Uint8Array of another realm');
    const PDF = new Uint8Array([37, 80, 68, 70]);
    for (const bytes of [u8, foreign('new Uint8Array([37, 80, 68, 70]).buffer'), foreign('new DataView(new Uint8Array([0, 37, 80, 68, 70, 0]).buffer, 1, 4)')]) {
      assert.strictEqual((await c.submit('s1', { bytes, mediaType: 'application/pdf' })).status, 'prepared');
      assert.deepStrictEqual(seen.at(-1).body, PDF);
    }
    for (const bytes of [undefined, '%PDF', [37, 80, 68, 70], { length: 4 }]) {
      await assert.rejects(c.submit('s1', { bytes, mediaType: 'application/pdf' }), (e) => e.innerObject.reason === 'bad-request');
    }
    assert.strictEqual(seen.length, 3);
  });
});

/** Evaluates code in another realm: node's `vm`, or a same-origin iframe in the browser suite. */
function otherRealm () {
  const vm = globalThis.process?.getBuiltinModule?.('node:vm');
  if (vm != null) { const ctx = vm.createContext({}); return (code) => vm.runInContext(code, ctx); }
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  return (code) => frame.contentWindow.eval(code);
}

describe('[RSF] readerSession: a fresh read (engine 0.86.0)', () => {
  it('[RSF1] read sends { fresh: true } only when asked; the draft carries cache and handedBack as given', async () => {
    const draftBody = { documentId: 'd1', values: [], questions: [], notices: [], cache: { calls: 30, live: 0 }, changes: { values: [], questions: [], handedBack: ['q1'] } };
    const { fetch, seen } = fakeServer({
      'POST /sessions/s1/documents/d1/read': () => [200, env('awaiting-answers', draftBody)]
    });
    const c = rs.sessionClient({ baseUrl: 'https://reader.example/', key: KEY, fetch, pollMs: 0 });
    const plain = await c.read('s1', 'd1');
    assert.deepStrictEqual(plain.results.cache, { calls: 30, live: 0 });
    assert.deepStrictEqual(plain.results.changes.handedBack, ['q1']);
    await c.read('s1', 'd1', { fresh: true });
    await c.read('s1', 'd1', { fresh: false });
    const reads = seen.filter(r => r.path.endsWith('/read'));
    assert.deepStrictEqual(reads.map(r => r.body), [undefined, { fresh: true }, undefined]);
  });
});
