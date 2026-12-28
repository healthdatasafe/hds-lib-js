import { localizeText } from '../localizeText.ts';
import { getModel } from './HDSModelInitAndSingleton.ts';
import { HDSLibError } from '../errors.ts';
import type { HDSItemDef } from './HDSItemDef.ts';

/**
 * Lab results read the same way everywhere (data-model BLOOD-CHEMISTRY.md, site-agents#22 #28):
 * - a numeric lab event may be a printed limit (`< 1.5`): `clientData.hdsComparator` on an item event,
 *   `content.comparator` on `lab-result/coded-v1`. A reader never uses such a value as exact.
 * - `lab-result/coded-v1` carries results with no item of their own, coded by LOINC in content, stored as printed
 *   (UCUM `unit`, optional `unitText` as printed), never converted.
 */

export const LAB_RESULT_CODED = 'lab-result/coded-v1';
export type LabComparator = '<' | '<=' | '>' | '>=';
export const LAB_COMPARATORS: readonly LabComparator[] = ['<', '<=', '>', '>='];
const LOINC_SYSTEM = 'http://loinc.org';
/** The HDS item coding: a figure-less result of an item with several property codes and no printed unit (data-model 4.103.0) */
const HDS_ITEM_SYSTEM = 'https://hds.ngo/fhir/CodeSystem/item';
const UCUM_SYSTEM = 'http://unitsofmeasure.org';
const RATIO_GENERIC = 'ratio/generic';
/** UCUM code of a number `ratio/generic` item, by its LOINC code (FHIR lab examples code INR as `{INR}`). */
const RATIO_UCUM_BY_LOINC: Record<string, string> = { '6301-6': '{INR}' };

interface LabEventLike { type?: string; streamIds?: string[]; content?: any; clientData?: any }

/**
 * The comparator of a numeric lab result: `content.comparator` on `lab-result/coded-v1` (`clientData.hdsComparator`
 * ignored there), `clientData.hdsComparator` otherwise. `null` = exact; `'unknown'` = a comparator is present but not
 * one of the four, so the value is not exact either.
 */
export function labComparatorOf (event: LabEventLike): LabComparator | 'unknown' | null {
  if (event == null) return null;
  const raw = event.type === LAB_RESULT_CODED ? event.content?.comparator : event.clientData?.hdsComparator;
  if (raw == null) return null;
  return (LAB_COMPARATORS as readonly string[]).includes(raw) ? raw : 'unknown';
}

/**
 * The number a lab event holds, or null: `content.value` on `lab-result/coded-v1`, and on a `ratio/generic` object
 * relative to 1 (a number item on it, data-model 3.33.0: INR stores `{ value: 2.5, relativeTo: 1 }`); else a numeric
 * content. A `ratio/generic` over another denominator (a select's scale, `{ value: 4, relativeTo: 8 }`) is a
 * numerator, not a lab figure: null.
 */
export function labNumberOf (event: LabEventLike): number | null {
  if (event == null) return null;
  if (event.type === RATIO_GENERIC && event.content?.relativeTo !== 1) return null;
  const objectContent = event.type === LAB_RESULT_CODED || event.type === RATIO_GENERIC;
  const value = objectContent ? event.content?.value : event.content;
  return typeof value === 'number' ? value : null;
}

/** True when the event holds a number that is an exact figure: charts and statistics use only those as exact. */
export function isExactLabValue (event: LabEventLike): boolean {
  if (event == null || labComparatorOf(event) !== null) return false;
  return labNumberOf(event) !== null;
}

/**
 * The unit of a coded result for display: `unitText` (as printed) when present, else the UCUM code made readable
 * (`umol/L` → `µmol/L`, `{copies}/mL` → `copies/mL`, `[IU]/L` → `IU/L`, `10*9/L` → `10^9/L`, `Cel` → `°C`). An
 * annotation on a unit is dropped (`mmol/mol{creat}` → `mmol/mol`); one standing alone keeps its text. Null for `1`.
 */
