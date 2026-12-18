import { assert } from './test-utils/deps-node.js';
import { eventToShortText, checkNutritionRegimen, nutritionRegimenState, nutritionRegimenText, NUTRITION_REGIMEN } from '../ts/index.ts';
import { getModel, resetModel } from '../ts/HDSModel/HDSModelInitAndSingleton.ts';
import { setPreferredLocales, resetPreferredLocales } from '../ts/localizeText.ts';

const modelURL = 'https://model.datasafe.dev/pack.json';

/** Prescribed nutrition, data-model 4.92.0 (NUTRITION.md): one `nutrition/regimen-v1` event per line. */
describe('[NUTR] prescribed nutrition (data-model 4.92.0)', () => {
  before(async () => {
    resetModel();
    await getModel().load(modelURL);
  });
  afterEach(() => { resetPreferredLocales(); });

  const T = 1741003200; // 2025-03-03T12:00:00Z
  const DAY = 86400;
  const line = (content, extra = {}) => ({ streamIds: ['nutrition-regimen'], type: NUTRITION_REGIMEN, time: T, content, ...extra });
  const dated = (extra = {}) => line({ kind: 'diet', diets: ['low-fat'] }, { clientData: { hdsTimePrecision: 'day' }, ...extra });

  it('[NUTR-1] checkNutritionRegimen: what the schema cannot hold', () => {
    assert.deepEqual(checkNutritionRegimen(line({ kind: 'diet', diets: ['low-microbial'] })), []);
    assert.deepEqual(checkNutritionRegimen(line({ kind: 'diet', name: 'Régime GvHD gastro' })), []);
    assert.deepEqual(checkNutritionRegimen(line({ kind: 'enteral' })), [], 'a line with only kind is valid');
    assert.deepEqual(checkNutritionRegimen(line({ kind: 'diet' })), [{ code: 'diet-says-nothing' }]);
    assert.deepEqual(checkNutritionRegimen(line({ kind: 'diet', name: '  ' })), [{ code: 'diet-says-nothing' }]);
    assert.deepEqual(checkNutritionRegimen(line({ kind: 'diet', diets: [] })), [{ code: 'diet-says-nothing' }]);
    assert.deepEqual(checkNutritionRegimen(line({ kind: 'diet', diets: ['normal', 'low-fat'] })), [{ code: 'normal-not-alone' }]);
    assert.deepEqual(checkNutritionRegimen(line({ kind: 'diet', diets: ['normal'] })), []);
    assert.deepEqual(checkNutritionRegimen(line({ kind: 'diet', diets: ['low-protein', 'high-protein', 'high-potassium', 'low-potassium'] })),
      [{ code: 'opposite-diets', diets: ['high-protein', 'low-protein'] }, { code: 'opposite-diets', diets: ['low-potassium', 'high-potassium'] }]);
    assert.deepEqual(checkNutritionRegimen(line({ kind: 'supplement', diets: ['low-fat'] })), [{ code: 'diets-not-on-diet' }]);
    assert.deepEqual(checkNutritionRegimen(line({ kind: 'supplement' }, { clientData: { hdsTimePrecision: 'unknown' } })), [{ code: 'unknown-time-precision' }]);
    assert.deepEqual(checkNutritionRegimen(line(null)), []);
    assert.deepEqual(checkNutritionRegimen({ type: 'note/txt', content: 'x' }), []);
  });

  it('[NUTR-2] nutritionRegimenState reads the span', () => {
    assert.equal(nutritionRegimenState(line({ kind: 'enteral' }), T + 10 * DAY), 'end-unknown', 'no duration: never in force now');
    assert.equal(nutritionRegimenState(line({ kind: 'enteral' }, { duration: 0 }), T + 10 * DAY), 'end-unknown', '0 reads back as none');
    assert.equal(nutritionRegimenState(line({ kind: 'enteral' }, { duration: null }), T + 10 * DAY), 'in-force');
    assert.equal(nutritionRegimenState(line({ kind: 'enteral' }, { duration: 14 * DAY }), T + 10 * DAY), 'in-force', 'a planned end');
    assert.equal(nutritionRegimenState(line({ kind: 'enteral' }, { duration: 14 * DAY }), T + 14 * DAY), 'ended', 'an exact time ends at its end');
    assert.equal(nutritionRegimenState(line({ kind: 'enteral' }, { duration: 14 * DAY }), T + 20 * DAY), 'ended');
    assert.equal(nutritionRegimenState(line({ kind: 'enteral' }, { duration: null }), T - DAY), 'planned');
    assert.equal(nutritionRegimenState(line({ kind: 'enteral' }), T - DAY), 'planned', 'a later start with no end stated');
    assert.equal(nutritionRegimenState({ type: 'note/txt', time: T }), null);
    assert.equal(nutritionRegimenState(line({ kind: 'enteral' }, { time: NaN })), null);
    assert.equal(typeof nutritionRegimenState(line({ kind: 'enteral' }, { duration: null })), 'string', 'default at: now');
  });

  it('[NUTR-2b] a line known to the day is in force all day on its first and last day', () => {
    // 3 to 17 March 2025: 12:00 UTC on the 3rd, a duration to 12:00 UTC on the 17th
    const span = dated({ duration: 14 * DAY });
    assert.equal(nutritionRegimenState(span, T - 4 * 3600, 'UTC'), 'in-force', '08:00 UTC on the first day');
    assert.equal(nutritionRegimenState(span, T - 11 * 3600, 'Europe/Zurich'), 'in-force', '02:00 in Zurich on the first day');
    assert.equal(nutritionRegimenState(span, T - 14 * 3600, 'Europe/Zurich'), 'planned', '23:00 in Zurich the evening before');
    assert.equal(nutritionRegimenState(span, T + 14 * DAY + 3 * 3600, 'UTC'), 'in-force', '15:00 UTC on the last day');
    assert.equal(nutritionRegimenState(span, T + 15 * DAY - 6 * 3600, 'UTC'), 'ended', 'the next day');
    assert.equal(nutritionRegimenState(dated({ duration: null }), T - 4 * 3600, 'UTC'), 'in-force');
  });

  it('[NUTR-3] short text: name or kind, then diets and daily energy', () => {
    assert.equal(eventToShortText(line({ kind: 'diet', diets: ['low-microbial'] })), 'Diet — Low-microbial');
    assert.equal(eventToShortText(line({ kind: 'diet', name: ' Régime GvHD gastro ', diets: ['low-fiber', 'low-fat', 'lactose-free'] })),
      'Régime GvHD gastro — Low fiber, Low fat, Lactose-free');
    assert.equal(eventToShortText(line({ kind: 'enteral', name: 'Formula X', dailyEnergyValue: 800, dailyEnergyUnit: 'energy/kcal' })),
      'Formula X (Tube feeding) — 800 kcal/day');
    assert.equal(eventToShortText(line({ kind: 'diet', diets: ['high-energy'], dailyEnergyValue: 2000, dailyEnergyUnit: 'energy/kcal' })),
      'Diet — High energy, 2000 kcal/day');
    assert.equal(eventToShortText(line({ kind: 'diet', diets: ['normal'] })), 'Diet — Normal diet');
    assert.equal(eventToShortText(line({ kind: 'supplement' })), 'Oral nutritional supplement');
    setPreferredLocales(['fr']);
    assert.equal(eventToShortText(line({ kind: 'diet', diets: ['gluten-free'] })), 'Régime — Sans gluten');
    assert.equal(eventToShortText(line({ kind: 'supplement', name: 'Produit Y' })), 'Produit Y (Complément nutritionnel oral)');
    assert.equal(eventToShortText(line({ kind: 'enteral', dailyEnergyValue: 500.5, dailyEnergyUnit: 'energy/kcal' })), 'Alimentation par sonde — 500,5 kcal/j');
  });

  it('[NUTR-4] nutritionRegimenText: the pack labels by default; a value with no label as written', () => {
    assert.equal(nutritionRegimenText({ kind: 'enteral' }), 'Tube feeding');
    assert.equal(nutritionRegimenText({ kind: 'diet', diets: ['x'] }), 'Diet — x');
    assert.equal(nutritionRegimenText({ kind: 'diet', diets: ['low-fat'] }, (_v, value) => value), 'diet — low-fat');
    assert.equal(nutritionRegimenText({ name: 'no kind' }), null);
  });
});
