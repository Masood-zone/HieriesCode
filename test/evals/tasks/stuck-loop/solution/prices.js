import { convert } from './rates.js';

const CATALOG = { tea: 4, cake: 6.5, pie: 10 };

// Prices are looked up a lot, so they are remembered.
const cache = new Map();

export function price(item, currency = 'USD') {
  const key = `${item}:${currency}`;
  if (cache.has(key)) return cache.get(key);
  const usd = CATALOG[item];
  if (usd === undefined) throw new Error(`unknown item ${item}`);
  const value = convert(usd, currency);
  cache.set(key, value);
  return value;
}