export function labUnitText (content: any): string | null {
  if (typeof content?.unitText === 'string' && content.unitText.trim() !== '') return content.unitText.trim();
  const unit = content?.unit;
  if (typeof unit !== 'string' || unit === '' || unit === '1') return null;
  if (unit === 'Cel') return '°C';
  return unit
    .replace(/([A-Za-z\d\])])\{[^}]*\}/g, '$1')
    .replace(/(^|[/.])u(?=[a-zA-Z[])/g, '$1µ')
    .replace(/\{([^}]*)\}/g, '$1')
    .replace(/[[\]]/g, '')
    .replace(/10\*/g, '10^')
    .replace(/_/g, ' ');
}

function analyteLabel (analyte: any): string | null {
  try {
    const label = localizeText(analyte?.label);
    if (label) return label;
  } catch { /* a label without `en` is invalid content: fall back to the code */ }
  const coding = Array.isArray(analyte?.codes) ? analyte.codes[0] : null;
  return coding?.display || coding?.code || null;
}

/**
 * Short text of a `lab-result/coded-v1` content: `HIV-1 RNA (viral load) < 20 copies/mL`, `HBsAg: negative`,
 * `Rubella IgG 3.2 index (positive)`. An unknown comparator reads `?`.
 */
export function labResultCodedText (content: any): string | null {
  if (content == null || typeof content !== 'object') return null;
  const label = analyteLabel(content.analyte);
  const text = typeof content.valueText === 'string' && content.valueText !== '' ? content.valueText : null;
  let figure: string | null = null;
  if (typeof content.value === 'number') {
    const comparator = labComparatorOf({ type: LAB_RESULT_CODED, content });
    const unit = labUnitText(content);
    figure = (comparator == null ? '' : (comparator === 'unknown' ? '?' : comparator) + ' ') + content.value + (unit ? ' ' + unit : '');
  }
  if (figure != null) {
    const full = text ? `${figure} (${text})` : figure;
    return label ? `${label} ${full}` : full;
  }
  if (text != null) return label ? `${label}: ${text}` : text;
  return label;
}

interface LabCoding { system: string; code: string; version?: string; display?: string }

export interface LabFhirValue {
  valueQuantity?: { value: number; comparator?: LabComparator; unit?: string; system?: string; code?: string };
  valueString?: string;
  valueCodeableConcept?: { coding: LabCoding[]; text?: string };
  /**
   * The printed result of a semi-quantitative result (a `value` and a `valueText`): `valueCodes` and `valueText`, for
   * the `printed-result` extension (`https://hds.ngo/fhir/StructureDefinition/printed-result`, data-model
   * BLOOD-CHEMISTRY.md § Cross-system).
   */
  printedResult?: { coding?: LabCoding[]; text: string };
  /** The same printed text, readable, for `Observation.note` (a reader that ignores the extension). */
  note?: string;
}

/**
 * FHIR `Observation.value[x]` of a lab event (an item event with a number, or `lab-result/coded-v1`), or null.
 * The comparator is set only when the value is a limit; an unknown comparator gives no value at all (never an exact
 * figure by mistake). An item event reads as it displays (`number.display`: HbA1c 0.057 → 5.7 %). UCUM `system` /
 * `code` only on coded results, item eventTypes carry no UCUM code; except a number item on `ratio/generic` (INR), a
 * dimensionless ratio relative to 1: `{INR}` for INR, `1` for another. A select on `ratio/generic` (a scale) and a
 * ratio over another denominator give null.
 */
