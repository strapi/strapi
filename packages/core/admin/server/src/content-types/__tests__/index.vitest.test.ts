import { describe, test, expect } from 'vitest';
import contentTypes from '..';

describe('Admin content types', () => {
  test('does not register the Enterprise audit-log content type', () => {
    expect(contentTypes).not.toHaveProperty('audit-log');
  });
});
