import { hasErrorForInputs } from '../hasErrorForInputs';

describe('hasErrorForInputs', () => {
  it('finds an error on an input or on a nested key of it', () => {
    expect(hasErrorForInputs({ displayName: {} }, ['displayName'])).toBe(true);
    expect(
      hasErrorForInputs({ 'pluginOptions.spaces.availableIn': {} }, ['pluginOptions.spaces'])
    ).toBe(true);
  });

  it('ignores errors of other inputs, including ones whose name starts the same', () => {
    expect(hasErrorForInputs({ 'pluginOptions.spacesX': {} }, ['pluginOptions.spaces'])).toBe(
      false
    );
    expect(hasErrorForInputs({ pluralName: {} }, ['displayName'])).toBe(false);
    expect(hasErrorForInputs({}, ['displayName'])).toBe(false);
  });
});
