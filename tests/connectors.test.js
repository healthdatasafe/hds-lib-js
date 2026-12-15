/* eslint-disable no-template-curly-in-string */
import { assert } from './test-utils/deps-node.js';
import * as hdsLib from '../ts/index.ts';

const {
  connectorCmcAppCode,
  connectorIdFromCmcAppCode,
  findConnectorAccesses,
  connectorAccessName,
  syncStatusLeafFor,
  connectorAccessRefusal,
  getOrCreateConnectorAccess,
  disconnectedStatusContent,
  markConnectorDisconnected,
  CONNECTOR_STATUS_TYPE,
  CONNECTOR_ACCESS_EXPIRE_AFTER,
  CONNECTOR_ACCESS_REUSE_MIN_SECONDS,
  expand,
  executeHook,
  executeDisconnect,
  userApiUrlOf,
  hookVars,
  HOOK_CAPABILITIES,
  HOOK_NETWORK_ERROR_CODE,
  DISCONNECT_TIMEOUT_MS,
  UnresolvedVariableError,
  HookInitiateError,
  HookOpenUrlError,
  offerStreamsToCreate,
  offerStreamsToApiCalls
} = hdsLib.appTemplates;

const NOW = 1_800_000_000;

/** Connection stub: answers each call with `handler(method, params)`, records the calls. */
function fakeConnection (handler) {
  const calls = [];
  return {
    calls,
    endpoint: 'https://alice.core.test/',
    async api (batch) {
      return batch.map(({ method, params }) => {
        calls.push({ method, params });
        return handler(method, params);
      });
    }
  };
}

describe('[CONN] connectors: matching rule', function () {
  it('[CN01] maps catalogue ids and CMC app codes both ways', () => {
    assert.equal(connectorCmcAppCode('bridge-mira'), 'hds-bridge-mira');
    assert.equal(connectorCmcAppCode('hds-webapp'), null);
    assert.equal(connectorIdFromCmcAppCode('hds-bridge-mira'), 'bridge-mira');
    assert.equal(connectorIdFromCmcAppCode('hds-collector'), null);
    assert.equal(connectorIdFromCmcAppCode(null), null);
    assert.equal(connectorAccessName('bridge-mira'), 'bridge-mira-connect');
    assert.equal(syncStatusLeafFor('bridge-mira'), 'sync-status-mira');
  });

  it('[CN02b] a plain-access connector\'s access is `shared` (created without a type): it matches; personal never does', () => {
    const found = findConnectorAccesses([
      { id: 's1', type: 'shared', name: 'bridge-tempdrop', created: 10 },
      { id: 'p1', type: 'personal', name: 'bridge-tempdrop', created: 20 },
      { id: 's2', type: 'shared', name: 'bridge-tempdrop-connect', created: 30 }
    ], 'bridge-tempdrop');
    assert.deepEqual(found.map(f => [f.access.id, f.kind]), [['s1', 'legacy']]);
  });

  it('[CN02] finds CMC and legacy connections, newest first, skipping deleted, expired and others', () => {
    const cmc = (id, appCode, extra = {}) => ({ id, type: 'shared', name: 'hds-webapp-' + id, created: extra.created ?? 1, clientData: { cmc: { role: 'counterparty', appCode } }, ...extra });
    const accesses = [
      cmc('a1', 'hds-bridge-mira', { created: 10 }),
      cmc('a2', 'hds-bridge-mira', { created: 20 }),
      cmc('a3', 'hds-bridge-mira', { deleted: 5 }),
      cmc('a4', 'hds-bridge-mira', { expires: NOW - 1 }),
      cmc('a5', 'hds-collector'),
      cmc('a6', null),
      { id: 'l1', type: 'app', name: 'bridge-mira', created: 15 },
      { id: 'l2', type: 'shared', name: 'bridge-mira' },
      { id: 'l3', type: 'app', name: 'bridge-mira-connect' },
      // a counterparty access is never a legacy match, whatever its name
      { id: 'l4', type: 'app', name: 'bridge-mira', clientData: { cmc: { role: 'counterparty', appCode: 'hds-collector' } } }
    ];
    const found = findConnectorAccesses(accesses, 'bridge-mira', NOW);
    // l2: bridge accesses are created without a type, so the core makes them `shared` (2.9.1)
    assert.deepEqual(found.map(f => [f.access.id, f.kind]), [['a2', 'cmc'], ['l1', 'legacy'], ['a1', 'cmc'], ['l2', 'legacy']]);
    assert.deepEqual(findConnectorAccesses(accesses, 'bridge-tempdrop', NOW), []);
  });
});

