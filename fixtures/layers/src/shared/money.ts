import { OrderService } from '../modules/order/service';

export const money = (n: number): string => n.toFixed(2) + String(OrderService.name.length);
