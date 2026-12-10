// @program settings.d.ts
import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';
import type { EmailProvider, EmailService } from '@strapi/email/strapi-server';

declare const app: Core.Strapi;
declare const context: Parameters<Core.ControllerHandler>[0];
declare const next: Parameters<Core.ControllerHandler>[1];

const email = app.plugin('email').service('email');
expectTypeOf(email).branded.toEqualTypeOf<EmailService>();
const sent = email.send({ to: 'to@example.com', from: undefined, subject: 'Hi', text: 'Hi' });
expectTypeOf(sent).branded.toEqualTypeOf<Promise<unknown>>();
// @ts-expect-error The result depends on the provider: sendmail resolves to `undefined`.
sent satisfies Promise<object>;
// @ts-expect-error An email has a recipient.
app.service('plugin::email.email').send({ subject: 'Hi', text: 'Hi' });

const templated = app
  .service('plugin::email.email')
  .sendTemplatedEmail(
    { to: 'to@example.com', replyTo: undefined },
    { subject: '<%= user.firstname %>', text: '<%= url %>', html: '<%= url %>' },
    { url: 'https://example.com', user: { firstname: 'Kai', username: null } }
  );
expectTypeOf(templated).branded.toEqualTypeOf<Promise<unknown>>();
// @ts-expect-error Registered services have no arbitrary members.
email.missing();

// Provider options reach the provider as they are, through the service and the provider alike.
const headers = { 'X-Mailgun-Track': 'no' };
const attachments = [{ filename: 'report.txt', content: 'Report' }];
const sentWithOptions = email.send({
  to: 'to@example.com',
  subject: 'Hi',
  text: 'Hi',
  headers,
  attachments,
});
expectTypeOf(sentWithOptions).branded.toEqualTypeOf<Promise<unknown>>();
const provider = app.plugin('email').provider;
expectTypeOf(provider).branded.toEqualTypeOf<EmailProvider>();
const providerSent = provider.send({
  to: 'to@example.com',
  subject: 'Hi',
  text: 'Hi',
  headers,
  attachments,
});
expectTypeOf(providerSent).branded.toEqualTypeOf<Promise<unknown>>();
// @ts-expect-error An email has a recipient.
provider.send({ subject: 'Hi', text: 'Hi', headers });
// @ts-expect-error The bundled provider contract has no custom members.
provider.outboxPath();

const settings = email.getProviderSettings();
expectTypeOf(settings.provider).branded.toEqualTypeOf<string>();

app.plugin('email').controller('email').send(context, next);
app.controller('plugin::email.email').getSettings(context, next);
// @ts-expect-error Registry controller actions do not accept misspelled names.
app.plugin('email').controller('email').verfy(context, next);

type Controllers = {
  email: Strapi.Registries.PackageControllers['plugin::email.email'];
};
({
  type: 'admin',
  routes: [{ method: 'POST', path: '/test', handler: 'email.test' }],
}) satisfies Core.RouterInputFor<Controllers, 'plugin::email'>;
({
  type: 'admin',
  // @ts-expect-error Route actions are checked against the controller contracts.
  routes: [{ method: 'POST', path: '/test', handler: 'email.tset' }],
}) satisfies Core.RouterInputFor<Controllers, 'plugin::email'>;