describe('[CONA] connectors: connector access', function () {
  const LEAF = 'sync-status-mira';

  const nowSeconds = () => Date.now() / 1000;
  const exactPerms = [{ streamId: LEAF, level: 'read' }];

  it('[CA01] refuses anything but exactly read on the leaf (core-injected entries ignored), expiring with time left', () => {
    const ok = { id: 'x', type: 'app', expires: NOW + CONNECTOR_ACCESS_EXPIRE_AFTER, permissions: [{ streamId: LEAF, level: 'read' }, { streamId: ':_system:account', level: 'none' }, { streamId: ':_audit:access-x', level: 'read' }, { feature: 'selfRevoke', setting: 'forbidden' }] };
    assert.equal(connectorAccessRefusal(ok, LEAF, NOW), null);
    assert.match(connectorAccessRefusal({ ...ok, type: 'shared' }, LEAF, NOW), /type is shared/);
    assert.equal(connectorAccessRefusal({ ...ok, expires: NOW - 1 }, LEAF, NOW), 'expired');
    assert.match(connectorAccessRefusal({ ...ok, permissions: [{ streamId: LEAF, level: 'manage' }] }, LEAF, NOW), /not exactly read/);
    assert.equal(connectorAccessRefusal({ ...ok, expires: null }, LEAF, NOW), 'never expires');
    assert.match(connectorAccessRefusal({ ...ok, expires: NOW + CONNECTOR_ACCESS_REUSE_MIN_SECONDS - 1 }, LEAF, NOW), /expires in less than/);
    assert.equal(connectorAccessRefusal({ ...ok, expires: NOW + CONNECTOR_ACCESS_REUSE_MIN_SECONDS }, LEAF, NOW), null);
  });

  it('[CA01b] an updated access (`<id>:<serial>`) still has its own audit stream, named by the base id, ignored', () => {
    const updated = { id: 'x:3', type: 'app', expires: NOW + CONNECTOR_ACCESS_EXPIRE_AFTER, permissions: [{ streamId: LEAF, level: 'read' }, { streamId: ':_system:account', level: 'none' }, { streamId: ':_audit:access-x', level: 'read' }] };
    assert.equal(connectorAccessRefusal(updated, LEAF, NOW), null);
    assert.match(connectorAccessRefusal({ ...updated, permissions: [...updated.permissions, { streamId: ':_audit:access-y', level: 'read' }] }, LEAF, NOW), /not exactly read/);
  });

  it('[CA02] reuses an exact access, never a broader one, and creates beside a refused one', async () => {
    const accesses = [
      { id: 'b', type: 'app', name: 'bridge-mira-connect', token: 'broad', permissions: [{ streamId: '*', level: 'manage' }] }
    ];
    const conn = fakeConnection((method, params) => {
      if (method === 'accesses.get') return { accesses };
      if (method === 'accesses.create') return { access: { id: 'n', name: params.name, token: 'fresh' } };
      throw new Error('unexpected ' + method);
    });
    const endpoint = await getOrCreateConnectorAccess(conn, 'bridge-mira', LEAF);
    assert.equal(endpoint, 'https://fresh@alice.core.test/');
    const create = conn.calls.find(c => c.method === 'accesses.create');
    assert.match(create.params.name, /^bridge-mira-connect-[0-9a-f]{4}$/);
    assert.deepEqual(create.params.permissions, exactPerms);

    accesses.push({ id: 'e', type: 'app', name: 'bridge-mira-connect-00ff', apiEndpoint: 'https://exact@alice.core.test/', expires: nowSeconds() + 3000, permissions: exactPerms });
    assert.equal(await getOrCreateConnectorAccess(conn, 'bridge-mira', LEAF), 'https://exact@alice.core.test/');
  });

  it('[CA03] a new access carries expireAfter (one hour), read with expired ones listed', async () => {
    assert.equal(CONNECTOR_ACCESS_EXPIRE_AFTER, 3600);
    const conn = fakeConnection((method, params) => {
      if (method === 'accesses.get') return { accesses: [] };
      if (method === 'accesses.create') return { access: { id: 'n', name: params.name, token: 'fresh' } };
      throw new Error('unexpected ' + method);
    });
    assert.equal(await getOrCreateConnectorAccess(conn, 'bridge-mira', LEAF), 'https://fresh@alice.core.test/');
    assert.deepEqual(conn.calls, [
      { method: 'accesses.get', params: { includeExpired: true } },
      { method: 'accesses.create', params: { type: 'app', name: 'bridge-mira-connect', permissions: exactPerms, expireAfter: CONNECTOR_ACCESS_EXPIRE_AFTER } }
    ]);
  });

  it('[CA04] deletes expired, never-expiring and near-end leftovers, then creates the expiring one under the freed name', async () => {
    const now = nowSeconds();
    const accesses = [
      { id: 'old', type: 'app', name: 'bridge-mira-connect', token: 'old', expires: now - 10, permissions: exactPerms },
      { id: 'legacy', type: 'app', name: 'bridge-mira-connect-1a2b', token: 'legacy', permissions: exactPerms },
      { id: 'ending', type: 'app', name: 'bridge-mira-connect-00ff', token: 'ending', expires: now + 60, permissions: exactPerms },
      { id: 'gone', type: 'app', name: 'bridge-mira-connect-dead', token: 'gone', expires: now - 10, permissions: [{ streamId: '*', level: 'manage' }] },
      // live and broader: not ours to remove
      { id: 'broad', type: 'app', name: 'bridge-mira-connect-cccc', token: 'broad', permissions: [{ streamId: '*', level: 'manage' }] }
    ];
    const conn = fakeConnection((method, params) => {
      if (method === 'accesses.get') return { accesses };
      if (method === 'accesses.delete') return { accessDeletion: { id: params.id } };
      if (method === 'accesses.create') return { access: { id: 'n', name: params.name, token: 'fresh' } };
      throw new Error('unexpected ' + method);
    });
    assert.equal(await getOrCreateConnectorAccess(conn, 'bridge-mira', LEAF), 'https://fresh@alice.core.test/');
    assert.deepEqual(conn.calls.filter(c => c.method === 'accesses.delete').map(c => c.params.id), ['old', 'legacy', 'ending', 'gone']);
    const create = conn.calls.find(c => c.method === 'accesses.create');
    assert.equal(create.params.name, 'bridge-mira-connect');
    assert.equal(create.params.expireAfter, CONNECTOR_ACCESS_EXPIRE_AFTER);
    assert.equal(conn.calls.at(-1).method, 'accesses.create');
  });

  it('[CA05] a leftover delete is best-effort: an unknown one is gone, a refused one keeps its name taken', async () => {
    const accesses = [
      { id: 'refused', type: 'app', name: 'bridge-mira-connect', permissions: exactPerms },
      { id: 'unknown', type: 'app', name: 'bridge-mira-connect-1a2b', permissions: exactPerms }
    ];
    const conn = fakeConnection((method, params) => {
      if (method === 'accesses.get') return { accesses };
      if (method === 'accesses.delete') return { error: { id: params.id === 'refused' ? 'forbidden' : 'unknown-resource' } };
      if (method === 'accesses.create') return { access: { id: 'n', name: params.name, token: 'fresh' } };
      throw new Error('unexpected ' + method);
    });
    assert.equal(await getOrCreateConnectorAccess(conn, 'bridge-mira', LEAF), 'https://fresh@alice.core.test/');
    const create = conn.calls.find(c => c.method === 'accesses.create');
    assert.deepEqual(conn.calls.filter(c => c.method === 'accesses.delete').map(c => c.params.id), ['refused', 'unknown']);
    // the refused one still holds the bare name
    assert.match(create.params.name, /^bridge-mira-connect-[0-9a-f]{4}$/);
  });

  it('[CA06] a valid expiring access is reused: nothing deleted, nothing created', async () => {
    const accesses = [
      { id: 'v', type: 'app', name: 'bridge-mira-connect', apiEndpoint: 'https://valid@alice.core.test/', expires: nowSeconds() + 3000, permissions: exactPerms }
    ];
    const conn = fakeConnection((method) => {
      if (method === 'accesses.get') return { accesses };
      throw new Error('unexpected ' + method);
    });
    assert.equal(await getOrCreateConnectorAccess(conn, 'bridge-mira', LEAF), 'https://valid@alice.core.test/');
    assert.deepEqual(conn.calls.map(c => c.method), ['accesses.get']);
  });
});

