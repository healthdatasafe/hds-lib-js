import { assert } from './test-utils/deps-node.js';
import { cmc, cmcFormSpec, cmcReach, pryv } from '../ts/index.ts';
import { createUser, init as initPryvService } from './test-utils/pryvService.js';

const spec = (features) => ({
  version: 1,
  title: { en: 'Reach test' },
  description: { en: '' },
  permissions: [{ streamId: 'reach-test-a', level: 'read' }],
  sections: [],
  ...(features ? { features } : {})
});

/** A connection stand-in: records the writes, answers the trigger as the core would */
function fakeConn (final) {
  const writes = [];
  return {
    writes,
    async apiOne (method, params) {
      if (method === 'events.create') { writes.push(params); return { id: 'ev1', content: { ...params.content, status: 'pending' } }; }
      if (method === 'events.getOne') return { id: params.id, content: { ...writes[0].content, ...final } };
      throw new Error(method);
    }
  };
}

const OFFER = {
  requester: { username: 'dr', host: 'demo.datasafe.dev', displayName: 'Dr' },
  capabilityState: 'open',
  requestedPermissions: [],
  allowUserChoice: false,
  accessType: 'app',
  membership: false,
  mode: 'single-use',
  features: { chat: false, reach: true }
};

/** The offer's request as the capability serves it (what `cmc.acceptInvite` reads itself) */
const REQUEST = { accessType: 'app', permissions: [], features: { chat: false, reach: true } };

/** A pryv module stand-in for `cmc.readOffer`: the capability serves `request`, in `state`; `unreadable` fails the read */
function fakePryv (request, { state = 'open', unreadable = false } = {}) {
  return {
    Connection: class {
      constructor () { this.service = { info: async () => ({ api: 'https://{username}.demo.datasafe.dev/' }) }; }
      async apiOne (method) {
        if (unreadable) throw new Error('unreachable');
        if (method === 'events.get') return [{ content: { request, requesterMeta: { displayName: 'Dr' } } }];
        throw new Error(method);
      }

      async accessInfo () { return { user: { username: 'dr' }, clientData: { cmc: { capability: { state } } } }; }
    },
    utils: { decomposeAPIEndpoint: () => ({ username: 'dr', host: 'demo.datasafe.dev' }) }
  };
}

const SID = ':_cmc:apps:hds-collector:collectors:dr--demo-datasafe-dev';

