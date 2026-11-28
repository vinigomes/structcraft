import { Component } from '@shared/modular';

import { OrderPricingHandler } from './pricing.handler';
import { OrderService } from './service';

@Component({
  injects: [OrderService, OrderPricingHandler],
})
export class OrderController {
  constructor(
    public service: OrderService,
    private pricing?: OrderPricingHandler,
  ) {}

  summary(): string {
    return `${this.service.list().length} pedidos, total ${this.pricing?.total() ?? 0}`;
  }
}
