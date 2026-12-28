import { assert } from './test-utils/deps-node.js';
import { labResultThemesOf, labResultThemeOf, codedStreamFor, codedStreamForTheme, checkLabResultCoded, optInItemOfLoinc } from '../ts/index.ts';
import { HDSLibError } from '../ts/errors.ts';
import { getModel, resetModel } from '../ts/HDSModel/HDSModelInitAndSingleton.ts';

/**
 * Which coded stream a lab result with no item of its own goes to (data-model 4.91.0, BLOOD-CHEMISTRY.md § Which coded
 * stream): `pack.labResultThemes`, read by writers (`codedStreamFor`) and held by `checkLabResultCoded`.
 */

const modelURL = 'https://model.datasafe.dev/pack.json';

const THEMES = {
  themes: { infection: { closed: false }, immunity: { closed: true }, drugs: { closed: false } },
  streams: {
    'body-blood-coded': { infection: 'body-blood-infection-coded', immunity: 'body-blood-immunity-coded', drugs: 'body-blood-drugs-coded' },
    'body-csf-coded': { infection: 'body-csf-infection-coded' }
  },
  system: 'http://loinc.org',
  codes: { '20447-9': 'infection', '5196-1': 'infection', '16935-9': 'immunity', '22322-2': 'immunity', '11253-2': 'drugs' }
};

const STREAMS = ['body-blood-coded', 'body-blood-infection-coded', 'body-blood-immunity-coded', 'body-blood-drugs-coded', 'body-csf-coded', 'body-csf-infection-coded'];

function makeModel (withThemes = true) {
  const items = {
    'body-blood-serum-ferritin': {
      version: 'v1',
      label: { en: 'Ferritin' },
      description: { en: 'Ferritin in serum.' },
      streamId: 'body-blood-serum-ferritin',
      eventType: 'concentration/ug-l',
      type: 'number',
      references: { loinc: ['2276-4'] }
    }
  };
  const streams = [
    { id: 'body', name: 'Body', parentId: null },
    { id: 'body-blood', name: 'Blood', parentId: 'body' },
    { id: 'body-csf', name: 'CSF', parentId: 'body' },
    { id: 'body-blood-serum-ferritin', name: 'Ferritin', parentId: 'body-blood' }
  ];
  items['body-blood-serum-zinc'] = { version: 'v1', label: { en: 'Zinc' }, description: { en: 'Zinc.' }, streamId: 'body-blood-serum-zinc', eventType: 'concentration/ug-dl', type: 'number', references: { loinc: ['2601-3'] } };
  streams.push({ id: 'body-blood-serum-zinc', name: 'Zinc', parentId: 'body-blood' });
  // an opt-in item (data-model 4.104.0): serum hCG owns 21198-7 and 19080-1, guards intact hCG 30243-0
  items['body-blood-serum-hcg'] = { version: 'v1', label: { en: 'hCG' }, description: { en: 'hCG.' }, streamId: 'body-blood-serum-hcg', eventType: 'concentration/iu-l', type: 'number', references: { loinc: ['21198-7'], loincMethod: ['19080-1'], loincGuard: ['30243-0'] } };
  streams.push({ id: 'body-blood-serum-hcg', name: 'hCG', parentId: 'body-blood', consentOptIn: true });
  for (const id of STREAMS) {
    items[id] = { version: 'v1', label: { en: id }, description: { en: id }, streamId: id, eventType: 'lab-result/coded-v1', type: 'imported', repeatable: 'unlimited' };
    streams.push({ id, name: id, parentId: id.startsWith('body-csf') ? 'body-csf' : 'body-blood' });
  }
  return withThemes ? { items, streams, labResultThemes: THEMES } : { items, streams };
}

const result = (streamId, ...codes) => ({
  streamIds: [streamId],
  type: 'lab-result/coded-v1',
  content: { analyte: { label: { en: 'X' }, codes: codes.map((c) => (c.includes(':') ? { system: 'urn:oid:1.2.3', code: c } : { system: 'http://loinc.org', code: c })) }, valueText: 'x' }
});

