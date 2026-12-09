import passport from 'koa-passport';
import type { Strategy } from 'passport-local';

import createLocalStrategy from './passport/local-strategy';

const authEventsMapper = {
  onConnectionSuccess: 'admin.auth.success',
  onConnectionError: 'admin.auth.error',
};

const valueIsFunctionType = ([, value]: [any, any]) => typeof value === 'function';
const keyIsValidEventName = ([key]: any) => {
  return Object.keys(strapi.service('admin::passport').authEventsMapper).includes(key);
};

// The published declarations must not name `passport-local`: applications do not install
// `@types/passport-local`, so they already resolve its `Strategy` to `any`, as the EE service
// returns. `any[]` keeps that type and lets the declarations check with `skipLibCheck: false`.
// A strict strategy contract needs a strategy type that names no third-party module (CMS-2288).
const getPassportStrategies = (): any[] => [createLocalStrategy(strapi)];

const registerAuthEvents = () => {
  // @ts-expect-error - TODO: migrate auth service to TS
  const { events = {} } = strapi.config.get('admin.auth', {});
  const { authEventsMapper } = strapi.service('admin::passport');

  const eventList = Object.entries(events).filter(keyIsValidEventName).filter(valueIsFunctionType);

  // `eventList` holds the names of `authEventsMapper` only (`keyIsValidEventName`)
  for (const [eventName, handler] of eventList) {
    // TODO - TS: ensure the handler is an EventHub.Listener
    strapi.eventHub.on(
      authEventsMapper[eventName as keyof typeof authEventsMapper],
      handler as any
    );
  }
};

const init = () => {
  strapi
    .service('admin::passport')
    .getPassportStrategies()
    .forEach((strategy: Strategy) => passport.use(strategy));

  registerAuthEvents();

  return passport.initialize();
};

export default { init, getPassportStrategies, authEventsMapper };
