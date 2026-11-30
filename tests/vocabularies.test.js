import { assert } from './test-utils/deps-node.js';
import { getHDSModel } from '../ts/index.ts';

// The vocabularies of the pack (data-model 3.46.0), and those bound by codings with named scales (lab-result, 4.50.0).
describe('[VOCB] vocabularies: binds, codings, scales', () => {
  let model;
  before(async () => {
    model = getHDSModel();
    if (!model.isLoaded) await model.load('https://model.datasafe.dev/pack.json');
  });

  it('[VOCB1] a vocabulary bound by codings has no binds; forCoding finds it, forField does not', () => {
    const lr = model.vocabularies.forKey('lab-result');
    assert.ok(lr, 'lab-result in the pack');
    assert.equal(lr.binds, undefined);
    assert.deepEqual(lr.codings.map((c) => c.system), ['http://snomed.info/sct']);
    const { eventType, path } = lr.codings[0];
    assert.equal(model.vocabularies.forCoding(eventType, path).key, 'lab-result');
    assert.equal(model.vocabularies.forField(eventType, path), null);
    assert.equal(model.vocabularies.forCoding('x/y', 'z'), null);
  });

  it('[VOCB2] keyOfCoding: a SNOMED CT Coding to its value key; null for another system, an unknown code or vocabulary', () => {
    const v = model.vocabularies;
    const negative = v.forKey('lab-result').values.negative.snomed;
    assert.equal(v.keyOfCoding('lab-result', { system: 'http://snomed.info/sct', code: negative }), 'negative');
    assert.equal(v.keyOfCoding('lab-result', { system: 'http://loinc.org', code: negative }), null);
    assert.equal(v.keyOfCoding('lab-result', { system: 'http://snomed.info/sct', code: '0' }), null);
    assert.equal(v.keyOfCoding('no-such', { system: 'http://snomed.info/sct', code: negative }), null);
    assert.equal(v.keyOfCoding('lab-result', null), null);
  });

  it('[VOCB3] scale: the named scales, ranked when the pack says so', () => {
    const crosses = model.vocabularies.scale('lab-result', 'crosses');
    assert.equal(crosses.ranked, true);
    assert.ok(crosses.values.includes('plus-1'));
    const presence = model.vocabularies.scale('lab-result', 'presence');
    assert.equal(presence.ranked, undefined);
    assert.equal(model.vocabularies.scale('lab-result', 'none'), null);
    assert.equal(model.vocabularies.scale('medication-when', 'presence'), null);
  });
});
