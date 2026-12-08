/**
 * 2.120.0: incremental reads of the alerts and items. The first read is whole, the next ones read only what changed (one request
 * when nothing did), and the result is always the one a whole read gives.
 */
import { assert } from './test-utils/deps-node.js';
import { cmcConversation as cv, cmcDocuments as cd, readerQuota as rq, pryv } from '../ts/index.ts';
import { createUser } from './test-utils/pryvService.js';

const ALERT = 'notification/alert-cmc';
const CONV = 'message/hds-conversation-v1';

/** An account as the platform answers `events.get` (streams, types, `related` content queries, state, modifiedSince, deletions, pages). */
function store ({ deltaTime = 0 } = {}) {
  const s = { events: new Map(), deletions: [], clock: 1_000_000, requests: [], deltaTime };
  s.tick = () => ++s.clock;
  s.put = (e) => { const now = s.tick(); const prev = s.events.get(e.id); s.events.set(e.id, { created: prev?.created ?? now, ...prev, ...e, modified: now }); };
  s.trash = (id) => s.put({ id, trashed: true });
  s.delete = (id) => { s.events.delete(id); s.deletions.push({ id, deleted: s.tick() }); };
  const matches = (e, p) => (p.streams == null || e.streamIds.some(id => p.streams.includes(id))) &&
    (p.types == null || p.types.includes(e.type)) &&
    (p.clientData == null || p.clientData.every(q => Object.hasOwn(e.clientData?.related ?? {}, q.path.replace(/^related\./, '')))) &&
    (p.state === 'all' || (p.state === 'trashed' ? e.trashed === true : e.trashed !== true)) &&
    (p.modifiedSince == null || e.modified >= p.modifiedSince);
  s.connection = {
    get deltaTime () { return s.deltaTime; },
    apiOne: async (method, p, key) => {
      assert.strictEqual(method, 'events.get');
      s.requests.push(p);
      const all = [...s.events.values()].filter(e => matches(e, p)).sort((a, b) => b.time - a.time);
      const skip = p.skip ?? 0;
      const limit = p.limit ?? 20;
      const res = { events: all.slice(skip, skip + limit).map(e => structuredClone(e)) };
      if (p.includeDeletions && p.modifiedSince != null) res.eventDeletions = s.deletions.filter(d => d.deleted >= p.modifiedSince).slice(skip, skip + limit);
      return key != null ? res[key] : res;
    },
    api: async (calls) => calls.map(c => { const e = s.events.get(c.params.id); return e == null ? { error: { id: 'unknown-resource' } } : { event: e }; })
  };
  return s;
}

const alert = (id, time, about, status = 'reading') => ({ id, time, type: ALERT, streamIds: ['coll'], content: { hds: { kind: 'task-status', about, status, attempt: 1 }, from: { username: 'reader', host: 'x' } } });
const item = (id, time, about, stream = 'conv-received') => ({ id, time, type: CONV, streamIds: [stream], clientData: { related: { [about]: true } }, content: { kind: stream === 'conv-received' ? 'proposed-value' : 'answer', about, candidateId: id } });
const STREAMS = { received: 'conv-received', sent: 'conv-sent' };

