// Exchange rates against USD.
export const RATES = { USD: 1, EUR: 0.9, GBP: 0.8 };

export function convert(usd, currency) {
  const rate = RATES[currency];
  if (rate === undefined) throw new Error(`unknown currency ${currency}`);
  return Math.round(usd * rate * 100) / 100;
}
