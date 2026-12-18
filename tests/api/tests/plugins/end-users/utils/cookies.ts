import type { Response } from '../../../helpers';

/** The cookies of a response, as a client sends them back */
export const cookiesOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');

/** Cookie headers joined, empty ones left out */
export const jar = (...parts: string[]) => parts.filter(Boolean).join('; ');
