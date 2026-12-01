import { assert } from './test-utils/deps-node.js';
import { eventToShortText, immunizationText, IMMUNIZATION_CODED } from '../ts/index.ts';
import { getModel } from '../ts/HDSModel/HDSModelInitAndSingleton.ts';

// Vaccinations (data-model 4.65.0, plan 133 Part C): the item and the short text.

const modelURL = 'https://model.datasafe.dev/pack.json';

const MMR = {
  label: { en: 'MMR' },
  codes: [{ system: 'http://hl7.org/fhir/sid/cvx', code: '03', display: 'measles, mumps and rubella virus vaccine' }]
};

describe('[IMMZ] vaccinations', function () {
  before(async () => {
    await getModel().load(modelURL);
  });

  it('[IMMZ-1] an immunization/coded-v1 event resolves to the imported item immunization-coded', () => {
    const itemDef = getModel().itemsDefs.forEvent({ type: IMMUNIZATION_CODED, streamIds: ['immunization'] }, false);
    assert.ok(itemDef, 'item found');
    assert.strictEqual(itemDef.key, 'immunization-coded');
    assert.strictEqual(itemDef.data.type, 'imported');
  });

  it('[IMMZ-2] the vaccine, then its lot', () => {
    assert.strictEqual(immunizationText({ vaccine: MMR }), 'MMR');
    assert.strictEqual(immunizationText({ vaccine: MMR, lotNumber: ' AB123 ', primarySource: true }), 'MMR (lot AB123)');
    assert.strictEqual(immunizationText({ vaccine: MMR, lotNumber: '' }), 'MMR');
    assert.strictEqual(eventToShortText({ type: IMMUNIZATION_CODED, streamIds: ['immunization'], content: { vaccine: MMR, lotNumber: 'AB123', notes: 'Left arm' } }), 'MMR (lot AB123)');
  });

  it('[IMMZ-3] a vaccine without a label falls back to the first display; never the bare code', () => {
    assert.strictEqual(immunizationText({ vaccine: { label: { fr: 'ROR' }, codes: MMR.codes } }), 'ROR');
    assert.strictEqual(immunizationText({ vaccine: { label: {}, codes: [{ system: 'http://hl7.org/fhir/sid/cvx', code: '03' }, { system: 'http://snomed.info/sct', code: '871831003', display: 'MMR vaccine' }] } }), 'MMR vaccine');
    assert.strictEqual(immunizationText({ vaccine: { codes: [{ system: 'http://hl7.org/fhir/sid/cvx', code: '03' }] } }), null);
    assert.strictEqual(immunizationText(null), null);
    assert.strictEqual(immunizationText('MMR'), null);
  });
});
