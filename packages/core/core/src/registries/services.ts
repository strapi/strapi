import { has, pickBy } from 'lodash';
import type { Core, UID } from '@strapi/types';
import { addNamespace, hasNamespace } from './namespace';

/**
 * A registered service: a factory called once with `{ strapi }`, or the service itself (`get` below).
 * Without strict types, as on develop.
 */
export type ServiceFactory = Core.IsStrict extends true
  ? ((params: { strapi: Core.Strapi }) => Core.Service) | Core.Service
  : (params: { strapi: Core.Strapi }) => Core.Service | Core.Service;
export type ServiceFactoryMap = Record<string, ServiceFactory>;
export type ServiceMap = Record<string, Core.Service>;
export type ServiceExtendFn = (service: Core.Service) => Core.Service;

const servicesRegistry = (strapi: Core.Strapi) => {
  const services: ServiceFactoryMap = {};
  const instantiatedServices: ServiceMap = {};

  return {
    /**
     * Returns this list of registered services uids
     */
    keys() {
      return Object.keys(services);
    },

    /**
     * Returns the instance of a service. Instantiate the service if not already done
     */
    get(uid: UID.Service) {
      if (instantiatedServices[uid]) {
        return instantiatedServices[uid];
      }

      const service = services[uid];
      if (service) {
        instantiatedServices[uid] = typeof service === 'function' ? service({ strapi }) : service;
        return instantiatedServices[uid];
      }
    },

    /**
     * Returns a map with all the services in a namespace
     */
    getAll(namespace: string): ServiceMap {
      const filteredServices = pickBy(services, (_, uid) => hasNamespace(uid, namespace));

      // create lazy accessor to avoid instantiating the services;
      const map = {};
      for (const uid of Object.keys(filteredServices)) {
        Object.defineProperty(map, uid, {
          enumerable: true,
          get: () => {
            return this.get(uid as UID.Service);
          },
        });
      }

      return map;
    },

    /**
     * Registers a service
     */
    set(uid: string, service: ServiceFactory) {
      services[uid] = service;
      delete instantiatedServices[uid];
      return this;
    },

    /**
     * Registers a map of services for a specific namespace
     */
    add(namespace: string, newServices: ServiceFactoryMap) {
      for (const serviceName of Object.keys(newServices)) {
        const service = newServices[serviceName];
        const uid = addNamespace(serviceName, namespace);

        if (has(services, uid)) {
          throw new Error(`Service ${uid} has already been registered.`);
        }
        services[uid] = service;
      }

      return this;
    },

    /**
     * Wraps a service to extend it
     */
    extend(uid: UID.Service, extendFn: ServiceExtendFn) {
      const currentService = this.get(uid);

      if (!currentService) {
        throw new Error(`Service ${uid} doesn't exist`);
      }

      const newService = extendFn(currentService);
      instantiatedServices[uid] = newService;

      return this;
    },
  };
};

export default servicesRegistry;