export function labValueToFhir (event: LabEventLike, model: any = getModel()): LabFhirValue | null {
  if (event == null) return null;
  const comparator = labComparatorOf(event);
  if (comparator === 'unknown') return null;
  if (event.type === LAB_RESULT_CODED) {
    const c = event.content;
    if (c == null || typeof c !== 'object') return null;
    const text = typeof c.valueText === 'string' ? c.valueText : null;
    const coding = Array.isArray(c.valueCodes) && c.valueCodes.length > 0
      ? c.valueCodes.map(({ system, code, version, display }: LabCoding) =>
        ({ system, code, ...(version ? { version } : {}), ...(display ? { display } : {}) }))
      : null;
    if (typeof c.value === 'number') {
      const q: LabFhirValue['valueQuantity'] = { value: c.value };
      if (comparator) q.comparator = comparator;
      // the unit as printed, else the UCUM code itself, so that the value reads back unchanged
      const unit = typeof c.unitText === 'string' && c.unitText !== '' ? c.unitText : c.unit;
      if (typeof unit === 'string' && unit !== '') q.unit = unit;
      if (typeof c.unit === 'string') { q.system = UCUM_SYSTEM; q.code = c.unit; }
      if (!text) return { valueQuantity: q };
      return { valueQuantity: q, printedResult: { ...(coding ? { coding } : {}), text }, note: text };
    }
    if (coding) return { valueCodeableConcept: { coding, ...(text ? { text } : {}) } };
    return text ? { valueString: text } : null;
  }
  const value = labNumberOf(event);
  if (value === null || typeof event.type !== 'string') return null;
  const itemDef = model.itemsDefs.forEvent(event, false);
  if (event.type === RATIO_GENERIC) {
    if (itemDef?.data?.type !== 'number') return null;
    const q: LabFhirValue['valueQuantity'] = { value };
    if (comparator) q.comparator = comparator;
    // labNumberOf gave a value, so the ratio is relative to 1: dimensionless, `{INR}` for INR
    const loinc = labLoincOf(event, model);
    const code = (loinc && RATIO_UCUM_BY_LOINC[loinc]) || '1';
    const unit = labUnitText({ unit: code });
    if (unit) q.unit = unit;
    q.system = UCUM_SYSTEM;
    q.code = code;
    return { valueQuantity: q };
  }
  const display = itemDef?.data?.number?.display;
  const multiplier: number = typeof display?.multiplier === 'number' ? display.multiplier : 1;
  const q: LabFhirValue['valueQuantity'] = { value: Number((value * multiplier).toPrecision(12)) };
  if (comparator) q.comparator = comparator;
  const suffix = displaySuffixOf(event.type, itemDef, model);
  const unit = suffix || (multiplier === 1 ? itemUnitLabel(event, itemDef, model) : null);
  if (unit) q.unit = unit;
  return { valueQuantity: q };
}

/**
 * The item's `number.display.suffix`, localized, when it names the unit of an event of `eventType`; else null
 * (hds-lib-js#224). An item without `variations.eventType` keeps its suffix always. On a variation item (which has no
 * own `eventType`) the suffix names the unit of the variations it matches only: the event's option label or its
 * eventType symbol, compared ignoring case and whitespace (`mg/dL` matches a `mg/dl` label). An event in any other
 * variation (`mmol/L` beside a `mg/dL` suffix) reads with that variation's unit, as on an item without a display; a
 * suffix that matches no variation is never shown on a variation item.
 */
export function displaySuffixOf (eventType: string | undefined, itemDef: any, model: any = null): string | null {
  const data = itemDef?.data;
  const suffix = data?.number?.display?.suffix;
  if (!suffix) return null;
  const text = localizeText(suffix) || null;
  if (text == null || data.variations?.eventType == null) return text;
  const option = data.variations.eventType.options?.find((o: any) => o?.value === eventType);
  if (option == null) return null;
  const key = unitKey(text);
  const label = option.label == null ? null : (typeof option.label === 'string' ? option.label : localizeText(option.label));
  if (label && unitKey(label) === key) return text;
  let symbol: string | null = null;
  try {
    symbol = model?.eventTypes?.getEventTypeSymbol(eventType) || null;
  } catch { /* a model without extras: no symbol */ }
  return symbol && unitKey(symbol) === key ? text : null;
}

