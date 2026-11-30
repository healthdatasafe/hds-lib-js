import { HDSModel } from './HDSModel.ts';
import { localizeText } from '../localizeText.ts';

export interface VocabularyValue {
  label: { [lang: string]: string };
  /** FHIR code of the bound element (a required binding, written with no system) */
  fhir?: string;
  /** SNOMED CT SCTID */
  snomed?: string;
}

export interface VocabularyDef {
  key: string;
  /** FHIR element the values map to, e.g. `Timing.repeat.when` */
  fhirElement?: string;
  /**
   * The eventType fields these values label: `path` is dotted inside the content, and steps into an array of objects
   * with no bracket (`reactions.severity` labels each `reactions[i].severity`); pass that form to `forField`. Absent on a
   * vocabulary bound by `codings` only (`lab-result`, data-model 4.50.0).
   */
  binds?: Array<{ eventType: string; path: string }>;
  /**
   * The eventType fields holding codings these values stand for (data-model 4.50.0): a Coding of `system` maps to the
   * value whose code in that system it is (SNOMED CT: `snomed`); `forCoding`, `keyOfCoding`.
   */
  codings?: Array<{ eventType: string; path: string; system: string }>;
  /** Named subsets of the values (`presence`, `crosses`), in order; `ranked` when the order is an order of degree. */
  scales?: { [name: string]: VocabularyScale };
  /** Values in the order of the bound enum */
  values: { [value: string]: VocabularyValue };
}

export interface VocabularyScale {
  values: string[];
  /** The values go from least to most (a ranked scale, such as negative, trace, 1+ to 4+) */
  ranked?: boolean;
}

/** The code of a vocabulary value in a coding system, by the systems the pack carries codes for */
const CODE_FIELD_OF_SYSTEM: { [system: string]: keyof VocabularyValue } = { 'http://snomed.info/sct': 'snomed' };

/**
 * Vocabularies - Extension of HDSModel
 *
 * Labels and code mappings of eventType enum values (data-model 3.46.0, pack section `vocabularies`), e.g. the
 * medication `when` slots, a dose's status and skip reason. A pack without the section has no vocabulary.
 */
export class HDSModelVocabularies {
  #model: HDSModel;

  constructor (model: HDSModel) {
    this.#model = model;
  }

  #raw (): { [key: string]: any } {
    return this.#model.modelData.vocabularies || {};
  }

  /** Get a vocabulary by key (e.g. "medication-skip-reason") */
  forKey (key: string): VocabularyDef | null {
    const v = this.#raw()[key];
    return v ? { key, ...v } : null;
  }

  /** The vocabulary labelling a field of an eventType (`path` dotted, e.g. "intake.when"), or null */
  forField (eventType: string, path: string): VocabularyDef | null {
    for (const [key, v] of Object.entries(this.#raw())) {
      if ((v as any).binds?.some((b: any) => b.eventType === eventType && b.path === path)) return { key, ...(v as any) };
    }
    return null;
  }

  /** Localized label of a value, or null when the vocabulary or the value is unknown */
  label (key: string, value: string): string | null {
    const label = this.#raw()[key]?.values?.[value]?.label;
    return label ? localizeText(label) : null;
  }

  /** The vocabulary whose codings an eventType field holds (`codings`, e.g. "lab-result/coded-v1", "valueCodes"), or null */
  forCoding (eventType: string, path: string): VocabularyDef | null {
    for (const [key, v] of Object.entries(this.#raw())) {
      if ((v as any).codings?.some((c: any) => c.eventType === eventType && c.path === path)) return { key, ...(v as any) };
    }
    return null;
  }

  /**
   * The value key a Coding stands for in a vocabulary (its code in the Coding's system, e.g. SNOMED CT `260385009` →
   * `negative`), or null: an unknown vocabulary, a system the vocabulary does not code, or a code it does not hold.
   */
  keyOfCoding (key: string, coding: { system?: string; code?: string } | null | undefined): string | null {
    const field = coding?.system != null ? CODE_FIELD_OF_SYSTEM[coding.system] : undefined;
    if (field == null || typeof coding?.code !== 'string') return null;
    const values = this.#raw()[key]?.values ?? {};
    for (const [value, def] of Object.entries(values)) if ((def as any)?.[field] === coding.code) return value;
    return null;
  }

  /** A named scale of a vocabulary (e.g. `crosses` of `lab-result`), or null */
  scale (key: string, name: string): VocabularyScale | null {
    const s = this.#raw()[key]?.scales?.[name];
    return s != null && Array.isArray(s.values) ? { values: [...s.values], ...(s.ranked === true ? { ranked: true } : {}) } : null;
  }
}
