/**
 * Prescribed nutrition (data-model 4.92.0, site-agents#85, documentation/NUTRITION.md): one `nutrition/regimen-v1`
 * event per line (a diet, an oral nutritional supplement or tube feeding), a regimen over a span like `treatment-*`:
 * the period is the event's `time` and `duration`, with no stored status.
 */
import { localizeText, getPreferredLocales } from '../localizeText.ts';
import { getModel } from './HDSModelInitAndSingleton.ts';
import { eventDayNumber } from '../utils/calendarDay.ts';

export const NUTRITION_REGIMEN = 'nutrition/regimen-v1';

/** Diet values that cannot hold together within one line. */
const OPPOSITE_DIETS: readonly [string, string][] = [['high-protein', 'low-protein'], ['low-potassium', 'high-potassium']];

export interface NutritionRegimenIssue {
  code: 'diet-says-nothing' | 'normal-not-alone' | 'opposite-diets' | 'diets-not-on-diet' | 'unknown-time-precision';
  /** `opposite-diets`: the two values. */
  diets?: [string, string];
}

/**
 * Checks of a `nutrition/regimen-v1` event (NUTRITION.md § Fields), all writer errors. The rules the schema cannot
 * hold: `diet-says-nothing` (a `diet` line with neither `diets` nor `name`), `normal-not-alone` (`normal` beside
 * another value), `opposite-diets` (`high-protein` with `low-protein`, `low-potassium` with `high-potassium`),
 * `unknown-time-precision` (`hdsTimePrecision: unknown` is not allowed on this item). Also `diets-not-on-diet`, which
 * the schema refuses too, so that a form calling only this helper sees it. A line with only `kind` is valid. `[]` for
 * another eventType.
 */
export function checkNutritionRegimen (event: any): NutritionRegimenIssue[] {
  if (event?.type !== NUTRITION_REGIMEN) return [];
  const c = event.content;
  const issues: NutritionRegimenIssue[] = [];
  const diets: string[] = Array.isArray(c?.diets) ? c.diets : [];
  if (c?.kind === 'diet' && diets.length === 0 && !hasText(c?.name)) issues.push({ code: 'diet-says-nothing' });
  if (c?.diets != null && c?.kind !== 'diet') issues.push({ code: 'diets-not-on-diet' });
  if (diets.includes('normal') && diets.length > 1) issues.push({ code: 'normal-not-alone' });
  for (const [a, b] of OPPOSITE_DIETS) if (diets.includes(a) && diets.includes(b)) issues.push({ code: 'opposite-diets', diets: [a, b] });
  if (event.clientData?.hdsTimePrecision === 'unknown') issues.push({ code: 'unknown-time-precision' });
  return issues;
}

export type NutritionRegimenState = 'in-force' | 'ended' | 'end-unknown' | 'planned';

/**
 * Where a line stands at `at` (unix **seconds**, default now), read from its span (NUTRITION.md § `time` and
 * `duration`): `planned` (it takes effect later), `in-force` (`duration: null`, or an end still to come: a planned
 * end), `ended`, `end-unknown` (no duration, or 0, which the core reads back as none: "from <date>, end not stated",
 * never counted as in force). A start or end known only to the day (`hdsTimePrecision` / `hdsEndPrecision` `day`,
 * `month`, `year`, `approx`: 12:00 UTC of the date) is compared by calendar day, `at` read in `timeZone` (default the
 * runtime's), so a line is in force all day on its first and last day. Null for another eventType or an event with no
 * time.
 */
export function nutritionRegimenState (event: any, at: number = Date.now() / 1000, timeZone?: string): NutritionRegimenState | null {
  if (event?.type !== NUTRITION_REGIMEN || !Number.isFinite(event.time)) return null;
  const today = eventDayNumber({ time: at }, timeZone);
  const startDated = isDateOnly(event.clientData?.hdsTimePrecision);
  if (startDated ? eventDayNumber(event, timeZone) > today : event.time > at) return 'planned';
  if (event.duration === null) return 'in-force';
  if (!Number.isFinite(event.duration) || event.duration <= 0) return 'end-unknown';
  const end = event.time + event.duration;
  const endPrecision = event.clientData?.hdsEndPrecision ?? event.clientData?.hdsTimePrecision;
  if (isDateOnly(endPrecision)) return Math.floor(end / 86400) >= today ? 'in-force' : 'ended';
  return end > at ? 'in-force' : 'ended';
}

function isDateOnly (precision: any): boolean {
  return precision === 'day' || precision === 'month' || precision === 'year' || precision === 'approx';
}

const PER_DAY = { en: 'kcal/day', fr: 'kcal/j', de: 'kcal/Tag', es: 'kcal/día', it: 'kcal/giorno', 'pt-BR': 'kcal/dia' };

function packLabel (vocabulary: string, value: string): string {
  try {
    return getModel().vocabularies.label(vocabulary, value) ?? value;
  } catch {
    return value;
  }
}

/**
 * Short text of a `nutrition/regimen-v1` content: the line's name, else its kind, then its diets and its daily energy:
 * "Régime GvHD gastro — Low fiber, Low fat, Lactose-free", "Diet — Low-microbial", "Formula X (Tube feeding) — 800
 * kcal/day". A supplement or tube-feeding line with a name keeps its kind beside it, as a product name does not say
 * it. `label(vocabulary, value)` gives a value's label (`nutrition-regimen-kind`, `nutrition-diet`); default: the
 * loaded pack's, the value itself when it has none. Null when the content is not an object with a kind.
 */
export function nutritionRegimenText (content: any, label: (vocabulary: string, value: string) => string = packLabel): string | null {
  if (content == null || typeof content !== 'object' || typeof content.kind !== 'string') return null;
  const kind = label('nutrition-regimen-kind', content.kind);
  const name = hasText(content.name) ? content.name.trim() : null;
  const head = name == null ? kind : (content.kind === 'diet' ? name : `${name} (${kind})`);
  const details: string[] = [];
  if (Array.isArray(content.diets) && content.diets.length > 0) {
    details.push(content.diets.filter((d: any) => typeof d === 'string').map((d: string) => label('nutrition-diet', d)).join(', '));
  }
  if (Number.isFinite(content.dailyEnergyValue) && content.dailyEnergyUnit === 'energy/kcal') {
    details.push(`${localNumber(content.dailyEnergyValue)} ${localizeText(PER_DAY)}`);
  }
  return details.length > 0 ? `${head} — ${details.join(', ')}` : head;
}

function localNumber (value: number): string {
  try {
    return new Intl.NumberFormat(getPreferredLocales()[0], { useGrouping: false, maximumFractionDigits: 10 }).format(value);
  } catch {
    return String(value);
  }
}

function hasText (s: any): boolean {
  return typeof s === 'string' && /\S/.test(s);
}
