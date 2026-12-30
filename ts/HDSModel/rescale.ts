import { HDSLibError } from '../errors.ts';
import { labUnitText } from './labResults.ts';
import type { HDSItemDef, RescaleEntry } from './HDSItemDef.ts';

/**
 * A value rescaled by its item (data-model 4.100.0 `number.rescale`, 4.101.0 `clientData.hdsRescaledFrom`;
 * PROVENANCE.md § clientData.hdsRescaledFrom, CONVERSATION.md § A value rescaled by its item and R9). A value printed
 * in a unit the item does not offer, but that its `number.rescale` lists, is stored on the entry's `to` with its
 * decimal point moved by k (factor 10^k), on the printed digits, never by a float product, and keeps the figure and
 * the unit as printed in `clientData.hdsRescaledFrom`. `content` wins: a reader checks the key before it shows
 * "printed …". The shared test vectors are `https://model.datasafe.dev/test-vectors/rescale.json`.
 */

export type { RescaleEntry };

/** The clientData key (data-model 4.101.0). */
export const RESCALED_FROM_KEY = 'hdsRescaledFrom';

/** `clientData.hdsRescaledFrom`:the figure as printed (dot decimal) and the UCUM code of the unit as printed. */
export interface RescaledFrom {
  value: number;
  unit: string;
}

export interface RescaledValue {
  /** The entry's `to`: the event type to store. */
  eventType: string;
  /** The printed figure with its decimal point moved by the entry's k. */
  content: number;
  /** For `clientData.hdsRescaledFrom`: the printed figure, and the unit exactly as given (never the entry's `from`). */
  hdsRescaledFrom: RescaledFrom;
  /** For `clientData.hdsRefRange`, when a `refRange` was given: its limits shifted the same way, `text` as printed. */
  hdsRefRange?: { lowerLimit?: number; upperLimit?: number; text?: string };
  /** The entry applied. */
  entry: RescaleEntry;
}

export interface PrintedRefRange {
  lowerLimit?: string | number;
  upperLimit?: string | number;
  text?: string;
}

// ---- the UCUM reading (data-model src/fhir.js ucumUnitKey, the importer's reading: keep both identical) ---- //

const UCUM_PREFIX: Record<string, number> = { k: 3, '': 0, d: -1, c: -2, m: -3, u: -6, n: -9, p: -12, f: -15 };
const UCUM_TEN = /^10[*^]([+-]?\d{1,2})?$/;
const UCUM_UNIT = /^(k|d|c|m|u|n|p|f)?(g|L|l|mol|eq|U|\[IU\]|\[iU\]|m)$/;

/**
 * The unit a UCUM code stands for, as the importer compares it (data-model `fhir.ucumUnitKey`, hds-fhir-js
 * `sameUcum`): annotations dropped, and one unit written with other powers of ten is one unit (`ug/L` and `ng/mL`
 * both read `10^-6 g/L`, `g/l` reads as `g/L`, `cm` reads `10^-2 m/`). Only products and quotients of a power of ten
 * and of `g L mol eq U [IU] m` (the metre, data-model 4.106.0) with a prefix are read so: anything else reads
 * `as written: <code>` (`mcg/dL` is not UCUM; `min`, `mm[Hg]`, `m2`, `[mi_i]` stay as written). A bare `m` is the
 * metre, `mm` the millimetre. Units are never cancelled and nothing is converted.
 */
export function ucumUnitKey (unit: string): string {
  const bare = unit.replace(/\{[^}]*\}/g, '') || '1';
  let exponent = 0;
  const over: string[] = [];
  const under: string[] = [];
  for (const [, sign, term] of (bare.startsWith('/') ? bare : `.${bare}`).matchAll(/([/.])([^/.]*)/g)) {
    const s = sign === '/' ? -1 : 1;
    const ten = UCUM_TEN.exec(term);
    if (ten != null) { exponent += s * Number(ten[1] ?? 1); continue; }
    const m = UCUM_UNIT.exec(term);
    if (m == null) return `as written: ${bare}`;
    exponent += s * UCUM_PREFIX[m[1] ?? ''];
    (s === 1 ? over : under).push(m[2] === 'l' ? 'L' : m[2] === '[iU]' ? '[IU]' : m[2]);
  }
  return `10^${exponent} ${over.sort().join('.')}/${under.sort().join('.')}`;
}

