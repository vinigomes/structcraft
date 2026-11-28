import { OrderController } from './controller';

export const router = { get: () => new OrderController().list() };
