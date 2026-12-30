import { assert } from './test-utils/deps-node.js';
import { HDSModel } from '../ts/HDSModel/HDSModel.ts';
import { HDSItemDef } from '../ts/HDSModel/HDSItemDef.ts';
import { ucumUnitKey, sameUcumReading, shiftDecimal, rescaleExponent, findRescale, rescalePrinted, checkRescaledFrom, checkedRescaledFrom, rescaledFromText, HDSLibError } from '../ts/index.ts';

/**
 * A value rescaled by its item (data-model 4.100.0 `number.rescale`, 4.101.0 `clientData.hdsRescaledFrom`):
 * the shared test vectors published with the pack, run against the live pack, and direct unit tests.
 */

const MODEL_BASE = 'https://model.datasafe.dev';

function cholesterol () {
  return new HDSItemDef('body-blood-serum-cholesterol-total', {
    streamId: 'body-blood-serum-cholesterol-total',
    type: 'number',
    variations: { eventType: { options: [{ value: 'concentration/mg-dl', label: 'mg/dL' }, { value: 'concentration/mmol-l', label: 'mmol/L' }] } },
    number: { rescale: [{ from: 'g/L', to: 'concentration/mg-dl', factor: 100 }, { from: 'bad' }] },
    fhir: { value: { kind: 'quantity', units: { 'concentration/mg-dl': 'mg/dL', 'concentration/mmol-l': 'mmol/L' } } }
  });
}