describe('[RCC] incremental reads of the alerts and items (2.120.0)', function () {
  // the connection's server time: local now + deltaTime; the store's clock is far in the past, so put the delta on it
  const sync = (s) => { s.deltaTime = s.clock - Date.now() / 1000; };

  it('[RCC1] the first read is whole (every page), an idle read again is one request, both equal to a whole read', async () => {
    const s = store();
    for (let i = 0; i < 2500; i++) s.put(alert('a' + i, 1000 + i, 'd' + i));
    sync(s);
    const cache = cv.createReadCache();
    const first = await cv.listConversationAlerts(s.connection, 'coll', { cache });
    assert.strictEqual(s.requests.length, 5, 'pages 0, then 1-4 together');
    assert.strictEqual(cache.requests, 5);
    assert.deepStrictEqual(first, await cv.listConversationAlerts(s.connection, 'coll'));
    s.requests.length = 0;
    const again = await cv.listConversationAlerts(s.connection, 'coll', { cache });
    assert.strictEqual(s.requests.length, 1, 'idle: one request');
    assert.strictEqual(s.requests[0].state, 'all');
    assert.strictEqual(s.requests[0].includeDeletions, true);
    // the server's now is the store's clock plus the time since `sync`: a second of slack (it failed when a millisecond ticked)
    assert.ok(s.requests[0].modifiedSince <= s.clock - 59, 'a minute of overlap');
    assert.deepStrictEqual(again, first);
  });

  it('[RCC2] after creates, updates, trashes and deletes: what a whole read gives, in one request', async () => {
    const s = store();
    for (let i = 0; i < 30; i++) s.put(alert('a' + i, 1000 + i, 'd' + i));
    sync(s);
    const cache = cv.createReadCache();
    await cv.listConversationAlerts(s.connection, 'coll', { cache });
    s.put(alert('new', 2000, 'dn', 'received'));
    s.put({ ...alert('a3', 1003, 'd3'), content: { hds: { kind: 'task-status', about: 'd3', status: 'done', attempt: 1 }, from: { username: 'reader', host: 'x' } } });
    s.trash('a5');
    s.trash('a6'); s.delete('a6');
    s.delete('a7');
    s.put({ ...alert('other', 3000, 'dx'), streamIds: ['elsewhere'] });
    sync(s);
    s.requests.length = 0;
    const got = await cv.listConversationAlerts(s.connection, 'coll', { cache });
    assert.strictEqual(s.requests.length, 1);
    const whole = await cv.listConversationAlerts(s.connection, 'coll');
    assert.deepStrictEqual(got, whole);
    assert.ok(got.some(a => a.alertEventId === 'new'));
    assert.ok(!got.some(a => ['a5', 'a6', 'a7', 'other'].includes(a.alertEventId)));
    assert.strictEqual(got.find(a => a.alertEventId === 'a3').hds.status, 'done');
  });

  it('[RCC3] the items, of every document or of some (content queries): equal to a whole read after changes', async () => {
    const s = store();
    for (let i = 0; i < 20; i++) s.put(item('i' + i, 1000 + i, 'doc' + (i % 3), i % 2 === 0 ? 'conv-received' : 'conv-sent'));
    sync(s);
    const cache = cv.createReadCache();
    const shown = { abouts: ['doc0', 'doc2'] };
    await cv.listConversationItems(s.connection, STREAMS, { cache });
    await cv.listConversationItems(s.connection, STREAMS, { ...shown, cache });
    s.put(item('i100', 2000, 'doc0'));
    s.put(item('i101', 2001, 'doc1', 'conv-sent'));
    s.trash('i0'); s.delete('i0');
    s.delete('i2');
    s.put({ ...item('i4', 1004, 'doc1'), content: { kind: 'proposed-value', about: 'doc1', candidateId: 'i4', note: 'changed' } });
    sync(s);
    s.requests.length = 0;
    const all = await cv.listConversationItems(s.connection, STREAMS, { cache });
    assert.strictEqual(s.requests.length, 1);
    assert.deepStrictEqual(all, await cv.listConversationItems(s.connection, STREAMS));
    s.requests.length = 0;
    const some = await cv.listConversationItems(s.connection, STREAMS, { ...shown, cache });
    assert.strictEqual(s.requests.length, 2, 'one per document');
    assert.deepStrictEqual(some, await cv.listConversationItems(s.connection, STREAMS, shown));
    assert.ok(some.some(i => i.id === 'i100') && !some.some(i => ['i0', 'i2'].includes(i.id)));
  });

  it('[RCC4] whole again: on whole, every wholeEveryS, and after a read of changes that failed', async () => {
    const s = store();
    for (let i = 0; i < 3; i++) s.put(alert('a' + i, 1000 + i, 'd' + i));
    sync(s);
    const cache = cv.createReadCache();
    const isWhole = (p) => p.modifiedSince == null;
    await cv.listConversationAlerts(s.connection, 'coll', { cache });
    s.requests.length = 0;
    await cv.listConversationAlerts(s.connection, 'coll', { cache, whole: true });
    assert.ok(isWhole(s.requests[0]));
    s.requests.length = 0;
    const apiOne = s.connection.apiOne;
    s.connection.apiOne = async () => { throw new Error('offline'); };
    await assert.rejects(cv.listConversationAlerts(s.connection, 'coll', { cache }));
    s.connection.apiOne = apiOne;
    s.requests.length = 0;
    await cv.listConversationAlerts(s.connection, 'coll', { cache });
    assert.ok(isWhole(s.requests[0]), 'what the failed read missed is not known');
    const always = cv.createReadCache({ wholeEveryS: 0 });
    for (let k = 0; k < 2; k++) await cv.listConversationAlerts(s.connection, 'coll', { cache: always });
    assert.ok(s.requests.slice(-2).every(isWhole));
    const soon = cv.createReadCache({ wholeEveryS: 0.01 });
    await cv.listConversationAlerts(s.connection, 'coll', { cache: soon });
    await new Promise(resolve => setTimeout(resolve, 20));
    s.requests.length = 0;
    await cv.listConversationAlerts(s.connection, 'coll', { cache: soon });
    assert.ok(isWhole(s.requests[0]));
    // a query with a window or a limit is read as asked
    s.requests.length = 0;
    await cv.listConversationAlerts(s.connection, 'coll', { cache, fromTime: 1001 });
    assert.ok(isWhole(s.requests[0]) && s.requests[0].fromTime === 1001);
  });

  it('[RCC5] more than a page of changes or deletions is read page after page', async () => {
    const s = store();
    for (let i = 0; i < 1500; i++) s.put(alert('a' + i, 1000 + i, 'd' + i));
    sync(s);
    const cache = cv.createReadCache();
    await cv.listConversationAlerts(s.connection, 'coll', { cache });
    for (let i = 0; i < 1200; i++) s.delete('a' + i);
    sync(s);
    s.requests.length = 0;
    const got = await cv.listConversationAlerts(s.connection, 'coll', { cache });
    assert.strictEqual(s.requests.length, 2);
    assert.deepStrictEqual(got, await cv.listConversationAlerts(s.connection, 'coll'));
    assert.strictEqual(got.length, 300);
  });

  it('[RCC6] a connection that does not measure the server\'s time: the next read starts at the latest change seen', async () => {
    const s = store({ deltaTime: null });
    for (let i = 0; i < 3; i++) s.put(alert('a' + i, 1000 + i, 'd' + i));
    const cache = cv.createReadCache();
    await cv.listConversationAlerts(s.connection, 'coll', { cache });
    s.requests.length = 0;
    s.put(alert('b', 1100, 'db'));
    const got = await cv.listConversationAlerts(s.connection, 'coll', { cache });
    assert.strictEqual(s.requests[0].modifiedSince, s.clock - 1 - 60);
    assert.deepStrictEqual(got, await cv.listConversationAlerts(s.connection, 'coll'));
  });

  it('[RCC7] the document alerts share the read; fromRelationship reads one request when nothing changed', async () => {
    const s = store();
    for (let i = 0; i < 3; i++) s.put(alert('a' + i, 1000 + i, 'd' + i));
    s.put({ id: 'u1', time: 1500, type: ALERT, streamIds: ['coll'], content: { hds: { kind: 'document-unshared', eventId: 'd1' } } });
    sync(s);
    const cache = cv.createReadCache();
    const [alerts, docs] = await Promise.all([cv.listConversationAlerts(s.connection, 'coll', { cache }), cd.listDocumentAlerts(s.connection, 'coll', { cache })]);
    assert.strictEqual(s.requests.length, 1, 'one read for both');
    assert.strictEqual(alerts.length, 3);
    assert.deepStrictEqual(docs, await cd.listDocumentAlerts(s.connection, 'coll'));
    const t = s.clock;
    s.requests.length = 0;
    await rq.fromRelationship(s.connection, 'coll', { nowS: t });
    const first = s.requests.length;
    s.requests.length = 0;
    const state = await rq.fromRelationship(s.connection, 'coll', { nowS: t });
    assert.ok(first >= 1);
    assert.strictEqual(s.requests.length, 1, 'idle: one request');
    assert.deepStrictEqual(state, await rq.fromRelationship(s.connection, 'coll', { nowS: t, cache: null }));
    s.requests.length = 0;
    await rq.fromRelationship(s.connection, 'coll', { nowS: t, cache: null });
    assert.strictEqual(s.requests.length, 2, 'without a cache: as before');
  });

  it('[RCC8] 2.121.1: an access with no deletion records reads the items whole once an alert changed; idle, still one request per stream', async () => {
    const narrow = (s, info) => {
      // as open-pryv.io: deletion records only to an access that reads the whole account
      const apiOne = s.connection.apiOne;
      s.connection.apiOne = async (method, p, key) => {
        const res = await apiOne(method, p);
        const wholeAccount = info.type === 'personal' || (info.permissions ?? []).some(x => x.streamId === '*');
        if (!wholeAccount && res.eventDeletions != null) res.eventDeletions = [];
        return key != null ? res[key] : res;
      };
      s.connection.accessInfo = async () => { s.infos = (s.infos ?? 0) + 1; return info; };
    };
    const refresh = async (s, cache) => {
      s.requests.length = 0;
      await cv.listConversationAlerts(s.connection, 'coll', { cache });
      const items = await cv.listConversationItems(s.connection, STREAMS, { cache });
      return { items: items.map(i => i.id).sort(), requests: s.requests.map(p => (p.modifiedSince == null ? 'whole' : 'changes')) };
    };
    for (const [info, wholeAfter] of [[{ type: 'app', permissions: [{ streamId: 'conv-received', level: 'contribute' }] }, true], [{ type: 'personal' }, false], [{ type: 'shared', permissions: [{ streamId: '*', level: 'read' }] }, false]]) {
      const s = store();
      narrow(s, info);
      s.put(alert('a1', 1000, 'doc'));
      s.put(item('u1', 1000, 'doc'));
      s.put(item('m1', 1001, 'doc', 'conv-sent'));
      sync(s);
      const cache = cv.createReadCache();
      await refresh(s, cache);
      // idle: one request per stream, access-info never asked
      assert.deepStrictEqual(await refresh(s, cache), { items: ['m1', 'u1'], requests: ['changes', 'changes'] });
      assert.strictEqual(s.infos ?? 0, 0);
      // the contact re-proposes the box (deletes the undated candidate, writes the dated one) and posts its alert
      s.trash('u1'); s.delete('u1');
      s.put(item('k1', 1002, 'doc'));
      s.put(alert('a2', 1002, 'doc'));
      sync(s);
      const after = await refresh(s, cache);
      assert.deepStrictEqual(after.items, ['k1', 'm1'], `${info.type}: the deleted item is gone`);
      assert.deepStrictEqual(after.requests, wholeAfter ? ['changes', 'whole'] : ['changes', 'changes'], info.type);
      // idle again: one request per stream, access-info asked once in all
      assert.deepStrictEqual(await refresh(s, cache), { items: ['k1', 'm1'], requests: ['changes', 'changes'] });
      assert.strictEqual(s.infos, 1);
      assert.deepStrictEqual((await refresh(s, cache)).items, (await cv.listConversationItems(s.connection, STREAMS)).map(i => i.id).sort());
    }
  });

  describe('[RCP] on the platform', function () {
    this.timeout(30000);
    let connection;
    before(async function () {
      const user = await createUser();
      connection = new pryv.Connection(user.apiEndpoint);
      await connection.api([{ method: 'streams.create', params: { id: 'rcc-coll', name: 'coll' } }]);
    });

    it('[RCP1] modifiedSince, state all and includeDeletions: after creates, updates, trashes and deletes, equal to a whole read', async () => {
      const create = async (n, about) => ({ id: (await cv.postConversationAlert(connection, 'rcc-coll', { kind: 'task-status', about, status: 'reading', attempt: n })).alertEventId });
      const made = [];
      for (let i = 0; i < 5; i++) made.push(await create(1, 'doc' + i));
      const done = await connection.apiOne('events.getOne', { id: made[0].id }, 'event');
      done.content.hds.status = 'done';
      const cache = cv.createReadCache();
      const first = await cv.listConversationAlerts(connection, 'rcc-coll', { cache });
      assert.strictEqual(first.length, 5);
      await create(2, 'doc9');
      await connection.apiOne('events.update', { id: made[0].id, update: { content: done.content } }, 'event');
      await connection.apiOne('events.delete', { id: made[1].id });
      await connection.apiOne('events.delete', { id: made[2].id });
      await connection.apiOne('events.delete', { id: made[2].id });
      const before = cache.requests;
      const got = await cv.listConversationAlerts(connection, 'rcc-coll', { cache });
      assert.strictEqual(cache.requests - before, 1);
      assert.deepStrictEqual(got, await cv.listConversationAlerts(connection, 'rcc-coll'));
      assert.strictEqual(got.length, 4);
      assert.strictEqual(got.find(a => a.alertEventId === made[0].id).hds.status, 'done');
    });
  });
});
