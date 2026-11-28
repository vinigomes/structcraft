import { Bootstrap } from '@shared/modular';
import { DatabaseProvider, ServerProvider } from '@shared/providers';

import { RouteModule } from './modules/routes';

@Bootstrap({
  provides: [ServerProvider, DatabaseProvider],
  imports: [RouteModule],
})
export class MainModule {
  // Injeção por posição, sem tipos — como no padrão real.
  constructor(
    private app: { init(c: unknown): void },
    private database: { init(c: unknown): void },
  ) {
    this.database.init({});
    this.app.init({});
  }
}