describe('[CONS] connectors: disconnected status', function () {
  const LEAF = 'sync-status-mira';

  it('[CS01] carries the schema fields only', () => {
    assert.deepEqual(disconnectedStatusContent(null), { status: 'disconnected' });
    assert.deepEqual(disconnectedStatusContent({ status: 'bogus', connectedAt: 1 }), { status: 'disconnected' });
    assert.deepEqual(disconnectedStatusContent({
      status: 'active',
      connectedAt: 1.5,
      lastRunAt: 2,
      lastSuccessAt: 3,
      syncedUntil: 4,
      stray: 'x',
      lastError: { class: 'upstream', code: 'Bad Code', at: 5 }
    }), { status: 'disconnected', connectedAt: 1, lastRunAt: 2, lastSuccessAt: 3, syncedUntil: 4, lastError: { class: 'upstream', at: 5 } });
  });

  it('[CS02] updates the latest event in place and trashes duplicates', async () => {
    const conn = fakeConnection((method) => {
      if (method === 'events.get') return { events: [{ id: 'e2', content: { status: 'active', connectedAt: 7 } }, { id: 'e1', content: {} }] };
      return {};
    });
    const content = await markConnectorDisconnected(conn, LEAF);
    assert.deepEqual(content, { status: 'disconnected', connectedAt: 7 });
    assert.deepEqual(conn.calls[0].params, { streams: [LEAF], types: [CONNECTOR_STATUS_TYPE], limit: 10 });
    assert.deepEqual(conn.calls[1], { method: 'events.update', params: { id: 'e2', update: { content } } });
    assert.deepEqual(conn.calls[2], { method: 'events.delete', params: { id: 'e1' } });
  });

  it('[CS03] creates the event when there is none, and throws on an API error', async () => {
    const conn = fakeConnection((method) => (method === 'events.get' ? { events: [] } : { event: { id: 'n' } }));
    await markConnectorDisconnected(conn, LEAF);
    assert.deepEqual(conn.calls[1], { method: 'events.create', params: { streamIds: [LEAF], type: CONNECTOR_STATUS_TYPE, content: { status: 'disconnected' } } });

    const failing = fakeConnection(() => ({ error: { id: 'forbidden' } }));
    await assert.rejects(markConnectorDisconnected(failing, LEAF), (e) => e.id === 'forbidden');
  });
});

