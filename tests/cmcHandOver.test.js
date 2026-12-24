/**
 * Plan 128 D70: a professional hands the values it checked in a Reader draft to the person, as `correction/entry-v1`
 * `add`s on its `corr-` child of her account, after her one-time consent (`readerCheck` on that child). Needs the
 * published pack (HDS_TEST_MODEL_BASE to override).
 */
import { assert } from './test-utils/deps-node.js';
import { cmcConversation as cv, cmcHandOver as ho, corrections, curation, readerSession } from '../ts/index.ts';
import { LAB } from './test-utils/readerSessionDrafts.js';
import { getModel } from '../ts/HDSModel/HDSModelInitAndSingleton.ts';

const MODEL_BASE = globalThis.process?.env?.HDS_TEST_MODEL_BASE ?? 'https://model.datasafe.dev';
const COLLECTORS = ':_cmc:apps:hds-patient:collectors:reader--api-x';
const CHANNEL = [{ streamId: ':_cmc:inbox', level: 'create-only' }, { streamId: COLLECTORS, level: 'contribute' }];
const ENGINES = cv.vouchedEnginesFor('hds-bridge-reader');
const DOC = 'ckdoc0000001';
const CORR = 'corr-abcdefghijkl';
const D = 1773316800; // 2026-03-12T12:00:00Z

function apiError (id) { const e = new Error(id); e.innerObject = { id }; return e; }

/** An account in memory (the calls these helpers make). */
function account (accessInfo = { type: 'personal' }) {
  const state = { streams: [], events: new Map(), grant: null, n: 0, clock: 1000 };
  const tick = () => ++state.clock;
  state.accessInfo = async () => accessInfo;
  const tree = () => {
    const byParent = (p) => state.streams.filter(s => (s.parentId ?? null) === p).map(s => ({ ...structuredClone(s), children: byParent(s.id) }));
    return byParent(null);
  };
  state.apiOne = async function (method, params, key) {
    const out = (k, v) => key ? v : { [k]: v };
    switch (method) {
      case 'streams.get':
        if (params.parentId && !state.streams.find(s => s.id === params.parentId)) throw apiError('unknown-referenced-resource');
        return out('streams', params.parentId ? state.streams.filter(s => s.parentId === params.parentId) : tree());
      case 'streams.create': {
        if (state.streams.find(s => s.id === params.id)) throw apiError('item-already-exists');
        state.streams.push({ parentId: null, ...structuredClone(params) });
        return out('stream', params);
      }
      case 'streams.update': {
        const s = state.streams.find(x => x.id === params.id);
        if (!s) throw apiError('unknown-resource');
        // as a Pryv core: clientData merged key by key, a key set to null removed (B-2026-12-01-20)
        const { clientData, ...rest } = structuredClone(params.update);
        Object.assign(s, rest);
        if (clientData != null) {
          s.clientData = { ...(s.clientData ?? {}), ...clientData };
          for (const [k, v] of Object.entries(clientData)) if (v === null) delete s.clientData[k];
        }
        return out('stream', structuredClone(s));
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
        Object.assign(e, structuredClone(params.update), { modified: tick() });
        return out('event', structuredClone(e));
      }
      case 'events.get':
        return out('events', [...state.events.values()]
          .filter(e => params.state === 'all' || !e.trashed)
          .filter(e => e.streamIds.some(id => params.streams.includes(id)))
          .filter(e => !params.types || params.types.includes(e.type))
          .map(e => structuredClone(e)).slice(0, params.limit ?? Infinity));
      case 'accesses.get':
        return out('accesses', []);
      case 'events.delete': {
        // the first delete trashes, a second deletes for good (as a Pryv core)
        const e = state.events.get(params.id);
        if (!e) throw apiError('unknown-resource');
        if (e.trashed) state.events.delete(params.id);
        else Object.assign(e, { trashed: true, modified: tick() });
        return out('event', structuredClone(e));
      }
      default:
        throw new Error('unexpected ' + method);
    }
  };
  return state;
}

const extraction = { engine: 'hds-reader', engineVersion: '0.43.0', kbVersion: '0.21.0', backend: 'vision' };
const ferritin = (candidateId, content = 48, over = {}) => ({
  kind: 'proposed-value',
  about: DOC,
  candidateId,
  printed: { label: 'Ferritine', value: String(content), unit: 'µg/l' },
  anchor: { attachmentId: 'att1', page: 1, bbox: [8.5, 41.2, 83, 2.1] },
  proposal: { itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content, time: D, clientData: { hdsTimePrecision: 'day' } },
  status: 'clear',
  extraction,
  ...over
});
const streamOf = (itemKey) => getModel().itemsDefs.forKey(itemKey).data.streamId;

/** The professional's Reader conversation (as a person), and her account as the professional's contact reaches it. */
async function setup (values) {
  const pro = account();
  const r = { accessId: 'acc-1:2', localCollectorStreamId: COLLECTORS, grantedPermissions: CHANNEL };
  await cv.ensureConversationStreams(pro, r);
  const streams = cv.conversationStreamsOf(pro.grant);
  const rel = { ...r, grantedPermissions: pro.grant.concat(CHANNEL) };
  if (values.length > 0) await cv.writeProposedValues(pro, streams, DOC, values);
  const her = account({ type: 'personal' });
  her.streams.push({ id: 'entry-corrections', name: 'Corrections', parentId: null }, { id: CORR, name: CORR, parentId: 'entry-corrections', clientData: { hdsEntryCorrections: { relationship: 'rel-pro' } } });
  // the contact's access to her account: read on her items, contribute on its corr- child
  const contact = Object.assign(Object.create(null), her, { accessInfo: async () => ({ type: 'shared', permissions: [{ streamId: 'body', level: 'read' }, { streamId: CORR, level: 'contribute' }] }) });
  const conv = async () => cv.conversationOf(await cv.listConversationItems(pro, streams, { about: DOC }), DOC);
  return { pro, rel, streams, her, contact, conv };
}

