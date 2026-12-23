import { localizeText, getPreferredLocales } from '../localizeText.ts';
import { getModel } from './HDSModelInitAndSingleton.ts';
// HDSSettings is still the right source for per-app settings (the dynamic
// `preferred-display-*` keys). Account-level preferences go through the resolver.
import HDSSettings from '../settings/HDSSettings.ts';
import { resolveAccountPreference, hasAccountPreference } from '../settings/accountPreferences.ts';
import type { DateFormat } from '../settings/HDSSettings.ts';
import { LAB_RESULT_CODED, labComparatorOf, labResultCodedText, displaySuffixOf } from './labResults.ts';
import { ENCOUNTER_VISIT, PROVIDER_PRACTITIONER, PROVIDER_ORGANIZATION, encounterShortText } from './encounters.ts';
import { GENETIC_VARIANT_CODED, geneticVariantText } from './genetics.ts';
import { NUTRITION_REGIMEN, nutritionRegimenText } from './nutrition.ts';
import { CHART_STAMP, chartStampText } from './chartStamp.ts';
import { medicationStatusText } from './medication.ts';
import { IMMUNIZATION_CODED, immunizationText } from './immunization.ts';
import { singleComponentValue } from '../converters/EuclidianDistanceEngine.ts';

/** A calendar day: year, month (1-12), day of month. */
interface DayParts { y: number; m: number; d: number }

const DATE_SEPARATORS: Record<DateFormat, (p: DayParts, year: boolean) => string> = {
  'DD.MM.YYYY': (p, year) => pad(p.d) + '.' + pad(p.m) + '.' + (year ? p.y : ''),
  'DD/MM/YYYY': (p, year) => pad(p.d) + '/' + pad(p.m) + (year ? '/' + p.y : ''),
  'MM/DD/YYYY': (p, year) => pad(p.m) + '/' + pad(p.d) + (year ? '/' + p.y : ''),
  'YYYY-MM-DD': isoDay,
};

function isoDay (p: DayParts, year: boolean): string {
  return (year ? p.y + '-' : '') + pad(p.m) + '-' + pad(p.d);
}

function pad (n: number): string { return n < 10 ? '0' + n : String(n); }

export interface FormatEventDateOptions {
  /** Include the year (default `true`). Without it: `15.01.`, `15/01`, `01/15`, `01-15`. */
  year?: boolean;
  /** Put the short weekday name first, in `locale` (default `false`): `Mon 15.01.2024`. */
  weekday?: boolean;
  /** Locale of the words (weekday, month, "about", "date unknown"); defaults to the first preferred locale. */
  locale?: string;
}

/** The format to apply, or null when none is resolved (ISO date then). */
function resolvedDateFormat (): DateFormat | null {
  if (!hasAccountPreference('dateFormat')) return null;
  const fmt = resolveAccountPreference('dateFormat');
  return DATE_SEPARATORS[fmt] ? fmt : null;
}

/** A calendar day in the resolved format (ISO date when none), with the options applied. */
function formatDayParts (p: DayParts, fmt: DateFormat | null, opts: FormatEventDateOptions): string {
  const year = opts.year !== false;
  const text = fmt ? DATE_SEPARATORS[fmt](p, year) : isoDay(p, year);
  if (!opts.weekday) return text;
  const locale = opts.locale ?? getPreferredLocales()[0] ?? 'en';
  let name = '';
  try {
    // Noon UTC of that calendar day, read in UTC: the weekday of the day itself, whatever the host time zone.
    name = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(Date.UTC(p.y, p.m - 1, p.d, 12));
  } catch { /* unknown locale: no weekday rather than a throw */ }
  return name ? name + ' ' + text : text;
}

/** The part of an event `formatEventDate` reads: its time and the partial-date keys of its `clientData`. */
export interface EventDateSource {
  time: number;
  clientData?: {
    /** data-model `documentation/PARTIAL-DATES.md`: `minute`, `day`, `month`, `year`, `approx` or `unknown`. */
    hdsTimePrecision?: string;
    /** The date as the source wrote it; shown after "about" for `approx`. */
    hdsTimeText?: string;
    /** IANA zone of an exact (`minute`) time. */
    hdsTimeZone?: string;
    [key: string]: unknown;
  } | null;
}

const ABOUT = { en: 'about', fr: 'vers', es: 'hacia', it: 'circa', 'pt-BR': 'cerca de' };
const DATE_UNKNOWN = { en: 'date unknown', fr: 'date inconnue', es: 'fecha desconocida', it: 'data sconosciuta', 'pt-BR': 'data desconhecida' };

/** `texts` in `locale` (or its language, `fr` for `fr-CH`) when given and translated, else in the preferred locales. */
function wordIn (texts: Record<string, string>, locale: string | undefined): string {
  if (locale) {
    const word = texts[locale] ?? texts[locale.split('-')[0].toLowerCase()];
    if (word) return word;
  }
  return localizeText(texts) || texts.en;
}

/** Calendar day of `d` in an IANA zone, or null when the zone is unknown. */
function dayPartsInZone (d: Date, timeZone: string): DayParts | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(d);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    return { y: get('year'), m: get('month'), d: get('day') };
  } catch {
    return null;
  }
}

