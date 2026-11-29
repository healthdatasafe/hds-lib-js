import { assert } from './test-utils/deps-node.js';
import { resetPreferredLocales, getPreferredLocales, getSupportedLocales, localizeText, matchLocale, setPreferredLocales, onPreferredLocalesChange, validateLocalizableText } from '../ts/localizeText.ts';

describe('[LOCX] Localization', () => {
  afterEach(() => {
    // make sure locales are set back to default after each test
    resetPreferredLocales();
  });

  describe('[LOVX] validateLocalizableText', () => {
    it('[LOVA] should validate correct localizable text', () => {
      const text = { en: 'Hello', fr: 'Bonjour' };
      const result = validateLocalizableText('testKey', text);
      assert.deepEqual(result, text);
    });

    it('[LOVB] should throw error if en is missing', () => {
      try {
        validateLocalizableText('testKey', { fr: 'Bonjour' });
        throw new Error('Should throw error');
      } catch (e) {
        assert.equal(e.message, 'Missing or invalid localizable text for testKey');
      }
    });

    it('[LOVC] should throw error if en is not a string', () => {
      try {
        validateLocalizableText('testKey', { en: 123 });
        throw new Error('Should throw error');
      } catch (e) {
        assert.equal(e.message, 'Missing or invalid localizable text for testKey');
      }
    });

    it('[LOVD] should throw error if optional language is not a string', () => {
      try {
        validateLocalizableText('testKey', { en: 'Hello', fr: 123 });
        throw new Error('Should throw error');
      } catch (e) {
        assert.equal(e.message, 'Missing or invalid localizable text for testKey languagecode: fr');
      }
    });

    it('[LOVE] should throw error if es is not a string', () => {
      try {
        validateLocalizableText('testKey', { en: 'Hello', es: { nested: 'object' } });
        throw new Error('Should throw error');
      } catch (e) {
        assert.equal(e.message, 'Missing or invalid localizable text for testKey languagecode: es');
      }
    });
  });

  describe('[LOSX] Localization settings', () => {
    it('[LOSG] getSupportedLocales', () => {
      const defaultLocales = getSupportedLocales();
      assert.deepEqual(defaultLocales, ['en', 'fr', 'es', 'it', 'pt', 'pt-BR', 'de']);
    });

    it('[LOSS] setPreferredLocales, resetPrefferedLocales', () => {
      const defaultLocales = getSupportedLocales();
      const text = {
        en: 'Hello',
        fr: 'Bonjour'
      };
      setPreferredLocales(['en']);
      assert.equal(localizeText(text), text.en);
      setPreferredLocales(['fr', 'es']);
      assert.equal(localizeText(text), text.fr);
      const prefferedLocales = getPreferredLocales();
      assert.deepEqual(prefferedLocales, ['fr', 'es', 'en', 'it', 'pt', 'pt-BR', 'de']);
      resetPreferredLocales();
      assert.deepEqual(getPreferredLocales(), defaultLocales);
    });

    it('[LOSE] setPreferredLocales ignores unsupported codes and keeps the supported ones', () => {
      setPreferredLocales(['ex', 'fr', 'ut', 'es']);
      assert.deepEqual(getPreferredLocales(), ['fr', 'es', 'en', 'it', 'pt', 'pt-BR', 'de']);
      // nothing supported: no change, no listener call
      let calls = 0;
      const off = onPreferredLocalesChange(() => { calls++; });
      for (const none of [['ex'], [], [null, 3]]) setPreferredLocales(none);
      off();
      assert.equal(calls, 0);
      assert.deepEqual(getPreferredLocales(), ['fr', 'es', 'en', 'it', 'pt', 'pt-BR', 'de']);
    });

    it('[LOSM] matchLocale gives the supported locale of a tag', () => {
      const cases = { fr: 'fr', 'fr-CH': 'fr', FR: 'fr', 'pt-BR': 'pt-BR', 'pt-br': 'pt-BR', pt_BR: 'pt-BR', pt: 'pt', 'pt-PT': 'pt', 'it-CH': 'it', de: 'de', 'de-CH': 'de', 'nl-BE': null, '': null };
      for (const [tag, locale] of Object.entries(cases)) assert.equal(matchLocale(tag), locale, tag);
      assert.equal(matchLocale(null), null);
    });

    it('[LOSD] German is a supported locale: a German reader gets the German text, not another language (B-2026-11-28-12)', () => {
      setPreferredLocales(['de-CH']);
      assert.equal(getPreferredLocales()[0], 'de');
      assert.equal(localizeText({ en: 'Weight', fr: 'Poids', de: 'Gewicht' }), 'Gewicht');
      assert.equal(localizeText({ en: 'Weight', fr: 'Poids' }), 'Weight');
      assert.deepEqual(validateLocalizableText('k', { en: 'a', de: 'b' }), { en: 'a', de: 'b' });
      assert.throws(() => validateLocalizableText('k', { en: 'a', de: 3 }), /languagecode: de/);
      resetPreferredLocales();
    });

    it('[LOSP] the two Portuguese stand in for each other before another language', () => {
      const br = { en: 'Screen', fr: 'Écran', 'pt-BR': 'Tela' };
      const pt = { en: 'Screen', fr: 'Écran', pt: 'Ecrã' };
      setPreferredLocales(['pt-BR', 'fr']);
      assert.deepEqual(getPreferredLocales().slice(0, 3), ['pt-BR', 'pt', 'fr']);
      assert.equal(localizeText(br), 'Tela');
      assert.equal(localizeText(pt), 'Ecrã');
      assert.equal(localizeText({ en: 'Screen', fr: 'Écran' }), 'Écran');
      setPreferredLocales(['pt-PT']);
      assert.equal(localizeText({ ...br, ...pt }), 'Ecrã');
      assert.equal(localizeText(br), 'Tela');
      // listed by the caller: the caller's order wins
      setPreferredLocales(['pt', 'fr', 'pt-BR']);
      assert.deepEqual(getPreferredLocales().slice(0, 3), ['pt', 'fr', 'pt-BR']);
    });

    it('[LOSA] setPreferredLocales throws error if not array', () => {
      try {
        setPreferredLocales('en');
        throw new Error('Should throw error');
      } catch (e) {
        assert.equal(e.message, 'setPreferredLocales takes an array of language codes');
      }
    });
  });

  // --- item localization

  describe('[LOLX] item localization', () => {
    it('[LOLN] localizable null items return null', () => {
      const nullRes = localizeText(null);
      assert.equal(nullRes, null);
    });

    it('[LOLE] localizable should return english translation if none other found', () => {
      setPreferredLocales(['fr', 'es']);
      const text = {
        en: 'Hello'
      };
      const res = localizeText(text);
      assert.equal(res, 'Hello');
    });

    it('[LOLT] a text without english gives the preferred locale, else any language it has; none at all throws', () => {
      setPreferredLocales(['fr']);
      assert.equal(localizeText({ es: 'Ola', fr: 'Bonjour' }), 'Bonjour');
      setPreferredLocales(['es']);
      assert.equal(localizeText({ es: 'Ola', fr: 'Bonjour' }), 'Ola');
      // a language hds-lib does not support (questionnaire labels written by another app)
      assert.equal(localizeText({ de: 'Hallo' }), 'Hallo');
      assert.equal(localizeText({ de: 'Hallo', fr: null }), 'Hallo');
      for (const text of [{}, { fr: null }]) {
        try {
          localizeText(text);
          throw new Error('Should throw error');
        } catch (e) {
          assert.equal(e.message, 'textItems must have at least one translation');
        }
      }
    });

    it('[LOLY] empty string `en` is a valid translation (author chose "no text")', () => {
      // Regression for S-2026-05-26-E: previously `!textItem.en` swallowed
      // empty strings and threw "textItems must have an english translation",
      // breaking invite peeks against Chat presets that wrote `consent: { en: "" }`.
      assert.equal(localizeText({ en: '' }), '');
      // Less-preferred locale set to `""` should also fall through to en.
      setPreferredLocales(['fr']);
      assert.equal(localizeText({ en: 'Hello', fr: '' }), '');
      assert.equal(localizeText({ en: 'Hello', fr: null }), 'Hello');
      assert.equal(localizeText({ en: 'Hello', fr: undefined }), 'Hello');
    });

    it('[LOLZ] accepts any per-locale map (Localizable): extra locales are ignored, undefined input is null', () => {
      setPreferredLocales(['fr']);
      assert.equal(localizeText({ en: 'Hello', de: 'Hallo', fr: 'Bonjour' }), 'Bonjour');
      assert.equal(localizeText({ en: 'Hello', de: 'Hallo' }), 'Hello');
      assert.equal(localizeText(undefined), null);
    });
  });

  describe('[LOCN] onPreferredLocalesChange (B-2026-07-10-1)', () => {
    it('[LOCN1] fires with the new order when the locale actually changes', () => {
      const seen = [];
      const off = onPreferredLocalesChange((locales) => seen.push(locales));
      setPreferredLocales(['fr']);
      off();
      assert.equal(seen.length, 1, 'listener should fire exactly once');
      assert.equal(seen[0][0], 'fr', 'listener receives the new preferred order');
      assert.equal(getPreferredLocales()[0], 'fr');
    });

    it('[LOCN2] does NOT fire when the effective order is unchanged', () => {
      setPreferredLocales(['fr']);
      let calls = 0;
      const off = onPreferredLocalesChange(() => { calls++; });
      setPreferredLocales(['fr']); // already in front — no change
      off();
      assert.equal(calls, 0, 'a redundant set must not churn consumers');
    });

    it('[LOCN3] the returned unsubscribe stops delivery', () => {
      let calls = 0;
      const off = onPreferredLocalesChange(() => { calls++; });
      off();
      setPreferredLocales(['es']);
      assert.equal(calls, 0, 'unsubscribed listener must not be called');
    });

    it('[LOCN4] one throwing listener does not block the others', () => {
      let reached = 0;
      const off1 = onPreferredLocalesChange(() => { throw new Error('boom'); });
      const off2 = onPreferredLocalesChange(() => { reached++; });
      setPreferredLocales(['es']);
      off1(); off2();
      assert.equal(reached, 1, 'a bad listener must not break the locale change');
    });

    it('[LOCN5] the listener sees a snapshot localizeText already agrees with', () => {
      const item = { en: 'Hello', fr: 'Bonjour' };
      let observed = null;
      const off = onPreferredLocalesChange(() => { observed = localizeText(item); });
      setPreferredLocales(['fr']);
      off();
      assert.equal(observed, 'Bonjour', 'state must be committed before listeners fire');
    });
  });
});
