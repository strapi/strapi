import bootstrap from './bootstrap';
import register from './register';
import destroy from './destroy';
import config from './config';
import policies from './policies';
import routes from './routes';
import services from './services';
import controllers from './controllers';
import contentTypes from './content-types';
import middlewares from './middlewares';

export default {
  bootstrap,
  register,
  destroy,
  config,
  policies,
  routes,
  services,
  controllers,
  contentTypes,
  middlewares,
};

export type {
  ExtensibleForm as unstable_ExtensibleForm,
  FormContext as unstable_FormContext,
  FormExtensionsService as unstable_FormExtensionsService,
  FormInputParam as unstable_FormInputParam,
  ReadOnlyReason as unstable_ReadOnlyReason,
} from './services/form-extensions';
