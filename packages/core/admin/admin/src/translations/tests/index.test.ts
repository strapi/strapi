import { readdirSync, readJsonSync } from 'fs-extra';
import path from 'path';
import { createIntl, type MessageFormatElement } from 'react-intl';

import { languageNativeNames } from '../languageNativeNames';

const languages = readdirSync(path.join(__dirname, '..'))
  .filter((file) => file.includes('.json'))
  .map((file) => file.replace('.json', '')) as Array<keyof typeof languageNativeNames>;

const ICU_VALIDATED_LANGUAGES = ['en', 'ar'];

const loadMessages = (language: string): Record<string, string> =>
  readJsonSync(path.join(__dirname, '..', `${language}.json`));

const getAst = (message: string, locale: string) =>
  createIntl({ locale }).formatters.getMessageFormat(message, locale).getAst();

const collectArgumentNames = (ast: MessageFormatElement[], names = new Set<string>()) => {
  ast.forEach((element) => {
    // type 0 is a literal text element, not an argument
    if ('value' in element && typeof element.value === 'string' && element.type !== 0) {
      names.add(element.value);
    }
    if ('options' in element) {
      Object.values(element.options).forEach((option) => collectArgumentNames(option.value, names));
    }
    if ('children' in element) {
      collectArgumentNames(element.children, names);
    }
  });

  return names;
};

describe('translations', () => {
  describe('languageNativeNames', () => {
    it('should has native name for every locale', () => {
      languages.forEach((language) => {
        expect(typeof languageNativeNames[language] === 'string').toBe(true);
        expect(!!languageNativeNames[language]).toBe(true);
      });
    });
  });

  describe.each(ICU_VALIDATED_LANGUAGES)('ICU messages (%s)', (language) => {
    const messages = loadMessages(language);
    const enMessages = loadMessages('en');

    it('should only contain valid ICU syntax', () => {
      const invalidKeys = Object.keys(messages).filter((key) => {
        try {
          getAst(messages[key], language);
          return false;
        } catch {
          return true;
        }
      });

      expect(invalidKeys).toEqual([]);
    });

    it('should only use arguments defined in en.json', () => {
      const keysWithUnknownArguments = Object.keys(messages).filter((key) => {
        if (!(key in enMessages)) {
          return false;
        }

        const enArguments = collectArgumentNames(getAst(enMessages[key], 'en'));

        return [...collectArgumentNames(getAst(messages[key], language))].some(
          (name) => !enArguments.has(name)
        );
      });

      expect(keysWithUnknownArguments).toEqual([]);
    });
  });
});
