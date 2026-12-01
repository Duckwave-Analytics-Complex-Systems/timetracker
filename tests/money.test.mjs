import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setFormatCurrency, setFormatLocale } from '../src/js/core/format.js';
import { addMoney, currencyOf, fmtTotal, isEmptyTotal, moneyOf, newTotal, setOrgCurrencies, singleCurrency } from '../src/js/core/money.js';

setFormatLocale('en-US');
setFormatCurrency('USD');
setOrgCurrencies([{ id: 'eu', currency: 'EUR' }, { id: 'us', currency: 'USD' }, { id: 'none', currency: null }]);

const personal = { id: 'p', org_id: null };
const euro = { id: 'e', org_id: 'eu' };
const sameAsMine = { id: 'u', org_id: 'us' };
const noCurrency = { id: 'n', org_id: 'none' };

test('currencyOf: the org\'s, else yours (null)', () => {
  assert.equal(currencyOf(personal), null);
  assert.equal(currencyOf(euro), 'EUR');
  assert.equal(currencyOf(sameAsMine), null, 'the same code as yours is yours');
  assert.equal(currencyOf(noCurrency), null, 'an org without a currency bills in yours');
  assert.equal(currencyOf({ org_id: 'unknown' }), null);
});

test('moneyOf', () => {
  assert.equal(moneyOf(personal, 12.5), '$12.50');
  assert.equal(moneyOf(euro, 12.5), '€12.50');
  assert.equal(moneyOf(sameAsMine, 3), '$3.00');
});

test('totals stay per currency', () => {
  const t = newTotal();
  assert.equal(isEmptyTotal(t), true);
  assert.equal(fmtTotal(t), '—');
  addMoney(t, personal, 100);
  addMoney(t, sameAsMine, 20);
  assert.equal(fmtTotal(t), '$120.00');
  assert.equal(singleCurrency(t), null);
  addMoney(t, euro, 30);
  addMoney(t, euro, 0);
  addMoney(t, euro, NaN);
  assert.equal(fmtTotal(t), '$120.00 + €30.00', 'yours first');
  assert.equal(singleCurrency(t), undefined);
  const e = addMoney(newTotal(), euro, 5);
  assert.equal(singleCurrency(e), 'EUR');
});

test('exchange rates: parse, keep yours out, sorted JSON', async () => {
  const { parseRates, ratesJson } = await import('../src/js/core/money.js');
  assert.deepEqual(parseRates('{"base":"USD","rates":{"EUR":1.1,"USD":1,"bad":2,"JPY":-1}}'), { base: 'USD', rates: { EUR: 1.1 } });
  assert.deepEqual(parseRates('nonsense'), { base: null, rates: {} });
  assert.equal(ratesJson('USD', { MXN: 0.05, EUR: 1.1 }), '{"base":"USD","rates":{"EUR":1.1,"MXN":0.05}}');
});

test('totals with rates: converted into yours, marked ≈; the rest stays apart', async () => {
  const { convertTotal, setExchangeRates, ratesNeedReview } = await import('../src/js/core/money.js');
  const jpy = { id: 'j', org_id: 'jp' };
  setOrgCurrencies([{ id: 'eu', currency: 'EUR' }, { id: 'jp', currency: 'JPY' }]);
  const t = addMoney(addMoney(addMoney(newTotal(), personal, 100), euro, 50), jpy, 3000);
  assert.equal(fmtTotal(t), '$100.00 + €50.00 + ¥3,000');

  setExchangeRates({ base: 'USD', rates: { EUR: 1.2 } });
  assert.equal(fmtTotal(t), '≈ $160.00 + ¥3,000');
  assert.equal(convertTotal(t).converted, true);

  // rates for another currency than yours wait to be reviewed
  setExchangeRates({ base: 'MXN', rates: { EUR: 20 } });
  assert.equal(ratesNeedReview(), true);
  assert.equal(fmtTotal(t), '$100.00 + €50.00 + ¥3,000');

  setExchangeRates(null);
  assert.equal(ratesNeedReview(), false);
  setOrgCurrencies([{ id: 'eu', currency: 'EUR' }, { id: 'us', currency: 'USD' }, { id: 'none', currency: null }]);
});

test('the desktop takes your currency and rates from the synced profile', async () => {
  const { applyMoneyProfile, rateFor, setExchangeRates } = await import('../src/js/core/money.js');
  const { formatCurrency } = await import('../src/js/core/format.js');
  applyMoneyProfile({ currency: 'MXN', exchange_rates: { base: 'MXN', rates: { USD: 17 } } });
  assert.equal(formatCurrency(), 'MXN');
  assert.equal(rateFor('USD'), 17);
  applyMoneyProfile(null); // signed out: unchanged
  assert.equal(formatCurrency(), 'MXN');
  setFormatCurrency('USD');
  setExchangeRates(null);
});
