import { assert } from './test-utils/deps-node.js';
import { HDSModel } from '../ts/HDSModel/HDSModel.ts';
import { initHDSModel, getHDSModel } from '../ts/index.ts';

/**
 * Plausibility envelopes (data-model `number.plausible`, site-agents#94): per-eventType `{ min, max }` on number
 * items, inclusive, on the stored scale, advisory only.
 */

const UNITS = {
  eventType: {
    options: [
      { value: 'concentration/mmol-l', label: 'mmol/L' },
      { value: 'concentration/mg-dl', label: 'mg/dL' }
    ]
  }
};

function makeModel () {
  return {
    items: {
      'body-blood-glucose': {
        version: 'v1',
        label: { en: 'Glucose' },
        description: { en: 'Blood sugar.' },
        streamId: 'body-blood-glucose',
        type: 'number',
        variations: structuredClone(UNITS),
        number: {
          display: { precision: 1 },
          plausible: {
            'concentration/mmol-l': { min: 0.5, max: 60, minSource: 'a', maxSource: 'b' },
            'concentration/mg-dl': { min: 9, max: 1081, derivedFrom: 'concentration/mmol-l' }
          }
        },
        repeatable: 'any'
      },
      'body-blood-ldl': {
        version: 'v1',
        label: { en: 'LDL' },
        description: { en: 'LDL cholesterol.' },
        streamId: 'body-blood-ldl',
        type: 'number',
        variations: structuredClone(UNITS),
        number: { plausible: { 'concentration/mg-dl': { min: 5, max: 1000 } } },
        repeatable: 'any'
      },
      'body-weight': {
        version: 'v1',
        label: { en: 'Body weight' },
        description: { en: 'Your weight.' },
        streamId: 'body-weight',
        eventType: 'mass/kg',
        type: 'number',
        number: { plausible: { 'mass/kg': { min: 0.2, max: 650 } } },
        repeatable: 'any'
      },
      'body-height': {
        version: 'v1',
        label: { en: 'Body height' },
        description: { en: 'Your height.' },
        streamId: 'body-height',
        eventType: 'length/cm',
        type: 'number',
        repeatable: 'any'
      }
    },
    streams: [
      { id: 'body-blood-glucose', name: 'Glucose', parentId: null },
      { id: 'body-blood-ldl', name: 'LDL', parentId: null },
      { id: 'body-weight', name: 'Body weight', parentId: null },
      { id: 'body-height', name: 'Body height', parentId: null }
    ],
    eventTypes: { types: {}, extras: {} },
    settings: {},
    datasources: {}
  };
}

function load (data = makeModel()) {
  const model = new HDSModel('http://fake/pack.json');
  model.loadFromObject(data);
  return model;
}

const MMOL = 'concentration/mmol-l';
const MGDL = 'concentration/mg-dl';

describe('[PLAU] plausibility envelopes', () => {
  it('[PLAU-1] plausibleRange gives the envelope per eventType, the item\'s own eventType by default', () => {
    const model = load();
    assert.deepEqual(model.itemsDefs.forKey('body-weight').plausibleRange(), { min: 0.2, max: 650 });
    assert.deepEqual(model.itemsDefs.forKey('body-weight').plausibleRange('mass/kg'), { min: 0.2, max: 650 });
    const glucose = model.itemsDefs.forKey('body-blood-glucose');
    assert.deepEqual(glucose.plausibleRange(MMOL), { min: 0.5, max: 60 });
    assert.deepEqual(glucose.plausibleRange(MGDL), { min: 9, max: 1081 });
    assert.equal(glucose.plausibleRange(), null, 'a variation item has no own eventType: pass one');
    assert.equal(glucose.plausibleRange('mass/kg'), null);
  });

  it('[PLAU-2] isPlausible is inclusive at both bounds, false outside or on a non-finite value', () => {
    const glucose = load().itemsDefs.forKey('body-blood-glucose');
    assert.equal(glucose.isPlausible(0.5, MMOL), true);
    assert.equal(glucose.isPlausible(60, MMOL), true);
    assert.equal(glucose.isPlausible(0.49, MMOL), false);
    assert.equal(glucose.isPlausible(60.01, MMOL), false);
    assert.equal(glucose.isPlausible(9, MGDL), true);
    assert.equal(glucose.isPlausible(1081, MGDL), true);
    assert.equal(glucose.isPlausible(1081.5, MGDL), false);
    assert.equal(glucose.isPlausible(NaN, MMOL), false);
    assert.equal(glucose.isPlausible(Infinity, MMOL), false);
    const weight = load().itemsDefs.forKey('body-weight');
    assert.equal(weight.isPlausible(650), true);
    assert.equal(weight.isPlausible(651), false);
  });

  it('[PLAU-3] plausibleEventTypes lists the units whose envelope holds the value, in declared order', () => {
    const glucose = load().itemsDefs.forKey('body-blood-glucose');
    assert.deepEqual(glucose.plausibleEventTypes(5.5), [MMOL]);
    assert.deepEqual(glucose.plausibleEventTypes(0.5), [MMOL]);
    assert.deepEqual(glucose.plausibleEventTypes(100), [MGDL]);
    assert.deepEqual(glucose.plausibleEventTypes(1081), [MGDL]);
    assert.deepEqual(glucose.plausibleEventTypes(30), [MMOL, MGDL]);
    assert.deepEqual(glucose.plausibleEventTypes(0.1), []);
    assert.deepEqual(glucose.plausibleEventTypes(2000), []);
    assert.deepEqual(glucose.plausibleEventTypes(NaN), []);
  });

  it('[PLAU-4] no envelope gives null (and [] for plausibleEventTypes)', () => {
    const model = load();
    const height = model.itemsDefs.forKey('body-height');
    assert.equal(height.plausibleRange(), null);
    assert.equal(height.isPlausible(170), null);
    assert.deepEqual(height.plausibleEventTypes(170), []);
    const ldl = model.itemsDefs.forKey('body-blood-ldl');
    assert.equal(ldl.plausibleRange(MMOL), null, 'a unit without an envelope');
    assert.equal(ldl.isPlausible(3, MMOL), null);
    assert.deepEqual(ldl.plausibleRange(MGDL), { min: 5, max: 1000 });
    assert.deepEqual(ldl.plausibleEventTypes(100), [MGDL]);
  });

  it('[PLAU-5] a malformed entry reads as no envelope', () => {
    const data = makeModel();
    data.items['body-weight'].number = { plausible: { 'mass/kg': { min: 10 } } };
    data.items['body-blood-ldl'].number = { plausible: { [MGDL]: { min: 1000, max: 5 } } };
    const model = load(data);
    assert.equal(model.itemsDefs.forKey('body-weight').plausibleRange(), null);
    assert.equal(model.itemsDefs.forKey('body-blood-ldl').plausibleRange(MGDL), null);
  });

  it('[PLAU-6] the published pack: every item answers, consistently, without throwing', async function () {
    this.timeout(10000);
    await initHDSModel();
    for (const item of getHDSModel().itemsDefs.getAll()) {
      for (const type of item.eventTypes) {
        const range = item.plausibleRange(type);
        if (range == null) {
          assert.equal(item.isPlausible(1, type), null);
          continue;
        }
        assert.ok(range.min <= range.max, `${item.key} ${type}: min <= max`);
        assert.equal(item.isPlausible(range.min, type), true);
        assert.ok(item.plausibleEventTypes(range.max).includes(type));
      }
    }
  });
});
