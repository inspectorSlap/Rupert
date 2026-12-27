// An invented store, for the tests.
import { NO_STORE, type StoreKind } from '../../src/prices/kind';

export const GREENGROCER: StoreKind = {
  id: 'greengrocer', name: 'Greengrocer', open: () => NO_STORE, pictures: { host: 'pictures.greengrocer.test', path: '/shelf/' },
  picks: [{ department: '10', ask: 12, by: 'turn' }, { department: '20', ask: 8, by: 'like' }],
};
export const picture = (sku: string): string => `https://pictures.greengrocer.test/shelf/${sku}.jpg`;
export const address = (sku: string, name: string): string => `https://greengrocer.test/shop/product/${sku}-${name}`;
