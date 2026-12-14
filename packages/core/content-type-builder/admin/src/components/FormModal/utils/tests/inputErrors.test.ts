import { hasErrorForInputs, omitErrorsForInput } from '../inputErrors';

describe('hasErrorForInputs', () => {
  it('finds an error on an input or on a nested key of it', () => {
    expect(hasErrorForInputs({ displayName: {} }, ['displayName'])).toBe(true);
    expect(hasErrorForInputs({ 'pluginOptions.demo.option': {} }, ['pluginOptions.demo'])).toBe(
      true
    );
  });

  it('ignores errors of other inputs, including ones whose name starts the same', () => {
    expect(hasErrorForInputs({ 'pluginOptions.demoX': {} }, ['pluginOptions.demo'])).toBe(false);
    expect(hasErrorForInputs({ pluralName: {} }, ['displayName'])).toBe(false);
    expect(hasErrorForInputs({}, ['displayName'])).toBe(false);
  });
});

describe('omitErrorsForInput', () => {
  it('removes the errors of an input and of its nested keys, and keeps the others', () => {
    const formErrors = {
      'pluginOptions.demo': { id: 'a' },
      'pluginOptions.demo.option': { id: 'b' },
      'pluginOptions.demoX': { id: 'c' },
      displayName: { id: 'd' },
    };

    expect(omitErrorsForInput(formErrors, 'pluginOptions.demo')).toEqual({
      'pluginOptions.demoX': { id: 'c' },
      displayName: { id: 'd' },
    });
    // The errors passed in are left as they are
    expect(Object.keys(formErrors)).toHaveLength(4);
  });
});
