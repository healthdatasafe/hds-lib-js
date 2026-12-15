import { HDSModel } from './HDSModel.ts';

/**
 * Streams - Extension of HDSModel
 */
export class HDSModelEventTypes {
  /**
   * Model instance
   */
  #model: HDSModel;

  constructor (model: HDSModel) {
    this.#model = model;
  }

  getEventTypeDefinition (eventType: string) {
    return this.#model.modelData.eventTypes.types[eventType];
  }

  getEventTypeExtra (eventType: string) {
    return this.#model.modelData.eventTypes.extras[eventType];
  }

  getEventTypeSymbol (eventType: string): string | null {
    const symbol = this.#model.modelData.eventTypes.extras[eventType]?.symbol || null;
    return (symbol != null && SYMBOL_FIXES[eventType]?.[symbol]) || symbol;
  }
}

/**
 * Symbols the mirrored pryv event types spell wrong, corrected where hds-lib hands them out: `mass/kg` reads `kg`,
 * not `Kg` (B-2026-10-26-15). The data-model pack cannot override a mirror `extras` key; drop an entry once the
 * mirror carries the right symbol (only the exact wrong spelling is replaced).
 */
const SYMBOL_FIXES: Record<string, Record<string, string>> = {
  'mass/kg': { Kg: 'kg' }
}
