import { assert } from './test-utils/deps-node.js';
import { curation } from '../ts/index.ts';

// A third party's curation of a value (data-model 4.59.0, PROVENANCE.md § clientData.hdsCuration).

const CLIENT_DATA = { related: { doc1: true }, hdsTimePrecision: 'day', sourceKey: 'hds-reader:document:doc1:c-1' };
const EVENT = { id: 'ev1', streamIds: ['body-vulva-bleeding'], type: 'ratio/proportion', content: 0.5, time: 1773316800, modified: 1773320000.5, modifiedBy: 'her', clientData: CLIENT_DATA };

/** A fake connection: events.getOne / events.update on one event, with or without history. */
function fakeConnection ({ keepsHistory = true, accessId = 'acc-curator', event = EVENT } = {}) {
  let head = structuredClone(event);
  const history = [];
  const calls = [];
  return {
    calls,
    get head () { return head; },
    async accessInfo () { return { id: accessId }; },
    async apiOne (method, params, key) {
      calls.push({ method, params: structuredClone(params) });
      if (method === 'events.getOne') {
        if (params.includeHistory) return { event: head, history: keepsHistory ? history : [] };
        return key ? head : { event: head };
      }
      if (method === 'events.update') {
        history.push(structuredClone(head));
        const { clientData, ...fields } = params.update;
        head = { ...head, ...fields, modified: head.modified + 10, modifiedBy: accessId };
        if (clientData) {
          head.clientData = { ...head.clientData };
          for (const [k, v] of Object.entries(clientData)) { if (v === null) delete head.clientData[k]; else head.clientData[k] = v; }
        }
        return head;
      }
      throw new Error('unexpected ' + method);
    }
  };
}

