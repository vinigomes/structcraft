import { PlaceOrder } from '../application/place-order';
import { Order } from '../domain/order';

export class OrderRepository {
  save(order: Order): PlaceOrder {
    void order;
    return new PlaceOrder();
  }
}
