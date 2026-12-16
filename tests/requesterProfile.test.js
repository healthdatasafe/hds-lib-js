import { assert } from './test-utils/deps-node.js';
import { appDescription, HDSProfile, pryv } from '../ts/index.ts';
import { createUser, init as initPryvService } from './test-utils/pryvService.js';

const { profileEndpointOf, readRequesterProfile, mirrorRequesterMetaOnAcceptEvent, ensureProfileShare, _resetRequesterProfileReads, MAX_PROFILE_PICTURE_BYTES } = appDescription;

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const EP = 'https://tok@acme.demo.datasafe.dev/';
const CP = { username: 'acme', host: 'demo.datasafe.dev' };

const SHARE_PERMS = [{ streamId: 'profile-display-name', level: 'read' }, { streamId: 'profile-avatar', level: 'read' }];

/** A pryv stand-in: one fake account per endpoint */
function fakePryv (accounts) {
  return {
    Connection: class {
      constructor (endpoint) { this.endpoint = endpoint; this.account = accounts[endpoint]; }
      async accessInfo () {
        if (!this.account) throw new Error('unreachable');
        return { ...(this.account.id ? { id: this.account.id } : {}), user: { username: this.account.username }, type: this.account.type ?? 'shared', permissions: this.account.permissions ?? SHARE_PERMS };
      }

      async apiOne (method) { if (method !== 'events.get') throw new Error(method); return this.account.events; }
    }
  };
}

