// @program settings.d.ts
// `strapi.config.get` paths inside a registered config namespace, with strict types: a key that the
// contract does not have is an error at the path, not an `unknown` value. Paths under a value that
// the contract leaves open (an index signature, `unknown`, a union with a non-object) stay open.
import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Strapi {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Registries {
      interface AppConfigs {
        conference: {
          waitlist: { enabled: boolean; maxSize: number };
          tracks: Record<string, { room: string }>;
          extra: unknown;
          cache: false | { ttl: number };
          rooms: { name: string }[];
        };
      }
    }
  }
}

declare const strapi: Core.Strapi;

// Results are assigned before the assertion so that the asserted type cannot be inferred from context.
const maxSize = strapi.config.get('conference.waitlist.maxSize');
expectTypeOf(maxSize).branded.toEqualTypeOf<number>();
const enabled = strapi.config.get('conference.waitlist.enabled', true);
expectTypeOf(enabled).branded.toEqualTypeOf<boolean>();

// @ts-expect-error `enabld` is not a key of `conference.waitlist`.
void (strapi.config.get('conference.waitlist.enabld') === false);
// @ts-expect-error `maxsize` is not a key of `conference.waitlist`.
void (Number(strapi.config.get('conference.waitlist.maxsize')) <= 2);
// @ts-expect-error `waitlists` is not a key of `conference`.
strapi.config.get('conference.waitlists');
// @ts-expect-error A path below a missing key is missing too.
strapi.config.get('conference.waitlist.enabld.value');
// @ts-expect-error A default does not make a missing key valid.
strapi.config.get('conference.waitlist.enabld', false);
// @ts-expect-error `hostt` is not a key of the core `server` config.
strapi.config.get('server.hostt');
const host = strapi.config.get('server.host');
expectTypeOf(host).branded.toEqualTypeOf<string>();

// Open values keep the lookup open: an index signature, `unknown`, a union with a non-object, an
// array index.
const room = strapi.config.get('conference.tracks.main.room');
// Loose on purpose: the fixture checks that the path under an index signature stays open, not
// whether the entry may be missing (the lookup reads `string`).
expectTypeOf(room).not.toBeAny();
expectTypeOf(room).toExtend<string | undefined>();
strapi.config.get('conference.extra.anything') satisfies unknown;
strapi.config.get('conference.cache.ttl') satisfies unknown;
strapi.config.get('conference.rooms.0.name') satisfies unknown;

// Unregistered namespaces, explicit type arguments and dynamic paths keep the permissive signature.
strapi.config.get('unregistered.anything') satisfies unknown;
expectTypeOf(
  strapi.config.get<boolean>('conference.waitlist.enabld')
).branded.toEqualTypeOf<boolean>();
declare const dynamicPath: string;
strapi.config.get(dynamicPath) satisfies unknown;
