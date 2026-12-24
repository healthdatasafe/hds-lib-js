import { localizeText } from '../localizeText.ts';
import { HDSLibError } from '../errors.ts';
import type { HDSModel } from './HDSModel.ts';

export interface ReminderConfig {
  cooldown?: string;
  expectedInterval?: { min?: string; max?: string };
  relativeTo?: string;
  relativeDays?: number[];
  importance?: 'may' | 'should' | 'must';
}

/**
 * A plausibility envelope for one eventType of a number item (data-model `number.plausible[eventType]`,
 * site-agents#94): the physiologically possible values, inclusive, on the stored scale (before any
 * `number.display.multiplier`). Advisory only: a value outside it is suspicious, never invalid.
 */
export interface PlausibleRange {
  min: number;
  max: number;
}

/**
 * One entry of a number item's `number.rescale` (data-model 4.100.0, D28; values from 4.101.0): a value printed in
 * `from` (a UCUM code the item does not offer) is stored on `to` (one of the item's eventTypes) with its decimal point
 * moved by k, `factor` being 10^k. See `rescale.ts`.
 */
export interface RescaleEntry {
  from: string;
  to: string;
  factor: number;
}

/** Item types a form renders (data-model `entryType` + the structured types). Anything else is never offered. */
export const ENTERABLE_ITEM_TYPES: readonly string[] = [
  'number', 'text', 'select', 'checkbox', 'date', 'picture',
  'composite', 'datasource-search', 'convertible', 'slider', 'multi-select'
];

export class HDSItemDef {
  #data: any;
  #key: string;
  /**
   * Optional model handle, used to validate descendant streamIds in
   * `eventTemplate({ context })`. Constructed by HDSModelItemsDefs which has
   * the model handle available; older callers that build HDSItemDef directly
   * still work — they just can't use the `context` option.
   */
  #model: HDSModel | null;

  constructor (key: string, definitionData: any, model: HDSModel | null = null) {
    this.#key = key;
    this.#data = definitionData;
    this.#model = model;
  }

