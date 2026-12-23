import http from 'node:http';
import { assert } from './test-utils/deps-node.js';
import { pryv, HDSService, PRYV_DEFAULT_TIMEOUTS, setPryvDefaultTimeouts, getPryvDefaultTimeouts } from '../ts/index.ts';

// B-2026-12-04-4: default request timeouts on every pryv Connection (patchedPryv.ts).
describe('[PRTO] pryv default timeouts', function () {
  this.timeout(10000);
  let server;
  let endpoint;
  let handler = null; // null: accept and never answer
  const sockets = new Set();
  const meta = () => ({ apiVersion: '1.0.0', serverTime: Date.now() / 1000, serial: '1' });

  before(async () => {
    server = http.createServer((req, res) => { if (handler) handler(req, res); });
    server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://tok@127.0.0.1:${server.address().port}/`;
  });

  after(async () => {
    setPryvDefaultTimeouts(PRYV_DEFAULT_TIMEOUTS);
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(resolve));
  });

  afterEach(() => {
    setPryvDefaultTimeouts(PRYV_DEFAULT_TIMEOUTS);
    handler = null;
    for (const s of sockets) s.destroy();
  });

  const elapsed = async (p) => {
    const t = Date.now();
    try { await p; return { ms: Date.now() - t, err: null }; } catch (err) { return { ms: Date.now() - t, err }; }
  };

  it('[PRTO1] the private pryv methods the patch wraps still exist (a pryv bump that renames them fails here)', () => {
    const proto = pryv.Connection.prototype;
    for (const m of ['_requestOptions', '_postEventFormData', 'getEventsStreamed']) assert.equal(typeof proto[m], 'function', m);
    assert.equal(typeof pryv.TimeoutError, 'function');
  });

  it('[PRTO2] defaults are 60 s api, 10 min upload, 5 min stream; the setter validates and reports', () => {
    assert.deepEqual({ ...PRYV_DEFAULT_TIMEOUTS }, { api: 60000, upload: 600000, stream: 300000 });
    assert.deepEqual(getPryvDefaultTimeouts(), { api: 60000, upload: 600000, stream: 300000 });
    setPryvDefaultTimeouts({ api: 1234 });
    assert.equal(getPryvDefaultTimeouts().api, 1234);
    assert.equal(getPryvDefaultTimeouts().upload, 600000);
    assert.throws(() => setPryvDefaultTimeouts({ api: -1 }), /api must be a number/);
  });

  it('[PRTO3] a bare connection to a server that never answers rejects with TimeoutError at the api default', async () => {
    setPryvDefaultTimeouts({ api: 200 });
    const conn = new pryv.Connection(endpoint);
    const { ms, err } = await elapsed(conn.apiOne('events.get', {}, 'events'));
    assert.equal(err?.name, 'TimeoutError');
    assert.ok(ms >= 180 && ms < 3000, `cut at ${ms} ms`);
  });

  it('[PRTO4] headers sent then a stalled body is cut too', async () => {
    setPryvDefaultTimeouts({ api: 200 });
    handler = (req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('[{"events":['); };
    const conn = new pryv.Connection(endpoint);
    const { err } = await elapsed(conn.apiOne('events.get', {}, 'events'));
    assert.equal(err?.name, 'TimeoutError');
  });

  it('[PRTO5] a call\'s own timeoutMs wins; a connection\'s own timeoutMs wins for api calls', async () => {
    setPryvDefaultTimeouts({ api: 5000 });
    const conn = new pryv.Connection(endpoint);
    const a = await elapsed(conn.apiOne('events.get', {}, 'events', { timeoutMs: 150 }));
    assert.equal(a.err?.name, 'TimeoutError');
    assert.ok(a.ms < 2000, `per-call cut at ${a.ms} ms`);
    conn.options.timeoutMs = 150;
    const b = await elapsed(conn.apiOne('events.get', {}, 'events'));
    assert.equal(b.err?.name, 'TimeoutError');
    assert.ok(b.ms < 2000, `connection cut at ${b.ms} ms`);
  });

  it('[PRTO6] a per-call timeoutMs 0 turns the default off', async () => {
    setPryvDefaultTimeouts({ api: 100 });
    const conn = new pryv.Connection(endpoint);
    const p = conn.apiOne('events.get', {}, 'events', { timeoutMs: 0 });
    let settled = false;
    p.then(() => { settled = true; }, () => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(settled, false, 'still pending past the default');
    for (const s of sockets) s.destroy();
    await p.catch(() => {});
  });

  it('[PRTO7] an upload slower than the api default is not cut (upload default applies)', async () => {
    setPryvDefaultTimeouts({ api: 150 });
    handler = (req, res) => {
      req.resume();
      setTimeout(() => {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ event: { id: 'e1' }, meta: meta() }));
      }, 500);
    };
    const conn = new pryv.Connection(endpoint);
    const r = await conn.createEventWithFileFromBuffer({ streamIds: ['s'], type: 'picture/attached' }, Buffer.from('x'), 'x.txt');
    assert.equal(r.event.id, 'e1');
  });

  it('[PRTO8] a stream slower than the api default completes (stream default applies)', async () => {
    setPryvDefaultTimeouts({ api: 150 });
    handler = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"events":[{"id":"a","streamIds":["s"],"type":"note/txt","time":1}');
      setTimeout(() => { res.end('],"meta":' + JSON.stringify(meta()) + '}'); }, 500);
    };
    const conn = new pryv.Connection(endpoint);
    const seen = [];
    await conn.getEventsStreamed({}, (e) => seen.push(e.id));
    assert.deepEqual(seen, ['a']);
  });

  it('[PRTO9] HDSService requests use the api default in force', async () => {
    setPryvDefaultTimeouts({ api: 200 });
    const s = new HDSService(endpoint.replace('tok@', '') + 'service/info');
    assert.equal(s.options.timeoutMs, 200);
    const { err } = await elapsed(s.info());
    assert.equal(err?.name, 'TimeoutError');
  });
});