describe('[CONH] connectors: hook executor', function () {
  const API_ENDPOINT = 'https://token-abc@alice.core.test/';
  const RETURN_URL = 'https://account.test/connect/return?nonce=abc';
  const miraHook = {
    initiate: { method: 'POST', url: 'https://bridge.test/mira/initiate', auth: 'ApiEndpoint ${apiEndpoint}', body: { returnUrl: '${returnUrl}', fixed: 1 }, openUrlField: 'openUrl' },
    open: { url: '${openUrl}', embed: false },
    resync: { initiate: { method: 'POST', url: 'https://bridge.test/mira/resync', auth: 'ApiEndpoint ${apiEndpoint}', body: { returnUrl: '${returnUrl}' } }, url: '${openUrl}', embed: false },
    disconnect: { method: 'POST', url: 'https://bridge.test/mira/revoke', auth: 'ApiEndpoint ${apiEndpoint}' }
  };
  const embedHook = { open: { url: 'https://files.test/cyclefem', embed: true, params: { apiEndpoint: '${apiEndpoint}', return: '${returnUrl}' } } };
  const ctx = (o = {}) => ({ apiEndpoint: API_ENDPOINT, returnUrl: RETURN_URL, mode: 'connect', embeddable: true, ...o });

  let realFetch;
  let fetched;
  function stubFetch (respond) {
    fetched = [];
    globalThis.fetch = async (url, init) => {
      fetched.push({ url, init });
      return respond(url, init);
    };
  }
  beforeEach(() => { realFetch = globalThis.fetch; });
  afterEach(() => { globalThis.fetch = realFetch; });

  it('[CH01] expand substitutes variables and names an unknown one', () => {
    assert.equal(expand('${a}/${b}', { a: 'x', b: 'y' }), 'x/y');
    assert.throws(() => expand('${nope}', {}), (e) => e instanceof UnresolvedVariableError && e.variable === 'nope');
  });

  it('[CH02] embeds with expanded params, or redirects when not embeddable', async () => {
    const embedded = await executeHook(embedHook, ctx());
    assert.equal(embedded.mode, 'iframe');
    assert.equal(embedded.allowedOrigin, 'https://files.test');
    assert.equal(new URL(embedded.finalUrl).searchParams.get('apiEndpoint'), API_ENDPOINT);
    assert.equal((await executeHook(embedHook, ctx({ embeddable: false }))).mode, 'redirect');
  });

  it('[CH03] runs initiate (auth + expanded body) and opens the returned URL', async () => {
    stubFetch(() => new Response(JSON.stringify({ openUrl: 'https://partner.test/oauth?x=1' }), { status: 200 }));
    const res = await executeHook(miraHook, ctx());
    assert.equal(fetched[0].url, 'https://bridge.test/mira/initiate');
    assert.equal(fetched[0].init.headers.Authorization, 'ApiEndpoint ' + API_ENDPOINT);
    assert.deepEqual(JSON.parse(fetched[0].init.body), { returnUrl: RETURN_URL, fixed: 1 });
    assert.equal(res.finalUrl, 'https://partner.test/oauth?x=1');
    assert.equal(res.mode, 'redirect');
  });

  it('[CH04] resync mode runs the resync initiate', async () => {
    stubFetch(() => new Response(JSON.stringify({ openUrl: 'https://partner.test/re' }), { status: 200 }));
    const res = await executeHook(miraHook, ctx({ mode: 'resync' }));
    assert.equal(fetched[0].url, 'https://bridge.test/mira/resync');
    assert.equal(res.finalUrl, 'https://partner.test/re');
  });

  it('[CH05] initiate failures are HookInitiateError', async () => {
    stubFetch(() => new Response('boom', { status: 500 }));
    await assert.rejects(executeHook(miraHook, ctx()), HookInitiateError);
    stubFetch(() => { throw new Error('connect refused'); });
    await assert.rejects(executeHook(miraHook, ctx()), (e) => e instanceof HookInitiateError && /connect refused/.test(e.reason));
    stubFetch(() => new Response(JSON.stringify({ other: 1 }), { status: 200 }));
    await assert.rejects(executeHook(miraHook, ctx()), /openUrl missing/);
  });

  it('[CH07] the URL to open is https only (http when allowed), never javascript: or data:, and the error never names the URL', async () => {
    for (const openUrl of ['javascript:alert(document.domain)', 'data:text/html,<script>1</script>', 'ftp://bridge.test/x']) {
      stubFetch(() => new Response(JSON.stringify({ openUrl }), { status: 200 }));
      await assert.rejects(executeHook(miraHook, ctx({ allowHttp: true })), (e) => e instanceof HookOpenUrlError && !e.message.includes(openUrl));
    }
    const httpHook = { open: { url: 'http://localhost:4000/connect', embed: true, params: { apiEndpoint: '${apiEndpoint}' } } };
    await assert.rejects(executeHook(httpHook, ctx()), (e) => e instanceof HookOpenUrlError && e.protocol === 'http:' && !e.message.includes('token-abc'));
    const allowed = await executeHook(httpHook, ctx({ allowHttp: true }));
    assert.equal(allowed.allowedOrigin, 'http://localhost:4000');
    stubFetch(() => new Response(JSON.stringify({ openUrl: 'not a url token-abc' }), { status: 200 }));
    await assert.rejects(executeHook(miraHook, ctx()), (e) => e instanceof HookOpenUrlError && e.protocol === 'none' && !e.message.includes('token-abc'));
  });

  it('[CH06] disconnect is best-effort: posts with auth, swallows HTTP and network errors, no-op without a step', async () => {
    stubFetch(() => new Response('', { status: 503 }));
    await executeDisconnect(miraHook, ctx());
    assert.equal(fetched[0].url, 'https://bridge.test/mira/revoke');
    assert.equal(fetched[0].init.method, 'POST');
    assert.equal(fetched[0].init.headers.Authorization, 'ApiEndpoint ' + API_ENDPOINT);
    stubFetch(() => { throw new Error('down'); });
    await executeDisconnect(miraHook, ctx());
    stubFetch(() => { throw new Error('must not be called'); });
    await executeDisconnect(embedHook, ctx());
    assert.equal(fetched.length, 0);
  });

  it('[CH08] userApiUrlOf: the account URL without the token (subdomain and dnsLess), query and hash dropped, trailing slash', () => {
    assert.equal(userApiUrlOf(API_ENDPOINT), 'https://alice.core.test/');
    assert.equal(userApiUrlOf('https://alice.core.test/'), 'https://alice.core.test/');
    assert.equal(userApiUrlOf('https://tok@alice.api.datasafe.dev'), 'https://alice.api.datasafe.dev/');
    assert.equal(userApiUrlOf('https://ckabc123@demo.datasafe.dev/alice/'), 'https://demo.datasafe.dev/alice/');
    assert.equal(userApiUrlOf('https://ckabc123@demo.datasafe.dev/alice'), 'https://demo.datasafe.dev/alice/');
    assert.equal(userApiUrlOf('https://tok@alice.core.test:8443/?auth=tok#frag'), 'https://alice.core.test:8443/');
    // tokens with the odd characters Pryv allows in a token, a `:` (read as a password) and an `@` (two `@`)
    for (const token of ["c!$&'()*+,;=._~-x", 'tok:secret', 'to@ken']) {
      const out = userApiUrlOf(`https://${token}@alice.core.test/`);
      assert.equal(out, 'https://alice.core.test/', token);
      assert.ok(!out.includes('tok') && !out.includes('secret') && !out.includes('@'), token);
    }
  });

  it('[CH09] userApiUrlOf refuses what is not an http(s) URL, or reads another host, without naming the input', () => {
    const cases = [
      ['not a url token-abc', 'token-abc'],
      ['javascript:token-abc', 'token-abc'],
      ['https://evil.test/token-abc@alice.core.test/', 'token-abc'],
      ['https://evil.test?token-abc@alice.core.test/', 'token-abc'],
      ['https://evil.test#token-abc@alice.core.test/', 'token-abc'],
      // scheme-less: the token parses as the scheme, and must not reach the message
      ['secrettoken:pw@alice.core.test/', 'secrettoken'],
      // an `@` left in the path once the user info is cleared: another parser reads alice.core.test as the host
      ['https://tok@evil.test/x@alice.core.test/', 'evil'],
      ['https://tok@evil.test\\@alice.core.test/', 'evil']
    ];
    for (const [bad, secret] of cases) {
      assert.throws(() => userApiUrlOf(bad), (e) => e instanceof TypeError && e.message.startsWith('userApiUrlOf: ') && !e.message.includes(secret), bad);
    }
  });

  it('[CH14] userApiUrlOf pins: the parser resolves `..`, drops a default port, writes an IDN host in punycode', () => {
    assert.equal(userApiUrlOf('https://tok@demo.datasafe.dev/alice/../bob/'), 'https://demo.datasafe.dev/bob/');
    assert.equal(userApiUrlOf('https://tok@demo.datasafe.dev/alice/%2e%2e/bob'), 'https://demo.datasafe.dev/bob/');
    assert.equal(userApiUrlOf('https://tok@alice.core.test:443/'), 'https://alice.core.test/');
    assert.equal(userApiUrlOf('http://tok@alice.core.test:80/'), 'http://alice.core.test/');
    assert.equal(userApiUrlOf('https://tok@alice.core.test:4443/'), 'https://alice.core.test:4443/');
    assert.equal(userApiUrlOf('https://tok@bücher.example/'), 'https://xn--bcher-kva.example/');
  });

  it('[CH15] hookVars: the library variable set for apps that expand a template themselves; extra cannot override it', () => {
    assert.deepEqual(hookVars(API_ENDPOINT, { returnUrl: RETURN_URL }),
      { returnUrl: RETURN_URL, apiEndpoint: API_ENDPOINT, userApiUrl: 'https://alice.core.test/' });
    assert.deepEqual(hookVars(API_ENDPOINT, { apiEndpoint: 'x', userApiUrl: 'https://evil.test/' }),
      { apiEndpoint: API_ENDPOINT, userApiUrl: 'https://alice.core.test/' });
    assert.deepEqual(hookVars('not a url', { userApiUrl: 'https://evil.test/' }), { apiEndpoint: 'not a url' });
    assert.equal(expand('${userApiUrl}ehr/lastSync', hookVars('https://tok@demo.datasafe.dev/alice')), 'https://demo.datasafe.dev/alice/ehr/lastSync');
    assert.equal(hdsLib.appTemplates.hookVars, hookVars);
  });

  it('[CH16] expand reads own variables only, never a prototype member', () => {
    for (const name of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf']) {
      assert.throws(() => expand('${' + name + '}', {}), (e) => e instanceof UnresolvedVariableError && e.variable === name, name);
      assert.throws(() => expand('${' + name + '}', hookVars(API_ENDPOINT)), UnresolvedVariableError, name);
    }
    assert.equal(expand('${constructor}', { constructor: 'own' }), 'own');
    // a non-string own value is not coerced (the declared type is Record<string, string>)
    for (const value of [5, null, { a: 1 }, ['x'], true]) {
      assert.throws(() => expand('${v}', { v: value }), (e) => e instanceof UnresolvedVariableError && e.variable === 'v', JSON.stringify(value));
    }
  });

  it('[CH10] ${userApiUrl} is expanded in initiate url, auth and body, the open params, and disconnect; unresolved only when used with an unusable apiEndpoint', async () => {
    const hook = {
      initiate: { url: '${userApiUrl}adapter/ehr/initiate', auth: 'ApiEndpoint ${apiEndpoint}', body: { base: '${userApiUrl}' } },
      open: { url: '${openUrl}', params: { account: '${userApiUrl}' } },
      disconnect: { url: '${userApiUrl}adapter/ehr/revoke', auth: 'Bearer ${userApiUrl}' }
    };
    stubFetch(() => new Response(JSON.stringify({ openUrl: 'https://auth-us.test/adapter/ehr/pick' }), { status: 200 }));
    const res = await executeHook(hook, ctx({ apiEndpoint: 'https://tok@demo.datasafe.dev/alice/' }));
    assert.equal(fetched[0].url, 'https://demo.datasafe.dev/alice/adapter/ehr/initiate');
    assert.equal(fetched[0].init.headers.Authorization, 'ApiEndpoint https://tok@demo.datasafe.dev/alice/');
    assert.deepEqual(JSON.parse(fetched[0].init.body), { base: 'https://demo.datasafe.dev/alice/' });
    assert.equal(new URL(res.finalUrl).searchParams.get('account'), 'https://demo.datasafe.dev/alice/');
    stubFetch(() => new Response(JSON.stringify({ revoked: true }), { status: 200 }));
    await executeDisconnect(hook, ctx());
    assert.equal(fetched[0].url, 'https://alice.core.test/adapter/ehr/revoke');
    assert.equal(fetched[0].init.headers.Authorization, 'Bearer https://alice.core.test/');
    // an apiEndpoint that gives no userApiUrl: unresolved where used, untouched elsewhere
    stubFetch(() => { throw new Error('must not be called'); });
    await assert.rejects(executeHook(hook, ctx({ apiEndpoint: 'https://evil.test/x@alice.core.test/' })),
      (e) => e instanceof UnresolvedVariableError && e.variable === 'userApiUrl' && !e.message.includes('evil'));
    assert.equal((await executeHook(embedHook, ctx({ apiEndpoint: 'not a url' }))).mode, 'iframe');
  });

  it('[CH11] the hookUserApiUrl capability is advertised, from the package entry too', () => {
    assert.equal(HOOK_CAPABILITIES.hookUserApiUrl, true);
    assert.ok(Object.isFrozen(HOOK_CAPABILITIES));
    assert.equal(hdsLib.appTemplates.HOOK_CAPABILITIES.hookUserApiUrl, true);
    assert.equal(hdsLib.appTemplates.userApiUrlOf(API_ENDPOINT), 'https://alice.core.test/');
  });

  it('[CH12] a non-OK initiate keeps the server error id (bridge errorObject.id, core error.id, code) and the status, never the message', async () => {
    const cases = [
      [400, { error: 'Region Unknown For This Patient', errorObject: { id: 'ehr-region-unknown' } }, 'ehr-region-unknown'],
      [421, { error: { id: 'wrong-core', message: 'Wrong Core Message' } }, 'wrong-core'],
      [503, { error: { id: 'api-unavailable', message: 'Down For Maintenance' } }, 'api-unavailable'],
      [400, { error: 'Registry Invalid Message', code: 'ehr-registry-invalid' }, 'ehr-registry-invalid'],
      [400, { error: 'lowercase-message', errorObject: { id: 'Not An Id!' } }, undefined],
      [400, { errorObject: { id: 'a'.repeat(65) } }, undefined],
      [500, 'Internal Server Error Page', undefined]
    ];
    for (const [status, body, code] of cases) {
      stubFetch(() => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));
      await assert.rejects(executeHook(miraHook, ctx()), (e) => {
        assert.ok(e instanceof HookInitiateError);
        assert.equal(e.status, status);
        assert.equal(e.code, code, JSON.stringify(body));
        assert.ok(!/Message|Maintenance|Unknown|Page/.test(e.message), e.message);
        return true;
      });
    }
    stubFetch(() => { throw new TypeError('Failed to fetch'); });
    await assert.rejects(executeHook(miraHook, ctx()), (e) => e instanceof HookInitiateError && e.code === 'network' && e.code === HOOK_NETWORK_ERROR_CODE && e.status === undefined);
  });

  it('[CH13] executeDisconnect returns what the partner answered (revoked, error id, status) and never throws', async () => {
    stubFetch(() => new Response(JSON.stringify({ revoked: true, connections: 1 }), { status: 200 }));
    assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: true, status: 200, revoked: true });
    stubFetch(() => new Response(JSON.stringify({ revoked: false, error: 'ehr-revocation-pending', connections: 1, failed: 1 }), { status: 200 }));
    assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: true, status: 200, revoked: false, code: 'ehr-revocation-pending' });
    stubFetch(() => new Response('', { status: 200 }));
    assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: true, status: 200 });
    stubFetch(() => new Response(JSON.stringify({ error: 'internal', errorObject: { id: 'credential-delete-failed' } }), { status: 400 }));
    assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: false, status: 400, code: 'credential-delete-failed' });
    // on an error answer, a bare `error` string is a message, not an id
    stubFetch(() => new Response(JSON.stringify({ error: 'internal' }), { status: 500 }));
    assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: false, status: 500 });
    stubFetch(() => new Response(JSON.stringify({ error: { id: 'wrong-core', message: 'x' } }), { status: 421 }));
    assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: false, status: 421, code: 'wrong-core' });
    stubFetch(() => { throw new TypeError('Failed to fetch'); });
    assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: false, code: 'network' });
    stubFetch(() => { throw new Error('must not be called'); });
    assert.deepEqual(await executeDisconnect(embedHook, ctx()), { ok: true });
    assert.deepEqual(await executeDisconnect({ ...miraHook, disconnect: { url: '${nope}' } }, ctx()), { ok: false, code: 'unresolved-variable' });
    assert.equal(fetched.length, 0);
  });

  it('[CH24] executeDisconnect passes the answer\'s `unrevoked` only when it is a whole number > 0', async () => {
    stubFetch(() => new Response(JSON.stringify({ revoked: true, connections: 2, unrevoked: 1 }), { status: 200 }));
    assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: true, status: 200, revoked: true, unrevoked: 1 });
    stubFetch(() => new Response(JSON.stringify({ revoked: false, error: 'ehr-revocation-pending', held: 1, unrevoked: 2 }), { status: 200 }));
    assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: true, status: 200, revoked: false, code: 'ehr-revocation-pending', unrevoked: 2 });
    for (const unrevoked of [0, -1, 1.5, '1', null, true, 1e300, Number.MAX_SAFE_INTEGER + 2]) {
      stubFetch(() => new Response(JSON.stringify({ revoked: true, unrevoked }), { status: 200 }));
      assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: true, status: 200, revoked: true }, String(unrevoked));
    }
  });

  it('[CH17] an error id: errorObject.id, then error.id, then code (initiate and disconnect)', async () => {
    const all = { errorObject: { id: 'from-bridge' }, error: { id: 'from-core' }, code: 'from-code' };
    const noBridge = { error: { id: 'from-core' }, code: 'from-code' };
    for (const [body, code] of [[all, 'from-bridge'], [noBridge, 'from-core'], [{ code: 'from-code', error: 'msg' }, 'from-code']]) {
      stubFetch(() => new Response(JSON.stringify(body), { status: 400 }));
      await assert.rejects(executeHook(miraHook, ctx()), (e) => e.code === code);
      assert.equal((await executeDisconnect(miraHook, ctx())).code, code);
    }
    // a 2xx disconnect: the structured ids still come before a bare `error` id
    stubFetch(() => new Response(JSON.stringify({ revoked: false, error: 'bare-id', code: 'from-code' }), { status: 200 }));
    assert.equal((await executeDisconnect(miraHook, ctx())).code, 'from-code');
  });

  it('[CH18] executeDisconnect is bounded in time, request and answer body, and still never throws', async function () {
    this.timeout(5000);
    assert.equal(DISCONNECT_TIMEOUT_MS, 30_000);
    const onAbort = (signal, fail) => {
      assert.ok(signal instanceof AbortSignal, 'the request carries a signal');
      if (signal.aborted) fail(signal.reason);
      signal.addEventListener('abort', () => fail(signal.reason));
    };
    // a request that never answers (as fetch does, it rejects when its signal aborts)
    stubFetch((_url, init) => new Promise((_resolve, reject) => onAbort(init.signal, reject)));
    let t0 = Date.now();
    assert.deepEqual(await executeDisconnect(miraHook, ctx({ timeoutMs: 50 })), { ok: false, code: 'network' });
    assert.ok(Date.now() - t0 < 2000);
    // an answer whose body stalls (as fetch does, the body errors when its signal aborts): unread, so no answer
    stubFetch((_url, init) => new Response(new ReadableStream({ start (c) { c.enqueue(new TextEncoder().encode('{"revoked":')); onAbort(init.signal, (r) => c.error(r)); } }), { status: 200 }));
    t0 = Date.now();
    assert.deepEqual(await executeDisconnect(miraHook, ctx({ timeoutMs: 50 })), { ok: false, status: 200, code: 'network' });
    assert.ok(Date.now() - t0 < 2000);
  });

  it('[CH20] executeDisconnect never throws on an odd timeoutMs (default unless a finite number > 0, rounded, capped) nor without AbortSignal.timeout', async function () {
    this.timeout(5000);
    const realSetTimeout = globalThis.setTimeout;
    const delays = [];
    globalThis.setTimeout = (fn, ms, ...rest) => { delays.push(ms); return realSetTimeout(fn, ms, ...rest); };
    try {
      stubFetch(() => new Response(JSON.stringify({ revoked: true }), { status: 200 }));
      for (const [timeoutMs, expected] of [[-1, 30_000], [0, 30_000], [NaN, 30_000], [Infinity, 30_000], ['50', 30_000], [1.5, 2], [0.2, 1], [1e12, 120_000], [undefined, 30_000]]) {
        delays.length = 0;
        assert.deepEqual(await executeDisconnect(miraHook, ctx({ timeoutMs })), { ok: true, status: 200, revoked: true }, String(timeoutMs));
        assert.deepEqual(delays, [expected], String(timeoutMs));
      }
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    // an older WebView without AbortSignal.timeout: still bounded
    const realTimeout = AbortSignal.timeout;
    try {
      AbortSignal.timeout = undefined;
      stubFetch((_url, init) => new Promise((_resolve, reject) => {
        assert.ok(init.signal instanceof AbortSignal);
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      }));
      assert.deepEqual(await executeDisconnect(miraHook, ctx({ timeoutMs: 50 })), { ok: false, code: 'network' });
    } finally {
      AbortSignal.timeout = realTimeout;
    }
    // neither AbortController: no signal, still answers
    const realController = globalThis.AbortController;
    try {
      globalThis.AbortController = undefined;
      stubFetch(() => new Response(JSON.stringify({ revoked: true }), { status: 200 }));
      assert.deepEqual(await executeDisconnect(miraHook, ctx({ timeoutMs: 50 })), { ok: true, status: 200, revoked: true });
      assert.equal(fetched[0].init.signal, undefined);
    } finally {
      globalThis.AbortController = realController;
    }
  });

  it('[CH21] executeDisconnect: a body that cannot be read is no answer; an empty or non-JSON body read in full is no body', async () => {
    const unreadable = { ok: true, status: 200, text: async () => { throw new TypeError('terminated'); }, json: async () => { throw new TypeError('terminated'); } };
    stubFetch(() => unreadable);
    assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: false, status: 200, code: 'network' });
    stubFetch(() => new Response('', { status: 200 }));
    assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: true, status: 200 });
    stubFetch(() => new Response('OK, revoked', { status: 200 }));
    assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: true, status: 200 });
    stubFetch(() => new Response('<html>bad gateway</html>', { status: 502 }));
    assert.deepEqual(await executeDisconnect(miraHook, ctx()), { ok: false, status: 502 });
  });

  it('[CH22] the body is expanded at any depth, arrays included; other leaves unchanged; the hook is not modified', async () => {
    const body = {
      top: '${returnUrl}',
      nested: { a: { b: '${apiEndpoint}', n: 2, ok: true, none: null } },
      list: ['${userApiUrl}', 7, { deep: ['x-${returnUrl}'] }, [['${returnUrl}']]],
      empty: {},
      emptyList: []
    };
    const before = JSON.stringify(body);
    const hook = { initiate: { url: 'https://bridge.test/i', body }, open: { url: '${openUrl}' }, disconnect: { url: 'https://bridge.test/r', body } };
    const expected = {
      top: RETURN_URL,
      nested: { a: { b: API_ENDPOINT, n: 2, ok: true, none: null } },
      list: ['https://alice.core.test/', 7, { deep: ['x-' + RETURN_URL] }, [[RETURN_URL]]],
      empty: {},
      emptyList: []
    };
    stubFetch(() => new Response(JSON.stringify({ openUrl: 'https://partner.test/o' }), { status: 200 }));
    await executeHook(hook, ctx());
    assert.deepEqual(JSON.parse(fetched[0].init.body), expected);
    stubFetch(() => new Response(JSON.stringify({ revoked: true }), { status: 200 }));
    await executeDisconnect(hook, ctx());
    assert.deepEqual(JSON.parse(fetched[0].init.body), expected);
    assert.equal(JSON.stringify(body), before);
  });

  it('[CH23] a nested unresolved variable is refused before any request; a nested `__proto__` key stays data', async () => {
    stubFetch(() => { throw new Error('must not be called'); });
    const hook = { initiate: { url: 'https://bridge.test/i', body: { a: [{ b: '${nope}' }] } }, open: { url: '${openUrl}' } };
    await assert.rejects(executeHook(hook, ctx()), (e) => e instanceof UnresolvedVariableError && e.variable === 'nope');
    assert.equal(fetched.length, 0);
    const disconnect = await executeDisconnect({ open: { url: 'https://x.test' }, disconnect: { url: 'https://bridge.test/r', body: { a: { b: ['${nope}'] } } } }, ctx());
    assert.deepEqual(disconnect, { ok: false, code: 'unresolved-variable' });
    assert.equal(fetched.length, 0);
    stubFetch(() => new Response(JSON.stringify({ revoked: true }), { status: 200 }));
    const protoBody = JSON.parse('{"a":{"__proto__":{"x":"${returnUrl}"}}}');
    await executeDisconnect({ open: { url: 'https://x.test' }, disconnect: { url: 'https://bridge.test/r', body: protoBody } }, ctx());
    assert.equal(fetched[0].init.body, '{"a":{"__proto__":{"x":"' + RETURN_URL + '"}}}');
  });
});

