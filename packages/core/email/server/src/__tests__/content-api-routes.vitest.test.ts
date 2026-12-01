import type { Core } from '@strapi/types';
import type * as z from 'zod/v4';
import { beforeAll, describe, expect, it } from 'vitest';

import createContentApiRoutes from '../routes/content-api';

const getSendBodySchema = (): z.ZodType => {
  const send = createContentApiRoutes().routes.find(
    (route) => route.method === 'POST' && route.path === '/'
  );

  if (send === undefined) {
    throw new Error('Missing POST / content API route');
  }

  const schema = send.request?.body?.['application/json'];

  if (schema === undefined) {
    throw new Error('Missing POST / content API body schema');
  }

  return schema as z.ZodType;
};

describe('email content API routes', () => {
  beforeAll(() => {
    // The route validator only keeps a reference to the instance.
    globalThis.strapi = {} as Core.Strapi;
  });

  describe('POST / body schema', () => {
    it.each([
      ['plain text send', { to: 'a@example.com', subject: 'Hi', text: 'Body' }],
      ['html only send', { to: 'a@example.com', subject: 'Hi', html: '<p>Body</p>' }],
      ['recipient list', { to: ['a@example.com', 'b@example.com'], subject: 'Hi', text: 'Body' }],
      [
        'address object (nodemailer)',
        { to: { name: 'Ann', address: 'a@example.com' }, subject: 'Hi', text: 'Body' },
      ],
      [
        'address object (sendgrid)',
        { to: { name: 'Ann', email: 'a@example.com' }, subject: 'Hi', text: 'Body' },
      ],
      [
        'mixed recipient list in cc and bcc',
        {
          to: 'a@example.com',
          cc: ['b@example.com', { name: 'Cid', address: 'c@example.com' }],
          bcc: [{ address: 'd@example.com' }],
          subject: 'Hi',
          text: 'Body',
        },
      ],
      [
        'template send',
        { to: 'a@example.com', templateId: 'd-123', dynamicTemplateData: { name: 'Ann' } },
      ],
      [
        'from address object (nodemailer)',
        { from: { name: 'Ann', address: 'a@example.com' }, to: 'b@example.com', text: 'Body' },
      ],
      [
        'from address object (sendgrid)',
        { from: { name: 'Ann', email: 'a@example.com' }, to: 'b@example.com', text: 'Body' },
      ],
      [
        'replyTo list',
        { to: 'a@example.com', replyTo: ['b@example.com', 'c@example.com'], text: 'Body' },
      ],
      [
        'replyTo address object',
        { to: 'a@example.com', replyTo: { name: 'Bob', address: 'b@example.com' }, text: 'Body' },
      ],
      [
        'address object with extra keys',
        {
          to: { name: 'Ann', address: 'a@example.com', email: 'a@example.com' },
          text: 'Body',
        },
      ],
    ])('accepts a %s', (_, body) => {
      const result = getSendBodySchema().safeParse(body);

      expect(result.error?.issues).toBeUndefined();
      expect(result.data).toEqual(body);
    });

    it.each([
      ['missing recipient', { subject: 'Hi', text: 'Body' }],
      ['numeric recipient', { to: 42, subject: 'Hi', text: 'Body' }],
      ['address object without an address', { to: { name: 'Ann' }, subject: 'Hi', text: 'Body' }],
      ['non string subject', { to: 'a@example.com', subject: 1, text: 'Body' }],
      [
        'from list',
        { from: ['a@example.com', 'b@example.com'], to: 'c@example.com', text: 'Body' },
      ],
    ])('rejects a %s', (_, body) => {
      expect(getSendBodySchema().safeParse(body).success).toBe(false);
    });
  });
});