/** Whether two UCUM codes read as one unit (`ucumUnitKey`): `ng/mL` and `ug/L` do, `mg/dL` and `mg/L` do not. */
export function sameUcumReading (a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return ucumUnitKey(a) === ucumUnitKey(b);
}

// ---- the decimal shift ---- //

const DECIMAL = /^(-)?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;

/**
 * `value` (a decimal string, dot decimal, optional exponent `e`/`E` as `String(number)` gives it) with its decimal
 * point moved `k` places (k > 0 to the right), on the digits, never by a float product (4.35 × 0.1 is
 * 0.43499999999999994). The result has no exponent, no leading zero but the one before the point, no trailing zero
 * after it and no point when integral; a leading `-` is kept (zero is `0`). Throws an `HDSLibError` on a value that is
 * not such a decimal, or a `k` that is not an integer.
 */
export function shiftDecimal (value: string, k: number): string {
  const m = typeof value === 'string' ? DECIMAL.exec(value) : null;
  if (m == null || (m[2] + (m[3] ?? '')) === '') {
    throw new HDSLibError(`shiftDecimal: "${value}" is not a decimal number`, { code: 'rescale-not-a-decimal', value });
  }
  if (!Number.isInteger(k)) throw new HDSLibError(`shiftDecimal: k must be an integer, got ${k}`, { code: 'rescale-bad-k', k });
  let digits = m[2] + (m[3] ?? '');
  let point = m[2].length + Number(m[4] ?? 0) + k;
  const lead = digits.match(/^0*/)![0].length;
  digits = digits.slice(lead);
  point -= lead;
  digits = digits.replace(/0+$/, '');
  if (digits === '') return '0';
  let text: string;
  if (point <= 0) text = '0.' + '0'.repeat(-point) + digits;
  else if (point >= digits.length) text = digits + '0'.repeat(point - digits.length);
  else text = digits.slice(0, point) + '.' + digits.slice(point);
  return (m[1] ?? '') + text;
}

/** The k of a factor 10^k (100 → 2, 0.1 → -1), or null when the factor is not an exact power of ten. */
export function rescaleExponent (factor: number): number | null {
  if (typeof factor !== 'number' || !(factor > 0) || !Number.isFinite(factor)) return null;
  const k = Math.round(Math.log10(factor));
  return Number('1e' + k) === factor ? k : null;
}

// ---- the item's list ---- //

/**
 * The entry of the item's `number.rescale` whose `from` reads as `printedUnit` (`sameUcumReading`), or null: a unit
 * the item offers, or one neither offered nor listed (`unit-not-offered`), has none. The list is the item's, never a
 * unit's.
 */
export function findRescale (itemDef: HDSItemDef | null | undefined, printedUnit: string): RescaleEntry | null {
  if (itemDef == null || typeof printedUnit !== 'string') return null;
  return itemDef.rescaleEntries.find((e) => sameUcumReading(e.from, printedUnit) && rescaleExponent(e.factor) != null) ?? null;
}

/**
 * The value a writer stores for a figure printed in `printedUnit` on this item, when its `number.rescale` lists that
 * unit; null otherwise (store it as printed, or not at all). `content` is the figure shifted on its digits;
 * `hdsRescaledFrom` keeps the figure and `printedUnit` as given (`ng/L` stays `ng/L` on an entry written `pg/mL`).
 * `opts.refRange`: printed limits shifted the same way, `text` kept as printed (a range printed in a third unit: pass
 * its `text` only). With a comparator, pass the printed limit as `value`: the comparator and the description are the
 * writer's to keep. Plausibility against `number.plausible` stays the writer's check (`isPlausible`). Throws an
 * `HDSLibError` on a figure that is not a dot-decimal number.
 */