describe('[HOV] a professional hands checked values to her (plan 128 D70)', function () {
  before(async function () {
    this.timeout(20000);
    await getModel().load(`${MODEL_BASE}/pack.json`);
  });

  it('[HOV1] an add per value: its day, its value or the correction, no document named; a value with no day refused', async () => {
    const pv = { content: ferritin('c1', 48, { proposal: { ...ferritin('c1').proposal, clientData: { hdsTimePrecision: 'day', hdsComparator: '<', hdsFlag: 'H' } } }) };
    const e = ho.correctionOfProposedValue(pv, { streamId: CORR, authorRole: 'health-educator' });
    assert.deepStrictEqual(corrections.checkCorrection(e, { writer: true }), []);
    assert.strictEqual(e.time, D);
    // 2.97.0 (data-model 4.64.0): who read it and that the contact checked it, with no source no about/anchor/grid
    assert.deepStrictEqual(e.clientData, { hdsTimePrecision: 'day', hdsExtraction: { ...extraction, confirmedBy: 'contact' } });
    assert.deepStrictEqual(e.content, { kind: 'add', authorRole: 'health-educator', itemKey: 'body-blood-serum-ferritin', corrected: { type: 'concentration/ug-l', content: 48, clientData: { hdsComparator: '<' } } });
    const c = ho.correctionOfProposedValue({ content: ferritin('c1') }, { streamId: CORR, authorRole: 'other', correction: { itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content: 84 } });
    assert.strictEqual(c.content.corrected.content, 84);
    assert.strictEqual(c.content.about, undefined);
    assert.strictEqual(c.clientData.hdsExtraction.corrected, true);
    const undated = { content: ferritin('c2', 48, { proposal: { ...ferritin('c2').proposal, time: undefined, clientData: {} } }) };
    assert.throws(() => ho.correctionOfProposedValue(undated, { streamId: CORR, authorRole: 'other' }), (err) => err.innerObject?.reason === 'no-date');
    const dated = ho.correctionOfProposedValue(undated, { streamId: CORR, authorRole: 'other', date: { time: D + 86400, timePrecision: 'day' } });
    assert.strictEqual(dated.time, D + 86400);
  });

  it('[HOV9] D76: with her original chart, about, the anchor on her attachment and the grid; never a grid without an anchor', async () => {
    const HER = 'ckher0000001';
    const pv = { content: ferritin('c1', 48, { grid: { row: 2, column: 14 } }) };
    const e = ho.correctionOfProposedValue(pv, { streamId: CORR, authorRole: 'health-educator', source: { about: HER, attachments: { att1: 'herAtt' } } });
    assert.deepStrictEqual(corrections.checkCorrection(e, { writer: true }), []);
    assert.strictEqual(e.content.about, HER);
    assert.deepStrictEqual(e.clientData.related, { [HER]: true });
    assert.deepStrictEqual(e.clientData.hdsSourceAnchor, { eventId: HER, attachmentId: 'herAtt', page: 1, bbox: [8.5, 41.2, 83, 2.1] });
    assert.deepStrictEqual(e.clientData.hdsSourceGrid, { row: 2, column: 14 });
    assert.strictEqual(e.clientData.sourceKey, undefined);
    // an attachment not in the map: about, but no anchor and no grid
    const unmapped = ho.correctionOfProposedValue(pv, { streamId: CORR, authorRole: 'health-educator', source: { about: HER, attachments: {} } });
    assert.strictEqual(unmapped.content.about, HER);
    assert.strictEqual(unmapped.clientData.hdsSourceAnchor, undefined);
    assert.strictEqual(unmapped.clientData.hdsSourceGrid, undefined);
    // a writer never puts a grid without an anchor, nor provenance keys on a change
    assert.throws(() => corrections.buildCorrection({ streamId: CORR, kind: 'add', authorRole: 'other', itemKey: 'body-blood-serum-ferritin', corrected: { type: 'concentration/ug-l', content: 1 }, time: D, grid: { row: 1, column: 1 } }));
    const change = { streamIds: [CORR], type: corrections.ENTRY_CORRECTION, time: D, content: { kind: 'change', authorRole: 'other', itemKey: 'body-blood-serum-ferritin', entryId: 'e1', entryModified: 1, corrected: { type: 'concentration/ug-l', content: 1 } }, clientData: { related: { e1: true }, hdsExtraction: { ...extraction, confirmedBy: 'contact' } } };
    assert.ok(corrections.checkCorrection(change, { writer: true }).some(i => i.field === 'clientData.hdsExtraction'));
    assert.ok(!corrections.checkCorrection(change).some(i => i.field === 'clientData.hdsExtraction'), 'a reader tolerates it');
  });

  it('[HOV10] D76: applying a checked add copies the provenance, hdsCuration confirm by person; anything else is a plain add', () => {
    const HER = 'ckher0000001';
    const pv = { content: ferritin('c1', 48, { grid: { row: 2, column: 14 } }) };
    const add = { id: 'ckcorr000001', ...ho.correctionOfProposedValue(pv, { streamId: CORR, authorRole: 'health-educator', source: { about: HER, attachments: { att1: 'herAtt' } } }) };
    const doc = { id: HER, attachments: [{ id: 'herAtt' }] };
    const r = ho.addProvenanceOf(add, { document: doc, counts: true, now: 1773400000 });
    assert.strictEqual(r.document, HER);
    assert.deepStrictEqual(r.clientData.related, { ckcorr000001: true, [HER]: true });
    assert.deepStrictEqual(r.clientData.hdsSourceAnchor, add.clientData.hdsSourceAnchor);
    assert.deepStrictEqual(r.clientData.hdsSourceGrid, { row: 2, column: 14 });
    assert.deepStrictEqual(r.clientData.hdsExtraction, add.clientData.hdsExtraction);
    assert.deepStrictEqual(r.clientData.hdsCuration, { activity: 'confirm', role: 'health-educator', appliedBy: 'person', basedOn: 'ckcorr000001', recorded: 1773400000, changed: [] });
    assert.strictEqual(r.clientData.sourceKey, undefined);
    assert.equal(curation.curationBadgeOf(curation.curationOf({ clientData: r.clientData })), 'checked');
    assert.ok(curation.isCurationTrusted({ clientData: r.clientData }));
    // not counted: role other
    assert.strictEqual(ho.addProvenanceOf(add, { document: doc, counts: false }).clientData.hdsCuration.role, 'other');
    // her document not readable: no about, no anchor, no grid; the extraction and the curation stay
    const unread = ho.addProvenanceOf(add, { document: null, counts: true });
    assert.deepStrictEqual(unread.clientData.related, { ckcorr000001: true });
    assert.strictEqual(unread.clientData.hdsSourceAnchor, undefined);
    assert.strictEqual(unread.document, null);
    assert.ok(unread.clientData.hdsExtraction);
    // readable but the attachment is gone: about kept, no anchor
    const noAtt = ho.addProvenanceOf(add, { document: { id: HER, attachments: [] }, counts: true });
    assert.strictEqual(noAtt.clientData.related[HER], true);
    assert.strictEqual(noAtt.clientData.hdsSourceAnchor, undefined);
    assert.strictEqual(noAtt.clientData.hdsSourceGrid, undefined);
    // a contact stamping person (or nothing valid): ignored whole, a plain add
    for (const x of [{ ...extraction, confirmedBy: 'person' }, { ...extraction, confirmedBy: 'delegate' }, { engine: 'hds-reader', confirmedBy: 'contact' }]) {
      const forged = ho.addProvenanceOf({ ...add, clientData: { ...add.clientData, hdsExtraction: x } }, { document: doc, counts: true });
      assert.deepStrictEqual(forged, { clientData: { related: { ckcorr000001: true } }, document: null }, JSON.stringify(x));
    }
    assert.throws(() => ho.addProvenanceOf({ ...add, content: { ...add.content, kind: 'change' } }, { document: doc, counts: true }));
  });

  // data-model 4.101.0: total cholesterol printed `1,85 g/L`, stored 185 mg/dL by the item's entry g/L -> mg/dL x 100
  const RESCALED = { value: 1.85, unit: 'g/L' };
  const cholesterol = (candidateId, content = 185, over = {}) => ferritin(candidateId, content, {
    printed: { label: 'Cholestérol total', value: '1,85', unit: 'g/L' },
    proposal: { itemKey: 'body-blood-serum-cholesterol-total', type: 'concentration/mg-dl', content, time: D, clientData: { hdsTimePrecision: 'day', hdsRescaledFrom: RESCALED } },
    ...over
  });

  it('[HOV19] 4.101.0: a rescaled value handed over as proposed carries hdsRescaledFrom beside hdsExtraction; corrected, none; the writer\'s checks', () => {
    const e = ho.correctionOfProposedValue({ content: cholesterol('c1') }, { streamId: CORR, authorRole: 'physician' });
    assert.deepStrictEqual(corrections.checkCorrection(e, { writer: true }), []);
    assert.deepStrictEqual(e.clientData, { hdsTimePrecision: 'day', hdsExtraction: { ...extraction, confirmedBy: 'contact' }, hdsRescaledFrom: RESCALED });
    assert.deepStrictEqual(e.content.corrected, { type: 'concentration/mg-dl', content: 185 });
    const corrected = ho.correctionOfProposedValue({ content: cholesterol('c1') }, { streamId: CORR, authorRole: 'physician', correction: { itemKey: 'body-blood-serum-cholesterol-total', type: 'concentration/mg-dl', content: 190 } });
    assert.strictEqual(corrected.clientData.hdsRescaledFrom, undefined, 'handed-over-corrected carries none');
    assert.strictEqual(ho.correctionOfProposedValue({ content: cholesterol('c2', 18500) }, { streamId: CORR, authorRole: 'physician' }).clientData.hdsRescaledFrom, undefined, 'x100 misapplied: never put on the add');
    assert.strictEqual(ho.correctionOfProposedValue({ content: cholesterol('c3', 185, { extraction: undefined }) }, { streamId: CORR, authorRole: 'physician' }).clientData.hdsRescaledFrom, undefined, 'only beside hdsExtraction');
    // what a writer MUST include
    const base = { streamId: CORR, kind: 'add', authorRole: 'physician', itemKey: 'body-blood-serum-cholesterol-total', corrected: { type: 'concentration/mg-dl', content: 185 }, time: D, extraction };
    const codes = (p) => { try { corrections.buildCorrection(p); } catch (err) { return err.innerObject?.issues?.map((i) => i.code + (i.field ? ':' + i.field : '')); } return []; };
    assert.deepStrictEqual(codes({ ...base, rescaledFrom: RESCALED }), []);
    assert.deepStrictEqual(codes({ ...base, rescaledFrom: RESCALED, corrected: { type: 'concentration/mg-dl', content: 18500 } }), ['rescaled-from']);
    assert.deepStrictEqual(codes({ ...base, rescaledFrom: RESCALED, extraction: { ...extraction, corrected: true } }), ['field-for-kind:clientData.hdsRescaledFrom']);
    assert.deepStrictEqual(codes({ ...base, rescaledFrom: RESCALED, extraction: undefined }), ['field-for-kind:clientData.hdsRescaledFrom']);
    const change = { streamIds: [CORR], type: corrections.ENTRY_CORRECTION, time: D, content: { kind: 'change', authorRole: 'other', itemKey: 'body-blood-serum-cholesterol-total', entryId: 'e1', entryModified: 1, corrected: { type: 'concentration/mg-dl', content: 185 } }, clientData: { related: { e1: true }, hdsRescaledFrom: RESCALED } };
    assert.ok(corrections.checkCorrection(change, { writer: true }).some(i => i.field === 'clientData.hdsRescaledFrom'));
    // an add sent before the key is superseded rather than reused
    assert.strictEqual(ho.provenanceAdded({ ...e, clientData: { ...e.clientData, hdsRescaledFrom: undefined } }, e), true);
    assert.strictEqual(ho.provenanceAdded(e, e), false);
  });

  it('[HOV20] 4.101.0: applying a checked add copies hdsRescaledFrom only under the check against corrected; a failing key is dropped, the rest copied', () => {
    const add = { id: 'ckcorr000002', ...ho.correctionOfProposedValue({ content: cholesterol('c1') }, { streamId: CORR, authorRole: 'physician' }) };
    const r = ho.addProvenanceOf(add, { document: null, counts: true, now: 1773400000 });
    assert.deepStrictEqual(r.clientData.hdsRescaledFrom, RESCALED);
    assert.deepStrictEqual(r.clientData.hdsExtraction, add.clientData.hdsExtraction);
    // a forged add: the content x100 misapplied, another unit, the key on a type that is not the entry's to
    for (const forged of [
      { ...add, content: { ...add.content, corrected: { type: 'concentration/mg-dl', content: 18500 } } },
      { ...add, clientData: { ...add.clientData, hdsRescaledFrom: { value: 1.85, unit: 'mg/L' } } },
      { ...add, content: { ...add.content, corrected: { type: 'concentration/mmol-l', content: 185 } } }
    ]) {
      const out = ho.addProvenanceOf(forged, { document: null, counts: true, now: 1773400000 });
      assert.strictEqual(out.clientData.hdsRescaledFrom, undefined, JSON.stringify(forged.content.corrected));
      assert.ok(out.clientData.hdsExtraction && out.clientData.hdsCuration, 'the rest copied as before');
    }
    // no contact extraction: a plain add, no key either
    const plain = ho.addProvenanceOf({ ...add, clientData: { ...add.clientData, hdsExtraction: { ...extraction, confirmedBy: 'person' } } }, { document: null, counts: true });
    assert.deepStrictEqual(plain.clientData, { related: { ckcorr000002: true } });
  });

  it('[HOV21] 4.101.0: handOverProposedValues puts the key on the add sent as proposed only; a misapplied proposal is refused rescaled-from', async () => {
    const { pro, rel, streams, her, contact } = await setup([cholesterol('c1'), cholesterol('c2')]);
    // a contact that wrote a misapplied one anyway (an older hds-lib)
    await pro.apiOne('events.create', { streamIds: [streams.received], type: 'message/hds-conversation-v1', content: cholesterol('c3', 18500), clientData: { related: { [DOC]: true } } }, 'event');
    await ho.setReaderCheckConsent(her, CORR, true);
    const to = { connection: contact, streamId: CORR, authorRole: 'physician' };
    const decisions = [
      { candidateId: 'c1', action: 'confirm' },
      { candidateId: 'c2', action: 'correct', correction: { itemKey: 'body-blood-serum-cholesterol-total', type: 'concentration/mg-dl', content: 190 } },
      { candidateId: 'c3', action: 'confirm' }
    ];
    const out = await ho.handOverProposedValues(pro, rel, { about: DOC, decisions, shownAt: pro.clock, engines: ENGINES, to });
    assert.deepStrictEqual(out.refused, [{ candidateId: 'c3', reason: 'rescaled-from' }]);
    const adds = [...her.events.values()].filter(e => e.type === 'correction/entry-v1');
    assert.deepStrictEqual(adds.map(e => [e.content.corrected.content, e.clientData.hdsRescaledFrom]), [[185, RESCALED], [190, undefined]]);
  });

  it('[HOV2] her consent: on her corr- child, her own session only, read fresh by the contact; withdrawn by removing it', async () => {
    const { her, contact } = await setup([]);
    await assert.rejects(ho.checkReaderCheckConsent(contact), (err) => err.innerObject?.reason === 'person-consent-required');
    const delegated = Object.assign(Object.create(null), her, { accessInfo: async () => ({ id: 'acc-d', type: 'personal', delegation: { isDelegatedAccess: true, delegate: { username: 'd' } } }) });
    await assert.rejects(ho.setReaderCheckConsent(delegated, CORR, true), (err) => err.innerObject?.reason === 'owner-grant-required');
    await ho.setReaderCheckConsent(her, CORR, true, { now: 1000 });
    const child = her.streams.find(s => s.id === CORR);
    assert.deepStrictEqual(child.clientData, { hdsEntryCorrections: { relationship: 'rel-pro' }, readerCheck: { consentedAt: 1000, textVersion: 1 } });
    assert.deepStrictEqual(await ho.checkReaderCheckConsent(contact), { streamId: CORR, consent: { consentedAt: 1000, textVersion: 1 } });
    assert.strictEqual(ho.readerCheckConsentOf({ clientData: { readerCheck: { consentedAt: 1, textVersion: 0 } } }), null, 'an older text asks again');
    await ho.setReaderCheckConsent(her, CORR, false);
    // B-2026-12-01-20: withdrawn on a core that merges clientData (the key is sent as null, not left out)
    assert.deepStrictEqual(child.clientData, { hdsEntryCorrections: { relationship: 'rel-pro' } });
    await assert.rejects(ho.checkReaderCheckConsent(contact), (err) => err.innerObject?.reason === 'person-consent-required');
    const noChild = Object.assign(Object.create(null), her, { accessInfo: async () => ({ permissions: [{ streamId: 'body', level: 'read' }] }) });
    await assert.rejects(ho.checkReaderCheckConsent(noChild), (err) => err.innerObject?.reason === 'no-correction-child');
  });

  it('[HOV3] handed over: one add per value on her child, a skip on the professional\'s side, none twice on a second run', async () => {
    const { pro, rel, her, contact, conv } = await setup([ferritin('c1', 48), ferritin('c2', 84), ferritin('c3', 12)]);
    const to = { connection: contact, streamId: CORR, authorRole: 'health-educator' };
    const decisions = [{ candidateId: 'c1', action: 'confirm' }, { candidateId: 'c2', action: 'correct', correction: { itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content: 86 } }];
    await assert.rejects(ho.handOverProposedValues(pro, rel, { about: DOC, decisions, shownAt: pro.clock, engines: ENGINES, to }), (err) => err.innerObject?.reason === 'person-consent-required');
    await ho.setReaderCheckConsent(her, CORR, true);
    const out = await ho.handOverProposedValues(pro, rel, { about: DOC, decisions, shownAt: pro.clock, engines: ENGINES, to });
    assert.deepStrictEqual(out.refused, []);
    assert.strictEqual(out.sent.length, 2);
    const adds = [...her.events.values()].filter(e => e.type === 'correction/entry-v1');
    assert.deepStrictEqual(adds.map(e => [e.streamIds[0], e.content.kind, e.content.corrected.content, e.time]), [[CORR, 'add', 48, D], [CORR, 'add', 86, D]]);
    assert.strictEqual([...pro.events.values()].filter(e => e.streamIds.includes(streamOf('body-blood-serum-ferritin'))).length, 0, 'nothing on the professional\'s record');
    let c = await conv();
    assert.deepStrictEqual(c.proposedValues.map(p => [p.candidateId, p.state]), [['c1', 'skipped'], ['c2', 'skipped'], ['c3', 'open']]);
    assert.strictEqual(out.answer.action, 'skip');
    // B-2026-12-09-15 (data-model 4.87.0): the skip says why, one answer per basis; the state stays skipped
    const bases = (cc) => cc.answers.map(a => [a.content.action, a.content.basis, a.content.candidateIds]);
    assert.deepStrictEqual(bases(c), [['skip', 'handed-over', ['c1']], ['skip', 'handed-over-corrected', ['c2']]]);
    assert.deepStrictEqual(out.answers.map(a => a.answerEventId), c.answers.map(a => a.id));
    assert.strictEqual(out.answer.answerEventId, out.answers[0].answerEventId);
    assert.deepStrictEqual(c.proposedValues.map(p => [p.candidateId, p.handedOver]), [['c1', 'as-proposed'], ['c2', 'corrected'], ['c3', null]]);
    assert.deepStrictEqual([...ho.sentCandidates(c, adds, CORR)].sort(), ['c1', 'c2']);
    // a second run (a retry after a failure) finds them
    const again = await ho.handOverProposedValues(pro, rel, { about: DOC, decisions, shownAt: pro.clock, engines: ENGINES, to });
    assert.deepStrictEqual(again.sent.map(s => s.correctionId), out.sent.map(s => s.correctionId));
    assert.strictEqual([...her.events.values()].filter(e => e.type === 'correction/entry-v1').length, 2);
    c = await conv();
    assert.ok(!ho.sentCandidates(c, adds, CORR).has('c3'), 'still open');
    assert.deepStrictEqual(c.proposedValues.map(p => [p.candidateId, p.state, p.handedOver]), [['c1', 'skipped', 'as-proposed'], ['c2', 'skipped', 'corrected'], ['c3', 'open', null]], 'the same after a second run');
    // the value left open, set aside by the check's end: a plain skip, not handed over
    await cv.answerProposedValues(pro, rel, { about: DOC, candidateIds: ['c3'], action: 'skip', shownAt: pro.clock });
    c = await conv();
    assert.deepStrictEqual(c.proposedValues.map(p => [p.candidateId, p.state, p.handedOver]).at(-1), ['c3', 'skipped', null]);
    // c2 handed over again as proposed: the latest answer decides
    await ho.handOverProposedValues(pro, rel, { about: DOC, decisions: [{ candidateId: 'c2', action: 'confirm' }], shownAt: pro.clock, engines: ENGINES, to });
    c = await conv();
    assert.strictEqual(c.proposedValues.find(p => p.candidateId === 'c2').handedOver, 'as-proposed');
  });

  it('[HOV16] B-2026-12-09-15: the hand-over bases only on a skip of proposed values; an unknown basis never counts (an older reader)', () => {
    const answer = { kind: 'answer', inReplyTo: 'p1', about: DOC, candidateIds: ['c1'] };
    for (const basis of ['handed-over', 'handed-over-corrected']) {
      assert.deepStrictEqual(cv.checkConversationItem({ ...answer, action: 'skip', basis }), [], basis);
      assert.ok(cv.checkConversationItem({ ...answer, action: 'confirm', basis, written: [{ candidateId: 'c1', eventId: 'ev-9' }] }).length > 0, basis + ' with confirm');
      assert.ok(cv.checkConversationItem({ ...answer, action: 'duplicate', basis }).length > 0, basis + ' with duplicate');
      assert.ok(cv.checkConversationItem({ kind: 'answer', inReplyTo: 'q1', about: DOC, action: 'skip', basis }).length > 0, basis + ' without candidates');
    }
    const items = (content, extra = []) => cv.parseConversationItems([
      { id: 'p1', type: cv.ET_CONVERSATION, streamIds: ['r'], time: 1, created: 1, modified: 1, content: ferritin('c1') },
      { id: 'q1', type: cv.ET_CONVERSATION, streamIds: ['r'], time: 1, created: 1, modified: 1, content: { kind: 'question', about: DOC, code: 'which-unit', candidateId: 'c1', options: ['ug/L'] } },
      ...extra,
      { id: 'a1', type: cv.ET_CONVERSATION, streamIds: ['s'], time: 2, created: 2, modified: 2, content }
    ], { received: 'r', sent: 's' });
    const view = (content) => cv.conversationOf(items(content), DOC);
    assert.deepStrictEqual([view({ ...answer, action: 'skip', basis: 'handed-over' }).proposedValues[0]].map(p => [p.state, p.handedOver]), [['skipped', 'as-proposed']]);
    assert.deepStrictEqual([view({ ...answer, action: 'skip', basis: 'handed-over-corrected' }).proposedValues[0]].map(p => [p.state, p.handedOver]), [['skipped', 'corrected']]);
    assert.deepStrictEqual([view({ ...answer, action: 'skip' }).proposedValues[0]].map(p => [p.state, p.handedOver]), [['skipped', null]], 'a plain skip');
    // on the wrong action or target: never counts (R8)
    assert.strictEqual(view({ ...answer, action: 'duplicate', basis: 'handed-over' }).proposedValues[0].state, 'open');
    const onQuestion = view({ kind: 'answer', inReplyTo: 'q1', about: DOC, candidateIds: ['c1'], action: 'skip', basis: 'handed-over' });
    assert.strictEqual(onQuestion.questions[0].state, 'open', 'never on a question');
    // risk 1 (deploy order): a basis this version does not know is not counted, so the value stays open and nothing ends the
    // work; a reader before data-model 4.87.0 reads `handed-over` the same way, hence readers upgrade before the writer
    assert.deepStrictEqual([view({ ...answer, action: 'skip', basis: 'handed-over-later' }).proposedValues[0]].map(p => [p.state, p.handedOver]), [['open', null]]);
    // rule 4 (Fable, data-model#200): the latest skip with a hand-over basis says it; a later plain skip does not take it back
    const later = { id: 'a2', type: cv.ET_CONVERSATION, streamIds: ['s'], time: 3, created: 3, modified: 3, content: { ...answer, action: 'skip' } };
    const swept = cv.conversationOf(items({ ...answer, action: 'skip', basis: 'handed-over-corrected' }, []).concat(cv.parseConversationItems([later], { received: 'r', sent: 's' })), DOC);
    assert.deepStrictEqual([swept.proposedValues[0].state, swept.proposedValues[0].handedOver, swept.proposedValues[0].answer.id], ['skipped', 'corrected', 'a2']);
    // checkAnswerFor: on a question or a proposed document, refused
    const c = view({ ...answer, action: 'skip' });
    const q = c.questions[0].item;
    assert.ok(cv.checkAnswerFor({ kind: 'answer', inReplyTo: q.id, about: DOC, candidateIds: ['c1'], action: 'skip', basis: 'handed-over' }, q, c).length > 0);
    const pv = c.proposedValues[0].item;
    assert.deepStrictEqual(cv.checkAnswerFor({ ...answer, inReplyTo: pv.id, action: 'skip', basis: 'handed-over-corrected' }, pv, c), []);
  });

  it('[HOV18] B-2026-12-09-15: handOverBasesKnown() is true on the 4.87.0 pack (its probe ids pass the pack\'s id patterns)', () => {
    assert.ok(getModel().eventTypes.getEventTypeDefinition(cv.ET_CONVERSATION) != null);
    assert.deepStrictEqual(cv.checkConversationItem({ kind: 'answer', inReplyTo: 'probe', about: 'probe', action: 'skip', candidateIds: ['probe'] }), [], 'the probe without basis is a valid answer');
    assert.strictEqual(cv.handOverBasesKnown(), true);
  });

  it('[HOV17] B-2026-12-09-15: on a loaded pack without the hand-over bases (before data-model 4.87.0), one plain skip as before', async () => {
    const { pro, rel, her, contact, conv } = await setup([ferritin('c1', 48), ferritin('c2', 84)]);
    await ho.setReaderCheckConsent(her, CORR, true);
    const to = { connection: contact, streamId: CORR, authorRole: 'health-educator' };
    const decisions = [{ candidateId: 'c1', action: 'confirm' }, { candidateId: 'c2', action: 'correct', correction: { itemKey: 'body-blood-serum-ferritin', type: 'concentration/ug-l', content: 86 } }];
    const ets = getModel().eventTypes;
    const original = ets.getEventTypeDefinition;
    const own = Object.hasOwn(ets, 'getEventTypeDefinition');
    const strip = (o) => {
      if (Array.isArray(o)) return o.map(strip);
      if (o == null || typeof o !== 'object') return o;
      const out = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, strip(v)]));
      if (Array.isArray(out.enum)) out.enum = out.enum.filter(v => v !== 'handed-over' && v !== 'handed-over-corrected');
      return out;
    };
    ets.getEventTypeDefinition = function (type) { const d = original.call(this, type); return type === cv.ET_CONVERSATION ? strip(d) : d; };
    try {
      assert.strictEqual(cv.handOverBasesKnown(), false);
      const out = await ho.handOverProposedValues(pro, rel, { about: DOC, decisions, shownAt: pro.clock, engines: ENGINES, to });
      assert.strictEqual(out.sent.length, 2);
      assert.strictEqual(out.answers.length, 1);
      const c = await conv();
      assert.deepStrictEqual(c.answers.map(a => [a.content.action, a.content.basis, a.content.candidateIds]), [['skip', undefined, ['c1', 'c2']]]);
      assert.deepStrictEqual(c.proposedValues.map(p => [p.candidateId, p.state, p.handedOver]), [['c1', 'skipped', null], ['c2', 'skipped', null]]);
    } finally {
      if (own) ets.getEventTypeDefinition = original;
      else delete ets.getEventTypeDefinition;
    }
    assert.strictEqual(cv.handOverBasesKnown(), true, 'the pack of the tests lists them');
  });

  it('[HOV11] B-2026-12-01-24: an add sent before D76 (no provenance) is superseded by the one with it, never reused', async () => {
    const HER = 'ckher0000001';
    const { pro, rel, her, contact } = await setup([ferritin('c1', 48, { grid: { row: 2, column: 14 } })]);
    await ho.setReaderCheckConsent(her, CORR, true);
    // the add as hds-lib 2.96 wrote it: the same value, no hdsExtraction, no about, no anchor
    const old = ho.correctionOfProposedValue({ content: ferritin('c1', 48) }, { streamId: CORR, authorRole: 'health-educator' });
    delete old.clientData.hdsExtraction;
    const oldId = (await contact.apiOne('events.create', old, 'event')).id;
    assert.strictEqual(ho.provenanceAdded(her.events.get(oldId), { clientData: { hdsExtraction: extraction } }), true);
    const to = { connection: contact, streamId: CORR, authorRole: 'health-educator' };
    const out = await ho.handOverProposedValues(pro, rel, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: pro.clock, engines: ENGINES, to, source: { about: HER, attachments: { att1: 'herAtt' } } });
    assert.strictEqual(out.sent.length, 1);
    const fresh = her.events.get(out.sent[0].correctionId);
    assert.notStrictEqual(fresh.id, oldId);
    assert.strictEqual(fresh.content.replaces, oldId);
    assert.strictEqual(fresh.clientData.related[oldId], true);
    assert.ok(fresh.clientData.hdsSourceAnchor && fresh.clientData.hdsSourceGrid && fresh.clientData.hdsExtraction);
    assert.deepStrictEqual(corrections.checkCorrection(fresh, { writer: true }), []);
    assert.strictEqual(her.events.get(oldId).trashed, true);
    const all = [...her.events.values()].filter(e => e.type === 'correction/entry-v1');
    assert.deepStrictEqual(corrections.currentCorrections(all).map(e => e.id), [fresh.id], 'only the new one is current');
    // a second run reuses the new one (same provenance), writes nothing
    const again = await ho.handOverProposedValues(pro, rel, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: pro.clock, engines: ENGINES, to, source: { about: HER, attachments: { att1: 'herAtt' } } });
    assert.strictEqual(again.sent[0].correctionId, fresh.id);
    assert.strictEqual([...her.events.values()].filter(e => e.type === 'correction/entry-v1').length, 2);
  });

  it('[HOV15] B-2026-12-02-19: with source every add names about; an add sent without it is superseded; a wrong map throws', async () => {
    const HER = 'ckher0000001';
    const { pro, rel, her, contact } = await setup([ferritin('c1', 48, { grid: { row: 2, column: 14 } }), ferritin('c2', 84)]);
    await ho.setReaderCheckConsent(her, CORR, true);
    const to = { connection: contact, streamId: CORR, authorRole: 'health-educator' };
    const decisions = [{ candidateId: 'c1', action: 'confirm' }, { candidateId: 'c2', action: 'confirm' }];
    const count = () => [...her.events.values()].filter(e => e.type === 'correction/entry-v1').length;
    // a map keyed by her attachment ids (or anything but the copy's): refused, nothing written
    await assert.rejects(ho.handOverProposedValues(pro, rel, { about: DOC, decisions, shownAt: pro.clock, engines: ENGINES, to, source: { about: HER, attachments: { herAtt: 'att1' } } }),
      (err) => err.innerObject?.reason === 'source-attachments-mismatch' && err.innerObject.expected.includes('att1'));
    await assert.rejects(ho.handOverProposedValues(pro, rel, { about: DOC, decisions, shownAt: pro.clock, engines: ENGINES, to, source: { attachments: { att1: 'herAtt' } } }),
      (err) => err.innerObject?.reason === 'bad-request');
    assert.strictEqual(count(), 0);
    // sent once without source (hds-lib 2.97 to 2.103.1 kept these on a re-run)
    const first = await ho.handOverProposedValues(pro, rel, { about: DOC, decisions, shownAt: pro.clock, engines: ENGINES, to });
    assert.ok(first.sent.every(s => her.events.get(s.correctionId).content.about === undefined));
    // again with source and an empty map: about only, each old add superseded
    const again = await ho.handOverProposedValues(pro, rel, { about: DOC, decisions, shownAt: pro.clock, engines: ENGINES, to, source: { about: HER, attachments: {} } });
    assert.strictEqual(again.sent.length, 2);
    for (const [i, s] of again.sent.entries()) {
      const e = her.events.get(s.correctionId);
      assert.strictEqual(e.content.about, HER);
      assert.strictEqual(e.content.replaces, first.sent[i].correctionId);
      assert.strictEqual(e.clientData.hdsSourceAnchor, undefined);
      assert.deepStrictEqual(corrections.checkCorrection(e, { writer: true }), []);
    }
    // the right map: the anchor is added on top, superseded once more; then a run with the same provenance reuses
    const mapped = await ho.handOverProposedValues(pro, rel, { about: DOC, decisions, shownAt: pro.clock, engines: ENGINES, to, source: { about: HER, attachments: { att1: 'herAtt' } } });
    assert.ok(mapped.sent.every(s => her.events.get(s.correctionId).clientData.hdsSourceAnchor?.attachmentId === 'herAtt'));
    const last = await ho.handOverProposedValues(pro, rel, { about: DOC, decisions, shownAt: pro.clock, engines: ENGINES, to, source: { about: HER, attachments: { att1: 'herAtt' } } });
    assert.deepStrictEqual(last.sent.map(s => s.correctionId), mapped.sent.map(s => s.correctionId));
    const all = [...her.events.values()].filter(e => e.type === 'correction/entry-v1');
    assert.deepStrictEqual(corrections.currentCorrections(all).map(e => e.id).sort(), mapped.sent.map(s => s.correctionId).sort());
    assert.strictEqual(ho.provenanceAdded({ content: { about: HER }, clientData: {} }, { content: { about: HER }, clientData: {} }), false);
  });

  it('[HOV14] 2.100.0: a Reader session\'s draft handed over as a conversation: no Reader account, no answer written, her box', async () => {
    const HER = 'ckher0000001';
    const { her, contact } = await setup([]);
    await ho.setReaderCheckConsent(her, CORR, true);
    const at = 1800000000;
    const view = LAB[1].results;
    const conversation = readerSession.toDocumentConversation(view, HER, { at });
    const to = { connection: contact, streamId: CORR, authorRole: 'health-educator' };
    const decisions = [{ candidateId: 'cUHmS_nHpq3c2k93CecMXIZ', action: 'confirm' }, { candidateId: 'unknown', action: 'confirm' }];
    const source = { about: HER, attachments: { [view.values[0].anchor.attachmentId]: 'herAtt' } };
    const out = await ho.handOverProposedValues(null, null, { about: HER, decisions, shownAt: at, engines: ENGINES, to, source, conversation });
    assert.deepStrictEqual([out.answer, out.answers, out.refused, out.sent.length], [null, [], [{ candidateId: 'unknown', reason: 'unknown-candidate' }], 1]);
    const add = her.events.get(out.sent[0].correctionId);
    assert.deepStrictEqual(corrections.checkCorrection(add, { writer: true }), []);
    assert.deepStrictEqual([add.content.itemKey, add.content.corrected.content, add.time, add.content.about], ['body-blood-serum-glucose-fasting', 5.1, 1710244800, HER]);
    assert.deepStrictEqual(add.clientData.hdsSourceAnchor, { eventId: HER, attachmentId: 'herAtt', page: 1, bbox: [5, 14, 90, 2] });
    // a second run finds it; a conversation about another document is refused
    assert.strictEqual((await ho.handOverProposedValues(null, null, { about: HER, decisions: decisions.slice(0, 1), shownAt: at, engines: ENGINES, to, source, conversation })).sent[0].correctionId, add.id);
    await assert.rejects(ho.handOverProposedValues(null, null, { about: 'other', decisions, shownAt: at, engines: ENGINES, to, conversation }), (err) => err.innerObject?.reason === 'bad-request');
    await assert.rejects(ho.handOverProposedValues(null, null, { about: HER, decisions, shownAt: at, engines: ENGINES, to }), /accessId is required/);
  });

  describe('[HOV-U] D77: a value typed for a box the Reader did not read', () => {
    const HER = 'ckher0000001';
    const box = (column, row = 2) => ({ grid: { row, column }, anchor: { eventId: DOC, attachmentId: 'att1', page: 1, bbox: [column * 2.5, 22.4, 2.5, 12.9] } });
    const notRead = (column, row = 2) => ({ kind: 'proposed-value', about: DOC, candidateId: 'n-' + column, printed: { label: String(column) }, ...box(column, row), status: 'unmapped', reason: 'not-read', extraction });
    const bleeding = { itemKey: 'body-vulva-bleeding', type: 'ratio/proportion', content: 0.5 };
    const entry = (over = {}) => ({ candidateId: 'n-5', value: bleeding, time: D, ...over });

    it('[HOV12] refused: a read box, an unvouched engine, a bad day, another day than the box\'s read part, an invalid value', () => {
      const pvOf = (content, state = 'open') => ({ candidateId: content.candidateId, state, item: { id: 'i-' + content.candidateId, modified: 10, content } });
      // 4.66.0: row 2 asked at its box 1, her day 4 days before D, so box 5 is D and box 6 is D + 1 day
      const read = pvOf({ ...ferritin('c1'), ...box(6), proposal: { ...ferritin('c1').proposal, time: D + 86400 } });
      const answer = { id: 'a2', created: 20, content: { kind: 'answer', action: 'confirm', inReplyTo: 'q2', time: D - 4 * 86400, timePrecision: 'day' } };
      const q2 = { item: { id: 'q2', modified: 10, content: { code: 'which-row-date', context: box(1) } }, code: 'which-row-date', state: 'answered', answer };
      const conv = { identity: 'open', proposedValues: [pvOf(notRead(5)), read, pvOf({ ...notRead(6), candidateId: 'n-6' }), pvOf(notRead(7), 'confirmed')], questions: [q2], answers: [answer], received: [] };
      const p = { shownAt: 100, engines: ENGINES, now: D + 86400 * 30 };
      assert.strictEqual(ho.enteredRefusal(conv, entry(), p), null);
      assert.strictEqual(ho.enteredRefusal(conv, entry({ candidateId: 'c1' }), p), 'not-a-not-read-box');
      assert.strictEqual(ho.enteredRefusal(conv, entry({ candidateId: 'x' }), p), 'unknown-candidate');
      assert.strictEqual(ho.enteredRefusal(conv, entry({ candidateId: 'n-7' }), p), 'answered');
      assert.strictEqual(ho.enteredRefusal(conv, entry(), { ...p, engines: ['another'] }), 'engine-not-vouched');
      assert.strictEqual(ho.enteredRefusal(conv, entry(), { ...p, shownAt: 5 }), 'changed-since-shown');
      for (const time of [D + 3600, D + 0.5, D + 86400 * 60, 'x']) assert.strictEqual(ho.enteredRefusal(conv, entry({ time }), p), 'invalid-time', String(time));
      assert.strictEqual(ho.enteredRefusal(conv, entry({ candidateId: 'n-6' }), p), 'day-differs', 'the read part of box 6 is on D + 1');
      assert.strictEqual(ho.enteredRefusal(conv, entry({ candidateId: 'n-6', time: D + 86400 }), p), null);
      // 2.101.0: box 5 by its column is D; the row's day not given, skipped or handed back: refused
      assert.strictEqual(ho.enteredRefusal(conv, entry({ time: D - 86400 }), p), 'day-differs');
      // 2.103.1: a row with no question (nothing read in it, or its question gone after done): the caller's day, as before 2.101.0
      assert.strictEqual(ho.enteredRefusal({ ...conv, questions: [] }, entry(), p), null);
      assert.strictEqual(ho.enteredRefusal({ ...conv, questions: [] }, entry({ time: D - 86400 }), p), null);
      assert.strictEqual(ho.enteredRefusal({ ...conv, questions: [{ ...q2, state: 'skipped', answer: null }], answers: [] }, entry(), p), 'row-not-dated');
      const handedBack = { ...q2, item: { ...q2.item, modified: 30 }, state: 'open', answer: null };
      assert.strictEqual(ho.enteredRefusal({ ...conv, questions: [handedBack] }, entry(), p), 'row-not-dated');
      assert.notStrictEqual(ho.enteredRefusal(conv, entry({ value: { ...bleeding, type: 'mass/kg' } }), p), null);
      assert.strictEqual(ho.enteredRefusal({ ...conv, identity: 'not-mine' }, entry(), p), 'not-mine');
    });

    it('[HOV13] sent as a plain add pointing at the box (no hdsExtraction); once; applied as a plain add; shown as sent', async () => {
      const { pro, rel, streams, her, contact, conv } = await setup([notRead(5)]);
      // the row's day, given (4.66.0: a typed value needs it)
      const qid = await cv.writeQuestion(pro, streams, { kind: 'question', about: DOC, code: 'which-row-date', context: box(1) });
      await cv.answerQuestion(pro, rel, { questionId: qid, action: 'confirm', time: D - 4 * 86400, timePrecision: 'day', shownAt: pro.clock });
      await ho.setReaderCheckConsent(her, CORR, true);
      const to = { connection: contact, streamId: CORR, authorRole: 'health-educator' };
      const run = () => ho.handOverProposedValues(pro, rel, { about: DOC, decisions: [], entries: [entry()], shownAt: pro.clock, engines: ENGINES, to, source: { about: HER, attachments: { att1: 'herAtt' } } });
      const out = await run();
      assert.deepStrictEqual(out.refused, []);
      assert.strictEqual(out.sent.length, 1);
      const add = her.events.get(out.sent[0].correctionId);
      assert.deepStrictEqual(corrections.checkCorrection(add, { writer: true }), []);
      assert.deepStrictEqual([add.content.kind, add.content.itemKey, add.content.corrected, add.content.about, add.time], ['add', 'body-vulva-bleeding', { type: 'ratio/proportion', content: 0.5 }, HER, D]);
      assert.strictEqual(add.clientData.hdsExtraction, undefined, 'the program did not read it');
      assert.strictEqual(add.clientData.sourceKey, undefined);
      assert.deepStrictEqual(add.clientData.hdsSourceAnchor, { eventId: HER, attachmentId: 'herAtt', page: 1, bbox: [12.5, 22.4, 2.5, 12.9] });
      assert.deepStrictEqual(add.clientData.hdsSourceGrid, { row: 2, column: 5 });
      assert.strictEqual(add.clientData.hdsTimePrecision, 'day');
      // her app applies it as a plain add: the trace only (no box, no curation without hdsExtraction)
      assert.deepStrictEqual(ho.addProvenanceOf(add, { document: { id: HER, attachments: [{ id: 'herAtt' }] }, counts: true }), { clientData: { related: { [add.id]: true } }, document: null });
      const c = await conv();
      assert.deepStrictEqual(c.proposedValues.map(p => [p.candidateId, p.state, p.handedOver]), [['n-5', 'skipped', 'corrected']], 'a typed value is sent corrected (4.87.0)');
      assert.deepStrictEqual([...ho.sentCandidates(c, [...her.events.values()], CORR)], ['n-5']);
      // 2.137.0 (B-2026-12-21-4): the value sent for the typed box, to draw on its day
      const entered = ho.sentEntries(c, [...her.events.values()], CORR);
      assert.deepStrictEqual([...entered.keys()], ['n-5']);
      assert.deepStrictEqual(entered.get('n-5').map(e => e.id), [add.id]);
      assert.strictEqual(ho.sentEntries(c, [...her.events.values()], 'other-stream').size, 0);
      // a second run writes nothing
      const again = await run();
      assert.strictEqual(again.sent[0].correctionId, add.id);
      assert.strictEqual([...her.events.values()].filter(e => e.type === 'correction/entry-v1').length, 1);
      // without her chart: no about, no anchor, no grid
      const bare = ho.correctionOfEnteredValue({ content: notRead(5) }, entry(), { streamId: CORR, authorRole: 'other' });
      assert.deepStrictEqual([bare.content.about, bare.clientData.hdsSourceAnchor, bare.clientData.hdsSourceGrid, bare.clientData.hdsExtraction], [undefined, undefined, undefined, undefined]);
    });
  });

  it('[HOV-C10] annotationOfEntry (4.69.0): a remark on her entry, the box on her attachment, never applied', () => {
    const HER = 'ckher0000001';
    const mine = { id: 'ckentry0042', streamIds: [streamOf('body-vulva-bleeding')], type: 'ratio/proportion', time: D, modified: D + 10.5, clientData: { hdsTimePrecision: 'day' } };
    const ann = ho.annotationOfEntry(mine, { streamId: CORR, authorRole: 'health-educator', itemKey: 'body-vulva-bleeding', comment: 'Looks like 8C: check next time.', source: { about: HER, attachments: { att1: 'herAtt' } }, box: { attachmentId: 'att1', page: 1, bbox: [12.5, 22.4, 2.5, 12.9] } });
    assert.deepStrictEqual(corrections.checkCorrection(ann, { writer: true, entry: mine }), []);
    assert.deepStrictEqual([ann.content.kind, ann.content.entryId, ann.content.entryModified, ann.content.comment, ann.content.about, ann.time], ['annotate', 'ckentry0042', D + 10.5, 'Looks like 8C: check next time.', HER, D]);
    assert.strictEqual(ann.content.corrected, undefined);
    assert.deepStrictEqual(ann.clientData.hdsSourceAnchor, { eventId: HER, attachmentId: 'herAtt', page: 1, bbox: [12.5, 22.4, 2.5, 12.9] });
    assert.deepStrictEqual([ann.clientData.hdsSourceGrid, ann.clientData.hdsExtraction], [undefined, undefined]);
    assert.deepStrictEqual(ann.clientData.related, { ckentry0042: true, [HER]: true });
    assert.strictEqual(corrections.isApplicable(ann), false);
    // an attachment she does not have: no anchor; without her document: no about
    assert.strictEqual(ho.annotationOfEntry(mine, { streamId: CORR, authorRole: 'other', itemKey: 'body-vulva-bleeding', comment: 'x', source: { about: HER, attachments: {} }, box: { attachmentId: 'att1', page: 1 } }).clientData.hdsSourceAnchor, undefined);
    assert.strictEqual(ho.annotationOfEntry(mine, { streamId: CORR, authorRole: 'other', itemKey: 'body-vulva-bleeding', comment: 'x' }).content.about, undefined);
    assert.throws(() => ho.annotationOfEntry(mine, { streamId: CORR, authorRole: 'other', itemKey: 'body-vulva-bleeding', comment: '' }), /comment/);
  });

  it('[HOV8] no vouched engine (a relationship without its appCode): refused at once, nothing written', async () => {
    const { pro, rel, her, contact } = await setup([ferritin('c1', 48)]);
    await ho.setReaderCheckConsent(her, CORR, true);
    const to = { connection: contact, streamId: CORR, authorRole: 'other' };
    for (const engines of [[], undefined, cv.vouchedEnginesFor(undefined)]) {
      await assert.rejects(ho.handOverProposedValues(pro, rel, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }], shownAt: pro.clock, engines, to }), (err) => err.innerObject?.reason === 'no-vouched-engine');
    }
    assert.strictEqual([...her.events.values()].filter(e => e.type === 'correction/entry-v1').length, 0);
  });

  it('[HOV4] refusals as her app\'s, but no identity gate: changed since shown, not-mine, another engine, an invalid correction', async () => {
    const { pro, rel, streams, conv } = await setup([ferritin('c1', 48), ferritin('c2', 48, { extraction: { ...extraction, engine: 'other-engine' } })]);
    await cv.writeQuestion(pro, streams, { kind: 'question', about: DOC, code: 'is-this-yours' });
    let c = await conv();
    assert.strictEqual(c.identity, 'open');
    const at = pro.clock;
    assert.strictEqual(ho.handOverRefusal(c, { candidateId: 'c1', action: 'confirm' }, { shownAt: at, engines: ENGINES }), null);
    assert.strictEqual(ho.handOverRefusal(c, { candidateId: 'c1', action: 'confirm' }, { shownAt: 0, engines: ENGINES }), 'changed-since-shown');
    assert.notStrictEqual(ho.handOverRefusal(c, { candidateId: 'c2', action: 'confirm' }, { shownAt: at, engines: ENGINES }), null);
    assert.strictEqual(ho.handOverRefusal(c, { candidateId: 'c1', action: 'correct' }, { shownAt: at, engines: ENGINES }), 'no-correction');
    assert.strictEqual(ho.handOverRefusal(c, { candidateId: 'zz', action: 'confirm' }, { shownAt: at, engines: ENGINES }), 'unknown-candidate');
    const q = c.questions.find(x => x.code === 'is-this-yours');
    await cv.answerQuestion(pro, rel, { questionId: q.item.id, action: 'not-mine', shownAt: pro.clock });
    c = await conv();
    assert.strictEqual(ho.handOverRefusal(c, { candidateId: 'c1', action: 'confirm' }, { shownAt: pro.clock, engines: ENGINES }), 'not-mine');
  });

  it('[HOV5] a value she already has, from her events read through the grant: one event for one candidate, not this document\'s', async () => {
    const { conv } = await setup([ferritin('c1', 48), ferritin('c2', 84), ferritin('c3', 48)]);
    const c = await conv();
    const ev = (id, content, clientData = { hdsTimePrecision: 'day' }) => ({ id, type: 'concentration/ug-l', content, time: D, streamIds: [streamOf('body-blood-serum-ferritin')], clientData });
    assert.deepStrictEqual(ho.existingValueMatches(c, [ev('e1', 48)], { about: DOC }), [{ candidateId: 'c1', eventId: 'e1' }]);
    assert.deepStrictEqual(ho.existingValueMatches(c, [ev('e1', 48, { hdsTimePrecision: 'day', sourceKey: `hds-reader:document:${DOC}:c9` })], { about: DOC }), []);
    assert.deepStrictEqual(ho.existingValueMatches(c, [ev('e1', 48), ev('e2', 48), ev('e3', 84)], { about: DOC }).map(m => m.candidateId).sort(), ['c1', 'c2', 'c3']);
  });

  it('[HOV5b] 2.121.0 (4.77.0): an ask is never a value she already has; handed over only as asked on its card; without proposal, typed as a not-read box', async () => {
    const box = (column) => ({ grid: { row: 2, column }, anchor: { eventId: DOC, attachmentId: 'att1', page: 1, bbox: [column * 2.5, 22.4, 2.5, 12.9] } });
    const asked = ferritin('a1', 48, { status: 'ask', reason: 'marked-unsure', printed: { label: 'Ferritine', value: '48 ?' } });
    const { proposal: _p, ...disputed } = { ...ferritin('d1', 48), ...box(5), status: 'ask', reason: 'marked-unsure', printed: { label: '5', value: 'L ? AD' } };
    const { conv } = await setup([ferritin('c1', 48), asked, disputed]);
    const c = await conv();
    const ev = { id: 'e1', type: 'concentration/ug-l', content: 48, time: D, streamIds: [streamOf('body-blood-serum-ferritin')], clientData: { hdsTimePrecision: 'day' } };
    assert.deepStrictEqual(ho.existingValueMatches(c, [ev, { ...ev, id: 'e2' }], { about: DOC }), [{ candidateId: 'c1', eventId: 'e1' }]);
    const p = { shownAt: 1e9, engines: ENGINES };
    assert.strictEqual(ho.handOverRefusal(c, { candidateId: 'a1', action: 'confirm' }, p), 'status');
    assert.strictEqual(ho.handOverRefusal(c, { candidateId: 'a1', action: 'confirm' }, { ...p, ask: true }), null);
    assert.strictEqual(ho.handOverRefusal(c, { candidateId: 'd1', action: 'confirm' }, { ...p, ask: true }), 'no-proposal');
    const bleeding = { itemKey: 'body-vulva-bleeding', type: 'ratio/proportion', content: 0.5 };
    assert.strictEqual(ho.enteredRefusal(c, { candidateId: 'd1', value: bleeding, time: D }, { ...p, now: D }), null);
    assert.strictEqual(ho.enteredRefusal(c, { candidateId: 'a1', value: bleeding, time: D }, { ...p, now: D }), 'not-a-not-read-box', 'an ask with a proposal is confirmed or corrected, not typed');
  });

  it('[HOV5c] 2.121.0 (4.77.0): handOverProposedValues sends an ask alone with its box; mixed with another value it is refused and the rest sent', async () => {
    const asked = ferritin('a1', 48, { status: 'ask', reason: 'marked-unsure', printed: { label: 'Ferritine', value: '48 ?' } });
    const { pro, rel, her, contact } = await setup([ferritin('c1', 84), asked]);
    await ho.setReaderCheckConsent(her, CORR, true);
    const to = { connection: contact, streamId: CORR, authorRole: 'other' };
    const mixed = await ho.handOverProposedValues(pro, rel, { about: DOC, decisions: [{ candidateId: 'c1', action: 'confirm' }, { candidateId: 'a1', action: 'confirm' }], shownAt: pro.clock, engines: ENGINES, to });
    assert.deepStrictEqual([mixed.refused, mixed.sent.map(s => s.candidateId)], [[{ candidateId: 'a1', reason: 'ask-not-alone' }], ['c1']]);
    const alone = await ho.handOverProposedValues(pro, rel, { about: DOC, decisions: [{ candidateId: 'a1', action: 'confirm' }], shownAt: pro.clock, engines: ENGINES, to });
    assert.deepStrictEqual([alone.refused, alone.sent.map(s => s.candidateId)], [[], ['a1']]);
    const add = her.events.get(alone.sent[0].correctionId);
    assert.ok(!JSON.stringify(add).includes('?'), 'the mark is not sent');
  });

  it('[HOV5d] 2.122.0 (4.78.0): a box\'s stamp is handed over only from a screen that showed it, as an add; a stamp-differs box whole', async () => {
    const box = (column) => ({ grid: { row: 2, column }, anchor: { eventId: DOC, attachmentId: 'att1', page: 1, bbox: [column * 2.5, 22.4, 2.5, 12.9] } });
    const proposal = (id) => ({ itemKey: 'fertility-cycles-chart-stamp', type: 'fertility/chart-stamp-v1', content: { method: 'creighton', stamp: id }, time: D, clientData: { hdsTimePrecision: 'day' } });
    const stampOf = (candidateId, column, id, over = {}) => ({ kind: 'proposed-value', about: DOC, candidateId, printed: { label: String(column), value: id }, ...box(column), proposal: proposal(id), status: 'check', extraction: { ...extraction, backend: 'pixels' }, ...over });
    const differs = { status: 'ask', reason: 'stamp-differs' };
    const { pro, rel, her, contact, conv } = await setup([
      ferritin('c1', 84), stampOf('s1', 3, 'green'),
      ferritin('c2', 48, { ...box(4), printed: { label: '4', value: '48' }, ...differs }), stampOf('s2', 4, 'red', differs)
    ]);
    await ho.setReaderCheckConsent(her, CORR, true);
    const c = await conv();
    const p = { shownAt: 1e9, engines: ENGINES };
    assert.strictEqual(ho.handOverRefusal(c, { candidateId: 's1', action: 'confirm' }, p), 'stamp-not-shown');
    assert.strictEqual(ho.handOverRefusal(c, { candidateId: 's1', action: 'confirm' }, { ...p, stampsShown: ['s1'] }), null);
    const to = { connection: contact, streamId: CORR, authorRole: 'health-educator' };
    const send = (decisions, stampsShown) => ho.handOverProposedValues(pro, rel, { about: DOC, decisions, shownAt: pro.clock, engines: ENGINES, to, ...(stampsShown ? { stampsShown } : {}) });
    const confirm = (...ids) => ids.map(candidateId => ({ candidateId, action: 'confirm' }));
    const unseen = await send(confirm('c1', 's1'));
    assert.deepStrictEqual([unseen.refused, unseen.sent.map(s => s.candidateId)], [[{ candidateId: 's1', reason: 'stamp-not-shown' }], ['c1']]);
    const part = await send(confirm('c2'));
    assert.deepStrictEqual([part.refused, part.sent], [[{ candidateId: 'c2', reason: 'not-whole-box' }], []]);
    const shown = await send(confirm('s1'), ['s1']);
    assert.deepStrictEqual([shown.refused, shown.sent.map(s => s.candidateId)], [[], ['s1']]);
    const add = her.events.get(shown.sent[0].correctionId);
    assert.deepStrictEqual([add.content.kind, add.content.itemKey, add.content.corrected.content], ['add', 'fertility-cycles-chart-stamp', { method: 'creighton', stamp: 'green' }]);
    assert.deepStrictEqual(corrections.checkCorrection(add, { writer: true }), []);
    const whole = await send(confirm('c2', 's2'), ['s2']);
    assert.deepStrictEqual([whole.refused, whole.sent.map(s => s.candidateId)], [[], ['c2', 's2']]);
  });

  it('[HOV6] the people a professional checks for: its inbox accepts, the latest per person, less those revoked', async () => {
    const pro = account();
    pro.streams.push({ id: ':_cmc:inbox', name: 'inbox' });
    const accept = (time, username, extra = {}) => pro.apiOne('events.create', { streamIds: [':_cmc:inbox'], type: 'consent/accept-cmc', time, content: { from: { username, host: 'demo.datasafe.dev' }, inviteEventId: 'inv-' + username, backChannelAccessId: 'bc-' + username, grantedAccess: { apiEndpoint: `https://tok@${username}.demo.datasafe.dev/` }, ...extra } }, 'event');
    await accept(10, 'alice');
    await accept(20, 'alice');
    await accept(10, 'bob');
    await pro.apiOne('events.create', { streamIds: [':_cmc:inbox'], type: 'consent/revoke-cmc', time: 30, content: { username: 'bob' } }, 'event');
    const fakeCmc = { revocationFromEvent: (e) => ({ time: e.time, username: e.content.username }), revocationMatches: (r, rel) => r.username === rel.from.username };
    const people = await ho.requestedRelationshipsOf(pro, fakeCmc);
    assert.deepStrictEqual(people.map(p => [p.username, p.acceptEventId]), [['alice', 'ev-2']]);
  });

  it('[HOV7] B-2026-12-01-8: an accepted group membership is not a person followed (stamped, or its own invite says so)', async () => {
    const pro = account();
    pro.streams.push({ id: ':_cmc:inbox', name: 'inbox' }, { id: ':_cmc:apps:mf', name: 'mf' });
    const trigger = async (membership) => (await pro.apiOne('events.create', { streamIds: [':_cmc:apps:mf'], type: 'consent/request-cmc', content: { request: membership ? { membership: true } : {} } }, 'event')).id;
    const accept = (username, inviteEventId, extra = {}) => pro.apiOne('events.create', { streamIds: [':_cmc:inbox'], type: 'consent/accept-cmc', time: 10, content: { from: { username, host: 'demo.datasafe.dev' }, inviteEventId, grantedAccess: { apiEndpoint: `https://tok@${username}.demo.datasafe.dev/` }, ...extra } }, 'event');
    await accept('her', await trigger(false));
    await accept('the-group', await trigger(true));
    await accept('another-group', 'unknown-trigger', { membership: true });
    await accept('old-core-group', await trigger(true), {});
    const fakeCmc = { revocationFromEvent: (e) => e, revocationMatches: () => false };
    assert.deepStrictEqual((await ho.requestedRelationshipsOf(pro, fakeCmc)).map(p => p.username), ['her']);
  });
});
