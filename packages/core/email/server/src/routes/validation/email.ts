import type { Core } from '@strapi/types';
import * as z from 'zod/v4';

export class EmailRouteValidator {
  protected readonly _strapi: Core.Strapi;

  public constructor(strapi: Core.Strapi) {
    this._strapi = strapi;
  }

  /**
   * OpenAPI description of the documented `send` fields. Additional keys are provider options
   * (attachments, headers, template data…).
   * The `send` handler does not validate against it: it rejects only a non-object body and
   * passes every field to the provider unchanged.
   */
  get sendEmailInput() {
    return z
      .object({
        from: z.string().optional(),
        to: this.recipients,
        cc: this.recipients.optional(),
        bcc: this.recipients.optional(),
        replyTo: z.string().optional(),
        // Optional: template sends (e.g. `templateId`) and html-only sends omit them.
        subject: z.string().optional(),
        text: z.string().optional(),
        html: z.string().optional(),
      })
      .catchall(z.unknown());
  }

  /**
   * One recipient or a list of recipients, as providers pass them to their client:
   * an address string, or an address object (`{ name, address }` for nodemailer,
   * `{ name, email }` for SendGrid).
   */
  get recipients() {
    const recipient = z.union([
      z.string(),
      z.object({ name: z.string().optional(), address: z.string() }),
      z.object({ name: z.string().optional(), email: z.string() }),
    ]);

    return z.union([...recipient.options, z.array(recipient)]);
  }

  get emailResponse() {
    return z.object({});
  }
}