describe('[LABT] lab result themes (data-model 4.91.0)', () => {
  let model;
  before(() => {
    resetModel();
    model = getModel();
    model.loadFromObject(makeModel());
  });
  after(() => { resetModel(); });

  it('[LABT-1] labResultThemesOf reads the pack table', () => {
    assert.deepEqual(labResultThemesOf(model).streams['body-csf-coded'], { infection: 'body-csf-infection-coded' });
  });

  it('[LABT-2] labResultThemeOf: one code, several codings, a conflict', () => {
    assert.equal(labResultThemeOf('20447-9', model), 'infection');
    assert.equal(labResultThemeOf('16935-9', model), 'immunity');
    assert.equal(labResultThemeOf('2947-0', model), null, 'not listed: the writer applies the class rule');
    assert.equal(labResultThemeOf(null, model), null);
    assert.equal(labResultThemeOf([], model), null);
    assert.equal(labResultThemeOf(['2947-0', '5196-1'], model), 'infection', 'a themed coding beside an unthemed one');
    assert.throws(() => labResultThemeOf(['5196-1', '16935-9'], model), (e) => e instanceof HDSLibError && e.innerObject.code === 'lab-result-themes-conflict');
  });

  it('[LABT-3] codedStreamFor: the theme stream beside the residual one, else the residual one', () => {
    assert.equal(codedStreamFor('body-blood-coded', '20447-9', {}, model), 'body-blood-infection-coded');
    assert.equal(codedStreamFor('body-blood-coded', '16935-9', {}, model), 'body-blood-immunity-coded');
    assert.equal(codedStreamFor('body-blood-coded', '11253-2', {}, model), 'body-blood-drugs-coded');
    assert.equal(codedStreamFor('body-blood-coded', '2947-0', {}, model), 'body-blood-coded');
    assert.equal(codedStreamFor('body-blood-coded', null, {}, model), 'body-blood-coded');
    assert.equal(codedStreamFor('body-blood-coded', [], {}, model), 'body-blood-coded');
    assert.equal(codedStreamFor('body-csf-coded', '20447-9', {}, model), 'body-csf-infection-coded');
    assert.equal(codedStreamFor('body-csf-coded', '11253-2', {}, model), 'body-csf-coded', 'no drugs stream for CSF');
    assert.equal(codedStreamFor('body-csf-coded', '16935-9', {}, model), 'body-csf-coded', 'immunity is a blood theme');
    assert.equal(codedStreamFor('body-blood-coded', ['2947-0', '22322-2'], {}, model), 'body-blood-immunity-coded');
    const notCoded = (e) => e instanceof HDSLibError && e.innerObject.code === 'lab-result-themes-not-coded-stream';
    assert.throws(() => codedStreamFor('body-blood-infection-coded', '20447-9', {}, model), notCoded);
    assert.throws(() => codedStreamFor('body-blood-serum-ferritin', '20447-9', {}, model), notCoded);
  });

  it('[LABT-4] the class theme: for unlisted codes only; the table and an owning item win; never a closed theme', () => {
    assert.equal(codedStreamFor('body-blood-coded', '2947-0', { classTheme: 'infection' }, model), 'body-blood-infection-coded');
    assert.equal(codedStreamFor('body-csf-coded', '2947-0', { classTheme: 'drugs' }, model), 'body-csf-coded');
    assert.equal(codedStreamFor('body-blood-coded', '16935-9', { classTheme: 'infection' }, model), 'body-blood-immunity-coded', 'the table wins');
    assert.equal(codedStreamFor('body-blood-coded', '2601-3', { classTheme: 'drugs' }, model), 'body-blood-coded', 'an owned code: the residual stream');
    const closed = (e) => e instanceof HDSLibError && e.innerObject.code === 'lab-result-themes-closed-theme';
    assert.throws(() => codedStreamFor('body-blood-coded', '2947-0', { classTheme: 'immunity' }, model), closed);
    assert.throws(() => codedStreamFor('body-blood-coded', '2947-0', { classTheme: 'molecular' }, model), (e) => e.innerObject.code === 'lab-result-themes-unknown-theme');
    // no LOINC code: codedStreamForTheme
    assert.equal(codedStreamForTheme('body-csf-coded', 'infection', model), 'body-csf-infection-coded');
    assert.equal(codedStreamForTheme('body-blood-coded', null, model), 'body-blood-coded');
    assert.throws(() => codedStreamForTheme('body-blood-coded', 'immunity', model), closed);
  });

  it('[LABT-5] checkLabResultCoded: a code on the stream the table gives it passes', () => {
    assert.deepEqual(checkLabResultCoded(result('body-blood-infection-coded', '20447-9'), model), []);
    assert.deepEqual(checkLabResultCoded(result('body-blood-immunity-coded', '16935-9'), model), []);
    assert.deepEqual(checkLabResultCoded(result('body-csf-coded', '11253-2'), model), [], 'no drugs stream for CSF: residual');
    assert.deepEqual(checkLabResultCoded(result('body-csf-coded', '16935-9'), model), [], 'immunity is a blood theme');
    assert.deepEqual(checkLabResultCoded(result('body-blood-coded', '2947-0'), model), []);
    // an unlisted code on an open theme: the class rule may have put it there
    assert.deepEqual(checkLabResultCoded(result('body-blood-infection-coded', '2947-0'), model), []);
    assert.deepEqual(checkLabResultCoded(result('body-blood-drugs-coded', 'LAB:1'), model), [{ code: 'no-loinc' }]);
    // not a coded stream of the table, or no stream at all: no theme check
    assert.deepEqual(checkLabResultCoded(result('body-blood', '20447-9'), model), []);
    assert.deepEqual(checkLabResultCoded({ ...result('x', '20447-9'), streamIds: undefined }, model), []);
  });

  it('[LABT-6] checkLabResultCoded: wrong-theme-stream', () => {
    assert.deepEqual(checkLabResultCoded(result('body-blood-coded', '20447-9'), model),
      [{ code: 'wrong-theme-stream', loinc: '20447-9', streamId: 'body-blood-coded', expectedStreamId: 'body-blood-infection-coded', theme: 'infection' }]);
    assert.deepEqual(checkLabResultCoded(result('body-blood-infection-coded', '16935-9'), model),
      [{ code: 'wrong-theme-stream', loinc: '16935-9', streamId: 'body-blood-infection-coded', expectedStreamId: 'body-blood-immunity-coded', theme: 'immunity' }]);
    assert.deepEqual(checkLabResultCoded(result('body-csf-infection-coded', '11253-2'), model),
      [{ code: 'wrong-theme-stream', loinc: '11253-2', streamId: 'body-csf-infection-coded', expectedStreamId: 'body-csf-coded', theme: 'drugs' }]);
    assert.deepEqual(checkLabResultCoded(result('body-csf-infection-coded', '16935-9'), model),
      [{ code: 'wrong-theme-stream', loinc: '16935-9', streamId: 'body-csf-infection-coded', expectedStreamId: 'body-csf-coded', theme: 'immunity' }]);
    // every coded stream the event is on is checked
    assert.deepEqual(checkLabResultCoded({ ...result('x', '20447-9'), streamIds: ['body-blood-infection-coded', 'body-blood-coded'] }, model),
      [{ code: 'wrong-theme-stream', loinc: '20447-9', streamId: 'body-blood-coded', expectedStreamId: 'body-blood-infection-coded', theme: 'infection' }]);
    // a bad check digit beside a listed code: both said
    assert.deepEqual(checkLabResultCoded(result('body-blood-coded', '20447-8', '20447-9'), model).map((i) => i.code), ['invalid-loinc', 'wrong-theme-stream']);
  });

  it('[LABT-7] checkLabResultCoded: a closed theme takes listed codes only; codings of two themes', () => {
    assert.deepEqual(checkLabResultCoded(result('body-blood-immunity-coded', '2947-0'), model),
      [{ code: 'closed-theme-unlisted', streamId: 'body-blood-immunity-coded', streamTheme: 'immunity' }]);
    assert.deepEqual(checkLabResultCoded(result('body-blood-immunity-coded', 'LAB:1'), model),
      [{ code: 'no-loinc' }, { code: 'closed-theme-unlisted', streamId: 'body-blood-immunity-coded', streamTheme: 'immunity' }]);
    assert.deepEqual(checkLabResultCoded(result('body-blood-infection-coded', '5196-1', '16935-9'), model),
      [{ code: 'themes-conflict', streamId: 'body-blood-infection-coded', themes: ['infection', 'immunity'] }]);
  });

  it('[LABT-8] a code an item owns: its interim place is the residual stream, never a theme stream', () => {
    const measured = (streamId, code) => { const e = result(streamId, code); e.content = { analyte: e.content.analyte, value: 80, unit: 'ug/dL' }; return e; };
    assert.deepEqual(checkLabResultCoded(measured('body-blood-coded', '2601-3'), model),
      [{ code: 'owned-by-item', itemKey: 'body-blood-serum-zinc', loinc: '2601-3' }]);
    assert.deepEqual(checkLabResultCoded(measured('body-blood-drugs-coded', '2601-3'), model), [
      { code: 'owned-by-item', itemKey: 'body-blood-serum-zinc', loinc: '2601-3' },
      { code: 'owned-on-theme-stream', loinc: '2601-3', itemKey: 'body-blood-serum-zinc', streamId: 'body-blood-drugs-coded', expectedStreamId: 'body-blood-coded', streamTheme: 'drugs' }
    ]);
  });

  it('[LABT-8c] an opt-in analyte is never on a coded stream: owned, guarded or item-coded (data-model 4.104.0)', () => {
    const ITEM = 'https://hds.ngo/fhir/CodeSystem/item';
    assert.equal(model.streams.isConsentOptIn('body-blood-serum-hcg'), true);
    assert.equal(model.streams.isConsentOptIn('body-blood-serum-zinc'), false);
    assert.equal(model.itemsDefs.forLoincGuard('30243-0').key, 'body-blood-serum-hcg');
    assert.equal(model.itemsDefs.forLoinc('30243-0'), null, 'a guarded code is owned by no item');
    assert.equal(optInItemOfLoinc('19080-1', model).key, 'body-blood-serum-hcg');
    assert.equal(optInItemOfLoinc('2601-3', model), null, 'zinc is not opt-in');
    assert.deepEqual(checkLabResultCoded(result('body-blood-coded', '30243-0'), model), [{ code: 'opt-in-on-coded-stream', itemKey: 'body-blood-serum-hcg', loinc: '30243-0' }]);
    assert.deepEqual(checkLabResultCoded(result('body-blood-coded', '19080-1'), model), [{ code: 'opt-in-on-coded-stream', itemKey: 'body-blood-serum-hcg', loinc: '19080-1' }], 'figure-less owned');
    const itemCoded = { ...result('body-blood-coded', '30243-0'), content: { analyte: { label: { en: 'hCG' }, codes: [{ system: ITEM, code: 'body-blood-serum-hcg' }] }, valueText: '< 2' } };
    assert.deepEqual(checkLabResultCoded(itemCoded, model).map((i) => i.code), ['no-loinc', 'opt-in-on-coded-stream'], 'item coding of an opt-in item');
    assert.throws(() => codedStreamFor('body-blood-coded', '30243-0', {}, model), (e) => e.innerObject?.code === 'lab-result-opt-in-kept-aside' || /follows the opt-in of "body-blood-serum-hcg"/.test(e.message));
    assert.throws(() => codedStreamFor('body-blood-coded', ['20447-9', '19080-1'], {}, model), /keep the result aside/);
    assert.equal(codedStreamFor('body-blood-coded', '2601-3', {}, model), 'body-blood-coded', 'a non-opt-in owner is unchanged');
  });

  it('[LABT-8b] a result with no figure of an owned analyte stays coded, on the residual stream (data-model 4.103.0)', () => {
    assert.deepEqual(checkLabResultCoded(result('body-blood-coded', '2601-3'), model), []);
    assert.deepEqual(checkLabResultCoded(result('body-blood-drugs-coded', '2601-3'), model), [
      { code: 'owned-on-theme-stream', loinc: '2601-3', itemKey: 'body-blood-serum-zinc', streamId: 'body-blood-drugs-coded', expectedStreamId: 'body-blood-coded', streamTheme: 'drugs' }
    ]);
  });

  it('[LABT-9] a pack before 4.91.0: no table, the residual stream, no theme issue', () => {
    resetModel();
    const old = getModel();
    old.loadFromObject(makeModel(false));
    try {
      assert.equal(labResultThemesOf(old), null);
      assert.equal(labResultThemeOf('20447-9', old), null);
      assert.equal(codedStreamFor('body-blood-coded', '20447-9', {}, old), 'body-blood-coded');
      assert.equal(codedStreamForTheme('body-blood-coded', 'infection', old), 'body-blood-coded');
      assert.deepEqual(checkLabResultCoded(result('body-blood-coded', '20447-9'), old), []);
    } finally {
      resetModel();
      model = getModel();
      model.loadFromObject(makeModel());
    }
  });

  it('[LABT-10] a table without themes is no table', () => {
    assert.equal(labResultThemesOf({ modelData: { labResultThemes: { streams: {}, codes: {} } } }), null);
  });
});

describe('[LABTP] lab result themes on the published pack', () => {
  before(async () => {
    resetModel();
    await getModel().load(modelURL);
  });

  it('[LABTP-1] every listed code routes as the table says, on every residual stream', () => {
    const table = labResultThemesOf();
    assert.equal(table.themes.immunity.closed, true);
    for (const [residual, byTheme] of Object.entries(table.streams)) {
      for (const [code, theme] of Object.entries(table.codes)) {
        assert.equal(codedStreamFor(residual, code), byTheme[theme] ?? residual, `${residual} ${code}`);
      }
    }
    assert.equal(codedStreamFor('body-blood-coded', '20447-9'), 'body-blood-infection-coded');
    assert.deepEqual(checkLabResultCoded(result('body-blood-coded', '20447-9')).map((i) => i.code), ['wrong-theme-stream']);
  });
});
