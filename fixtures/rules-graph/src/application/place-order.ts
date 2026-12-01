import { Money } from '../domain/money';
import { Order } from '../domain/order';

export class PlaceOrder {
  run(id: string): Order {
    return new Order(id, new Money(0));
  }
}