export function rescalePrinted (itemDef: HDSItemDef | null | undefined, value: string | number, printedUnit: string, opts: { refRange?: PrintedRefRange } = {}): RescaledValue | null {
  const entry = findRescale(itemDef, printedUnit);
  if (entry == null) return null;
  const k = rescaleExponent(entry.factor)!;
  const printed = decimalText(value);
  const result: RescaledValue = {
    eventType: entry.to,
    content: Number(shiftDecimal(printed, k)),
    hdsRescaledFrom: { value: Number(printed), unit: printedUnit },
    entry
  };
  if (opts.refRange != null) {
    const range: RescaledValue['hdsRefRange'] = {};
    const { lowerLimit, upperLimit, text } = opts.refRange;
    if (lowerLimit != null) range.lowerLimit = Number(shiftDecimal(decimalText(lowerLimit), k));
    if (upperLimit != null) range.upperLimit = Number(shiftDecimal(decimalText(upperLimit), k));
    if (text != null) range.text = text;
    result.hdsRefRange = range;
  }
  return result;
}

function decimalText (value: string | number): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new HDSLibError(`rescale: ${value} is not a finite number`, { code: 'rescale-not-a-decimal', value });
    return String(value);
  }
  return typeof value === 'string' ? value.trim() : value;
}

// ---- the reader's check ---- //

/**
 * The reader's check of `clientData.hdsRescaledFrom` (PROVENANCE.md, CONVERSATION.md R9): true when an entry of the
 * item's list has a `from` that reads as `hdsRescaledFrom.unit` and a `to` equal to `eventType`, and `content` is
 * `hdsRescaledFrom.value` with its decimal point moved by that entry's k
 * (`Number(shiftDecimal(String(value), k)) === content`). False otherwise: a reader then ignores the key (`content`
 * wins), and a proposal carrying it is not confirmable. Never throws.
 */
export function checkRescaledFrom (itemDef: HDSItemDef | null | undefined, eventType: string, content: unknown, hdsRescaledFrom: unknown): boolean {
  if (itemDef == null || typeof eventType !== 'string' || typeof content !== 'number' || !Number.isFinite(content)) return false;
  const key = hdsRescaledFrom as RescaledFrom;
  if (key == null || typeof key !== 'object' || typeof key.value !== 'number' || !Number.isFinite(key.value) || typeof key.unit !== 'string') return false;
  const entry = findRescale(itemDef, key.unit);
  if (entry == null || entry.to !== eventType) return false;
  return Number(shiftDecimal(String(key.value), rescaleExponent(entry.factor)!)) === content;
}

/** `event.clientData.hdsRescaledFrom` when it passes `checkRescaledFrom` on `itemDef`, else null (ignore the key). */
export function checkedRescaledFrom (itemDef: HDSItemDef | null | undefined, event: { type?: string; content?: unknown; clientData?: any } | null | undefined): RescaledFrom | null {
  const key = event?.clientData?.hdsRescaledFrom;
  if (event == null || !checkRescaledFrom(itemDef, event.type as string, event.content, key)) return null;
  return { value: key.value, unit: key.unit };
}

/**
 * The printed figure and unit of a rescaled value, for display beside the stored value ("printed 1.85 g/L"), or null
 * when the event carries no key or the key fails the reader's check. It comes from `hdsRescaledFrom`, not from the
 * item's options (its unit is not one of them): the figure without exponent (dot decimal), the UCUM code made readable
 * (`ug/L` → `µg/L`, `labUnitText`).
 */
export function rescaledFromText (itemDef: HDSItemDef | null | undefined, event: { type?: string; content?: unknown; clientData?: any } | null | undefined): string | null {
  const key = checkedRescaledFrom(itemDef, event);
  if (key == null) return null;
  const unit = labUnitText({ unit: key.unit });
  const figure = shiftDecimal(String(key.value), 0);
  return unit ? `${figure} ${unit}` : figure;
}