function utcDayParts (d: Date): DayParts {
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

/**
 * Format an event's date, or a Unix timestamp (seconds), as a date string: the local calendar day, in the resolved
 * account/app dateFormat when available, otherwise as an ISO date.
 * `opts.year: false` leaves the year out, `opts.weekday: true` puts the short weekday name first.
 *
 * Given an event, honours its partial date (data-model `PARTIAL-DATES.md`, `clientData.hdsTimePrecision`), read in
 * UTC: `day` the date, `month` "March 1999", `year` "1997" (`opts.year` ignored), `approx` "about spring 1998" from
 * `hdsTimeText` (else "about 1998"); `unknown` "date unknown", never the recording moment its `time` holds;
 * `minute` with `hdsTimeZone` takes the day in that zone. Without a precision, or with one it does not know, the
 * event's date reads as its timestamp's. The words follow `opts.locale` when given, else the preferred locales.
 */
export function formatEventDate (timeOrEvent: number | EventDateSource, opts: FormatEventDateOptions = {}): string {
  const timeSec = typeof timeOrEvent === 'number' ? timeOrEvent : timeOrEvent.time;
  const clientData = typeof timeOrEvent === 'number' ? null : timeOrEvent.clientData;
  const d = new Date(timeSec * 1000);
  const fmt = resolvedDateFormat();
  const locale = opts.locale ?? getPreferredLocales()[0] ?? 'en';
  switch (clientData?.hdsTimePrecision) {
    case 'day':
      return formatDayParts(utcDayParts(d), fmt, opts);
    case 'month':
      return formatMonth(d, locale, opts.year !== false);
    case 'year':
      return String(d.getUTCFullYear());
    case 'approx': {
      const text = typeof clientData.hdsTimeText === 'string' && clientData.hdsTimeText.trim() !== ''
        ? clientData.hdsTimeText.trim()
        : String(d.getUTCFullYear());
      return wordIn(ABOUT, opts.locale) + ' ' + text;
    }
    case 'unknown':
      return wordIn(DATE_UNKNOWN, opts.locale);
    case 'minute': {
      const zoned = typeof clientData.hdsTimeZone === 'string' ? dayPartsInZone(d, clientData.hdsTimeZone) : null;
      if (zoned) return formatDayParts(zoned, fmt, opts);
    }
  }
  // The local calendar day, with or without a date format: the time shown beside it is local (B-2026-10-28-33).
  const parts: DayParts = { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
  return formatDayParts(parts, fmt, opts);
}

/** "March 1999" (or "March" without the year) in `locale`, read in UTC; the ISO `1999-03` for an unknown locale. */
function formatMonth (d: Date, locale: string, year: boolean): string {
  try {
    return new Intl.DateTimeFormat(locale, { month: 'long', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(d);
  } catch {
    const m = pad(d.getUTCMonth() + 1);
    return year ? d.getUTCFullYear() + '-' + m : m;
  }
}

/**
 * Format a calendar date stored as content (`date/iso-8601`, e.g. a date of birth: `"1990-04-12"`) in the
 * resolved date format. The day is read as written: no time-zone shift. Returns null when the string does not
 * start with a valid `YYYY-MM-DD`.
 */
function formatContentDate (content: unknown): string | null {
  if (typeof content !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(content);
  if (!m) return null;
  const parts: DayParts = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  if (parts.m < 1 || parts.m > 12 || parts.d < 1 || parts.d > 31) return null;
  return formatDayParts(parts, resolvedDateFormat(), {});
}

/**
 * Format an event's time as a date + time string.
 * Used for checkbox events where the event time IS the data. A partial date (`hdsTimePrecision` other than
 * `minute`) has no time of day: its date only; `unknown` "date unknown".
 */
export function formatEventDateTime (event: EventDateSource): string {
  const precision = event.clientData?.hdsTimePrecision;
  if (precision === 'day' || precision === 'month' || precision === 'year' || precision === 'approx' || precision === 'unknown') {
    return formatEventDate(event);
  }
  const d = new Date(event.time * 1000);
  const hours = d.getHours();
  const minutes = d.getMinutes();
  // If time is midnight (00:00), show date only — likely no meaningful time
  if (hours === 0 && minutes === 0) return formatEventDate(event);
  return formatEventDate(event) + ' ' + pad(hours) + ':' + pad(minutes);
}

/**
 * Convert an event's content to a short human-readable string.
 * Resolves itemDef from the model (streamId + eventType match).
 *
 * With itemDef: select → localized option label, checkbox → "Yes",
 * number → "60 Kg" (with unit symbol from eventType extras),
 * datasource-search → drug label + intake details, date → ISO date.
 *
 * Without itemDef (fallback): derives unit from eventType symbol if available,
 * for object content produces short textual representation.
 *
 * For a convertible item (cervical fluid, mood) the text ends with where the value came from,
 * e.g. `"Creamy (Apple Health <- Mira)"`; read that as fields with `eventToShortTextWithOrigin`
 * rather than parsing the text.
 */
export function eventToShortText (event: any): string | null {
  return eventToShortTextWithOrigin(event).text;
}

/**
 * Where a convertible value shown by `eventToShortText` came from, as fields
 * (B-2026-10-26-17: consumers parsed it back out of the `(X <- Y n%)` text).
 */
export interface ShortTextOrigin {
  /** Method the value was recorded in (`content.source.key`, e.g. `mira`); null for a raw vector. */
  sourceKey: string | null;
  /** That method's localized name (`Mira`); null when there is no source. */
  sourceName: string | null;
  /** The recorded observation, localized from the method (`Creamy`); null when there is no source. */
  sourceLabel: string | null;
  /** Method the text is shown in when it was converted (`appleHealth`, `_raw`); null when shown as recorded. */
  targetKey: string | null;
  /** That method's localized name; null when shown as recorded. */
  targetName: string | null;
  /**
   * How close the conversion is, 0-100 (`round((1 - matchDistance) * 100)`; the text omits it at 100).
   * Null when the value is shown as recorded (no conversion).
   */
  match: number | null;
}

export interface ShortTextResult {
  /** Exactly what `eventToShortText` returns. */
  text: string | null;
  /** Set for convertible items when a source or a conversion is known; null otherwise. */
  origin: ShortTextOrigin | null;
}

/**
 * `eventToShortText` plus the structured origin of a convertible value: the method it was
 * recorded in, the method it is shown in, and the match of the conversion. The text is the
 * same string `eventToShortText` returns.
 */
export function eventToShortTextWithOrigin (event: any): ShortTextResult {
  const result = shortTextWithOrigin(event);
  // A medication's state (data-model 3.46.0): "skipped (forgot)", "stopped (side effects)", "completed".
  const status = result.text != null ? medicationStatusText(event, vocabularyLabel) : null;
  if (status) result.text += (result.text!.includes(' — ') ? ', ' : ' — ') + status;
  return result;
}

/** One part of a composite entry: the item's field key, its localized label, its value as text. */
export interface CompositePart {
  key: string;
  label: string;
  value: string;
}

/**
 * A composite entry's parts, in the item's order, for an entry's details: each field the item declares that holds a
 * value, labelled ("Type of visit: Teleconsultation", "Reason: Check-up"). A select reads as its option's label (the
 * nearest one for a number between stops), a number in the preferred language's digits, a text as written. Fields
 * the item does not declare (an importer's ids, specialty, participants) and empty ones are left out. `[]` when the
 * event is not a composite of the loaded model.
 */
export function compositeParts (event: any): CompositePart[] {
  const content = event?.content;
  if (content == null || typeof content !== 'object' || Array.isArray(content)) return [];
  let itemDef: any;
  try {
    itemDef = getModel().itemsDefs.forEvent(event, false);
  } catch {
    return [];
  }
  const composite = itemDef?.data?.type === 'composite' ? itemDef.data.composite : null;
  if (!composite || typeof composite !== 'object') return [];
  const parts: CompositePart[] = [];
  for (const [key, def] of Object.entries<any>(composite)) {
    const value = compositePartText(content[key], def);
    if (value == null) continue;
    const label = typeof def?.label === 'string' ? def.label : (localizeText(def?.label) || key);
    parts.push({ key, label, value });
  }
  return parts;
}

/** A label as text: a string as it is, a localized one in the preferred language, `fallback` when there is none. */
function labelText (label: any, fallback: string | null): string | null {
  if (label == null) return fallback;
  if (typeof label === 'string') return label;
  return localizeText(label);
}

function compositePartText (value: any, def: any): string | null {
  if (value == null) return null;
  // A multi-select field (data-model 4.21.0, allergy `categories`): its options' labels, joined; a value with no
  // option as written
  if (Array.isArray(value)) {
    if (def?.type !== 'multi-select' || value.length === 0) return null;
    return value.map((v: any) => labelText(def.options?.find((o: any) => o.value === v)?.label, String(v))).join(', ');
  }
  // A datasource-search field (allergy `allergen`): the chosen entry's label
  if (typeof value === 'object') return def?.type === 'datasource-search' ? labelText(value.label, null) : null;
  if (typeof value === 'string' && value.trim() === '') return null;
  if (def?.type === 'select' && Array.isArray(def.options)) {
    let opt = def.options.find((o: any) => o.value === value);
    if (!opt && typeof value === 'number') opt = nearestNumericOption(def.options, value);
    if (opt?.label) return typeof opt.label === 'string' ? opt.label : (localizeText(opt.label) || String(value));
    return String(value);
  }
  if (typeof value === 'number') return new Intl.NumberFormat(getPreferredLocales()[0]).format(value);
  return String(value);
}

const ALLERGY_CODED = 'allergy/coded-v1';
const ALLERGY_BASIC = 'allergy/basic-v1';
const HIGH_RISK = { en: 'high risk', fr: 'risque élevé', es: 'riesgo alto', it: 'rischio elevato', 'pt-BR': 'alto risco' };

/**
 * An allergy as its allergen (the coded entry's label, or the name as written), then what changes how it reads: a
 * status that is not `active` (its option label, "Resolved") and a `high` criticality. `null` when there is no
 * allergen, so the generic path runs.
 */
function allergyShortText (content: any, itemDef: any): string | null {
  if (content == null || typeof content !== 'object') return null;
  const name = labelText(content.allergen?.label, null) ?? (typeof content.name === 'string' ? content.name.trim() : '');
  if (!name) return null;
  const parts: string[] = [];
  if (content.status === 'inactive' || content.status === 'resolved') {
    // a non-empty string: compositePartText gives its option label, or the value itself
    parts.push(compositePartText(content.status, itemDef?.data?.composite?.status) as string);
  }
  if (content.criticality === 'high') parts.push(localizeText(HIGH_RISK));
  return parts.length > 0 ? `${name} — ${parts.join(', ')}` : name;
}

const ALLERGY_NONE_KNOWN = 'allergy/none-known-v1';

/**
 * A no known allergy (data-model 4.28.0) as its scope's option label ("Medications"), read after the item label "No
 * known allergy"; the value as written when the item is not loaded. `null` when there is no scope, so the generic path
 * runs.
 */
function allergyNoneKnownShortText (content: any, itemDef: any): string | null {
  if (content == null || typeof content !== 'object' || typeof content.scope !== 'string') return null;
  return compositePartText(content.scope, itemDef?.data?.composite?.scope);
}

/** A vocabulary value's localized label, the value itself when the pack has none. */
function vocabularyLabel (vocabulary: string, value: string): string {
  try {
    return getModel().vocabularies.label(vocabulary, value) ?? value;
  } catch {
    return value;
  }
}

function shortTextWithOrigin (event: any): ShortTextResult {
  if (event == null) return { text: null, origin: null };

  const model = getModel();
  const itemDef = model.itemsDefs.forEvent(event, false);
  const content = event.content;

  // Blood pressure has a fixed, self-describing shape ({systolic, diastolic, rate}).
  // Format it eventType-driven so it reads "120/80 ♥72" regardless of whether the
  // itemDef is loaded (its composite fields are numbers, which the generic
  // composite/object formatters would otherwise reduce to a single bare value).
  if (event.type === 'blood-pressure/mmhg-bpm' && content != null && typeof content === 'object') {
    const bp = formatBloodPressure(content);
    if (bp) return { text: bp, origin: null };
  }

  // A coded lab result carries its own analyte and unit: eventType-driven, so it reads the same with or without
  // its `imported` item loaded ("HIV-1 RNA (viral load) < 20 copies/mL", "HBsAg: negative").
  if (event.type === LAB_RESULT_CODED) {
    const lab = labResultCodedText(content);
    if (lab) return { text: lab, origin: null };
  }

  // A genetic variant result (site-agents#37): eventType-driven, "MTHFR C677T: present, heterozygous"; the `imported`
  // item would otherwise fall to the generic object path.
  if (event.type === GENETIC_VARIANT_CODED) {
    const text = geneticVariantText(content);
    if (text) return { text, origin: null };
  }

  // A vaccination (data-model 4.65.0): eventType-driven, "MMR (lot AB123)"; the `imported` item would otherwise fall to
  // the generic object path.
  if (event.type === IMMUNIZATION_CODED) {
    const text = immunizationText(content);
    if (text) return { text, origin: null };
  }

  // A charted stamp (site-agents#67): "Yellow with a baby"; the generic object path would read the method.
  if (event.type === CHART_STAMP) {
    const text = chartStampText(content);
    if (text) return { text, origin: null };
  }

  // Visits and providers (site-agents#24): eventType-driven too, "Hospital stay · Cardiology", a provider's name. The
  // composite item would otherwise read "Type of visit: …" or the first string of the content.
  if (event.type === ENCOUNTER_VISIT || event.type === PROVIDER_PRACTITIONER || event.type === PROVIDER_ORGANIZATION) {
    const text = encounterShortText(event, itemDef, model);
    if (text) return { text, origin: null };
  }

  // Allergies (data-model 4.21.0, plan 133): eventType-driven, "Peanut — high risk", "Lactose — Resolved". The
  // composite would otherwise read its first string field, the status.
  if (event.type === ALLERGY_CODED || event.type === ALLERGY_BASIC) {
    const text = allergyShortText(content, itemDef);
    if (text) return { text, origin: null };
  }
  // A no known allergy (plan 133): its scope, "Medications"; the composite would read the raw `medication`.
  if (event.type === ALLERGY_NONE_KNOWN) {
    const text = allergyNoneKnownShortText(content, itemDef);
    if (text) return { text, origin: null };
  }

  // A prescribed nutrition line (data-model 4.92.0): "Diet — Low-microbial", "Tube feeding: <formula> — 800 kcal/day";
  // the composite would read its name, else the raw kind.
  if (event.type === NUTRITION_REGIMEN) {
    const text = nutritionRegimenText(content, vocabularyLabel);
    if (text) return { text, origin: null };
  }

  if (itemDef) {
    // For checkbox/date items, content may be null — the event time IS the data
    if (content == null && itemDef.data.type === 'checkbox') {
      return { text: formatEventDateTime(event), origin: null };
    }
    if (content == null && itemDef.data.type === 'date') {
      return { text: formatEventDate(event), origin: null };
    }
    // A document: its title (`file/xds-v1`), else the name of its first file (`file/attached` has no content)
    if (itemDef.data.type === 'attachments') {
      const title = content != null && typeof content === 'object' && typeof content.title === 'string' ? content.title : null;
      return { text: title || event.attachments?.[0]?.fileName || null, origin: null };
    }
    if (content == null) return { text: null, origin: null };
    if (itemDef.data.type === 'convertible') {
      return formatConvertible(content, itemDef, model);
    }
    return { text: formatWithItemDef(event, content, itemDef, model), origin: null };
  }
  if (content == null) return { text: null, origin: null };
  return { text: formatFallback(event, content, model), origin: null };
}

function formatWithItemDef (event: any, content: any, itemDef: any, model: any): string | null {
  const type = itemDef.data.type;

  if (type === 'checkbox') {
    return event.type === 'activity/plain' ? 'Yes' : String(content);
  }

  if (type === 'select') {
    return formatSelect(event, content, itemDef, model);
  }

  if (type === 'multi-select') {
    return formatMultiSelect(content, itemDef);
  }

  if (type === 'date') {
    // A date stored as the value (`date/iso-8601`, the date of birth) is the data; otherwise the
    // event's own time is (B-2026-10-26-6: the entry time was shown instead of the stored date).
    return formatContentDate(content) ?? formatEventDate(event);
  }

  if (type === 'datasource-search') {
    return formatDatasource(content);
  }

  if (type === 'slider') {
    return formatSlider(content, itemDef);
  }

  if (type === 'composite') {
    return formatComposite(content, itemDef);
  }

  // A number item on `ratio/generic` (INR, data-model 3.33.0) stores `{ value, relativeTo }` and reads as its value
  if (type === 'number' && event.type === 'ratio/generic' && typeof content?.value === 'number') {
    content = content.value;
  }

  // number, text, composite, etc.
  if (typeof content === 'number') {
    const display = itemDef.data?.number?.display;
    const optionUnit = variationUnitLabel(event.type, itemDef);
    if (display) return withComparator(event, formatNumberDisplay(event.type, content, display, displaySuffixOf(event.type, itemDef, model), model, optionUnit));
    return withComparator(event, formatNumber(event.type, content, model, optionUnit));
  }

  if (typeof content === 'string') {
    return content.length > 60 ? content.slice(0, 60) + '...' : content;
  }

  if (typeof content === 'boolean') {
    return content ? 'Yes' : 'No';
  }

  // Composite / object — try common fields
  return formatObject(content);
}

/**
 * A printed limit reads with its comparator (`< 1.5 ng/mL`, `clientData.hdsComparator`, site-agents#22); an unknown
 * comparator reads `?`, so the figure never shows as exact.
 */
function withComparator (event: any, text: string): string {
  const comparator = labComparatorOf(event);
  if (comparator == null) return text;
  return `${comparator === 'unknown' ? '?' : comparator} ${text}`;
}

function formatFallback (event: any, content: any, model: any): string | null {
  if (typeof content === 'number') {
    return withComparator(event, formatNumber(event.type, content, model));
  }

  if (typeof content === 'string') {
    if (event.type === 'date/iso-8601') {
      const date = formatContentDate(content);
      if (date) return date;
    }
    return content.length > 60 ? content.slice(0, 60) + '...' : content;
  }

  if (typeof content === 'boolean') {
    return content ? 'Yes' : 'No';
  }

  if (typeof content === 'object') {
    return formatObject(content);
  }

  return String(content);
}

const TEST_RESULT_LABELS = {
  positive: { en: 'Positive', fr: 'Positif', es: 'Positivo', it: 'Positivo', 'pt-BR': 'Positivo' },
  negative: { en: 'Negative', fr: 'Négatif', es: 'Negativo', it: 'Negativo', 'pt-BR': 'Negativo' },
  indeterminate: { en: 'Indeterminate', fr: 'Indéterminé', es: 'Indeterminado', it: 'Indeterminato', 'pt-BR': 'Indeterminado' },
};

function formatTestResult (content: number): string {
  if (content === 0) return localizeText(TEST_RESULT_LABELS.indeterminate) || 'Indeterminate';
  const label = content > 0
    ? localizeText(TEST_RESULT_LABELS.positive) || 'Positive'
    : localizeText(TEST_RESULT_LABELS.negative) || 'Negative';
  // Exact -1, 0, 1: label only. Otherwise: label + percentage
  if (content === 1 || content === -1) return label;
  const pct = Math.round(Math.abs(content) * 100);
  return `${label} ${pct}%`;
}

/**
 * The unit an item names for the event's type in its `variations.eventType` options (B-2026-10-27-4): AMH on
 * `concentration/ug-l` reads `ng/mL` (the option label), not `µg/L` (the eventType symbol); prolactin on
 * `concentration/uiu-ml` reads `mIU/L`. Null when the item has no such option or the option has no label.
 *
 * Only `concentration/*` options count: their labels are the clinical unit notation, the one hds-forms-js shows
 * beside the field. Other variation labels are form words (`body-height` `Feet`, `body-weight` `Lbs`), not
 * symbols, so those items keep the eventType symbol and the unit-system conversion.
 */
function variationUnitLabel (eventType: string, itemDef: any): string | null {
  if (typeof eventType !== 'string' || !eventType.startsWith('concentration/')) return null;
  const options = itemDef?.data?.variations?.eventType?.options;
  if (!Array.isArray(options)) return null;
  const option = options.find((o: any) => o?.value === eventType);
  if (option?.label == null) return null;
  const label = typeof option.label === 'string' ? option.label : localizeText(option.label);
  return label ? label.trim() || null : null;
}

/**
 * A number with its unit. `unitLabel` (the item's variation option label, `variationUnitLabel`) takes the place of
 * the eventType symbol when the value is shown in its own type; a unit-system conversion shows the target type's
 * symbol.
 */
function formatNumber (eventType: string, content: number, model: any, unitLabel: string | null = null): string {
  if (eventType === 'test-result/scale') {
    return formatTestResult(content);
  }
  if (eventType === 'ratio/proportion') {
    // A proportion (0-1) reads as a percentage: 0.057 → "5.7 %" (rounding drops float noise, e.g. 5.700000000000001).
    return `${localDigits(Math.round(content * 100 * 1e6) / 1e6)} %`;
  }
  if (hasAccountPreference('unitSystem')) {
    const system = resolveAccountPreference('unitSystem');
    const result = model.conversions.convert(eventType, content, system);
    if (result) {
      const symbol = getSymbol(result.targetEventType, model);
      return symbol ? `${localDigits(result.value)} ${symbol}` : localDigits(result.value);
    }
  }
  const symbol = unitLabel ?? getSymbol(eventType, model);
  return symbol ? `${localDigits(content)} ${symbol}` : localDigits(content);
}

/**
 * A number in the preferred language's decimal separator (`64,2` in French), with the digits it has: no grouping,
 * no rounding beyond float noise (up to 10 decimals), `fixed` decimals when given (an item's `precision`).
 */
function localDigits (value: number, fixed: number | null = null): string {
  if (!Number.isFinite(value)) return String(value);
  const opts: Intl.NumberFormatOptions = fixed != null
    ? { useGrouping: false, minimumFractionDigits: fixed, maximumFractionDigits: fixed }
    : { useGrouping: false, maximumFractionDigits: 10 };
  try {
    return new Intl.NumberFormat(getPreferredLocales()[0], opts).format(value);
  } catch {
    return fixed != null ? value.toFixed(fixed) : String(value);
  }
}

/** Significant digits that strip binary-float noise (`0.42 * 100` → 42), far beyond any assay's precision. */
const FLOAT_NOISE_PRECISION = 12;

/**
 * Format a number item that declares `number.display` (B-2026-10-26-22), as hds-forms-js
 * `NumberInput` shows it on entry (`toDisplayText`): the raw value times `multiplier` (default 1),
 * `precision` decimals when set, else float noise stripped without truncating real decimals; then
 * `suffix` in place of the eventType symbol (AMH `ng/mL` over `µg/L`, sperm concentration `10⁶/mL`
 * over `G/L`, HbA1c `0.057` → `5.7 %`). No unit-system conversion: the item states how it reads.
 *
 * Unit precedence: `suffix` (`display.suffix` when it names this event's unit, `displaySuffixOf`: on a variation item
 * only for the variation whose label or symbol it matches, hds-lib-js#224), then (unscaled only) the variation option label
 * `unitLabel`, then the eventType symbol. A scaled value (`multiplier` ≠ 1) without a suffix shows no unit: neither the
 * label nor the symbol names it.
 */
function formatNumberDisplay (eventType: string, content: number, display: any, suffix: string | null, model: any, unitLabel: string | null = null): string {
  const multiplier: number = typeof display.multiplier === 'number' ? display.multiplier : 1;
  const scaled = content * multiplier;
  const text = typeof display.precision === 'number'
    ? localDigits(scaled, display.precision)
    : localDigits(Number(scaled.toPrecision(FLOAT_NOISE_PRECISION)));
  const unit = suffix || (multiplier === 1 ? (unitLabel ?? getSymbol(eventType, model)) : null);
  return unit ? `${text} ${unit}` : text;
}

/**
 * Format a slider event: applies the item-def's slider.display block
 * (multiplier / precision / suffix) so the readout matches what the patient
 * saw when entering the value. Storage is the raw number; display rescales.
 */
function formatSlider (content: any, itemDef: any): string {
  if (typeof content !== 'number') return String(content);
  const display = itemDef.data?.slider?.display || {};
  const multiplier: number = typeof display.multiplier === 'number' ? display.multiplier : 1;
  let precision: number;
  if (typeof display.precision === 'number') {
    precision = display.precision;
  } else if (multiplier >= 10) {
    precision = 0;
  } else {
    const stepStr = String(itemDef.data?.step ?? 1);
    const dot = stepStr.indexOf('.');
    precision = dot >= 0 ? Math.min(stepStr.length - dot - 1, 4) : 0;
  }
  const scaled = content * multiplier;
  const text = localDigits(scaled, precision);
  const suffix = display.suffix ? localizeText(display.suffix) : '';
  return suffix ? `${text} ${suffix}` : text;
}

/**
 * Format a composite event by walking the itemDef's `composite` block. Only
 * applies when every field is a `select` with options — emits "Field: Label"
 * for each present field, joined by " · ". The field label uses the
 * composite entry's localised `label`; the value resolves to the option's
 * localised label when a discrete match exists, otherwise falls back to the
 * raw value (e.g. continuous imports stored at non-canonical numeric values).
 *
 * Used e.g. for `body-vulva-cervix-position` so tooltips read
 * "Height: High · Firmness: Soft · Openness: Open" — the dimension is named
 * even when the imported value falls between option stops.
 *
 * Falls through to `formatObject` for free-form composites (e.g.
 * medication/basic with `name`/`doseValue`/`doseUnit`/`route`) so existing
 * shape-specific renderers keep working.
 */
function formatComposite (content: any, itemDef: any): string | null {
  if (!content || typeof content !== 'object') return String(content);
  const composite = itemDef?.data?.composite;
  if (!composite) return formatObject(content);
  const fieldKeys = Object.keys(composite);
  const allSelectsWithOptions = fieldKeys.length > 0 && fieldKeys.every(k =>
    composite[k]?.type === 'select' && Array.isArray(composite[k]?.options)
  );
  if (!allSelectsWithOptions) return formatObject(content);
  const parts: string[] = [];
  for (const field of fieldKeys) {
    const value = content[field];
    if (value === undefined || value === null) continue;
    const fieldDef = composite[field];
    const fieldLabel = typeof fieldDef.label === 'string'
      ? fieldDef.label
      : (localizeText(fieldDef.label) || field);
    // Prefer exact option match; for continuous numeric values that fall
    // between stops (e.g. Mira imports), snap to the nearest option so the
    // tooltip shows a meaningful label instead of a raw number.
    let opt = fieldDef.options.find((o: any) => o.value === value);
    if (!opt && typeof value === 'number') {
      opt = nearestNumericOption(fieldDef.options, value);
    }
    let valueText: string;
    if (opt?.label) {
      valueText = typeof opt.label === 'string' ? opt.label : (localizeText(opt.label) || String(value));
    } else {
      valueText = String(value);
    }
    parts.push(`${fieldLabel}: ${valueText}`);
  }
  return parts.length > 0 ? parts.join(' · ') : formatObject(content);
}

/**
 * Blood pressure (`blood-pressure/mmhg-bpm`) → "120/80", or "120/80 ♥72" when a
 * pulse (`rate`) is present. eventType-driven: the `{systolic, diastolic, rate}`
 * shape is fixed, so it renders correctly even without the itemDef. Returns null
 * when systolic/diastolic are absent so the caller falls back to normal handling.
 */
function formatBloodPressure (content: any): string | null {
  const { systolic, diastolic, rate } = content;
  if (systolic == null || diastolic == null) return null;
  const base = `${systolic}/${diastolic}`;
  return (rate != null) ? `${base} ♥${rate}` : base;
}

/**
 * A `select` whose stored value matches no option still has to render.
 *
 * When the value is a plain number we hand it to `formatNumber` rather than stringifying it,
 * because the eventType may carry meaning the option list does not cover. `test-result/scale`
 * is the case that forced this: data-model 3.12.0 made `fertility-test-opk` and
 * `fertility-test-pregnancy` `type: select` with Negative / Indeterminate / Positive at
 * -1 / 0 / 1, which is right for data entry — but the scale is continuous, and events already
 * stored carry partial values. Those matched no option and came out as a bare `0.56` instead of
 * `Positive 56%`, silently degrading text in every consumer (`[EST17d]`/`[EST17e]`).
 *
 * Scoped to the no-prefix case: the `ratio/generic` object branch has already put the raw
 * numbers in `prefix`, so running them through `formatNumber` would render them twice.
 */
function formatSelect (event: any, content: any, itemDef: any, model?: any): string {
  let valueForSelect = content;
  let prefix = '';
  if (event.type === 'ratio/generic' && typeof content === 'object') {
    prefix = content.value + '/' + content.relativeTo + ' ';
    valueForSelect = content.value;
  }

  const options = itemDef.data.options;
  if (options) {
    let selected = options.find((o: any) => o.value === valueForSelect);
    // A `ratio/proportion` select is a 0-1 scale whose options are hooks on it (bleeding: 0.08 … 0.95). A value
    // imported between hooks (a device's continuous reading) reads as the nearest hook's label, as composites do.
    if (!selected && prefix === '' && event.type === 'ratio/proportion' && typeof valueForSelect === 'number') {
      selected = nearestNumericOption(options, valueForSelect);
    }
    if (selected?.label) {
      const text = typeof selected.label === 'string' ? selected.label : (localizeText(selected.label) || String(valueForSelect));
      const truncated = text.length > 50 ? text.slice(0, 50) + '...' : text;
      return prefix + truncated;
    }
  }
  if (prefix === '' && typeof valueForSelect === 'number' && model) {
    return formatNumber(event.type, valueForSelect, model);
  }
  return prefix + String(valueForSelect);
}

/**
 * The option whose numeric value is closest to `value` (first one on a tie), or null when none is numeric.
 * An option marked `unspecified: true` (data-model 4.58.0, bleeding 0.5 "amount not stated") is not a grade on the
 * scale: it is left out, so a value between hooks reads as the nearest grade. An exact match still finds it.
 */
function nearestNumericOption (options: any[], value: number): any {
  let nearest: any = null;
  let bestDist = Infinity;
  for (const o of options) {
    if (typeof o.value !== 'number' || o.unspecified === true) continue;
    const d = Math.abs(o.value - value);
    if (d < bestDist) { bestDist = d; nearest = o; }
  }
  return nearest;
}

/**
 * `multi-select` content is an array of option values — render the localized labels
 * joined, e.g. "White, Hispanic or Latino". Truncates on the joined string so a long
 * selection stays a short text, and tolerates a scalar (an event written before the
 * item became multi-valued) rather than printing "[object Object]".
 */
function formatMultiSelect (content: any, itemDef: any): string {
  const values: any[] = Array.isArray(content) ? content : [content];
  const options = itemDef.data.options;
  const labels = values.map((v) => {
    const selected = options?.find((o: any) => o.value === v);
    if (!selected?.label) return String(v);
    return typeof selected.label === 'string' ? selected.label : (localizeText(selected.label) || String(v));
  });
  const text = labels.join(', ');
  return text.length > 50 ? text.slice(0, 50) + '...' : text;
}

function formatDatasource (content: any): string | null {
  if (!content || typeof content !== 'object') return String(content);

  // Resolve the coded value object across shapes:
  //   medication/coded-v1   → {drug: {label, codes, ...}, intake: {...}}
  //   treatment/coded-v1    → {regimen: {label, codes, ...}, count?, notes?}
  //   procedure/coded-v1    → {procedure: {label, codes, ...}, count?, findings?, notes?}
  //   medication legacy     → {label, codes, doseValue, doseUnit, route}
  //   generic datasource    → any object with a property whose value carries a `label`
  let datasourceObj: any = content.drug ?? content.regimen ?? content.procedure;
  if (!datasourceObj && content.label) datasourceObj = content;  // legacy flat
  if (!datasourceObj) {
    for (const v of Object.values(content)) {
      if (v && typeof v === 'object' && (v as any).label !== undefined) {
        datasourceObj = v;
        break;
      }
    }
  }

  const label = datasourceObj?.label;
  let text: string;
  if (label) {
    text = typeof label === 'string' ? label : (localizeText(label) || JSON.stringify(datasourceObj));
  } else {
    text = JSON.stringify(content);
  }

  const parts: string[] = [];

  // Medication intake (new {drug, intake}, a prescription's {drug, posology}, OR legacy flat with doseValue at top level)
  const intake = content.intake || content.posology || (datasourceObj === content ? content : null);
  if (intake?.doseValue) {
    parts.push(`${intake.doseValue} ${doseUnitLabel(intake.doseUnit)}`.trim());
  }
  if (intake?.route) parts.push(intake.route);
  if (intake) parts.push(...regimenParts(intake));

  // Treatment / procedure scalars (sibling fields on the event content)
  if (typeof content.count === 'number' && content.count > 1) {
    parts.push(`×${content.count}`);
  }
  if (Array.isArray(content.findings) && content.findings.length > 0) {
    const labels = content.findings.slice(0, 2).map((f: any) => {
      if (typeof f === 'string') return f;
      if (f?.label) return typeof f.label === 'string' ? f.label : (localizeText(f.label) || null);
      return null;
    }).filter(Boolean);
    if (labels.length > 0) parts.push(labels.join(', '));
  }
  if (typeof content.notes === 'string' && content.notes.trim() !== '') {
    const n = content.notes.trim();
    parts.push(n.length > 30 ? n.slice(0, 30) + '...' : n);
  }

  if (parts.length > 0) text += ' — ' + parts.join(', ');
  return text;
}

/** A dose unit as shown: `mass/mg` → `mg`, `dose/tablet` → `tablet`. */
function doseUnitLabel (doseUnit: unknown): string {
  return typeof doseUnit === 'string' ? doseUnit.replace(/^(dose|mass|volume)\//, '') : '';
}

const AS_NEEDED = { en: 'as needed', fr: 'si besoin', es: 'si es necesario', it: 'al bisogno', 'pt-BR': 'se necessário' };
const FOR = { en: 'for', fr: 'pendant', es: 'durante', it: 'per', 'pt-BR': 'por' };
const UNTIL = { en: 'until', fr: 'jusqu’au', es: 'hasta el', it: 'fino al', 'pt-BR': 'até' };

/**
 * The regimen of a medication intake (data-model 3.23.0, the `posology` spelling):
 * `frequency` as "2×/d" or "1×/48 h", the times "08:00, 20:00" or the `when` slots "before breakfast"
 * (3.46.0), `asNeeded` as "as needed", the course `bounds` as "for 7 d" / "until 12/12/2026", and the
 * printed `note` only when there is nothing structured (it usually says the same thing).
 */
function regimenParts (intake: any): string[] {
  const parts: string[] = [];
  const f = intake.frequency;
  if (f && typeof f.times === 'number' && typeof f.period === 'number' && f.periodUnit) {
    parts.push(`${f.times}×/${f.period === 1 ? '' : f.period + ' '}${f.periodUnit}`);
  }
  if (Array.isArray(intake.timeOfDay) && intake.timeOfDay.length > 0) {
    parts.push(intake.timeOfDay.join(', '));
  } else if (Array.isArray(intake.when) && intake.when.length > 0) {
    parts.push(intake.when.map((w: string) => {
      const label = vocabularyLabel('medication-when', w);
      return label.charAt(0).toLowerCase() + label.slice(1);
    }).join(', '));
  }
  if (intake.asNeeded === true) parts.push(localizeText(AS_NEEDED));
  const b = intake.bounds;
  if (b && typeof b.duration === 'number' && b.durationUnit) {
    parts.push(`${localizeText(FOR)} ${b.duration} ${b.durationUnit}`);
  } else if (b && typeof b.end === 'string') {
    const end = formatContentDate(b.end);
    if (end) parts.push(`${localizeText(UNTIL)} ${end}`);
  }
  if (!parts.length && typeof intake.note === 'string' && intake.note.trim() !== '') {
    const n = intake.note.trim();
    parts.push(n.length > 30 ? n.slice(0, 30) + '...' : n);
  }
  return parts;
}

function formatObject (content: any): string | null {
  if (content == null) return null;
  // Try common patterns
  if (content.label) {
    const txt = typeof content.label === 'object' ? localizeText(content.label) : content.label;
    if (txt) return String(txt);
  }
  if (content.drug?.label) {
    const dl = content.drug.label;
    return typeof dl === 'string' ? dl : (localizeText(dl) || null);
  }
  // medication/basic composite: { name, intake: { doseValue, doseUnit, route } }, medication/prescription-basic-v1:
  // { name, posology } (legacy events stored the dose fields flat at the top level — read both).
  if (content.name && typeof content.name === 'string') {
    const intake = content.intake ?? content.posology ?? content;
    const parts: string[] = [];
    if (intake.doseValue) {
      parts.push(`${intake.doseValue} ${doseUnitLabel(intake.doseUnit)}`.trim());
    }
    if (intake.route) parts.push(intake.route);
    parts.push(...regimenParts(intake));
    return parts.length > 0 ? `${content.name} — ${parts.join(', ')}` : content.name;
  }
  if (content.value != null) return String(content.value);
  // Last resort: count keys
  const keys = Object.keys(content);
  if (keys.length === 0) return null;
  // Try first string/number field
  for (const k of keys) {
    const v = content[k];
    if (typeof v === 'string') return v.length > 40 ? v.slice(0, 40) + '...' : v;
    if (typeof v === 'number') return String(v);
  }
  return `{${keys.length} fields}`;
}

/**
 * Format a convertible event (euclidian-distance converter).
 *
 * Without autoConvert setting: show sourceData from the source method.
 * With autoConvert setting (different from source method): convert vector to target method, show:
 *   "targetResult (sourceData) 85%" — confidence = round((1 - matchDistance) * 100)
 *   When 100%, omit the percentage.
 * No source: show dimension summary using localized stop labels from converter config.
 *
 * Returns the text with its structured origin (`ShortTextOrigin`), null when neither a source
 * nor a conversion is known.
 */
function formatConvertible (content: any, itemDef: any, model: any): ShortTextResult {
  const ce = itemDef.data['converter-engine'];
  if (!ce) return { text: formatObject(content), origin: null };

  const itemKey = ce.models;
  const source = content?.source;
  const vectors = content?.vectors;
  const engine = model.converters?.getEngine(itemKey);

  const sourceLabel = source?.sourceData != null && engine
    ? resolveObservationLabel(engine, source.key, source.sourceData)
    : formatSourceLabel(source);
  const sourceMethodName = getMethodName(engine, source?.key);
  const sourceKey: string | null = typeof source?.key === 'string' ? source.key : null;
  // What was recorded with the observation in its own method (Creighton frequency X1, X2, X3, AD:
  // `source.annotations`, plan 131), shown after it; never after a value converted into another method.
  const noted = annotationsText(source);
  const recorded = sourceLabel && noted ? `${sourceLabel} · ${noted}` : sourceLabel;
  /** The origin of a value shown as recorded (no conversion), or converted into `target`. */
  const origin = (target: { key: string; name: string; match: number } | null): ShortTextOrigin => ({
    sourceKey,
    sourceName: sourceKey ? sourceMethodName : null,
    sourceLabel: sourceLabel ?? null,
    targetKey: target?.key ?? null,
    targetName: target?.name ?? null,
    match: target?.match ?? null
  });
  // A conversion needs every dimension: on a partial vector (e.g. mood with only `valence`)
  // the engine invents the missing ones and the confidence comes out NaN (B-2026-10-06-2).
  const vectorComplete = isCompleteVector(engine, vectors);

  // Check for autoConvert setting
  if (HDSSettings.isHooked && vectors && vectorComplete) {
    try {
      const settingKey = `preferred-display-${itemDef.key}`;
      const targetMethod = HDSSettings.get(settingKey);
      if (targetMethod && typeof targetMethod === 'string') {
        // Skip conversion if target method equals source method
        if (source?.key === targetMethod && sourceLabel) {
          return { text: `${recorded} (${sourceMethodName})`, origin: origin(null) };
        }
        if (engine) {
          const result = engine.fromVector(targetMethod, vectors);
          const resultLabel = resolveObservationLabel(engine, targetMethod, result.data);
          const targetMethodName = getMethodName(engine, targetMethod);
          const confidence = Math.round((1 - result.matchDistance) * 100);
          const confStr = confidence >= 100 ? '' : ` ${confidence}%`;
          const converted = origin({ key: targetMethod, name: targetMethodName, match: confidence });
          if (sourceMethodName && sourceLabel) {
            return { text: `${resultLabel} (${targetMethodName} <- ${sourceMethodName}${confStr})`, origin: converted };
          }
          return { text: `${resultLabel} (${targetMethodName}${confStr})`, origin: converted };
        }
      }
    } catch { /* setting not found or engine not loaded, fall through */ }
  }

  // No autoConvert: show source observation + method name
  if (sourceLabel) {
    return { text: `${recorded} (${sourceMethodName})`, origin: origin(null) };
  }

  // No source — RAW vector input, convert via _raw virtual method
  if (vectors && typeof vectors === 'object' && engine && vectorComplete) {
    try {
      const result = engine.fromVector('_raw', vectors);
      const resultLabel = resolveObservationLabel(engine, '_raw', result.data);
      const confidence = Math.round((1 - result.matchDistance) * 100);
      const confStr = confidence >= 100 ? '' : ` ${confidence}%`;
      return {
        text: `${resultLabel}${confStr}`,
        origin: origin({ key: '_raw', name: getMethodName(engine, '_raw'), match: confidence })
      };
    } catch { /* fall through */ }
  }
  // Partial vector, or no engine loaded: label the dimensions present from the item's own
  // composite options ("Valence: Unpleasant"), never the raw "valence:0.3".
  if (vectors && typeof vectors === 'object' && itemDef.data.composite) {
    const text = formatComposite(vectors, itemDef);
    if (text) return { text, origin: null };
  }
  // Fallback: raw dimension summary
  if (vectors && typeof vectors === 'object') {
    return { text: formatVectorSummary(vectors, itemKey, model), origin: null };
  }

  return { text: formatObject(content), origin: null };
}

/** The annotations of a convertible's source as written ("X2"), in their stored order; null when none. */
function annotationsText (source: any): string | null {
  const a = source?.annotations;
  if (a == null || typeof a !== 'object' || Array.isArray(a)) return null;
  const values = Object.values(a).filter((v): v is string => typeof v === 'string' && v.trim() !== '').map(v => v.trim());
  return values.length > 0 ? values.join(' ') : null;
}

/** True when the vector carries a number for every dimension the engine knows. */
function isCompleteVector (engine: any, vectors: any): boolean {
  if (!engine || vectors == null || typeof vectors !== 'object') return false;
  const names: string[] = engine.dimensionNames ?? Object.keys(engine.dimensions ?? {});
  return names.length > 0 && names.every((d) => typeof vectors[d] === 'number');
}

/** Get the localized method name from the engine, fallback to methodId */
function getMethodName (engine: any, methodId: string | undefined): string {
  if (!methodId) return '?';
  const def = engine?.getMethodDef(methodId);
  if (def?.name) {
    return localizeText(def.name) || methodId;
  }
  return methodId;
}

/**
 * Resolve an observation value to its localized label from the method definition.
 * For single-component methods: looks up the value in the component options.
 * For multi-component methods (assembly): resolves each field's value to its option label.
 * Falls back to String(data) if no label found.
 */
function resolveObservationLabel (engine: any, methodId: string, data: any): string {
  const def = engine?.getMethodDef(methodId);
  if (!def?.components) return typeof data === 'string' ? data : JSON.stringify(data);
  // a single-component reading stored as `{ <field>: value }`, or under another key (B-2026-11-23-2)
  if (def.components.length === 1) data = singleComponentValue(data, def.components[0].field);
  // A case-insensitive method (Creighton) converts '6ck' as '6CK': label it the same way.
  const matches = (o: any, val: any): boolean => o.value === val ||
    (!!def.caseInsensitive && typeof o.value === 'string' && typeof val === 'string' && o.value.toUpperCase() === val.toUpperCase());

  if (typeof data === 'object' && data !== null) {
    // Multi-component: resolve each field
    const parts: string[] = [];
    for (const comp of def.components) {
      const val = data[comp.field];
      if (val === undefined) continue;
      const opt = comp.options.find((o: any) => matches(o, val));
      if (opt?.label) {
        parts.push(localizeText(opt.label) || String(val));
      } else {
        parts.push(String(val));
      }
    }
    return parts.join(', ');
  }

  // Single-component: look up in first component's options
  for (const comp of def.components) {
    const opt = comp.options.find((o: any) => matches(o, data));
    if (opt?.label) {
      return localizeText(opt.label) || String(data);
    }
  }
  return String(data);
}

/**
 * Format a vector as human-readable summary using dimension stop labels.
 * Used as fallback when _raw method is not available, and for rendering
 * object results from autoConvert (e.g. hds method returns vector objects).
 */
function formatVectorSummary (vectors: any, itemKey: string, model: any): string {
  const engine = model.converters?.getEngine(itemKey);
  const dims = Object.entries(vectors).filter(([_, v]) => typeof v === 'number');
  if (dims.length === 0) return 'empty';

  // Sort by weight (most important first)
  const sorted = dims.sort(([a], [b]) => {
    const wa = engine?.weights[a] ?? 0;
    const wb = engine?.weights[b] ?? 0;
    return wb - wa;
  });

  const parts: string[] = [];
  for (const [dimName, value] of sorted.slice(0, 3)) {
    const dimDef = engine?.dimensions?.[dimName];
    if (dimDef?.stops) {
      const stops = dimDef.stops;
      let nearest = stops[0];
      for (const stop of stops) {
        if (Math.abs(stop.value - (value as number)) < Math.abs(nearest.value - (value as number))) {
          nearest = stop;
        }
      }
      parts.push(localizeText(nearest.label) || dimName);
    } else {
      parts.push(`${dimName}:${(value as number).toFixed(1)}`);
    }
  }
  return parts.join(', ');
}

function formatSourceLabel (source: any): string | null {
  if (!source?.sourceData) return null;
  const raw = source.sourceData;
  const label = typeof raw === 'string'
    ? raw
    : typeof raw === 'number'
      ? String(raw)
      : JSON.stringify(raw);
  return label.length > 40 ? label.slice(0, 40) + '...' : label;
}

function getSymbol (eventType: string, model: any): string | null {
  try {
    return model.eventTypes.getEventTypeSymbol(eventType);
  } catch {
    return null;
  }
}
