import { OrderService } from './service';

export class OrderController {
  list(): string[] {
    return new OrderService().list();
  }
}
