import { describe, test, expect } from 'vitest';
import { template as lodashTemplate } from 'lodash';
import { objects, template } from '@strapi/utils';

import mfaChanged from '../mfa-changed';
import emailChanged from '../email-changed';

/** Renders one part the way the email plugin's `sendTemplatedEmail` does. */
const render = (part: string, data: Record<string, unknown>) =>
  lodashTemplate(part, {
    interpolate: template.createStrictInterpolationRegExp(objects.keysDeep(data), 'g'),
  })(data);

const MARKUP_NAME = '<img src=x onerror=alert(1)>';

describe('admin email templates', () => {
  test('the two-factor change email escapes the user-editable first name in its html part', () => {
    const data = {
      user: { email: 'a@example.com', firstname: MARKUP_NAME },
      change: 'enabled',
      changedAt: '2026-01-01T00:00:00.000Z',
    };

    const html = render(mfaChanged.html, data);

    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('Two-factor authentication was enabled');
    // Plain text is not markup, so it keeps the name as typed.
    expect(render(mfaChanged.text, data)).toContain(MARKUP_NAME);
  });

  test('the email change email escapes the user-editable values in its html part', () => {
    const data = {
      user: { email: 'a@example.com', firstname: MARKUP_NAME },
      newEmail: 'b@example.com',
      changedAt: '2026-01-01T00:00:00.000Z',
    };

    expect(render(emailChanged.html, data)).not.toContain('<img');
  });
});
