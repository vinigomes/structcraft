import { Money } from './money';

export class Order {
  constructor(
    public readonly id: string,
    public readonly total: Money,
  ) {}
}
