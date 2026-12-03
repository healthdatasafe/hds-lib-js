/**
 * Plan 128 phase Q (Q1): the Reader's quota state for an app. Never `available` unless the engine said it, `unknown` offers every
 * action, a PDF is always allowed, a derived state comes from a fresh hold or her managed store only.
 */
import { assert } from './test-utils/deps-node.js';
import { HDSLibError, cmcConversation as cv, readerQuota as rq, readerSession as rs } from '../ts/index.ts';

const T = Date.parse('2026-12-03T16:30:00Z') / 1000;
const MIDNIGHT = Date.parse('2026-12-04T00:00:00Z') / 1000;
const JANUARY = Date.parse('2027-01-01T00:00:00Z') / 1000;
const q = (o) => ({ v: 1, asOf: T, version: 7, ...o });
const res = (status, json, headers = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => { if (json === undefined) throw new Error('no body'); return json; }, headers: { get: (h) => headers[h] ?? null } });

describe('[RQT] the Reader\'s quota state', function () {
  it('[RQT1] read tolerantly: a state this version does not know, or none, is unknown; unknown fields are left out', () => {
    for (const x of [null, undefined, 'x', {}, { v: 2, state: 'available' }, { v: 1, state: 'sleepy' }]) assert.strictEqual(rq.parse(x, T).state, 'unknown');
    assert.deepStrictEqual(rq.parse({ v: 1, state: 'limited', reason: 'new-code', what: ['picture', 'song'], scope: 'galaxy', until: MIDNIGHT, asOf: T, version: 3, gauge: { unit: 'calls', period: 'day', used: 1, cap: 0 }, other: 1 }, T),
      { v: 1, state: 'limited', reason: 'new-code', what: ['picture'], until: MIDNIGHT, asOf: T, version: 3 });
    assert.strictEqual(rq.fromEnvelope({}, { nowS: T }).state, 'unknown');
    assert.strictEqual(rq.fromEnvelope(null, { nowS: T }).state, 'unknown');
    assert.deepStrictEqual(rq.fromEnvelope({ quota: q({ state: 'available', asOf: T - 900 }) }, { nowS: T }), q({ state: 'available' }));
  });

  it('[RQT2] a state past its time is unknown, never available', () => {
    assert.strictEqual(rq.current(q({ state: 'available' }), { nowS: T + 60 }).state, 'available');
    assert.strictEqual(rq.current(q({ state: 'available' }), { nowS: T + 61 }).state, 'unknown');
    assert.strictEqual(rq.current(q({ state: 'limited', until: T + 10 }), { nowS: T + 9 }).state, 'limited');
    assert.strictEqual(rq.current(q({ state: 'limited', until: T + 10 }), { nowS: T + 10 }).state, 'unknown');
    assert.strictEqual(rq.current(q({ state: 'available' }), { nowS: T - 300 }).state, 'available', 'a device clock behind the server\'s');
    assert.strictEqual(rq.current(null, { nowS: T }).state, 'unknown');
    assert.strictEqual(rq.newer(q({ state: 'available', version: 9 }), q({ state: 'limited', version: 8 })).version, 9);
    assert.strictEqual(rq.newer(q({ state: 'limited', version: 8 }), q({ state: 'available', version: 9 })).state, 'available');
    assert.strictEqual(rq.newer(q({ state: 'available', version: 9 }), rq.unknown(T)).state, 'unknown');
  });

  it('[RQT3] allows: pictures and charts by what is limited; a PDF always; everything when unknown', () => {
    const offered = (s) => ['chart', 'picture', 'pdf'].map(w => rq.allows(s, w));
    for (const s of [null, undefined, q({ state: 'unknown' }), q({ state: 'available' }), q({ state: 'limited-soon' })]) assert.deepStrictEqual(offered(s), [true, true, true]);
    assert.deepStrictEqual(offered(q({ state: 'limited', what: ['picture'] })), [false, false, true]);
    assert.deepStrictEqual(offered(q({ state: 'limited', what: ['chart'] })), [false, true, true]);
    assert.deepStrictEqual(offered(q({ state: 'paused' })), [false, false, true]);
    assert.deepStrictEqual(offered(q({ state: 'limited', what: ['all'] })), [false, false, true]);
  });

  it('[RQT4] merge: the worst wins; available only when every source says it; her month read clears a derived monthly hold only', () => {
    const picture = q({ state: 'limited', reason: 'daily-limit', what: ['picture'], until: MIDNIGHT });
    const chart = q({ state: 'limited', reason: 'daily-limit', what: ['chart'], until: MIDNIGHT });
    const month = q({ state: 'limited', reason: 'monthly-limit', what: ['picture'], until: JANUARY, derived: true });
    const paused = q({ state: 'paused', reason: 'paused', what: ['picture'] });
    assert.strictEqual(rq.merge([picture, paused, month]).state, 'paused');
    assert.deepStrictEqual(rq.merge([chart, picture]).what, ['picture']);
    assert.strictEqual(rq.merge([picture, month]).until, JANUARY);
    assert.strictEqual(rq.merge([q({ state: 'available' }), q({ state: 'unknown' })]).state, 'unknown');
    assert.strictEqual(rq.merge([q({ state: 'available' }), q({ state: 'available' })]).state, 'available');
    assert.strictEqual(rq.merge([], { nowS: T }).state, 'unknown');
    const read = { ...rq.unknown(T), clears: ['monthly-limit'], gauge: { unit: 'calls', period: 'month', used: 3, cap: 1500 } };
    assert.deepStrictEqual([rq.merge([month, read]).state, rq.merge([month, read]).gauge.used, rq.merge([month, read]).clears], ['unknown', 3, undefined]);
    assert.strictEqual(rq.merge([{ ...month, derived: undefined }, read]).state, 'limited', 'what the engine says is not cleared');
    assert.strictEqual(rq.merge([paused, read]).state, 'paused', 'paused may be everyone\'s');
    assert.strictEqual(rq.merge([picture, read]).state, 'limited');
  });

  it('[RQT5] fetch: the state, its ETag, 304 keeps it fresh; no answer keeps it while trusted, then unknown; it never throws for one', async () => {
    const calls = [];
    let answer = res(200, { quota: q({ state: 'available', asOf: T - 500, gauge: { unit: 'calls', period: 'day', used: 1, cap: 70 } }), intake: { maxFileMB: 20, maxImagePages: 12, pictureMinLongPx: 1000, pictureMinShortPx: 700 } }, { etag: '"sessions-7"' });
    const o = { baseUrl: 'https://reader.example/', key: 'secret-key', fetch: async (url, init) => { calls.push([url, init.headers]); if (answer instanceof Error) throw answer; return answer; } };
    const first = await rq.fetch({ ...o, nowS: T });
    assert.deepStrictEqual([first.quota.state, first.quota.asOf, first.etag, first.intake.maxImagePages, first.error], ['available', T, '"sessions-7"', 12, undefined]);
    assert.deepStrictEqual(calls[0], ['https://reader.example/state', { authorization: 'Bearer secret-key' }]);
    answer = res(304);
    const same = await rq.fetch({ ...o, previous: first, nowS: T + 50 });
    assert.deepStrictEqual([calls[1][1]['if-none-match'], same.quota.asOf, same.quota.state, same.intake.maxFileMB], ['"sessions-7"', T + 50, 'available', 20]);
    answer = new Error('offline');
    const kept = await rq.fetch({ ...o, previous: same, nowS: T + 100 });
    assert.deepStrictEqual([kept.quota.state, kept.error], ['available', 'unreachable']);
    const gone = await rq.fetch({ ...o, previous: same, nowS: T + 111 });
    assert.deepStrictEqual([gone.quota.state, gone.etag], ['unknown', undefined], 'the next answer is asked whole: a 304 would keep unknown');
    answer = res(200, { quota: q({ state: 'limited', reason: 'daily-limit', what: ['picture'] }) }, { etag: '"sessions-7"' });
    assert.strictEqual((await rq.fetch({ ...o, previous: gone, nowS: T + 140 })).quota.state, 'limited');
    assert.strictEqual(calls.at(-1)[1]['if-none-match'], undefined);
    answer = res(429, { error: { id: 'rate-limited' } }, { 'retry-after': '12' });
    const slow = await rq.fetch({ ...o, previous: same, nowS: T + 200 });
    assert.deepStrictEqual([slow.quota.state, slow.error, slow.retryAfterS], ['unknown', 'rate-limited', 12]);
    for (const [r, error] of [[res(404, { error: { id: 'not-found' } }), 'not-found'], [res(500, undefined), 'unexpected-response'], [res(401, { error: { id: 'key-refused' } }), 'key-refused'], [res(200, {}), 'unexpected-response']]) {
      answer = r;
      assert.deepStrictEqual((({ quota, error: e }) => [quota.state, e])(await rq.fetch({ ...o, nowS: T })), ['unknown', error]);
    }
    await assert.rejects(rq.fetch({ baseUrl: '', key: 'k' }), (e) => e instanceof HDSLibError && e.innerObject.reason === 'bad-options');
  });

  describe('her managed store', () => {
    const store = (budgets, usage, fail) => ({ api: async ([c]) => [fail != null ? { error: { id: fail } } : { events: (c.params.streams[0] === ':_managed:ai-budget' ? budgets : usage).slice(c.params.skip ?? 0, (c.params.skip ?? 0) + c.params.limit) }] });
    const budget = (o) => ({ content: { service: 'hds-reader', active: true, monthlyCapCalls: 100, ...o } });
    const used = (writer, calls, period = '2026-12') => ({ content: { service: 'hds-reader', writer, period, monthToDate: { steps: 1, calls } } });
    const read = async (...a) => await rq.fromManaged(store(...a), { nowS: T });

    it('[RQT6] paused, the month spent, the month under one chart, or nothing to say; the sum of each writer\'s latest', async () => {
      assert.deepStrictEqual(await read([budget({ active: false })], []), { v: 1, asOf: T, version: T, state: 'paused', reason: 'paused', what: ['picture'], scope: 'person', gauge: { unit: 'calls', period: 'month', used: 0, cap: 100 } });
      assert.deepStrictEqual(await read([budget(), budget({ active: false })], [used('hds-reader-chat', 60), used('hds-reader-chat', 10), used('hds-reader-partner', 40)]),
        { v: 1, asOf: T, version: T, state: 'limited', what: ['picture'], scope: 'person', reason: 'monthly-limit', until: JANUARY, gauge: { unit: 'calls', period: 'month', used: 100, cap: 100 } });
      assert.deepStrictEqual((await read([budget()], [used('hds-reader-chat', 81)])).what, ['chart']);
      const small = await read([budget({ monthlyCapCalls: 10 })], []);
      assert.deepStrictEqual([small.state, small.what, small.reason, small.until], ['limited', ['chart'], undefined, undefined]);
      const room = await read([budget()], [used('hds-reader-chat', 80), used('hds-reader-partner', 90, '2026-11')]);
      assert.deepStrictEqual([room.state, room.gauge.used, room.clears], ['unknown', 80, ['monthly-limit']]);
      const none = await read([budget({ monthlyCapCalls: 0 })], []);
      assert.deepStrictEqual([none.state, none.reason, none.what, none.until, none.gauge, none.clears], ['limited', 'monthly-limit', ['picture'], undefined, undefined, undefined]);
      assert.deepStrictEqual([(await read([budget({ monthlyCapCalls: undefined })], [])).state, (await read([budget({ monthlyCapCalls: undefined })], [])).gauge], ['unknown', undefined]);
    });

    it('[RQT7] no managed store, another service\'s budget, or no answer: unknown, nothing cleared, never thrown', async () => {
      for (const s of [store([], []), store([{ content: { service: 'other', active: false } }], []), store([], [], 'unknown-referenced-resource'), { api: async () => { throw new Error('offline'); } }]) {
        assert.deepStrictEqual(await rq.fromManaged(s, { nowS: T }), rq.unknown(T));
      }
    });
  });

  it('[RQT8] derived from the holds of a conversation: fresh, ended by the next status, over at the day\'s or the month\'s end', () => {
    const alert = (about, status, time, holdCode, direction = 'received') => ({ alertEventId: `${about}${status}${time}`, kind: 'task-status', hds: { kind: 'task-status', about, status, attempt: 1, ...(holdCode ? { holdCode } : {}) }, time, direction, from: null });
    const of = (alerts, o) => rq.fromConversation(alerts, { nowS: T, ...o });
    const daily = alert('d1', 'on-hold', T - 100, 'daily-limit');
    assert.deepStrictEqual(of([daily]), { v: 1, state: 'limited', reason: 'daily-limit', what: ['picture'], until: MIDNIGHT, asOf: T - 100, version: T - 100, derived: true });
    assert.deepStrictEqual(of([daily], { isChart: (a) => a === 'd1' }).what, ['chart']);
    assert.strictEqual(of([daily, alert('d1', 'reading', T - 50)]).state, 'unknown');
    assert.strictEqual(of([daily], { nowS: MIDNIGHT }).state, 'unknown');
    assert.deepStrictEqual((({ state, until, scope }) => [state, until, scope])(of([daily, alert('d2', 'on-hold', T - 90, 'monthly-limit')])), ['limited', JANUARY, 'person']);
    const paused = of([daily, alert('d3', 'on-hold', T - 80, 'paused')]);
    assert.deepStrictEqual([paused.state, paused.until, paused.scope], ['paused', undefined, undefined]);
    assert.strictEqual(of([alert('d3', 'on-hold', T - 25 * 3600, 'paused')]).state, 'unknown');
    for (const a of [alert('d4', 'on-hold', T, 'busy'), alert('d4', 'on-hold', T), alert('d4', 'done', T), alert('d4', 'on-hold', T, 'daily-limit', 'sent')]) assert.strictEqual(of([a]).state, 'unknown');
    assert.strictEqual(of([]).state, 'unknown');
    assert.strictEqual(rq.current(of([daily]), { nowS: T + 3600, trustS: rq.HOLD_TRUST_S }).state, 'limited');
  });

  describe('[RQG] a hold ends with its document (2.115.0)', () => {
    const MID = MIDNIGHT;
    const hold = (about, time) => ({ alertEventId: 'h' + about + time, kind: 'task-status', hds: { kind: 'task-status', about, status: 'on-hold', attempt: 1, holdCode: 'daily-limit' }, time, direction: 'received', from: null });
    const doc = (kind, eventId, time) => ({ alertEventId: kind + time, kind, eventId, time, direction: 'sent', from: null, current: true });

    it('[RQG1] taken back since: unknown before the day ends; a hold after it was shared again counts; another document\'s holds still', () => {
      const of = (alerts, documentAlerts, o) => rq.fromConversation(alerts, { nowS: T, documentAlerts, ...o });
      const shared = doc('document-shared', 'd1', T - 200);
      assert.deepStrictEqual([of([hold('d1', T - 100)], [shared]).state, of([hold('d1', T - 100)], [shared]).until], ['limited', MID]);
      const back = doc('document-unshared', 'd1', T - 50);
      assert.strictEqual(of([hold('d1', T - 100)], [shared, back]).state, 'unknown');
      assert.strictEqual(of([hold('d1', T - 100)], [shared, doc('document-unshared', 'd1', T - 100)]).state, 'unknown', 'the same second');
      assert.strictEqual(of([hold('d1', T - 100)], [shared, back, doc('document-shared', 'd1', T - 20)]).state, 'unknown', 'shared again: that hold is over');
      assert.strictEqual(of([hold('d1', T - 10)], [shared, back, doc('document-shared', 'd1', T - 20)]).state, 'limited');
      assert.strictEqual(of([hold('d1', T - 100), hold('d2', T - 90)], [shared, back]).state, 'limited');
      assert.strictEqual(of([hold('d1', T - 100)], [shared], { gone: (a) => a === 'd1' }).state, 'unknown');
      const svc = { alertEventId: 's', kind: 'service-state', hds: { kind: 'service-state', state: 'limited', until: MID, version: 5 }, time: T - 150, direction: 'received', from: null };
      assert.strictEqual(of([svc, hold('d1', T - 100)], [shared, back]).state, 'limited', 'what the engine says stays the authority');
    });

    it('[RQG2] fromRelationship: the alerts, what she took back, the documents gone; a document not read proves nothing; never throws', async () => {
      const ev = (id, time, hds, from = true) => ({ id, time, type: 'notification/alert-cmc', content: { hds, ...(from ? { from: { username: 'reader', host: 'x' } } : {}) } });
      const account = (events, docs = {}) => ({ apiOne: async (m, p) => { assert.strictEqual(p.streams[0], 'coll'); return events; }, api: async (calls) => calls.map(c => docs[c.params.id] ?? { error: { id: 'unexpected' } }) });
      const read = (conn) => rq.fromRelationship(conn, 'coll', { nowS: T });
      const onHold = ev('a', T - 100, hold('d1').hds);
      const there = { d1: { event: { id: 'd1' } } };
      assert.strictEqual((await read(account([onHold], there))).state, 'limited');
      assert.strictEqual((await read(account([onHold, ev('b', T - 50, { kind: 'document-unshared', eventId: 'd1' }, false)], there))).state, 'unknown');
      assert.strictEqual((await read(account([onHold], { d1: { error: { id: 'unknown-resource' } } }))).state, 'unknown');
      assert.strictEqual((await read(account([onHold], { d1: { event: { id: 'd1', trashed: true } } }))).state, 'unknown');
      assert.strictEqual((await read(account([onHold], {}))).state, 'limited', 'another refusal proves nothing');
      assert.strictEqual((await read(account([onHold, ev('c', T - 40, { kind: 'service-state', state: 'available', version: 3 })], there))).state, 'available');
      assert.strictEqual((await read({ apiOne: async () => { throw new Error('offline'); }, api: async () => [] })).state, 'unknown');
    });
  });

  describe('[RQS] the alert service-state (data-model 4.75.0)', () => {
    const svc = (time, hds, direction = 'received') => ({ alertEventId: `s${time}${hds.version}`, kind: 'service-state', hds: { kind: 'service-state', ...hds }, time, direction, from: null });
    const hold = (about, time, holdCode = 'daily-limit') => ({ alertEventId: about + time, kind: 'task-status', hds: { kind: 'task-status', about, status: 'on-hold', attempt: 1, holdCode }, time, direction: 'received', from: null });
    const of = (alerts, o) => rq.fromConversation(alerts, { nowS: T, ...o });
    const limited = svc(T - 100, { state: 'limited', reason: 'daily-limit', what: ['picture'], scope: 'system', until: MIDNIGHT, version: 5 });

    it('[RQS1] the highest version wins, whatever the order and the time; sent ones are not read', () => {
      assert.deepStrictEqual(of([limited]), { v: 1, state: 'limited', reason: 'daily-limit', what: ['picture'], scope: 'system', until: MIDNIGHT, asOf: T - 100, version: 5, whole: true });
      assert.strictEqual(of([svc(T - 50, { state: 'available', version: 4 }), limited]).state, 'limited', 'an older version is ignored, also when it comes later');
      for (const list of [[limited, svc(T - 50, { state: 'available', version: 6 })], [svc(T - 50, { state: 'available', version: 6 }), limited], [svc(T - 150, { state: 'available', version: 6 }), limited]]) assert.strictEqual(of(list).state, 'available');
      assert.strictEqual(of([svc(T - 10, { state: 'limited', version: 9 }, 'sent')]).state, 'unknown');
      for (const version of [undefined, 'a', 1.5, 2 ** 53]) assert.strictEqual(of([svc(T - 10, { state: 'limited', version })]).state, 'unknown');
    });

    it('[RQS2] how long it is trusted: available 10 min, limited until its end else 25 h, paused 25 h; past it unknown, never available', () => {
      const at = (hds, age) => of([svc(T - age, { version: 5, ...hds })]).state;
      assert.deepStrictEqual([at({ state: 'available' }, 600), at({ state: 'available' }, 601)], ['available', 'unknown']);
      assert.deepStrictEqual([at({ state: 'limited' }, 25 * 3600), at({ state: 'limited' }, 25 * 3600 + 1)], ['limited', 'unknown']);
      assert.deepStrictEqual([at({ state: 'paused' }, 25 * 3600), at({ state: 'paused' }, 25 * 3600 + 1)], ['paused', 'unknown']);
      const month = svc(T, { state: 'limited', reason: 'monthly-limit', until: JANUARY, version: 5 });
      assert.deepStrictEqual([of([month], { nowS: JANUARY - 1 }).state, of([month], { nowS: JANUARY }).state], ['limited', 'unknown']);
      assert.deepStrictEqual([of([limited], { nowS: MIDNIGHT - 1 }).state, of([limited], { nowS: MIDNIGHT }).state], ['limited', 'unknown'], 'offered again at its end with no other alert');
      assert.strictEqual(of([svc(T + 120, { state: 'available', version: 5 })]).state, 'available', 'a device clock behind');
    });

    it('[RQS3] a hold later than the state counts; one not later never again, also once the state is no longer trusted', () => {
      const lift = svc(T - 60, { state: 'available', version: 6 });
      assert.strictEqual(of([hold('d1', T - 100), limited, lift]).state, 'available');
      assert.strictEqual(of([hold('d1', T - 100), lift], { nowS: T + 3600 }).state, 'unknown', 'not limited again when available expires');
      assert.strictEqual(of([hold('d1', T - 60), lift]).state, 'available', 'the same time: the state');
      const since = of([hold('d1', T - 59), lift]);
      assert.deepStrictEqual([since.state, since.derived, since.whole], ['limited', true, undefined]);
      assert.strictEqual(of([svc(T - 60, { state: 'limited', what: ['chart'], version: 6 }), hold('d1', T - 10)]).what[0], 'picture', 'the worst of both');
      assert.strictEqual(of([svc(T - 60, { state: 'paused', reason: 'paused', version: 6 }), hold('d1', T - 10)]).state, 'paused');
    });

    it('[RQS4] read tolerantly: an unknown state claims nothing (and still supersedes), unknown what, scope and reason', () => {
      assert.strictEqual(of([limited, svc(T - 10, { state: 'sleepy', version: 9 })]).state, 'unknown');
      const odd = of([svc(T - 10, { state: 'limited', what: ['video'], scope: 'galaxy', reason: 'x-acme-queue', version: 9 })]);
      assert.deepStrictEqual([odd.what, odd.scope, odd.reason], [['picture'], undefined, 'x-acme-queue']);
      const chart = of([svc(T - 10, { state: 'limited', what: ['chart', 'video'], version: 9 })]);
      assert.deepStrictEqual([rq.allows(chart, 'chart'), rq.allows(chart, 'picture'), rq.allows(chart, 'pdf')], [false, true, true]);
      assert.deepStrictEqual(of([svc(T - 10, { state: 'available', reason: 'paused', what: ['picture'], until: T + 5, version: 9 })]), { v: 1, state: 'available', asOf: T - 10, version: 9, whole: true });
      const paused = of([svc(T - 10, { state: 'paused', until: T - 5, what: ['chart'], version: 9 })]);
      assert.deepStrictEqual([paused.state, paused.until, paused.what], ['paused', undefined, ['picture']]);
    });

    it('[RQS5] merged: it stands beside a store that knows nothing; never over a worse one; a store read never clears it', () => {
      const available = of([svc(T - 10, { state: 'available', version: 9 })]);
      const room = { ...rq.unknown(T), clears: ['monthly-limit'], gauge: { unit: 'calls', period: 'month', used: 3, cap: 1500 } };
      const m = rq.merge([available, room]);
      assert.deepStrictEqual([m.state, m.whole, m.gauge.used], ['available', undefined, 3]);
      assert.strictEqual(rq.merge([available, rq.unknown(T)]).state, 'available');
      assert.strictEqual(rq.merge([available, q({ state: 'paused' })]).state, 'paused');
      assert.strictEqual(rq.merge([q({ state: 'available' }), rq.unknown(T)]).state, 'unknown', 'one that speaks for some limits does not');
      const month = of([svc(T - 10, { state: 'limited', reason: 'monthly-limit', scope: 'person', until: JANUARY, version: 9 })]);
      assert.strictEqual(rq.merge([month, room]).state, 'limited');
    });

    it('[RQS6] parsed from the alerts as delivered, a repeat kept apart by its version; never a notice', () => {
      const e = (id, time, hds) => ({ id, time, type: 'notification/alert-cmc', content: { hds, from: { username: 'reader', host: 'x' } } });
      const parsed = cv.parseConversationAlerts([e('a', T - 90, limited.hds), e('b', T - 80, { ...limited.hds, version: 6 }), e('b2', T - 79, { ...limited.hds, version: 6 }), e('z', T - 70, { kind: 'service-nonsense', version: 9 })]);
      assert.deepStrictEqual(parsed.map(a => [a.kind, a.hds.version, a.alertEventId]), [['service-state', 5, 'a'], ['service-state', 6, 'b2']]);
      assert.strictEqual(cv.serviceStateOf(parsed).alertEventId, 'b2');
      assert.strictEqual(cv.taskStatusOf(parsed, 'd1'), null);
    });

    it('[RQS7] written checked: the MUSTs the schema cannot say', () => {
      const ok = [limited.hds, { kind: 'service-state', state: 'available', version: 1 }, { kind: 'service-state', state: 'paused', reason: 'paused', scope: 'system', version: 1 }, { kind: 'service-state', state: 'limited', what: ['chart'], version: 1 }];
      for (const h of ok) assert.deepStrictEqual(cv.checkConversationAlertHds(h), [], JSON.stringify(h));
      const content = cv.buildConversationAlertContent(limited.hds);
      assert.deepStrictEqual([content.code, content.title.fr, content.ackRequired], ['hds-service-state', 'État du service', undefined]);
      for (const bad of [
        { ...limited.hds, reason: 'busy' }, { ...limited.hds, reason: 'paused' }, { ...limited.hds, state: 'paused' }, { ...limited.hds, state: 'available' }, { ...limited.hds, state: 'limited-soon' },
        { kind: 'service-state', state: 'paused', reason: 'daily-limit', version: 1 }, { kind: 'service-state', state: 'available', scope: 'system', version: 1 }, { kind: 'service-state', state: 'paused', until: MIDNIGHT, version: 1 },
        { ...limited.hds, about: 'd1' }, { ...limited.hds, gauge: { used: 1 } }, { ...limited.hds, what: [] }, { ...limited.hds, what: ['all'] }, { ...limited.hds, version: 0 }, { kind: 'service-state', state: 'available' }
      ]) assert.throws(() => cv.buildConversationAlertContent(bad), (e) => e.innerObject?.reason === 'invalid-alert', JSON.stringify(bad));
    });
  });

  it('[RQT9] partnerClient.state: the state; her refusals thrown; an older engine, too many requests or no answer: unknown', async () => {
    const sent = [];
    let answer = res(200, { quota: q({ state: 'paused', reason: 'paused', what: ['picture'], scope: 'person' }) });
    const client = rs.partnerClient({ baseUrl: 'https://reader.example', partnerKey: 'k', fetch: async (url, init) => { sent.push([init.method, url, JSON.parse(init.body)]); if (answer instanceof Error) throw answer; return answer; } });
    assert.strictEqual((await client.state({ apiEndpoint: 'https://t@her.example/', eventId: 'not-sent' })).state, 'paused');
    assert.deepStrictEqual(sent[0], ['POST', 'https://reader.example/partner/v1/state', { source: { apiEndpoint: 'https://t@her.example/' } }]);
    for (const [status, id] of [[403, 'person-consent-required'], [403, 'no-correction-child'], [401, 'partner-key-refused'], [400, 'endpoint-refused']]) {
      answer = res(status, { error: { id } });
      await assert.rejects(client.state({ apiEndpoint: 'x' }), (e) => e instanceof HDSLibError && e.innerObject.reason === id);
    }
    for (const a of [res(404, { error: { id: 'not-found' } }), res(429, { error: { id: 'rate-limited' } }), res(503, undefined), new Error('offline')]) {
      answer = a;
      assert.strictEqual((await client.state({ apiEndpoint: 'x' })).state, 'unknown');
    }
  });
});
