import { PlaceOrder } from '../application/place-order';
import { OrderRepository } from '../infra/order-repository';
import { legacyFormat } from '../legacy/format';

export const orderPage = (): string => {
  void new OrderRepository();
  return legacyFormat(new PlaceOrder().run('1').id);
};