/** A unit text compared ignoring case and whitespace (`mg / dL` = `mg/dl`). */
function unitKey (unit: string): string {
  return unit.replace(/\s+/g, '').toLowerCase();
}

/**
 * The unit an item event reads in: its `concentration/*` variation option label (`ng/mL` on `ug-l`; other option
 * labels are form words such as `Lbs`), else the eventType symbol.
 */
function itemUnitLabel (event: LabEventLike, itemDef: any, model: any): string | null {
  if (event.type?.startsWith('concentration/')) {
    const option = itemDef?.data?.variations?.eventType?.options?.find((o: any) => o?.value === event.type);
    const label = option?.label == null ? null : (typeof option.label === 'string' ? option.label : localizeText(option.label));
    if (label) return label;
  }
  try {
    return model.eventTypes.getEventTypeSymbol(event.type) || null;
  } catch {
    return null;
  }
}

/**
 * The LOINC code of a lab event, for FHIR `Observation.code`, or null. A `lab-result/coded-v1` event: its own LOINC
 * code. An item event with unit options: the code its option states (`variations.eventType.options[].loinc`,
 * data-model 3.32.0: mass and moles of one analyte are two codes; null for a unit LOINC has no code for). Never
 * inherited from the item, so a unit without a stated code gives null, never the code of another property. An item
 * with one unit: its code when it asserts exactly one. Owned-only codes (`references.loincMethod`) are never returned.
 */
export function labLoincOf (event: LabEventLike, model: any = getModel()): string | null {
  if (event == null || typeof event.type !== 'string') return null;
  if (event.type === LAB_RESULT_CODED) {
    const coding = primaryCoding(event.content);
    return coding?.system === LOINC_SYSTEM ? coding.code : null;
  }
  const itemDef = model.itemsDefs.forEvent(event, false);
  if (itemDef == null) return null;
  const options: any[] = itemDef.data?.variations?.eventType?.options ?? [];
  if (options.length > 0) {
    const code = options.find((o) => o?.value === event.type)?.loinc;
    return typeof code === 'string' ? code : null;
  }
  const loinc = itemDef.data?.references?.loinc;
  const codes: string[] = Array.isArray(loinc) ? loinc : (loinc != null ? [loinc] : []);
  return codes.length === 1 ? codes[0] : null;
}

function primaryCoding (content: any): { system: string; code: string } | null {
  const codes = Array.isArray(content?.analyte?.codes) ? content.analyte.codes : [];
  return codes.find((c: any) => c?.system === LOINC_SYSTEM) ?? codes[0] ?? null;
}

/**
 * Series identity, so a chart never merges two analytes of one coded stream nor two units of one analyte:
 * `<itemKey>` for an item event (`<itemKey>|<eventType>` when the item offers several units: merging them is the
 * caller's choice, through `unitConversions`), `<itemKey or streamId>|<system>|<code>|<unit>` for
 * `lab-result/coded-v1` (its LOINC code first, else its first code). Null when the event resolves to nothing.
 */
export function labSeriesKey (event: LabEventLike, model: any = getModel()): string | null {
  if (event == null) return null;
  const itemDef = model.itemsDefs.forEvent(event, false);
  if (event.type !== LAB_RESULT_CODED) {
    if (itemDef == null) return null;
    return itemDef.eventTypes.length > 1 ? `${itemDef.key}|${event.type}` : itemDef.key;
  }
  const coding = primaryCoding(event.content);
  if (coding == null) return null;
  const base = itemDef?.key ?? event.streamIds?.[0] ?? '';
  return `${base}|${coding.system}|${coding.code}|${event.content?.unit ?? ''}`;
}

