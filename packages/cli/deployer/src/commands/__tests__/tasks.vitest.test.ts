import { describe, expect, it } from 'vitest';

import { isSecretOption } from '../tasks';

describe('isSecretOption', () => {
  it('hides passwords and secrets from the config command', () => {
    for (const key of ['db_password', 'sudo_password', 'password', 'api_token', 'app_secret']) {
      expect(isSecretOption(key)).toBe(true);
    }
  });

  it('shows ordinary options', () => {
    for (const key of ['deploy_path', 'domain', 'db_user', 'password_policy', 'keep_releases']) {
      expect(isSecretOption(key)).toBe(false);
    }
  });
});