describe('[RQPF] requester profile (plan 147)', function () {
  beforeEach(() => _resetRequesterProfileReads());

  it('[RQPF1] profileEndpointOf: an https endpoint with a token, nothing else', () => {
    assert.equal(profileEndpointOf({ hdsProfile: { apiEndpoint: EP } }), EP);
    for (const bad of ['http://tok@a.b/', 'https://a.b/', 'https://tok@a.b/?x=1', 'https://tok@a.b/#f', 'https://u:p@a.b/', 42, null]) {
      assert.equal(profileEndpointOf({ hdsProfile: { apiEndpoint: bad } }), null, String(bad));
    }
    assert.equal(profileEndpointOf(null), null);
  });

  it('[RQPF2] reads the name and a raster data-URL picture of the bound requester', async () => {
    const deps = {
      pryv: fakePryv({
        [EP]: {
          username: 'acme',
          events: [
            { type: 'contact/display-name', streamIds: ['profile-display-name'], content: ' Acme​ Clinic ' },
            { type: 'picture/base64', streamIds: ['profile-avatar'], content: 'data:image/png;base64,' + PNG_B64 }
          ]
        }
      })
    };
    const p = await readRequesterProfile(EP, CP, deps);
    assert.deepEqual(p, { displayName: 'Acme Clinic', pictureUrl: 'data:image/png;base64,' + PNG_B64 });
  });

  it('[RQPF2b] an access updated in place (`<base>:<serial>`, open-pryv.io rc.108) keeps its own audit stream `:_audit:access-<base>`', async () => {
    const name = [{ type: 'contact/display-name', streamIds: ['profile-display-name'], content: 'Acme' }];
    const own = { id: 'cabc:3', username: 'acme', events: name, permissions: [...SHARE_PERMS, { streamId: ':_audit:access-cabc', level: 'read' }] };
    assert.deepEqual(await readRequesterProfile(EP, CP, { pryv: fakePryv({ [EP]: own }) }), { displayName: 'Acme', pictureUrl: null });
    _resetRequesterProfileReads();
    const other = { ...own, permissions: [...SHARE_PERMS, { streamId: ':_audit:access-cxyz', level: 'read' }] };
    assert.equal(await readRequesterProfile(EP, CP, { pryv: fakePryv({ [EP]: other }) }), null);
  });

  it('[RQPF3] binding: another host, or an access-info naming another account, reads nothing', async () => {
    const other = 'https://tok@evil.example.com/';
    const deps = {
      pryv: fakePryv({
        [other]: { username: 'acme', events: [{ type: 'contact/display-name', streamIds: ['profile-display-name'], content: 'Acme' }] },
        [EP]: { username: 'mallory', events: [{ type: 'contact/display-name', streamIds: ['profile-display-name'], content: 'Acme' }] }
      })
    };
    assert.equal(await readRequesterProfile(other, CP, deps), null);
    assert.equal(await readRequesterProfile(EP, CP, deps), null);
    const name = [{ type: 'contact/display-name', streamIds: ['profile-display-name'], content: 'Acme' }];
    for (const wider of [{ type: 'app' }, { permissions: [...SHARE_PERMS, { streamId: 'profile', level: 'read' }] }, { permissions: [{ streamId: '*', level: 'read' }] },
      { permissions: [...SHARE_PERMS, { feature: 'forcedStreams', streams: ['diary'] }] }]) {
      _resetRequesterProfileReads();
      assert.equal(await readRequesterProfile(EP, CP, { pryv: fakePryv({ [EP]: { username: 'acme', events: name, ...wider } }) }), null, JSON.stringify(wider));
    }
  });

  it('[RQPF4] pictures: SVG, oversized or non-raster are refused, the name kept', async () => {
    const big = 'data:image/png;base64,' + 'A'.repeat(Math.ceil(MAX_PROFILE_PICTURE_BYTES * 4 / 3) + 8);
    for (const picture of [
      { type: 'picture/base64', streamIds: ['profile-avatar'], content: 'data:image/svg+xml;base64,PHN2Zy8+' },
      { type: 'picture/base64', streamIds: ['profile-avatar'], content: big },
      { type: 'picture/attached', streamIds: ['profile-avatar'], attachments: [{ id: 'a', type: 'image/svg+xml', size: 10, fileName: 'x.svg' }] },
      { type: 'picture/attached', streamIds: ['profile-avatar'], attachments: [{ id: 'a', type: 'image/png', size: MAX_PROFILE_PICTURE_BYTES + 1, fileName: 'x.png' }] }
    ]) {
      _resetRequesterProfileReads();
      const deps = { pryv: fakePryv({ [EP]: { username: 'acme', events: [{ type: 'contact/display-name', streamIds: ['profile-display-name'], content: 'Acme' }, picture] } }) };
      assert.deepEqual(await readRequesterProfile(EP, CP, deps), { displayName: 'Acme', pictureUrl: null });
    }
  });

  it('[RQPF5] an unreachable endpoint is null, never a throw, and is read once per session', async () => {
    let calls = 0;
    const deps = { pryv: { Connection: class { constructor () { calls++; } async accessInfo () { throw new Error('down'); } } } };
    assert.equal(await readRequesterProfile(EP, CP, deps), null);
    assert.equal(await readRequesterProfile(EP, CP, deps), null);
    assert.equal(calls, 1);
  });

  it('[RQPF6] mirror: hdsProfile is kept, beside requesterName or hdsApp, only once bound; nothing to keep writes nothing', async () => {
    const writes = [];
    const conn = { apiOne: async (method, params) => { if (method === 'events.getOne') return { content: { a: 1 } }; writes.push(params); return {}; } };
    const bound = { profileBound: true };
    assert.equal(await mirrorRequesterMetaOnAcceptEvent(conn, 'e1', { displayName: 'Dr X', hdsProfile: { apiEndpoint: EP } }, bound), true);
    assert.deepEqual(writes.pop().update.content, { a: 1, requesterName: 'Dr X', hdsProfile: { apiEndpoint: EP } });
    assert.equal(await mirrorRequesterMetaOnAcceptEvent(conn, 'e1', { displayName: 'Dr X', hdsProfile: { apiEndpoint: EP } }), true);
    assert.deepEqual(writes.pop().update.content, { a: 1, requesterName: 'Dr X' }, 'not bound: no hdsProfile');
    assert.equal(await mirrorRequesterMetaOnAcceptEvent(conn, 'e1', { hdsApp: { manifest: 'nope' }, hdsProfile: { apiEndpoint: EP } }, bound), true);
    assert.deepEqual(writes.pop().update.content, { a: 1, hdsProfile: { apiEndpoint: EP } });
    assert.equal(await mirrorRequesterMetaOnAcceptEvent(conn, 'e1', { hdsApp: { manifest: 'nope' } }, bound), false);
    assert.equal(writes.length, 0);
  });

  /** A requester connection stand-in: `accesses.create` answers with `inherit` appended, as the core does */
  function minter ({ existing = [], inherit = [], info = null, createError = null } = {}) {
    const calls = [];
    const conn = {
      apiOne: async (method, params) => {
        calls.push([method, params]);
        if (method === 'accesses.get') return existing;
        if (method === 'accesses.create') {
          if (createError) throw Object.assign(new Error(createError), { id: createError });
          return { id: 'acc-new', type: 'shared', name: params.name, apiEndpoint: 'https://new@acme.demo.datasafe.dev/', permissions: [...params.permissions, ...inherit] };
        }
        return {};
      }
    };
    if (info) conn.accessInfo = async () => info;
    return { conn, calls, of: (m) => calls.filter(([c]) => c === m) };
  }
  const FORCED = { feature: 'forcedStreams', streams: ['diary'] };

  it('[RQPF7] B-2026-12-09-3: a share that comes back with inherited entries (forced streams, a forbidden restriction) is deleted and it throws', async () => {
    for (const inherit of [[FORCED], [{ feature: 'webhooks', setting: 'forbidden' }]]) {
      const m = minter({ inherit });
      await assert.rejects(ensureProfileShare(m.conn), new RegExp(inherit[0].feature));
      assert.deepEqual(m.of('accesses.delete'), [['accesses.delete', { id: 'acc-new' }]]);
    }
  });

  it('[RQPF8] a minter whose access-info passes entries on is refused before anything is created', async () => {
    const m = minter({ info: { type: 'app', permissions: [{ streamId: '*', level: 'read' }, FORCED] } });
    await assert.rejects(ensureProfileShare(m.conn), /forcedStreams/);
    assert.equal(m.calls.length, 0);
  });

  it('[RQPF9] a stale same-name share every reader refuses is deleted first, then a good one is minted; a name held by an unseen share says so', async () => {
    const stale = { id: 'acc-old', type: 'shared', name: 'hds-requester-profile', apiEndpoint: 'https://old@acme.demo.datasafe.dev/', permissions: [...SHARE_PERMS, FORCED] };
    const m = minter({ existing: [stale] });
    assert.equal(await ensureProfileShare(m.conn), 'https://new@acme.demo.datasafe.dev/');
    const order = m.calls.filter(([c]) => c.startsWith('accesses.')).map(([c, p]) => c === 'accesses.delete' ? 'delete:' + p.id : c);
    assert.deepEqual(order, ['accesses.get', 'delete:acc-old', 'accesses.create']);
    await assert.rejects(ensureProfileShare(minter({ createError: 'item-already-exists' }).conn), /another access/);
  });

  describe('[RQPF-D] on demo', function () {
    this.timeout(30000);
    it('[RQPF-D1] ensureProfileShare mints once and reuses; the person reads name and picture through it', async () => {
      await initPryvService();
      const user = await createUser();
      const conn = new pryv.Connection(user.apiEndpoint);
      await HDSProfile.hookToConnection(conn);
      await HDSProfile.set('displayName', 'Probe Group');
      const png = Uint8Array.from(atob(PNG_B64), c => c.charCodeAt(0));
      await HDSProfile.setAvatarFromFile(new Blob([png], { type: 'image/png' }), 'avatar.png');
      HDSProfile.unhook();
      const ep1 = await ensureProfileShare(conn);
      const ep2 = await ensureProfileShare(conn);
      assert.equal(ep1, ep2, 'reused');
      const host = new URL(user.apiEndpoint).hostname;
      const cp = { username: user.username, host: host.startsWith(user.username + '.') ? host.slice(user.username.length + 1) : host };
      const p = await readRequesterProfile(ep1, cp, { pryv });
      assert.equal(p.displayName, 'Probe Group');
      const res = await fetch(p.pictureUrl);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'image/png');
    });
  });
});
