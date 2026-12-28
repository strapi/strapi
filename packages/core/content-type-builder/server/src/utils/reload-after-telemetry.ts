import type { Core } from '@strapi/types';

/**
 * Telemetry uses a bounded HTTP timeout (~1s in the metrics sender); cap how long we defer
 * dev reload so a stuck client cannot block restart indefinitely.
 */
const RELOAD_AFTER_TELEMETRY_MAX_MS = 2500;

/**
 * Restarts the server once a telemetry event has left, or after the cap above.
 * A restart that starts first ends the process and drops the event.
 */
export const scheduleReloadAfterOutboundTelemetry = (
  strapi: Core.Strapi,
  sendPromise: Promise<unknown>
): void => {
  // Attach the handler now: a rejection before the setImmediate callback runs is otherwise unhandled
  const settled = sendPromise.catch(() => {});

  setImmediate(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    Promise.race([
      settled,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, RELOAD_AFTER_TELEMETRY_MAX_MS);
      }),
    ])
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        strapi.reload();
      });
  });
};
