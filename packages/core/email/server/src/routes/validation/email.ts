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
        from: this.address.optional(),
        to: this.recipients,
        cc: this.recipients.optional(),
        bcc: this.recipients.optional(),
        replyTo: this.recipients.optional(),
        // Optional: template sends (e.g. `templateId`) and html-only sends omit them.
        subject: z.string().optional(),
        text: z.string().optional(),
        html: z.string().optional(),
      })
      .catchall(z.unknown());
  }

  /**
   * One address, as providers pass it to their client: an address string, or an address object
   * (`{ name, address }` for nodemailer, `{ name, email }` for SendGrid). Address objects keep
   * unknown keys, like the body itself.
   */
  get address() {
    return z.union([
      z.string(),
      z.looseObject({ name: z.string().optional(), address: z.string() }),
      z.looseObject({ name: z.string().optional(), email: z.string() }),
    ]);
  }

  /**
   * One address or a list of addresses.
   */
  get recipients() {
    const address = this.address;

    return z.union([...address.options, z.array(address)]);
  }

  get emailResponse() {
    return z.object({});
  }
}