describe('[CONO] connectors: offer streams', function () {
  const model = {
    data: {
      body: { name: 'Body', parentId: null },
      'body-temperature': { name: 'Temperature', parentId: 'body' },
      'body-temperature-basal': { name: 'Basal', parentId: 'body-temperature' },
      'sync-status': { name: 'Sync status', parentId: null },
      'sync-status-mira': { name: 'Mira', parentId: 'sync-status' }
    },
    getDataById (id) { return this.data[id] ?? null; },
    getParentsIds (id) {
      const out = [];
      let p = this.data[id]?.parentId;
      while (p != null) { out.unshift(p); p = this.data[p]?.parentId; }
      return out;
    }
  };

  it('[CO01] creates ancestors first, keeps granted unknown roots, skips system streams', () => {
    const streams = offerStreamsToCreate([
      { streamId: 'body-temperature-basal' },
      { streamId: 'sync-status-mira' },
      { streamId: 'bridge-mira' },
      { streamId: ':_cmc:apps:hds-patient' }
    ], model);
    assert.deepEqual(streams.map(s => s.id), ['body', 'body-temperature', 'body-temperature-basal', 'sync-status', 'sync-status-mira', 'bridge-mira']);
    const calls = offerStreamsToApiCalls(streams);
    assert.deepEqual(calls[0], { method: 'streams.create', params: { id: 'body', name: 'Body' } });
    assert.deepEqual(calls[1].params, { id: 'body-temperature', name: 'Temperature', parentId: 'body' });
  });

  it('[CO02] puts an app tree under its base: the HDS Reader grant gives hds-reader/ with its three streams', () => {
    const streams = offerStreamsToCreate([
      { streamId: 'hds-reader-inbox', level: 'read', defaultName: 'Reader inbox' },
      { streamId: 'hds-reader-dialogue', level: 'contribute' },
      { streamId: 'hds-reader-app', level: 'contribute', defaultName: 'Reader app' }
    ], model);
    assert.deepEqual(streams, [
      { id: 'hds-reader', name: 'hds-reader' },
      { id: 'hds-reader-inbox', name: 'Reader inbox', parentId: 'hds-reader' },
      { id: 'hds-reader-dialogue', name: 'hds-reader-dialogue', parentId: 'hds-reader' },
      { id: 'hds-reader-app', name: 'Reader app', parentId: 'hds-reader' }
    ]);
  });

  it('[CO04] an offered share child goes under document-shares, named by its id, whatever defaultName says', () => {
    assert.deepEqual(offerStreamsToCreate([
      { streamId: 'share-rrrrrrrrrrrr', level: 'contribute', defaultName: 'Clinic X' },
      { streamId: 'share-ssssssssssss', level: 'read' },
      { streamId: 'share-notone' }
    ], model), [
      { id: 'document-shares', name: model.getDataById('document-shares', false)?.name ?? 'Shared documents' },
      { id: 'share-rrrrrrrrrrrr', name: 'share-rrrrrrrrrrrr', parentId: 'document-shares' },
      { id: 'share-ssssssssssss', name: 'share-ssssssssssss', parentId: 'document-shares' },
      { id: 'share-notone', name: 'share-notone' }
    ]);
  });

  it('[CO03] the app-tree rule needs an unknown {base}-app, never moves model streams, and leaves other roots alone', () => {
    // no `-app` granted: unknown roots stay at the root (bridge-mira)
    assert.deepEqual(offerStreamsToCreate([{ streamId: 'bridge-mira' }, { streamId: 'bridge-mira-x' }], model).map(s => s.parentId), [undefined, undefined]);
    // a base the model knows is never a base: `body-app` does not put `body-x` under the clinical `body`
    const known = offerStreamsToCreate([{ streamId: 'body-app' }, { streamId: 'body-x' }], model);
    assert.deepEqual(known.map(s => [s.id, s.parentId]), [['body-app', undefined], ['body-x', undefined]]);
    // a granted base stays granted at the root; a model stream with the prefix keeps its model parent
    const granted = offerStreamsToCreate([{ streamId: 'sync-status-mira' }, { streamId: 'sync-app' }, { streamId: 'sync', defaultName: 'Sync' }], model);
    assert.deepEqual(granted.map(s => [s.id, s.parentId]), [['sync-status', undefined], ['sync-status-mira', 'sync-status'], ['sync', undefined], ['sync-app', 'sync']]);
    // the base, added ahead of its `-app` stream, keeps its own name once granted
    assert.equal(granted.find(s => s.id === 'sync').name, 'Sync');
  });
});
