// `@types/koa__router` declares the keys of older `path-to-regexp` versions. `@koa/router` 12 fills
// `layer.paramNames` with `path-to-regexp` 6 keys, which also have `suffix` and `modifier`, and may
// have an index as `name` (`Modules.Server.RouterParamName`). Adding the two fields lets
// `createServer` check its router against `Modules.Server.Router`. Declaration files in `src` are not
// emitted, so applications do not see this augmentation.
import type {} from '@koa/router';

declare module '@koa/router' {
  interface ParamName {
    suffix: string;
    modifier: string;
  }
}