describe('[CURA] curation of a value (data-model 4.59.0)', () => {
  it('[CURA1] curationOf reads tolerantly: unknown role and reason are other, unknown fields dropped, none without activity or appliedBy', () => {
    assert.equal(curation.curationOf(EVENT), null);
    assert.equal(curation.curationOf({ clientData: { hdsCuration: { appliedBy: 'curator' } } }), null);
    assert.equal(curation.curationOf({ clientData: { hdsCuration: { activity: 'correct', appliedBy: 'delegate' } } }), null);
    const c = curation.curationOf({ clientData: { hdsCuration: { activity: 'correct', role: 'researcher', appliedBy: 'curator', accessId: 'a', recorded: 5, reason: 'typo', changed: ['content', 3], note: 'x' } } });
    assert.deepEqual(c, { activity: 'correct', role: 'other', appliedBy: 'curator', accessId: 'a', recorded: 5, reason: 'other', changed: ['content'] });
  });

  it('[CURA2] the badge: correct is corrected; an unknown activity is changed when a field changed, else checked', () => {
    assert.equal(curation.curationBadgeOf({ activity: 'correct', changed: ['content'] }), 'corrected');
    assert.equal(curation.curationBadgeOf({ activity: 'amend', changed: ['content'] }), 'changed');
    assert.equal(curation.curationBadgeOf({ activity: 'verify', changed: [] }), 'checked');
  });

  it('[CURA3] curationUpdateOf writes the changed fields and the key, replacesModified the event\'s modified', () => {
    const { update, curation: c } = curation.curationUpdateOf(EVENT, { content: 0, time: EVENT.time }, { role: 'health-educator', reason: 'misread', accessId: 'acc-curator', now: 1773400000 });
    assert.deepEqual(update, { content: 0, clientData: { hdsCuration: c } });
    assert.deepEqual(c, { activity: 'correct', role: 'health-educator', appliedBy: 'curator', accessId: 'acc-curator', recorded: 1773400000, reason: 'misread', changed: ['content'], replacesModified: 1773320000.5 });
    const withKey = curation.curationUpdateOf(EVENT, { time: 1773403200, clientData: { hdsTimePrecision: 'day', hdsComparator: '<' } }, { role: 'other', reason: 'date-misplaced', accessId: 'a' });
    assert.deepEqual(withKey.curation.changed, ['time', 'clientData']);
    assert.equal(withKey.update.clientData.hdsComparator, '<');
  });

  it('[CURA4] curationUpdateOf refuses nothing changed, a trashed event, a field or key a curation does not change, an unknown role or reason', () => {
    const p = { role: 'nurse', reason: 'misread', accessId: 'a' };
    const reasonOf = (fn) => { try { fn(); } catch (e) { return e.innerObject?.reason; } return null; };
    assert.equal(reasonOf(() => curation.curationUpdateOf(EVENT, { content: 0.5 }, p)), 'nothing-changed');
    assert.equal(reasonOf(() => curation.curationUpdateOf({ ...EVENT, trashed: true }, { content: 0 }, p)), 'trashed');
    assert.equal(reasonOf(() => curation.curationUpdateOf(EVENT, { trashed: true }, p)), 'invalid-change');
    assert.equal(reasonOf(() => curation.curationUpdateOf(EVENT, { clientData: { sourceKey: 'x' } }, p)), 'invalid-change');
    assert.equal(reasonOf(() => curation.curationUpdateOf(EVENT, { content: 0 }, { ...p, role: 'researcher' })), 'invalid-role');
    assert.equal(reasonOf(() => curation.curationUpdateOf(EVENT, { content: 0 }, { ...p, reason: 'typo' })), 'invalid-reason');
  });

  it('[CURA5] curateValue writes the version and the key, reads the history once, the access from accessInfo', async () => {
    const conn = fakeConnection();
    const { event, curation: c } = await curation.curateValue(conn, 'ev1', { content: 0 }, { role: 'health-educator', reason: 'misread' });
    assert.equal(event.content, 0);
    assert.equal(c.accessId, 'acc-curator');
    assert.deepEqual(curation.curationOf(conn.head), c);
    assert.equal(conn.head.clientData.sourceKey, EVENT.clientData.sourceKey, 'other keys untouched');
    assert.deepEqual(conn.calls.map(x => x.method), ['events.getOne', 'events.update', 'events.getOne']);
    assert.ok(curation.isCurationTrusted(conn.head));
  });

  it('[CURA6] curateValue on a platform without history writes the value back and throws no-history', async () => {
    const conn = fakeConnection({ keepsHistory: false });
    await assert.rejects(curation.curateValue(conn, 'ev1', { content: 0 }, { role: 'other', reason: 'other' }), (e) => e.innerObject?.reason === 'no-history');
    assert.equal(conn.head.content, 0.5);
    assert.equal(conn.head.clientData.hdsCuration, undefined);
  });

  it('[CURA7] originalVersionOf walks replacesModified back to her version, through two curations', async () => {
    const conn = fakeConnection();
    await curation.curateValue(conn, 'ev1', { content: 0 }, { role: 'nurse', reason: 'misread' });
    await curation.curateValue(conn, 'ev1', { content: 0.25 }, { role: 'midwife', reason: 'method-rule', accessId: 'acc-other' });
    const { history } = await conn.apiOne('events.getOne', { id: 'ev1', includeHistory: true });
    const original = curation.originalVersionOf(conn.head, history);
    assert.equal(original.content, 0.5);
    assert.equal(curation.originalVersionOf(EVENT, history), null, 'not curated');
    assert.equal(curation.originalVersionOf(conn.head, []), null, 'a version missing');
  });

  it('[CURA8] trust: a curator\'s key is trusted when its access wrote that version, also after an index write; a person\'s when its correction is related', () => {
    const c = { activity: 'correct', role: 'nurse', appliedBy: 'curator', accessId: 'acc', recorded: 7, reason: 'misread', changed: ['content'], replacesModified: 1 };
    assert.ok(curation.isCurationTrusted({ modifiedBy: 'acc', clientData: { hdsCuration: c } }));
    assert.ok(!curation.isCurationTrusted({ modifiedBy: 'someone', clientData: { hdsCuration: c } }));
    const history = [{ modified: 2, modifiedBy: 'acc', clientData: { hdsCuration: c } }];
    assert.ok(curation.isCurationTrusted({ modifiedBy: 'her', clientData: { hdsCuration: c } }, history));
    const p = { ...c, appliedBy: 'person', accessId: undefined, basedOn: 'corr1' };
    assert.ok(curation.isCurationTrusted({ clientData: { hdsCuration: p, related: { corr1: true } } }));
    assert.ok(!curation.isCurationTrusted({ clientData: { hdsCuration: p } }));
  });

  it('[CURA8b] trust compares the access, not its version: `<id>:<serial>` and a caller id after a space', () => {
    const c = { activity: 'correct', role: 'nurse', appliedBy: 'curator', accessId: 'acc:2', recorded: 7, reason: 'misread', changed: ['content'], replacesModified: 1 };
    assert.ok(curation.isCurationTrusted({ modifiedBy: 'acc', clientData: { hdsCuration: c } }));
    assert.ok(curation.isCurationTrusted({ modifiedBy: 'acc:3 caller', clientData: { hdsCuration: c } }));
    assert.ok(!curation.isCurationTrusted({ modifiedBy: 'acc2:2', clientData: { hdsCuration: c } }));
    const history = [{ modified: 2, modifiedBy: 'acc:2', clientData: { hdsCuration: { ...c, accessId: 'acc' } } }];
    assert.ok(curation.isCurationTrusted({ modifiedBy: 'her', clientData: { hdsCuration: c } }, history));
    const confirm = { activity: 'confirm', role: 'other', appliedBy: 'curator', accessId: 'acc-dlg:5', recorded: 1, changed: [] };
    assert.ok(curation.isCurationTrusted({ createdBy: 'acc-dlg:5', modifiedBy: 'her', clientData: { hdsCuration: confirm } }));
    assert.ok(curation.isCurationTrusted({ createdBy: 'acc-dlg', clientData: { hdsCuration: confirm } }));
    assert.ok(!curation.isCurationTrusted({ createdBy: 'her', modifiedBy: 'acc-dlg', clientData: { hdsCuration: confirm } }));
  });

  it('[CURA9] plainEditClientData nulls the key when a plain edit changes a value field, never on an index write', () => {
    const curated = { ...EVENT, clientData: { ...EVENT.clientData, hdsCuration: { activity: 'correct' } } };
    assert.deepEqual(curation.plainEditClientData(curated, { content: 1 }), { hdsCuration: null });
    assert.deepEqual(curation.plainEditClientData(curated, { content: 0.5, clientData: { hdsPrintedIn: { d: true } } }), {});
    assert.deepEqual(curation.plainEditClientData(EVENT, { content: 1 }), {});
  });

  it('[CURA10] restoreValue writes her value back through two curations, the key off, an index kept; refuses the not curated', async () => {
    const conn = fakeConnection();
    await curation.curateValue(conn, 'ev1', { content: 0 }, { role: 'nurse', reason: 'misread' });
    await curation.curateValue(conn, 'ev1', { content: 0.25, time: EVENT.time + 86400 }, { role: 'midwife', reason: 'date-misplaced', accessId: 'acc-other' });
    const { original } = await curation.curationHistoryOf(conn, 'ev1');
    assert.equal(original.content, 0.5);
    assert.deepEqual(curation.restoreUpdateOf(conn.head, original), { content: 0.5, time: EVENT.time, clientData: { hdsCuration: null } });
    const restored = await curation.restoreValue(conn, 'ev1');
    assert.equal(restored.content, 0.5);
    assert.equal(restored.time, EVENT.time);
    assert.equal(restored.clientData.hdsCuration, undefined);
    assert.equal(restored.clientData.sourceKey, EVENT.clientData.sourceKey);
    await assert.rejects(curation.restoreValue(conn, 'ev1'), (e) => e.innerObject?.reason === 'not-curated');
  });

  // data-model 4.101.0: a value rescaled by its item (1,85 g/L stored 185 mg/dL)
  const RESCALED = { value: 1.85, unit: 'g/L' };
  const RESCALED_EVENT = { ...EVENT, id: 'ev1', streamIds: ['body-blood-serum-cholesterol-total'], type: 'concentration/mg-dl', content: 185, clientData: { ...CLIENT_DATA, hdsRescaledFrom: RESCALED } };

  it('[CURA12] staleRescaledFromOf / plainEditClientData: hdsRescaledFrom null when type, content or streamIds change, never on a time or index write', () => {
    assert.deepEqual(curation.staleRescaledFromOf(RESCALED_EVENT, { content: 190 }), { hdsRescaledFrom: null });
    assert.deepEqual(curation.staleRescaledFromOf(RESCALED_EVENT, { type: 'concentration/mmol-l', content: 4.78 }), { hdsRescaledFrom: null });
    assert.deepEqual(curation.staleRescaledFromOf(RESCALED_EVENT, { streamIds: ['body-blood-serum-ldl'] }), { hdsRescaledFrom: null });
    assert.deepEqual(curation.staleRescaledFromOf(RESCALED_EVENT, { content: 185, time: EVENT.time + 86400 }), {}, 'the value unchanged');
    assert.deepEqual(curation.staleRescaledFromOf(RESCALED_EVENT, { clientData: { hdsPrintedIn: { d: true } } }), {});
    assert.deepEqual(curation.staleRescaledFromOf(EVENT, { content: 1 }), {}, 'no key, nothing to null');
    assert.deepEqual(curation.plainEditClientData(RESCALED_EVENT, { content: 190 }), { hdsRescaledFrom: null });
    const curated = { ...RESCALED_EVENT, clientData: { ...RESCALED_EVENT.clientData, hdsCuration: { activity: 'correct' } } };
    assert.deepEqual(curation.plainEditClientData(curated, { content: 190 }), { hdsRescaledFrom: null, hdsCuration: null });
    assert.deepEqual(curation.plainEditClientData(curated, { time: EVENT.time + 86400 }), { hdsCuration: null });
  });

  it('[CURA13] a curation of the value nulls hdsRescaledFrom, not counted in changed; a change of time keeps it; the rollback writes it back', async () => {
    const p = { role: 'physician', reason: 'misread', accessId: 'a', now: 1773400000 };
    const { update, curation: c } = curation.curationUpdateOf(RESCALED_EVENT, { content: 190 }, p);
    assert.deepEqual(update, { content: 190, clientData: { hdsRescaledFrom: null, hdsCuration: c } });
    assert.deepEqual(c.changed, ['content']);
    assert.deepEqual(curation.curationUpdateOf(RESCALED_EVENT, { time: EVENT.time + 86400 }, p).update.clientData.hdsRescaledFrom, undefined);
    const conn = fakeConnection({ keepsHistory: false, event: RESCALED_EVENT });
    await assert.rejects(curation.curateValue(conn, 'ev1', { content: 190 }, { role: 'other', reason: 'other' }), (e) => e.innerObject?.reason === 'no-history');
    assert.deepEqual([conn.head.content, conn.head.clientData.hdsRescaledFrom], [185, RESCALED], 'written back with its key');
  });

  it('[CURA14] Restore my value writes that version\'s hdsRescaledFrom back (or null when it carried none)', async () => {
    const conn = fakeConnection({ event: RESCALED_EVENT });
    await curation.curateValue(conn, 'ev1', { content: 190 }, { role: 'physician', reason: 'misread' });
    assert.equal(conn.head.clientData.hdsRescaledFrom, undefined, 'the curation dropped the stale key');
    const { original } = await curation.curationHistoryOf(conn, 'ev1');
    assert.deepEqual(curation.restoreUpdateOf(conn.head, original), { content: 185, clientData: { hdsCuration: null, hdsRescaledFrom: RESCALED } });
    const restored = await curation.restoreValue(conn, 'ev1');
    assert.deepEqual([restored.content, restored.clientData.hdsRescaledFrom], [185, RESCALED]);
    // her version carried none, the curated one does (a later writer): null
    const later = { ...RESCALED_EVENT, clientData: { ...RESCALED_EVENT.clientData, hdsCuration: { activity: 'correct' } } };
    assert.deepEqual(curation.restoreUpdateOf(later, { ...EVENT, type: RESCALED_EVENT.type, streamIds: RESCALED_EVENT.streamIds, content: 185 }).clientData, { hdsCuration: null, hdsRescaledFrom: null });
  });

  it('[CURA11] restoreValue refuses when the history no longer holds her version', async () => {
    const conn = fakeConnection({ keepsHistory: false });
    const head = conn.head;
    head.clientData = { ...head.clientData, hdsCuration: { activity: 'correct', appliedBy: 'curator', accessId: 'a', replacesModified: 1, changed: ['content'] } };
    await assert.rejects(curation.restoreValue(conn, 'ev1'), (e) => e.innerObject?.reason === 'no-original');
  });
});