  get eventTypes (): string[] {
    if (this.#data.eventType) return [this.#data.eventType];
    return this.#data.variations.eventType.options.map((o: any) => o.value);
  }

  get key (): string {
    return this.#key;
  }

  get data (): any {
    return this.#data;
  }

  get repeatable (): string {
    return this.#data.repeatable || 'unlimited';
  }

  /**
   * Whether this item is deprecated. Deprecated items remain readable
   * (existing events keep validating + rendering) but should not be
   * surfaced in UIs that let users create new events. See
   * `data-model/AGENTS.md § "deprecated: true on items"`.
   */
  get isDeprecated (): boolean {
    return this.#data.deprecated === true;
  }

  /**
   * Whether this is a system item (`type: system`, e.g. `sync-status`). System
   * items carry state written by software (a connector's status), not data a
   * user enters: they stay readable and requestable like any item, but must not
   * be offered in pickers or rendered as form fields. See
   * `data-model/documentation/SYNC-STATUS.md`.
   */
  get isSystem (): boolean {
    return this.#data.type === 'system';
  }

  /**
   * Whether this is a document item (`type: attachments`, data-model 3.25.0): files carried as Pryv attachments,
   * with metadata as content (`file/xds-v1`). Imported, never entered field by field: readable and requestable
   * like any item, but not offered in pickers or rendered as an editable form field. See
   * `data-model/documentation/DOCUMENTS.md`.
   */
  get isAttachments (): boolean {
    return this.#data.type === 'attachments';
  }

  /**
   * Whether this is an imported item (`type: imported`, data-model 3.27.0): an object written by an importer from a
   * coded source (`lab-result/coded-v1`) or by a control made for that item alone (4.32.0, `fertility/chart-stamp-v1`),
   * never entered in a generic form. Read, shown and requested like any item (unlike
   * `system`), but not offered in pickers or rendered as an editable form field.
   */
  get isImported (): boolean {
    return this.#data.type === 'imported';
  }

  /**
   * Whether a person enters this item field by field: its `type` is one a form renders. False for `system`,
   * `attachments`, `imported` and any type this version does not know (a newer pack), so a picker never offers an
   * item it cannot render.
   */
  get isEnterable (): boolean {
    return ENTERABLE_ITEM_TYPES.includes(this.#data.type);
  }

  get reminder (): ReminderConfig | null {
    return this.#data.reminder || null;
  }

  /**
   * The plausibility envelope for `eventType` (data-model `number.plausible`, site-agents#94): `{ min, max }`,
   * inclusive, on the stored scale (no `number.display.multiplier`). Defaults to the item's own `eventType`; a
   * variation item has none, so it needs `eventType` passed (no unit is guessed). Null when the item declares no envelope for it (every item
   * of a pack older than the field, an eventType the item does not declare, a malformed entry). Advisory only.
   */
  plausibleRange (eventType?: string): PlausibleRange | null {
    const type = eventType ?? this.#data.eventType;
    if (typeof type !== 'string') return null;
    const entry = this.#data.number?.plausible?.[type];
    if (entry == null || !Number.isFinite(entry.min) || !Number.isFinite(entry.max) || entry.min > entry.max) return null;
    return { min: entry.min, max: entry.max };
  }

  /**
   * Whether `value` lies inside the plausibility envelope of `eventType` (default: the item's own), bounds included.
   * Null when there is no envelope (see {@link plausibleRange}); false for a non-finite value. Advisory: never refuse
   * or drop a value on this answer.
   */
  isPlausible (value: number, eventType?: string): boolean | null {
    const range = this.plausibleRange(eventType);
    if (range == null) return null;
    return Number.isFinite(value) && value >= range.min && value <= range.max;
  }

  /**
   * The eventTypes of this item, in declared order, whose plausibility envelope contains `value` (bounds included);
   * eventTypes without an envelope are left out, so an item without any gives `[]`.
   *
   * For a number read without its unit, a consumer may PRE-SELECT the unit when exactly one eventType matches, for
   * the person to confirm. Never assign a unit silently from this answer: envelopes of different units can overlap,
   * and a value inside one is plausible, not proven to be in that unit.
   */
  plausibleEventTypes (value: number): string[] {
    if (!Number.isFinite(value)) return [];
    return this.eventTypes.filter((type) => this.isPlausible(value, type) === true);
  }

  /**
   * The item's `number.rescale` list (data-model 4.100.0, D28; BLOOD-CHEMISTRY.md § Units, "Store as printed"), in
   * declared order; `[]` when it has none (every item of a pack before 4.101.0) or for an entry that is malformed.
   * Match a printed unit with `findRescale` (by UCUM reading, never by the string).
   */
  get rescaleEntries (): RescaleEntry[] {
    const list = this.#data.number?.rescale;
    if (!Array.isArray(list)) return [];
    return list
      .filter((e: any) => typeof e?.from === 'string' && typeof e.to === 'string' && typeof e.factor === 'number')
      .map(({ from, to, factor }: RescaleEntry) => ({ from, to, factor }));
  }

  /** label Localized */
  get label (): string {
    return localizeText(this.#data.label);
  }

  /** description Localized */
  get description (): string {
    return localizeText(this.#data.description);
  }

  /**
   * a template event with eventType and streamIds
   *
   * @param opts.context — optional context streamId per Plan 46 §2.1 (D3).
   *   Must equal `this.streamId` or be a descendant. Lets a single itemDef
   *   registered at e.g. `treatment` produce events placed at `treatment-fertility`,
   *   `treatment-oncology`, etc., without per-domain item definitions.
   *   When omitted, falls back to the itemDef's canonical streamId.
   *   Throws if the context isn't in the itemDef's subtree.
   *
   * @param opts.eventType — REQUIRED for an itemDef declaring `variations.eventType`
   *   (`body-weight`, `body-height`, `body-blood-serum-glucose-fasting`, `profile-avatar`).
   *   Must be one of the declared options.
   *
   * For a variation item the option **is** the stored value's meaning: `mass/kg` vs
   * `mass/lb` is the difference between 75 kg and 75 lb. Until 2.0.0 this returned
   * `eventTypes[0]` whatever the caller meant, so a weight entered in pounds was stored
   * as kilograms with nothing failing anywhere (issue #13). It now throws instead: a
   * caller that has not chosen cannot express intent, and guessing on their behalf is
   * what produced wrong clinical values.
   *
   * Deliberately NOT resolved from `unitSystem` here. That would couple this primitive
   * to ambient settings state and return a different unit for the same itemDef depending
   * on whether an app had hooked its settings, which is a quieter version of the same
   * bug. Callers that want the user's preference resolve it themselves (see
   * `HDSModelPreferred`) and pass the result in.
   */
  eventTemplate (opts: { context?: string; eventType?: string } = {}): {
    streamIds: [string];
    type: string;
  } {
    let chosenStreamId = this.#data.streamId as string;
    if (opts.context != null && opts.context !== chosenStreamId) {
      this.#assertDescendantOf(opts.context, chosenStreamId);
      chosenStreamId = opts.context;
    }
    return {
      streamIds: [chosenStreamId],
      type: this.#chooseEventType(opts.eventType)
    };
  }

  /**
   * Resolve the event type for `eventTemplate()`, refusing to guess.
   * Variation items require an explicit choice; plain items reject a mismatched one.
   */
  #chooseEventType (requested?: string): string {
    const isVariation = this.#data.variations?.eventType != null;
    const options = this.eventTypes;

    if (!isVariation) {
      if (requested != null && requested !== options[0]) {
        throw new HDSLibError(
          `eventTemplate: item "${this.#key}" declares eventType "${options[0]}" ` +
          `and cannot produce "${requested}".`
        );
      }
      return options[0] as string;
    }

    if (requested == null) {
      throw new HDSLibError(
        `eventTemplate: item "${this.#key}" declares variations.eventType and requires an ` +
        `explicit choice. Pass one of: ${options.join(', ')}. ` +
        'The option is the stored unit, so choosing for you would risk storing a wrong value.'
      );
    }
    if (!options.includes(requested)) {
      throw new HDSLibError(
        `eventTemplate: "${requested}" is not a declared variation of item "${this.#key}". ` +
        `Expected one of: ${options.join(', ')}.`
      );
    }
    return requested;
  }

  /**
   * Throws if `candidate` is not a descendant of `ancestor` in the model's
   * stream tree. Requires the model handle (passed at construction).
   */
  #assertDescendantOf (candidate: string, ancestor: string): void {
    if (!this.#model) {
      throw new Error(`HDSItemDef "${this.#key}" was constructed without a model handle; cannot validate context "${candidate}"`);
    }
    // getParentsIds returns ancestors (excluding self). Treat candidate as
    // valid iff `ancestor` is in its parent chain.
    const ancestors = this.#model.streams.getParentsIds(candidate, false);
    if (!ancestors.includes(ancestor)) {
      throw new Error(`Context streamId "${candidate}" is not a descendant of itemDef "${this.#key}" streamId "${ancestor}"`);
    }
  }

  /**
   * D3-aware event-matching. Returns true if the given event resolves to
   * this itemDef via `model.itemsDefs.forEvent(event)` — covering both the
   * direct (streamId, eventType) match and the closest-ancestor walk-up.
   *
   * Useful in form-engine code that needs to check whether an event belongs
   * to a particular itemDef without re-implementing the resolution rule.
   * Falls back to plain `(streamId in event.streamIds, type === eventType)`
   * if the model handle isn't available.
   */
  /**
   * Event types that count as "this concept was recorded", including the ones
   * belonging to same-stream twins.
   *
   * **Why this is not just `eventTypes`.** A concept can be recorded at more
   * than one fidelity on the same stream: a presence marker
   * (`symptom-pain-headache`, `activity/plain`) for sources that only know an
   * occurrence, and a graded twin (`symptom-pain-headache-severity`,
   * `ratio/proportion`). A form that asks for the graded item is still
   * *satisfied* by a bridge that can only report presence — asking the subject
   * to re-enter what a working bridge already sent is the bug this exists for
   * (`B-2026-09-15-5`).
   *
   * **Use it for "has this been recorded?" — completion, reminders, task
   * prompts. Never use it to read a value.** The types collected here are
   * deliberately *not* interchangeable as data: `body-urine-hormones-lh`
   * (IU/L) and `fertility-hormone-lh` (mg/L) share a stream, and reading one
   * as the other would be wrong by a factor that looks plausible. Resolve the
   * event through `forEvent` before interpreting its content.
   *
   * Falls back to this item's own `eventTypes` when the itemDef was built
   * without a model handle.
   */
  get satisfyingEventTypes (): string[] {
    if (!this.#model) return this.eventTypes;
    const streamId = this.#data.streamId;
    if (typeof streamId !== 'string') return this.eventTypes;
    const types = new Set<string>(this.eventTypes);
    for (const sibling of this.#model.itemsDefs.forStreamId(streamId)) {
      for (const t of sibling.eventTypes) types.add(t);
    }
    return [...types];
  }

  /**
   * Whether `event` counts as this concept having been recorded, accepting a
   * same-stream twin. See {@link satisfyingEventTypes} for the read-vs-record
   * distinction — this answers "recorded?", not "what value?".
   */
  satisfiedByEvent (event: { type?: string; streamIds?: string[] }): boolean {
    if (!event || event.type == null || !Array.isArray(event.streamIds)) return false;
    if (!this.satisfyingEventTypes.includes(event.type)) return false;
    return event.streamIds.includes(this.#data.streamId);
  }

  matchesEvent (event: { type?: string; streamIds?: string[] }): boolean {
    if (!event || event.type == null || !Array.isArray(event.streamIds)) return false;
    if (this.#model) {
      const resolved = this.#model.itemsDefs.forEvent(event, false);
      return resolved !== null && resolved.key === this.#key;
    }
    // Fallback: direct match against this itemDef's streamId + eventType.
    if (!this.eventTypes.includes(event.type)) return false;
    return event.streamIds.includes(this.#data.streamId);
  }
}
