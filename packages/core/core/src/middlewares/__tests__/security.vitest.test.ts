import { describe, it, expect } from 'vitest';
import Koa from 'koa';
import request from 'supertest';
import { security } from '../security';

const parseCspHeader = (csp: string) =>
  Object.fromEntries(
    csp
      .split(';')
      .map((directive) => directive.split(' '))
      .map(([k, ...v]) => [k, v])
  );

describe('Security middleware', () => {
  describe('Content security policy', () => {
    // GIVEN
    const app = new Koa();
    const securityMiddleware = security(
      {
        contentSecurityPolicy: {
          useDefaults: true,
          directives: {
            'script-src': ["'self'", 'https://cdn.custom.com'],
            upgradeInsecureRequests: null,
          },
        },
      },
      {
        strapi: {
          plugin: () => null,
          config: {
            get(key: string) {
              if (key === 'admin.path') {
                return '/admin';
              }
            },
          },
        } as any,
      }
    )!;

    // WHEN
    app.use(securityMiddleware);
    const agent = request.agent(app.callback());

    // THEN
    it.each(['/', '/admin', '/api'])(
      'includes user custom CSP directives in GET %s response',
      async (path) => {
        await agent.get(path).expect((req) => {
          const csp = parseCspHeader(req.header['content-security-policy']);
          expect(csp['script-src']).toContain('https://cdn.custom.com');
        });
      }
    );

    it('includes required default CSP directives in GET /admin response', async () => {
      await agent.get('/admin').expect((req) => {
        const csp = parseCspHeader(req.header['content-security-policy']);
        expect(csp['script-src']).toContain("'unsafe-inline'");
        expect(csp['connect-src']).toContain('ws:');
      });
    });

    it('includes required default CSP directives in GET /documentation response', async () => {
      await agent.get('/documentation').expect((req) => {
        const csp = parseCspHeader(req.header['content-security-policy']);
        expect(csp['script-src']).toContain("'unsafe-inline'");
        expect(csp['script-src']).toContain('cdn.jsdelivr.net');
        expect(csp['img-src']).toContain('strapi.io');
        expect(csp['img-src']).toContain('cdn.jsdelivr.net');
      });
    });
  });

  describe('GraphQL provider CSP directives', () => {
    const createAgent = (graphqlPlugin: unknown) => {
      const app = new Koa();
      const securityMiddleware = security(
        {},
        {
          strapi: {
            plugin: (name: string) => (name === 'graphql' ? graphqlPlugin : null),
            config: {
              get(key: string) {
                if (key === 'admin.path') {
                  return '/admin';
                }
              },
            },
          } as any,
        }
      )!;

      app.use(securityMiddleware);
      return request.agent(app.callback());
    };

    const createGraphqlPlugin = ({
      playgroundEnabled = true,
      endpoint = '/graphql',
      provider,
    }: {
      playgroundEnabled?: boolean;
      endpoint?: string;
      provider?: { getCspDirectives?: () => Record<string, string[]> };
    }) => ({
      config: (key: string) => (key === 'endpoint' ? endpoint : undefined),
      service: (name: string) =>
        name === 'utils'
          ? {
              playground: {
                isEnabled: () => playgroundEnabled,
              },
            }
          : null,
      provider,
    });

    it('leaves CSP directives untouched when graphql plugin is absent', async () => {
      const agent = createAgent(null);

      await agent.get('/graphql').expect((res) => {
        const csp = parseCspHeader(res.header['content-security-policy']);
        expect(csp['script-src']).not.toContain('cdn.jsdelivr.net');
        expect(csp['script-src']).not.toContain('https://embeddable-sandbox.cdn.apollographql.com');
        expect(csp['frame-src']).toBeUndefined();
      });
    });

    it('merges Apollo Sandbox CSP directives without duplicates', async () => {
      const agent = createAgent(
        createGraphqlPlugin({
          provider: {
            getCspDirectives: () => ({
              'script-src': [
                "'self'",
                "'unsafe-inline'",
                'cdn.jsdelivr.net',
                'https://embeddable-sandbox.cdn.apollographql.com',
              ],
              'img-src': [
                "'self'",
                'data:',
                'https://apollo-server-landing-page.cdn.apollographql.com',
              ],
              'manifest-src': [
                "'self'",
                'https://apollo-server-landing-page.cdn.apollographql.com',
              ],
              'frame-src': ["'self'", 'https://sandbox.embed.apollographql.com'],
            }),
          },
        })
      );

      await agent.get('/graphql').expect((res) => {
        const csp = parseCspHeader(res.header['content-security-policy']);
        expect(csp['script-src']).toContain('https://embeddable-sandbox.cdn.apollographql.com');
        expect(csp['img-src']).toContain(
          'https://apollo-server-landing-page.cdn.apollographql.com'
        );
        expect(csp['manifest-src']).toContain(
          'https://apollo-server-landing-page.cdn.apollographql.com'
        );
        expect(csp['frame-src']).toContain('https://sandbox.embed.apollographql.com');

        for (const directive of ['script-src', 'img-src', 'manifest-src', 'frame-src']) {
          expect(new Set(csp[directive]).size).toBe(csp[directive].length);
        }
      });
    });

    it('merges Yoga GraphiQL CSP directives including custom directives without duplicates', async () => {
      const agent = createAgent(
        createGraphqlPlugin({
          provider: {
            getCspDirectives: () => ({
              'script-src': ["'self'", 'https://unpkg.com', 'https://unpkg.com'],
              'style-src': ["'self'", "'unsafe-inline'", 'https://unpkg.com'],
            }),
          },
        })
      );

      await agent.get('/graphql').expect((res) => {
        const csp = parseCspHeader(res.header['content-security-policy']);
        expect(csp['script-src']).toContain('https://unpkg.com');
        expect(csp['style-src']).toContain('https://unpkg.com');
        expect(new Set(csp['script-src']).size).toBe(csp['script-src'].length);
        expect(new Set(csp['style-src']).size).toBe(csp['style-src'].length);
      });
    });

    it('adds no extra CSP sources when getCspDirectives returns an empty object', async () => {
      const agent = createAgent(
        createGraphqlPlugin({
          provider: {
            getCspDirectives: () => ({}),
          },
        })
      );

      await agent.get('/graphql').expect((res) => {
        const csp = parseCspHeader(res.header['content-security-policy']);
        expect(csp['script-src']).toEqual(["'self'", "'unsafe-inline'", 'cdn.jsdelivr.net']);
        expect(csp['frame-src']).toEqual([]);
        expect(csp['manifest-src']).toEqual([]);
      });
    });

    it('adds no extra CSP sources when playground is disabled', async () => {
      const agent = createAgent(
        createGraphqlPlugin({
          playgroundEnabled: false,
          provider: {
            getCspDirectives: () => ({
              'script-src': ['https://unpkg.com'],
            }),
          },
        })
      );

      await agent.get('/graphql').expect((res) => {
        const csp = parseCspHeader(res.header['content-security-policy']);
        expect(csp['script-src']).not.toContain('https://unpkg.com');
        expect(csp['script-src']).not.toContain('cdn.jsdelivr.net');
      });
    });

    it('does not throw when provider has no getCspDirectives method', async () => {
      const agent = createAgent(
        createGraphqlPlugin({
          provider: {},
        })
      );

      await agent.get('/graphql').expect((res) => {
        const csp = parseCspHeader(res.header['content-security-policy']);
        expect(csp['script-src']).toContain('cdn.jsdelivr.net');
      });
    });

    it('falls back to unquoted Apollo Sandbox CDN origins when provider is absent', async () => {
      const agent = createAgent(createGraphqlPlugin({}));

      await agent.get('/graphql').expect((res) => {
        const csp = parseCspHeader(res.header['content-security-policy']);
        expect(csp['img-src']).toContain(
          'https://apollo-server-landing-page.cdn.apollographql.com'
        );
        expect(csp['img-src']).not.toContain("'apollo-server-landing-page.cdn.apollographql.com'");
        expect(csp['manifest-src']).toContain(
          'https://apollo-server-landing-page.cdn.apollographql.com'
        );
        expect(csp['frame-src']).toContain('https://sandbox.embed.apollographql.com');
      });
    });
  });
});