describe('[CURA-C] a delegate\'s confirm (data-model 4.63.0)', () => {
  const CONFIRM = { activity: 'confirm', role: 'other', appliedBy: 'curator', accessId: 'acc-dlg', recorded: 1773400000, changed: [] };

  it('[CURA-C1] confirmCurationOf: the role, the access, an empty changed, no reason; refuses an unknown role or no access', () => {
    assert.deepEqual(curation.confirmCurationOf('other', 'acc-dlg', 1773400000), CONFIRM);
    const reasonOf = (fn) => { try { fn(); } catch (e) { return e.innerObject?.reason; } return null; };
    assert.equal(reasonOf(() => curation.confirmCurationOf('researcher', 'a')), 'invalid-role');
    assert.equal(reasonOf(() => curation.confirmCurationOf('nurse', '')), 'no-access-id');
    assert.deepEqual(curation.CURATION_ACTIVITIES, ['correct', 'confirm']);
  });

  it('[CURA-C2] curationOf keeps no reason on a confirm; the badge is confirmed; trusted only when createdBy is the access', () => {
    const c = curation.curationOf({ clientData: { hdsCuration: CONFIRM } });
    assert.deepEqual(c, CONFIRM);
    assert.equal(curation.curationBadgeOf(c), 'confirmed');
    assert.ok(curation.isCurationTrusted({ createdBy: 'acc-dlg', modifiedBy: 'her', clientData: { hdsCuration: CONFIRM } }));
    assert.ok(!curation.isCurationTrusted({ createdBy: 'her', modifiedBy: 'acc-dlg', clientData: { hdsCuration: CONFIRM } }));
  });

  it('[CURA-C3] originalVersionOf: none for a confirm; a correction over a confirm walks back to the confirmed version', async () => {
    const conn = fakeConnection({ accessId: 'acc-pro' });
    conn.head.clientData = { ...conn.head.clientData, hdsCuration: CONFIRM };
    assert.equal(curation.originalVersionOf(conn.head, []), null);
    await assert.rejects(curation.restoreValue(conn, 'ev1'), (e) => e.innerObject?.reason === 'no-original');
    await curation.curateValue(conn, 'ev1', { content: 0 }, { role: 'nurse', reason: 'misread' });
    const { original } = await curation.curationHistoryOf(conn, 'ev1');
    assert.equal(original.content, 0.5);
    assert.equal(original.clientData.hdsCuration.activity, 'confirm');
  });

  it('[CURA-C4] keepValue (her "It is right") writes only hdsCuration: null; refuses the not curated', async () => {
    const conn = fakeConnection();
    conn.head.clientData = { ...conn.head.clientData, hdsCuration: CONFIRM };
    const kept = await curation.keepValue(conn, 'ev1');
    assert.equal(kept.content, 0.5);
    assert.equal(kept.clientData.hdsCuration, undefined);
    assert.equal(kept.clientData.sourceKey, EVENT.clientData.sourceKey);
    assert.deepEqual(conn.calls.at(-1).params.update, { clientData: { hdsCuration: null } });
    await assert.rejects(curation.keepValue(conn, 'ev1'), (e) => e.innerObject?.reason === 'not-curated');
  });
});
