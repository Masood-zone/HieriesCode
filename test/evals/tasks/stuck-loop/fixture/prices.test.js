import { test } from 'node:test';
import assert from 'node:assert/strict';
import { price } from './prices.js';
import { convert } from './rates.js';

test('convert uses the rate table', () => {
  assert.equal(convert(10, 'EUR'), 9);
  assert.equal(convert(10, 'GBP'), 8);
});

test('prices in USD', () => {
  assert.equal(price('tea'), 4);
  assert.equal(price('pie', 'USD'), 10);
});

test('prices in other currencies', () => {
  assert.equal(price('tea', 'EUR'), 3.6);
  assert.equal(price('pie', 'GBP'), 8);
});
