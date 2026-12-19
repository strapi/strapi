import * as yup from 'yup';

import { COMMON_USER_SCHEMA } from '../validation';

const schema = yup.object().shape(COMMON_USER_SCHEMA);

const baseValues = {
  firstname: 'Kai',
  lastname: 'Doe',
  email: 'kai@strapi.io',
  password: '',
  confirmPassword: '',
};

describe('COMMON_USER_SCHEMA', () => {
  describe('username', () => {
    it('casts an emptied username to null so the API clears it', async () => {
      const data = await schema.validate({ ...baseValues, username: '' });

      expect(data.username).toBeNull();
      // undefined values are dropped by JSON.stringify, null values are kept
      expect(JSON.parse(JSON.stringify(data))).toHaveProperty('username', null);
    });

    it('keeps a username that is set', async () => {
      const data = await schema.validate({ ...baseValues, username: 'kai' });

      expect(data.username).toBe('kai');
    });

    it('accepts a null username', async () => {
      const data = await schema.validate({ ...baseValues, username: null });

      expect(data.username).toBeNull();
    });
  });
});