describe('[RSC] rescaled values (number.rescale, hdsRescaledFrom)', function () {
  describe('[RSC-V] the shared test vectors (test-vectors/rescale.json) on the live pack', function () {
    this.timeout(30000);
    let vectors;
    let model;
    before(async () => {
      vectors = await (await fetch(`${MODEL_BASE}/test-vectors/rescale.json`, { headers: { accept: 'application/json' } })).json();
      model = new HDSModel(`${MODEL_BASE}/pack.json`);
      await model.load();
    });

    it('[RSC-V0] the pack carries the lists (4.101.0 or later)', () => {
      const [major, minor] = model.modelData.version.split('.').map(Number);
      assert.ok(major > 4 || (major === 4 && minor >= 101), `pack ${model.modelData.version}`);
      for (const key of ['shiftDecimal', 'ucumReading', 'readerCheck', 'write']) assert.ok(vectors[key].length > 0, key);
    });

    it('[RSC-V1] shiftDecimal: every vector', () => {
      for (const { value, k, result } of vectors.shiftDecimal) assert.equal(shiftDecimal(value, k), result, `${value} k=${k}`);
    });

    it('[RSC-V2] ucumReading: every vector', () => {
      for (const { a, b, same } of vectors.ucumReading) {
        assert.equal(sameUcumReading(a, b), same, `${a} ~ ${b}`);
        assert.equal(sameUcumReading(b, a), same, `${b} ~ ${a}`);
      }
    });

    it('[RSC-V3] readerCheck: every vector', () => {
      for (const v of vectors.readerCheck) {
        const itemDef = model.itemsDefs.forKey(v.itemKey);
        const msg = `${v.itemKey} ${v.type} ${v.content} ${JSON.stringify(v.hdsRescaledFrom)}${v.why ? ` (${v.why})` : ''}`;
        assert.equal(checkRescaledFrom(itemDef, v.type, v.content, v.hdsRescaledFrom), v.valid, msg);
        const event = { streamIds: [itemDef.data.streamId], type: v.type, content: v.content, clientData: { hdsRescaledFrom: v.hdsRescaledFrom } };
        assert.equal(checkedRescaledFrom(itemDef, event) != null, v.valid, msg);
        assert.equal(rescaledFromText(itemDef, event) != null, v.valid, msg);
      }
    });

    it('[RSC-V4] write: every vector', () => {
      for (const v of vectors.write) {
        const itemDef = model.itemsDefs.forKey(v.itemKey);
        const { value, unit, refRange, comparator } = v.printed;
        const r = rescalePrinted(itemDef, value, unit, refRange ? { refRange } : {});
        let event;
        if (r == null) {
          // a unit the item offers: stored as printed, no key
          // a units value is a UCUM code, or a scaled quantity { unit, factor }: match the unit the option stores
          // (stored × factor = rendered, so a factor 10^k shifts the rendered reading by +k; data-model 4.106.0)
          const storedReading = (u) => {
            if (typeof u !== 'object' || u == null) return ucumUnitKey(u);
            const k = Math.log10(u.factor);
            const m = /^10\^(-?\d+) (.*)$/.exec(ucumUnitKey(u.unit));
            return Number.isInteger(k) && m != null ? `10^${Number(m[1]) + k} ${m[2]}` : null;
          };
          const [type] = Object.entries(itemDef.data.fhir.value.units).find(([, u]) => storedReading(u) === ucumUnitKey(unit));
          const clientData = {};
          if (refRange) clientData.hdsRefRange = { lowerLimit: Number(refRange.lowerLimit), upperLimit: Number(refRange.upperLimit), text: refRange.text };
          event = { type, content: Number(value), clientData };
        } else {
          assert.equal(r.hdsRescaledFrom.unit, unit, 'the unit as printed');
          const clientData = {};
          if (r.hdsRefRange) clientData.hdsRefRange = r.hdsRefRange;
          if (comparator) clientData.hdsComparator = comparator;
          clientData.hdsRescaledFrom = r.hdsRescaledFrom;
          event = { type: r.eventType, content: r.content, ...(comparator ? { description: `${comparator} ${value} ${unit}` } : {}), clientData };
          assert.ok(checkRescaledFrom(itemDef, event.type, event.content, event.clientData.hdsRescaledFrom), 'what is written passes the reader check');
        }
        assert.deepEqual(event, v.event, `${v.itemKey} ${value} ${unit}`);
      }
    });

    it('[RSC-V5] every entry of the pack: findRescale by reading, a factor 10^k, a to of the item', () => {
      let n = 0;
      for (const itemDef of model.itemsDefs.getAll()) {
        for (const entry of itemDef.rescaleEntries) {
          n++;
          assert.notEqual(rescaleExponent(entry.factor), null, `${itemDef.key} ${entry.from}`);
          assert.ok(itemDef.eventTypes.includes(entry.to), `${itemDef.key} ${entry.to}`);
          assert.deepEqual(findRescale(itemDef, entry.from), entry, `${itemDef.key} ${entry.from}`);
          assert.equal(findRescale(itemDef, ucumUnitKey(entry.from)), null, 'a reading is not a UCUM code');
        }
      }
      assert.ok(n >= 27, `${n} entries`);
    });
  });

  describe('[RSC-U] unit tests', function () {
    it('[RSC-1] ucumUnitKey mirrors the importer\'s reading', () => {
      assert.equal(ucumUnitKey('ug/L'), '10^-6 g/L');
      assert.equal(ucumUnitKey('ng/mL'), '10^-6 g/L');
      assert.equal(ucumUnitKey('g/l'), '10^0 g/L');
      assert.equal(ucumUnitKey('10*3/uL'), '10^9 /L');
      assert.equal(ucumUnitKey('10*6/mL'), '10^9 /L');
      assert.equal(ucumUnitKey('{beats}/min'), 'as written: /min');
      assert.equal(ucumUnitKey('mcg/dL'), 'as written: mcg/dL');
      assert.equal(ucumUnitKey('mg/g'), '10^-3 g/g');
      assert.equal(ucumUnitKey('m[iU]/L'), '10^-3 [IU]/L');
      assert.equal(sameUcumReading('mcg/dL', 'mcg/dL'), true);
      assert.equal(sameUcumReading(null, 'g/L'), false);
    });

    it('[RSC-1b] ucumUnitKey reads the metre (data-model 4.106.0)', () => {
      assert.equal(ucumUnitKey('cm'), '10^-2 m/');
      assert.equal(ucumUnitKey('m'), '10^0 m/');
      assert.equal(ucumUnitKey('mm'), '10^-3 m/');
      assert.equal(ucumUnitKey('km'), '10^3 m/');
      assert.equal(ucumUnitKey('um'), '10^-6 m/');
      assert.equal(sameUcumReading('cm', '10*-2.m'), true);
      assert.equal(sameUcumReading('cm', 'mm'), false);
      assert.equal(sameUcumReading('m', 'min'), false);
      assert.equal(ucumUnitKey('min'), 'as written: min');
      assert.equal(ucumUnitKey('mmol/L'), '10^-3 mol/L');
      assert.equal(ucumUnitKey('mg/dL'), '10^-2 g/L');
      assert.equal(ucumUnitKey('kg/m2'), 'as written: kg/m2');
      assert.equal(ucumUnitKey('mm[Hg]'), 'as written: mm[Hg]');
      assert.equal(ucumUnitKey('[mi_i]'), 'as written: [mi_i]');
    });

    it('[RSC-2] shiftDecimal works on the digits, never a float product', () => {
      assert.equal(1.15 * 100, 114.99999999999999);
      assert.equal(0.07 * 0.1, 0.007000000000000001);
      assert.equal(shiftDecimal('0.07', -1), '0.007');
      assert.equal(shiftDecimal('4.35', -1), '0.435');
      assert.equal(shiftDecimal('1.15', 2), '115');
      assert.equal(shiftDecimal('-0', 2), '0');
      assert.equal(shiftDecimal('.5', 1), '5');
      assert.equal(shiftDecimal('5.', -1), '0.5');
      assert.equal(shiftDecimal('007.500', 0), '7.5');
      assert.equal(shiftDecimal(String(1e-9), 2), '0.0000001');
      for (const bad of ['', '.', '1,85', '1.2.3', 'e5', '+1', ' 1', 'NaN', '1e']) {
        assert.throws(() => shiftDecimal(bad, 1), (e) => e instanceof HDSLibError && e.innerObject.code === 'rescale-not-a-decimal', bad);
      }
      assert.throws(() => shiftDecimal('1', 0.5), (e) => e.innerObject.code === 'rescale-bad-k');
    });

    it('[RSC-3] rescaleExponent: exact powers of ten only', () => {
      assert.equal(rescaleExponent(100), 2);
      assert.equal(rescaleExponent(0.1), -1);
      assert.equal(rescaleExponent(0.01), -2);
      assert.equal(rescaleExponent(1e9), 9);
      assert.equal(rescaleExponent(1e-9), -9);
      assert.equal(rescaleExponent(1), 0);
      for (const bad of [60, 0, -10, NaN, Infinity, '100']) assert.equal(rescaleExponent(bad), null, String(bad));
    });

    it('[RSC-4] rescaleEntries, findRescale and rescalePrinted', () => {
      const item = cholesterol();
      assert.deepEqual(item.rescaleEntries, [{ from: 'g/L', to: 'concentration/mg-dl', factor: 100 }]);
      assert.deepEqual(new HDSItemDef('x', { type: 'number', eventType: 'mass/kg' }).rescaleEntries, []);
      assert.deepEqual(findRescale(item, 'g/l'), { from: 'g/L', to: 'concentration/mg-dl', factor: 100 });
      assert.equal(findRescale(item, 'mg/dL'), null);
      assert.equal(findRescale(null, 'g/L'), null);
      assert.equal(rescalePrinted(item, '185', 'mg/dL'), null, 'a unit the item offers is stored as printed');
      assert.deepEqual(rescalePrinted(item, 1.85, 'g/l'), {
        eventType: 'concentration/mg-dl', content: 185, hdsRescaledFrom: { value: 1.85, unit: 'g/l' }, entry: { from: 'g/L', to: 'concentration/mg-dl', factor: 100 }
      });
      assert.deepEqual(rescalePrinted(item, '1.15', 'g/L', { refRange: { upperLimit: '2.00', text: '< 2,00' } }).hdsRefRange, { upperLimit: 200, text: '< 2,00' });
      assert.throws(() => rescalePrinted(item, '1,85', 'g/L'), HDSLibError);
    });

    it('[RSC-5] checkRescaledFrom and the display', () => {
      const item = cholesterol();
      const event = { type: 'concentration/mg-dl', content: 185, clientData: { hdsRescaledFrom: { value: 1.85, unit: 'g/L' } } };
      assert.equal(checkRescaledFrom(item, event.type, event.content, event.clientData.hdsRescaledFrom), true);
      assert.equal(rescaledFromText(item, event), '1.85 g/L');
      for (const key of [null, {}, { value: '1.85', unit: 'g/L' }, { value: 1.85 }, { value: Infinity, unit: 'g/L' }]) {
        assert.equal(checkRescaledFrom(item, event.type, 185, key), false, JSON.stringify(key));
      }
      assert.equal(checkRescaledFrom(item, event.type, '185', event.clientData.hdsRescaledFrom), false);
      assert.equal(checkRescaledFrom(null, event.type, 185, event.clientData.hdsRescaledFrom), false);
      assert.equal(rescaledFromText(item, { ...event, content: 186 }), null, 'content wins: the key is ignored');
      assert.equal(rescaledFromText(item, { type: 'concentration/mg-dl', content: 185 }), null);
      const zinc = new HDSItemDef('zinc', { type: 'number', number: { rescale: [{ from: 'ug/L', to: 'concentration/mcg-dl', factor: 0.1 }] } });
      assert.equal(rescaledFromText(zinc, { type: 'concentration/mcg-dl', content: 95, clientData: { hdsRescaledFrom: { value: 950, unit: 'ug/L' } } }), '950 µg/L');
      const tiny = new HDSItemDef('a', { type: 'number', number: { rescale: [{ from: 'mg/L', to: 'concentration/mcg-dl', factor: 100 }] } });
      assert.equal(rescaledFromText(tiny, { type: 'concentration/mcg-dl', content: 1e-7, clientData: { hdsRescaledFrom: { value: 1e-9, unit: 'mg/L' } } }), '0.000000001 mg/L');
    });
  });
});
