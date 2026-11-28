import { Router } from '@shared/modular';
import { ServerProvider } from '@shared/providers';

import { OrderRouter } from './order/router';

export const RouteModule = Router.module([
  { resolver: ServerProvider, metadata: { name: 'Orders' }, children: [OrderRouter] },
]);
