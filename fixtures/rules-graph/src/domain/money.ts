import { Order } from './order';

export class Money {
  constructor(public readonly cents: number) {}

  static of(order: Order): Money {
    return order.total;
  }
}
