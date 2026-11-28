import { formatName } from '@utils/format';
import { logger } from '@providers/logger';

export const greet = (name: string): string => {
  logger.info('greet');
  return 'Olá, ' + formatName(name);
};
