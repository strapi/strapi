import admin from './admin';
import homepage from '../homepage';
import customOrder from '../custom-order';

export default {
  admin,
  ...(customOrder.routes ? customOrder.routes : {}),
  ...homepage.routes,
};
