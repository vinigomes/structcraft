import { OrderDao } from './dao';
import type { Order } from './types';

export class OrderService {
  list(): string[] {
    const all: Order[] = new OrderDao().all();
    return all.map((o) => o.id);
  }
}
