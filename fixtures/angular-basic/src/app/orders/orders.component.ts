import { Component } from '@angular/core';

import { OrdersService } from './orders.service';

@Component({ selector: 'app-orders', template: '<p>{{ count }}</p>' })
export class OrdersComponent {
  count: number;
  constructor(private readonly orders: OrdersService) {
    this.count = this.orders.list().length;
  }
}