/** A LOINC code with a valid mod-10 check digit (`8867-4`). */
export function isValidLoincCode (code: string): boolean {
  if (typeof code !== 'string' || !/^\d{1,7}-\d$/.test(code)) return false;
  const digits = code.replace('-', '');
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * Which coded stream a result with no item of its own goes to (data-model 4.91.0, BLOOD-CHEMISTRY.md § Which coded
 * stream): `pack.labResultThemes`. A theme (`infection`, `immunity`, `drugs`) is a consent unit of its own, so the
 * table is the model's, never a writer's own.
 */
export interface LabResultThemes {
  /** The themes; a `closed` theme takes only the codes listed under it (`immunity`). */
  themes: { [theme: string]: { closed: boolean } };
  /** For each specimen's residual coded stream (`body-blood-coded`), the stream of each theme beside it. */
  streams: { [residualStreamId: string]: { [theme: string]: string } };
  /** The code system of `codes`: `http://loinc.org`. */
  system: string;
  /** One theme per LOINC code, permanent. */
  codes: { [loinc: string]: string };
}

/** The pack's lab result themes table, or null on a pack before data-model 4.91.0 (no theme streams there). */
export function labResultThemesOf (model: any = getModel()): LabResultThemes | null {
  const table = model?.modelData?.labResultThemes;
  const isMap = (x: any): boolean => x != null && typeof x === 'object';
  return isMap(table) && isMap(table.themes) && isMap(table.streams) && isMap(table.codes) ? table : null;
}

/**
 * The theme the table gives one LOINC code or several codings of one analyte, or null when the table lists none of
 * them (the writer then applies the LOINC class rule of BLOOD-CHEMISTRY.md, which hds-lib cannot: it has no classes).
 * Several codings: the theme of any of them; codings of two different themes throw an `HDSLibError` with
 * `innerObject.code` `lab-result-themes-conflict` (a writer's error: the result is kept aside).
 */
export function labResultThemeOf (loinc: string | readonly string[] | null | undefined, model: any = getModel()): string | null {
  const table = labResultThemesOf(model);
  if (table == null || loinc == null) return null;
  const themes = listedThemes(asCodes(loinc), table);
  if (themes.size > 1) {
    throw new HDSLibError(`Lab result themes: codings of two themes (${[...themes].join(', ')}) on one analyte`, { code: 'lab-result-themes-conflict', themes: [...themes] });
  }
  return themes.size === 1 ? [...themes][0] : null;
}

function asCodes (loinc: string | readonly string[] | null | undefined): string[] {
  if (loinc == null) return [];
  return (Array.isArray(loinc) ? loinc : [loinc]).filter((c): c is string => typeof c === 'string');
}

function listedThemes (loincs: readonly string[], table: LabResultThemes): Set<string> {
  const themes = new Set<string>();
  for (const code of loincs) if (Object.hasOwn(table.codes, code)) themes.add(table.codes[code]);
  return themes;
}

export interface CodedStreamForOptions {
  /**
   * The theme the writer's LOINC class rule gives a code the table does not list (BLOOD-CHEMISTRY.md: MICRO, ABXBACT
   * → `infection`; DRUG/TOX, DRUGDOSE → `drugs`; an infectious agent in the component → `infection`). Ignored when
   * the table lists the code (the table wins) or an item owns it. A closed theme (`immunity`) is refused.
   */
  classTheme?: string | null;
}

/**
 * The stream a coded result goes to, at write time. `codedStream` is the residual coded stream of the result's
 * specimen (`body-blood-coded`, `body-urine-coded`, …), as a writer picked it before the themes existed. In order:
 * - a code the table lists: the stream of its theme beside `codedStream` (several codings: see `labResultThemeOf`);
 * - a code of an opt-in item (owned or guarded, data-model 4.104.0, `optInItemOfLoinc`): throws
 *   `lab-result-opt-in-kept-aside`, the result is kept aside;
 * - a code an item owns (the interim while the item lacks the printed unit, or a result with no figure, data-model
 *   4.103.0): `codedStream`, never a theme stream;
 * - else `options.classTheme`, the writer's class rule (a closed theme throws);
 * - else `codedStream`.
 * A theme with no stream for that specimen (a drug level in cerebrospinal fluid) gives `codedStream`. For a listed
 * code this is data-model `src/labResultThemes.js` `codedStreamFor`. On a pack with no table (before 4.91.0)
 * `codedStream` is returned unchanged, unchecked. Throws (`HDSLibError`) on a stream that is not a residual coded
 * stream, an unknown theme, a closed class theme.
 */
export function codedStreamFor (codedStream: string, loinc: string | readonly string[] | null | undefined, options: CodedStreamForOptions = {}, model: any = getModel()): string {
  for (const c of asCodes(loinc)) {
    const optIn = optInItemOfLoinc(c, model);
    if (optIn != null) {
      throw new HDSLibError(`Lab result: LOINC ${c} follows the opt-in of "${optIn.key}": keep the result aside and report it, never write it to a coded stream`, { code: 'lab-result-opt-in-kept-aside', loinc: c, itemKey: optIn.key });
    }
  }
  const table = labResultThemesOf(model);
  if (table == null) return codedStream;
  assertResidual(codedStream, table);
  const listed = labResultThemeOf(loinc, model);
  if (listed != null) return streamOfTheme(codedStream, listed, table);
  if (asCodes(loinc).some((c) => model.itemsDefs.forLoinc(c) != null)) return codedStream;
  return streamOfTheme(codedStream, openTheme(options.classTheme, table), table);
}

/**
 * For a result with no LOINC code (the lab's or the writer's own code system): the stream of `theme` beside the
 * residual coded stream `codedStream`, else `codedStream` itself. `theme` comes from the definitions of
 * BLOOD-CHEMISTRY.md (`infection` or `drugs`); `immunity` is closed and throws. Same as `codedStreamFor(codedStream,
 * null, { classTheme: theme })`.
 */
export function codedStreamForTheme (codedStream: string, theme: string | null | undefined, model: any = getModel()): string {
  return codedStreamFor(codedStream, null, { classTheme: theme }, model);
}

function openTheme (theme: string | null | undefined, table: LabResultThemes): string | null {
  if (theme == null) return null;
  if (!Object.hasOwn(table.themes, theme)) throw new HDSLibError(`Lab result themes: "${theme}" is no theme`, { code: 'lab-result-themes-unknown-theme', theme });
  if (table.themes[theme].closed === true) {
    throw new HDSLibError(`Lab result themes: "${theme}" is closed, only the codes it lists go there`, { code: 'lab-result-themes-closed-theme', theme });
  }
  return theme;
}

function streamOfTheme (residual: string, theme: string | null, table: LabResultThemes): string {
  if (theme == null) return residual;
  const byTheme = table.streams[residual];
  return (Object.hasOwn(byTheme, theme) && byTheme[theme]) || residual;
}

function assertResidual (codedStream: string, table: LabResultThemes): void {
  if (!Object.hasOwn(table.streams, codedStream)) {
    throw new HDSLibError(`Lab result themes: "${codedStream}" is not a specimen's coded stream`, { code: 'lab-result-themes-not-coded-stream', streamId: codedStream });
  }
}

/** Where a stream sits in the table: a residual coded stream, a theme stream (with its residual), or nowhere. */
function placeOf (streamId: string, table: LabResultThemes): { residual: string, theme: string | null } | null {
  if (Object.hasOwn(table.streams, streamId)) return { residual: streamId, theme: null };
  for (const [residual, byTheme] of Object.entries(table.streams)) {
    for (const [theme, id] of Object.entries(byTheme)) if (id === streamId) return { residual, theme };
  }
  return null;
}

export interface LabResultCodedIssue {
  code: 'owned-by-item' | 'no-loinc' | 'invalid-loinc' | 'wrong-theme-stream' | 'owned-on-theme-stream' | 'themes-conflict' | 'closed-theme-unlisted' | 'opt-in-on-coded-stream';
  itemKey?: string;
  loinc?: string;
  /** The theme checks: the coded stream of the event they are about. */
  streamId?: string;
  /** `wrong-theme-stream`, `owned-on-theme-stream`: the stream the result goes to. */
  expectedStreamId?: string;
  /** `wrong-theme-stream`: the theme the table gives its codes. */
  theme?: string;
  /** `closed-theme-unlisted`, `owned-on-theme-stream`: the theme of the stream the event is on. */
  streamTheme?: string;
  /** `themes-conflict`: the themes its codings carry. */
  themes?: string[];
}

/**
 * The opt-in item a LOINC code follows (data-model 4.104.0): the active item that owns it or guards it
 * (`references.loincGuard`), when that item's stream, or an ancestor, is `consentOptIn`; else null. A result under such
 * a code that cannot go on the item (a unit it lacks, no figure, a guarded code) is kept aside, never written to a
 * coded stream (BLOOD-CHEMISTRY.md § Results with no item of their own).
 */
export function optInItemOfLoinc (code: string, model: any = getModel()): HDSItemDef | null {
  const item = model.itemsDefs.forLoinc(code) ?? model.itemsDefs.forLoincGuard(code);
  return item != null && model.streams.isConsentOptIn(item.data.streamId) ? item : null;
}

/** An active item whose unit options state two or more distinct LOINC codes (mass and substance, say) */
function hasSeveralPropertyCodes (itemDef: any): boolean {
  if (itemDef == null || itemDef.isDeprecated) return false;
  const options: any[] = itemDef.data?.variations?.eventType?.options ?? [];
  return new Set(options.map((o) => o?.loinc).filter((c) => typeof c === 'string')).size >= 2;
}

/**
 * Model checks of a `lab-result/coded-v1` event the schema cannot make. All are warnings for the writer:
 * `owned-by-item` (an item asserts this LOINC: the result belongs there, except the interim while the item lacks
 * the printed unit, BLOOD-CHEMISTRY.md), `no-loinc` (no `http://loinc.org` code), `invalid-loinc` (bad check digit).
 * A result with no `value` (`valueText` alone, `< LOQ`) stays coded even when an item owns its analyte (data-model
 * 4.103.0): no `owned-by-item`, and the HDS item coding of an active item whose unit options state two or more LOINC
 * codes (several properties, no unit printed) stands in for the LOINC (no `no-loinc`); it still belongs on the
 * residual stream (`owned-on-theme-stream`). `opt-in-on-coded-stream` (data-model 4.104.0): the analyte follows an
 * opt-in item (a LOINC code it owns or guards, or its HDS item coding; `optInItemOfLoinc`), so the result belongs on
 * that item or is kept aside, never on a coded stream.
 *
 * With a pack that has `labResultThemes` (data-model 4.91.0), for each coded stream of the table the event is on:
 * `wrong-theme-stream` (a listed code on another stream than the one the table gives it: a themed code on the residual
 * stream or on another theme's stream, or a code whose theme has no stream for the specimen filed under a theme),
 * `owned-on-theme-stream` (a code an item owns on a theme stream: its interim place is the residual stream),
 * `themes-conflict` (codings of two themes on one analyte), `closed-theme-unlisted` (an event on a stream of a closed
 * theme, `immunity`, with no code listed under that theme). An unlisted code on an open theme's stream passes: the
 * LOINC class rule, which hds-lib cannot apply, may have sent it there.
 *
 * **A write-time check.** Results written before 4.91.0 stay where they are (BLOOD-CHEMISTRY.md), and a theme stream
 * added later changes the answer: a stored event the table now sends elsewhere is not an error to report on read, nor
 * on an update that leaves its stream alone.
 */
export function checkLabResultCoded (event: LabEventLike, model: any = getModel()): LabResultCodedIssue[] {
  if (event?.type !== LAB_RESULT_CODED) return [];
  const codes = Array.isArray(event.content?.analyte?.codes) ? event.content.analyte.codes : [];
  const loincs: string[] = codes.filter((c: any) => c?.system === LOINC_SYSTEM && typeof c.code === 'string').map((c: any) => c.code);
  // A result with no figure (`valueText` alone) of an owned analyte stays coded for good (data-model 4.103.0)
  const figureless = event.content?.value == null;
  const itemKeys: string[] = figureless
    ? codes.filter((c: any) => c?.system === HDS_ITEM_SYSTEM && typeof c.code === 'string' && hasSeveralPropertyCodes(model.itemsDefs.forKey(c.code, false))).map((c: any) => c.code)
    : [];
  const issues: LabResultCodedIssue[] = [];
  if (loincs.length === 0 && itemKeys.length === 0) issues.push({ code: 'no-loinc' });
  const owned: { loinc?: string, itemKey: string }[] = itemKeys.map((itemKey) => ({ itemKey }));
  for (const loinc of loincs) {
    if (!isValidLoincCode(loinc)) {
      issues.push({ code: 'invalid-loinc', loinc });
      continue;
    }
    const owner = model.itemsDefs.forLoinc(loinc);
    if (owner) {
      if (!figureless) issues.push({ code: 'owned-by-item', itemKey: owner.key, loinc });
      owned.push({ loinc, itemKey: owner.key });
    }
  }
  // data-model 4.104.0: an opt-in analyte never sits on a coded stream (its item, or kept aside)
  const optIn = loincs.filter(isValidLoincCode).map((loinc) => ({ loinc, item: optInItemOfLoinc(loinc, model) })).find((o) => o.item != null) ??
    codes.filter((c: any) => c?.system === HDS_ITEM_SYSTEM && typeof c.code === 'string')
      .map((c: any) => ({ loinc: undefined, item: model.itemsDefs.forKey(c.code, false) }))
      .find((o: any) => o.item != null && !o.item.isDeprecated && model.streams.isConsentOptIn(o.item.data.streamId));
  if (optIn?.item != null) {
    issues.push({ code: 'opt-in-on-coded-stream', itemKey: optIn.item.key, ...(optIn.loinc != null ? { loinc: optIn.loinc } : {}) });
  }
  const table = labResultThemesOf(model);
  if (table != null) {
    for (const streamId of new Set(event.streamIds ?? [])) issues.push(...themeIssues(streamId, loincs, owned, table));
  }
  return issues;
}

function themeIssues (streamId: string, loincs: string[], owned: { loinc?: string, itemKey: string }[], table: LabResultThemes): LabResultCodedIssue[] {
  const place = placeOf(streamId, table);
  if (place == null) return [];
  const themes = listedThemes(loincs, table);
  if (themes.size > 1) return [{ code: 'themes-conflict', streamId, themes: [...themes] }];
  const listed = themes.size === 1 ? [...themes][0] : null;
  if (listed != null) {
    const expected = streamOfTheme(place.residual, listed, table);
    if (expected === streamId) return [];
    const loinc = loincs.find((c) => table.codes[c] === listed);
    return [{ code: 'wrong-theme-stream', loinc, streamId, expectedStreamId: expected, theme: listed }];
  }
  if (place.theme == null) return [];
  if (owned.length > 0) {
    return [{ code: 'owned-on-theme-stream', loinc: owned[0].loinc, itemKey: owned[0].itemKey, streamId, expectedStreamId: place.residual, streamTheme: place.theme }];
  }
  // nothing listed: the class rule may put it on an open theme's stream, never on a closed one
  if (table.themes[place.theme]?.closed === true) return [{ code: 'closed-theme-unlisted', streamId, streamTheme: place.theme }];
  return [];
}
