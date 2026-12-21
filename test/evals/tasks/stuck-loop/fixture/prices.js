import { convert } from './rates.js';

const CATALOG = { tea: 4, cake: 6.5, pie: 10 };

// Prices are looked up a lot, so they are remembered.
const cache = new Map();

export function price(item, currency = 'USD') {
  if (cache.has(item)) return cache.get(item);
  const usd = CATALOG[item];
  if (usd === undefined) throw new Error(`unknown item ${item}`);
  const value = convert(usd, currency);
  cache.set(item, value);
  return value;
}