describe('[CRCH] cmcReach: relationship reach (plan 133 E2)', function () {
  it('[CRCH1] data-set option: on, off, and the invite options it gives', () => {
    assert.equal(cmcReach.dataSetOffersReach(spec()), false);
    const on = cmcReach.withReachOption(spec({ chat: true }), true);
    assert.deepEqual(on.features, { chat: true, reach: true });
    assert.equal(cmcReach.dataSetOffersReach(on), true);
    assert.deepEqual(cmcReach.inviteOptionsFor(on), { accessType: 'app', features: { chat: true, reach: true } });
    const off = cmcReach.withReachOption(cmcReach.withReachOption(spec(), true), false);
    assert.equal('features' in off, false);
    assert.deepEqual(cmcReach.inviteOptionsFor(off), { features: { chat: false } });
    assert.deepEqual(cmcReach.inviteOptionsFor(null), { features: { chat: false } });
  });

  it('[CRCH2] an offer asks reach only on a delegable invite with features.reach true', () => {
    assert.equal(cmcReach.offerAsksReach(OFFER), true);
    assert.equal(cmcReach.offerAsksReach({ ...OFFER, accessType: 'shared' }), false);
    assert.equal(cmcReach.offerAsksReach({ ...OFFER, features: { reach: 'yes' } }), false);
    assert.equal(cmcReach.offerAsksReach({ request: { accessType: 'app', features: { reach: true } } }), true);
    assert.equal(cmcReach.offerAsksReach({ request: { features: { reach: true } } }), false);
    assert.equal(cmcReach.offerAsksReach(null), false);
    assert.equal(cmcReach.featuresHaveReach({ chat: true, reach: true }), true);
    assert.equal(cmcReach.featuresHaveReach({ chat: true }), false);
    assert.equal(cmcReach.featuresHaveReach(null), false);
  });

  it('[CRCH3] createInviteWithFormSpec refuses reach on a grant that is not delegable', async () => {
    await assert.rejects(
      cmcFormSpec.createInviteWithFormSpec(fakeConn({}), { appCode: 'x', scopeStreamId: ':_cmc:apps:x:y', displayName: 'X', requestedPermissions: [], formSpec: spec(), features: { reach: true } }),
      /needs accessType "app"/
    );
  });

  it('[CRCH4] accept with reach: cmc.acceptInvite writes the trigger with features.reach true and returns the grant', async () => {
    const conn = fakeConn({ status: 'completed', dataGrantAccessId: 'acc1' });
    const res = await cmcReach.acceptInvite(conn, 'https://cap@x.invalid/', { scopeStreamId: ':_cmc:apps:hds-patient', accessName: 'n', reach: true, offer: OFFER, pryv: fakePryv(REQUEST), completionPollIntervalMs: 1 });
    assert.equal(conn.writes.length, 1);
    assert.equal(conn.writes[0].type, 'consent/accept-cmc');
    assert.deepEqual(conn.writes[0].streamIds, [':_cmc:apps:hds-patient']);
    assert.deepEqual(conn.writes[0].content, { capabilityUrl: 'https://cap@x.invalid/', features: { chat: false, systemMessaging: true, reach: true }, accessName: 'n' });
    assert.equal(res.dataGrantAccessId, 'acc1');
    assert.equal(res.reach, true);
    assert.equal(res.counterparty.username, 'dr');
    // the offer read here when not given
    const read = fakeConn({ status: 'completed', dataGrantAccessId: 'acc3' });
    const r2 = await cmcReach.acceptInvite(read, 'https://cap@x.invalid/', { scopeStreamId: 's', reach: true, pryv: fakePryv(REQUEST), completionPollIntervalMs: 1 });
    assert.deepEqual([r2.reach, read.writes[0].content.features.reach], [true, true]);
  });

  it('[CRCH5] accept with reach: a failed trigger throws its reason, a used link or unconfirmed reach writes nothing', async () => {
    const failed = fakeConn({ status: 'failed', failure: { reason: 'cmc-stamp-required' } });
    await assert.rejects(cmcReach.acceptInvite(failed, 'u', { scopeStreamId: 's', reach: true, offer: OFFER, pryv: fakePryv(REQUEST), completionPollIntervalMs: 1 }),
      (e) => e instanceof cmc.CmcError && e.id === 'cmc-stamp-required');
    const used = fakeConn({});
    await assert.rejects(cmcReach.acceptInvite(used, 'u', { scopeStreamId: 's', reach: true, offer: { ...OFFER, capabilityState: 'consumed' }, pryv: fakePryv(REQUEST, { state: 'consumed' }) }),
      (e) => e.id === cmc.errorIds.CAPABILITY_CONSUMED);
    // the offer given asks reach, cmc's own read of it does not: cmc refuses before writing
    await assert.rejects(cmcReach.acceptInvite(used, 'u', { scopeStreamId: 's', reach: true, offer: OFFER, pryv: fakePryv({ ...REQUEST, features: { chat: false } }) }),
      (e) => e.id === cmc.errorIds.REACH_NOT_OFFERED);
    assert.equal(used.writes.length, 0);
    await assert.rejects(cmcReach.acceptInvite(used, 'u', { reach: true, offer: OFFER }), /scopeStreamId/);
  });

  it('[CRCH6] reach off through cmc.turnReachOff: the scope update on the collectors stream, its outcome', async () => {
    const sid = cmcReach.reachOffStreamId('hds-collector', 'dr--demo-datasafe-dev');
    assert.equal(sid, SID);
    const conn = fakeConn({ status: 'completed', applied: true, accessId: 'acc1' });
    const res = await cmcReach.turnReachOff(conn, sid, { completionPollIntervalMs: 1 });
    assert.deepEqual(conn.writes[0], { streamIds: [sid], type: 'consent/scope-update-cmc', content: { features: { reach: false } } });
    assert.deepEqual([res.status, res.reachOff, res.dataGrantAccessId, res.peerNotified], ['completed', true, 'acc1', true]);
    const failed = fakeConn({ status: 'failed', failure: { reason: 'cmc-scope-update-feature-refused' } });
    await assert.rejects(cmcReach.turnReachOff(failed, sid, { completionPollIntervalMs: 1 }), (e) => e.id === 'cmc-scope-update-feature-refused');
    // reach off on the grant, some reach accesses not deleted yet: a state, not a throw
    const left = fakeConn({ status: 'failed', failure: { reason: 'cmc-scope-update-reach-children-left', detail: { accessId: 'acc1', accessIds: ['r1'] } } });
    const r2 = await cmcReach.turnReachOff(left, sid, { completionPollIntervalMs: 1 });
    assert.deepEqual([r2.reachOff, r2.childrenLeft, r2.retrying], [true, ['r1'], true]);
    await assert.rejects(cmcReach.turnReachOff(fakeConn({}), 'c'), /collectorStreamId/);
  });

  it('[CRCH8] no wait, a trigger that never completes, and an accept without reach', async () => {
    const nowait = fakeConn({});
    const r1 = await cmcReach.acceptInvite(nowait, 'u', { scopeStreamId: 's', reach: true, offer: OFFER, pryv: fakePryv(REQUEST), waitForCompletion: false });
    assert.deepEqual([r1.status, r1.reach, r1.acceptEventId], ['pending', true, 'ev1']);
    const off = await cmcReach.turnReachOff(fakeConn({}), SID, { waitForCompletion: false });
    assert.deepEqual(off, { updateEventId: 'ev1', status: 'pending' });
    const stuck = fakeConn({ status: 'pending' });
    await assert.rejects(cmcReach.acceptInvite(stuck, 'u', { scopeStreamId: 's', reach: true, offer: OFFER, pryv: fakePryv(REQUEST), completionTimeoutMs: 5, completionPollIntervalMs: 1 }),
      (e) => e.id === cmc.errorIds.CAPABILITY_TIMEOUT);
    // reach asked but the offer cannot be read, does not ask it, or is a membership: the plain accept, no reach in the trigger
    const cases = [
      { pryv: fakePryv(REQUEST, { unreadable: true }) },
      { offer: { ...OFFER, accessType: 'shared' }, pryv: fakePryv(REQUEST) },
      { offer: { ...OFFER, membership: true }, pryv: fakePryv(REQUEST) }
    ];
    for (const extra of cases) {
      const plain = fakeConn({ status: 'completed', dataGrantAccessId: 'acc2' });
      const r2 = await cmcReach.acceptInvite(plain, 'https://cap@x.invalid/', { scopeStreamId: 's', reach: true, completionPollIntervalMs: 1, ...extra });
      assert.equal(r2.reach, false);
      assert.equal(r2.dataGrantAccessId, 'acc2');
      assert.equal(plain.writes[0].content.features.reach, undefined);
    }
  });

  it('[CRCH7] texts: every key in every language, the name filled in', () => {
    for (const [key, texts] of Object.entries(cmcReach.REACH_TEXTS)) {
      assert.deepEqual(Object.keys(texts).sort(), ['en', 'es', 'fr', 'it', 'pt-BR'], key);
      for (const t of Object.values(texts)) assert.ok(t.length > 0 && !t.includes('—'), key);
    }
    assert.equal(cmcReach.reachText('acceptLine', { name: 'Dr X', locale: 'en' }), 'Connected systems and apps of Dr X may read this data');
    assert.equal(cmcReach.reachText('updatePending', { locale: 'fr' }), 'Mise à jour en attente');
  });

  describe('[CRCL] on demo (open-pryv.io rc.112+ with reach on)', function () {
    this.timeout(60000);
    let practice, patient;
    before(async () => {
      await initPryvService();
      practice = new pryv.Connection((await createUser()).apiEndpoint);
      patient = new pryv.Connection((await createUser()).apiEndpoint);
    });

    it('[CRCL1] a data set with reach: accepted with reach, then turned off by the patient', async () => {
      const app = 'hds-reach-test';
      const scope = cmc.appScope(app);
      await practice.apiOne('streams.create', { id: scope, parentId: ':_cmc:apps', name: app });
      await patient.apiOne('streams.create', { id: cmc.appScope('hds-patient'), parentId: ':_cmc:apps', name: 'hds-patient' });
      await patient.apiOne('streams.create', { id: 'reach-test-a', name: 'Reach test A' });
      const formSpec = cmcReach.withReachOption(spec(), true);
      const invite = await cmcFormSpec.createInviteWithFormSpec(practice, {
        appCode: app, scopeStreamId: scope, displayName: 'Reach test practice', requestedPermissions: formSpec.permissions, formSpec, ...cmcReach.inviteOptionsFor(formSpec)
      });
      const offer = await cmc.readOffer(invite.capabilityUrl);
      assert.equal(cmcReach.offerAsksReach(offer), true, 'the offer asks reach');
      const res = await cmcReach.acceptInvite(patient, invite.capabilityUrl, { scopeStreamId: cmc.appScope('hds-patient'), reach: true, offer });
      assert.equal(res.reach, true);
      const grant = (await patient.apiOne('accesses.get', {}, 'accesses')).find(a => a.id === res.dataGrantAccessId);
      assert.equal(grant?.type, 'app');
      assert.equal(cmcReach.featuresHaveReach(grant?.clientData?.cmc?.features), true, 'the grant has reach');

      const collector = (await patient.apiOne('streams.get', {}, 'streams'))
        .flatMap(function flat (s) { return [s, ...(s.children ?? []).flatMap(flat)]; })
        .map(s => s.id).find(id => id.startsWith(scope + ':collectors:'));
      assert.ok(collector, 'the relationship has a collectors stream on the patient side');
      await cmcReach.turnReachOff(patient, collector);
      const after = (await patient.apiOne('accesses.get', {}, 'accesses')).find(a => a.id === res.dataGrantAccessId || a.id.split(':')[0] === res.dataGrantAccessId);
      assert.ok(after, 'the relationship stays');
      assert.equal(cmcReach.featuresHaveReach(after?.clientData?.cmc?.features), false, 'reach is off');
    });
  });
});
