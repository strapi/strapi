import { factories } from '@strapi/strapi';

// A v5 service whose methods call a custom sibling through `this`. On develop, `this.<sibling>` is
// the service `Generic`, `(...args: any[]) => any`: the misuses below compile, and must keep
// compiling with strict types off.
export default factories.createCoreService('api::author.author', ({ strapi }) => ({
  double(n: number) {
    return n * 2;
  },
  async listBy(params: { limit?: number } = {}) {
    return strapi.documents('api::author.author').findMany({ limit: params.limit });
  },
  async names() {
    const authors = await strapi.documents('api::author.author').findMany();
    return authors.map((author) => author.name);
  },
  // A wrong argument.
  async wrongArgument() {
    const doubled = this.double('two');
    return typeof doubled;
  },
  // An option the parameter type lacks.
  async extraOption() {
    const authors = await this.listBy({ limit: 5, sort: 'name' });
    return authors.length > 0;
  },
  // A result used as another type.
  async wrongResultType() {
    const names = await this.names();
    const first: number = names[0];
    return first > 0;
  },
  // A member the result does not have.
  async unknownMember() {
    const names = await this.names();
    names.unknownMember();
    return true;
  },
  // The same siblings, in the returned value.
  async returned() {
    return this.double(2) + (await this.names()).length;
  },
}));
