import register from './register';
import bootstrap from './bootstrap';
import routes from './routes';
import policies from './policies';
import controllers from './controllers';
import services from './services';

export default () => {
  return {
    register,
    bootstrap,
    controllers,
    routes,
    policies,
    services,
  };
};
