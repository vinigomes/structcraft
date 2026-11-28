import type { OrderService } from './service';

export interface Order {
  id: string;
  service?: OrderService;
}
