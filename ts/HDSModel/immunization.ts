import { localizeText } from '../localizeText.ts';

/**
 * Vaccinations (data-model 4.65.0, plan 133 Part C): one `immunization/coded-v1` event per administered dose, under the
 * root `immunization`, written by an importer with the vaccine as the source coded it. See data-model
 * documentation/IMMUNIZATION.md.
 */
export const IMMUNIZATION_CODED = 'immunization/coded-v1';

const LOT = { en: 'lot', fr: 'lot', es: 'lote', it: 'lotto', 'pt-BR': 'lote' };

function vaccineLabel (vaccine: any): string | null {
  try {
    const label = localizeText(vaccine?.label);
    if (typeof label === 'string' && label.trim() !== '') return label.trim();
  } catch { /* a label without `en` is invalid content: fall back to the first display */ }
  const coding = Array.isArray(vaccine?.codes) ? vaccine.codes.find((c: any) => typeof c?.display === 'string' && c.display.trim() !== '') : null;
  return coding ? coding.display.trim() : null;
}

/**
 * Short text of an `immunization/coded-v1` content: the vaccine, then its lot when the record has one ("MMR (lot
 * AB123)"). Never the bare code: a vaccine with neither a label nor a display gives null.
 */
export function immunizationText (content: any): string | null {
  if (content == null || typeof content !== 'object') return null;
  const name = vaccineLabel(content.vaccine);
  if (name == null) return null;
  const lot = typeof content.lotNumber === 'string' ? content.lotNumber.trim() : '';
  return lot !== '' ? `${name} (${localizeText(LOT)} ${lot})` : name;
}
