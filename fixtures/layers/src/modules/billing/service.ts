import { OrderService } from '../order/service';

export class BillingService {
  total(): number {
    return new OrderService().list().length;
  }
}
