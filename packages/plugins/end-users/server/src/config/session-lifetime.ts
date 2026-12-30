import type { Core } from '@strapi/types';

import { PLUGIN_ID } from '../constants';
import { parseDuration } from './duration';

/** The longest a session lasts from its first sign-in unless the project sets another, in seconds. */
export const DEFAULT_MAX_SESSION_LIFESPAN = 30 * 24 * 60 * 60;

/**
 * `session.maxSessionLifespan` in milliseconds: the absolute lifetime of a session, counted from the
 * sign-in that began it. Rotating or using the session never moves it.
 */
export const maxSessionLifespanMs = (strapi: Core.Strapi): number =>
  (parseDuration(strapi.config.get(`plugin::${PLUGIN_ID}.session.maxSessionLifespan`)) ??
    DEFAULT_MAX_SESSION_LIFESPAN) * 1000;

/** Whether a session whose chain began at `startedAt` has reached the absolute lifetime. */
export const pastAbsoluteLimit = (startedAt: Date, maxMs: number, now = Date.now()): boolean =>
  startedAt.getTime() + maxMs <= now;
