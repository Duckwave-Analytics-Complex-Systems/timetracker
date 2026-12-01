// Money in each project's currency. A project in an organization that set a
// currency is billed in it; any other project in yours (setFormatCurrency).
// Totals over several projects are kept per currency: "$1,200.00 + €300.00".
// With your own exchange rates (setExchangeRates, from your profile), the
// currencies you have a rate for are converted and added to yours, marked
// "≈": "≈ $6,750.00 + ¥3,000". Nothing else is ever converted: a project's
// own amounts stay in its currency. Pure, shared with the Android app through
// its src/lib/shared.js; each app calls setOrgCurrencies() whenever it
// reloads the organizations, and setExchangeRates() with the profile.
import { formatCurrency, money, moneyIn, setFormatCurrency } from './format.js';

const CODE = /^[A-Z]{3}$/;
let orgCurrency = new Map(); // org id -> its currency code
let exchange = { base: null, rates: new Map() }; // code -> units of `base` per 1 of it

/** At most this many rates in a profile (the server checks the same). */
export const MAX_RATES = 50;

/**
 * Your exchange rates as the profile keeps them, cleaned:
 * { base, rates: { CODE: units of base per 1 CODE } }. Anything else, or a
 * rate that isn't a positive number, is dropped. Takes the object or its JSON.
 */
export function parseRates(value) {
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { v = null; }
  }
  const base = v && CODE.test(v.base || '') ? v.base : null;
  const rates = {};
  if (base && v.rates && typeof v.rates === 'object') {
    for (const [code, rate] of Object.entries(v.rates).slice(0, MAX_RATES)) {
      const n = Number(rate);
      if (CODE.test(code) && code !== base && Number.isFinite(n) && n > 0) rates[code] = n;
    }
  }
  return { base, rates };
}

/** The profile's JSON for `rates` in `base`, keys sorted (the same text for the same rates). */
export function ratesJson(base, rates) {
  const clean = parseRates({ base, rates });
  if (!clean.base) return JSON.stringify({ base: null, rates: {} });
  const sorted = Object.fromEntries(Object.keys(clean.rates).sort().map((k) => [k, clean.rates[k]]));
  return JSON.stringify({ base: clean.base, rates: sorted });
}

/**
 * Your rates (parseRates' shape, or its JSON). They're only used while
 * `base` is your currency: after changing it they wait to be reviewed.
 */
export function setExchangeRates(value) {
  const { base, rates } = parseRates(value);
  exchange = { base, rates: new Map(Object.entries(rates)) };
}

/**
 * The desktop's money settings from the synced profile (cloud status): your
 * currency, then your rates. Without a profile (not signed in) nothing changes.
 */
export function applyMoneyProfile(profile) {
  if (!profile) return;
  if (CODE.test(profile.currency || '')) setFormatCurrency(profile.currency);
  setExchangeRates(profile.exchange_rates);
}

/** True if your rates were set for another currency than yours (to review). */
export const ratesNeedReview = () => exchange.base != null && exchange.rates.size > 0 && exchange.base !== formatCurrency();

/** Units of your currency per 1 `code`, or null without a usable rate. */
export function rateFor(code) {
  if (!code || exchange.base !== formatCurrency()) return null;
  return exchange.rates.get(code) ?? null;
}

/** `orgs`: [{ id, currency }]. Ones without a currency bill in yours. */
export function setOrgCurrencies(orgs) {
  orgCurrency = new Map((orgs || []).filter((o) => CODE.test(o.currency || '')).map((o) => [o.id, o.currency]));
}

/** A project's currency code, or null when it's yours (the same code as yours counts as yours). */
export function currencyOf(project) {
  const code = project?.org_id ? orgCurrency.get(project.org_id) : null;
  return code && code !== formatCurrency() ? code : null;
}

/** `amount` in `project`'s currency. */
export function moneyOf(project, amount) {
  const code = currencyOf(project);
  return code ? moneyIn(amount, code) : money(amount);
}

/** Amounts per currency: null = yours. Add with addMoney, show with fmtTotal. */
export const newTotal = () => new Map();

/** Adds `amount`, in `project`'s currency, to `total`. Returns `total`. */
export function addMoney(total, project, amount) {
  if (!(amount > 0)) return total;
  const code = currencyOf(project);
  total.set(code, (total.get(code) || 0) + amount);
  return total;
}

/** True if nothing was added. */
export const isEmptyTotal = (total) => ![...total.values()].some((v) => v > 0);

/** The one currency of a total (null = yours), or undefined if it has several, or none. */
export function singleCurrency(total) {
  const codes = [...total.keys()];
  return codes.length === 1 ? codes[0] : undefined;
}

/**
 * `total` with every currency you have a rate for converted into yours:
 * { total (a new one), converted: true if anything was }.
 */
export function convertTotal(total) {
  const out = newTotal();
  let converted = false;
  for (const [code, v] of total) {
    if (!(v > 0)) continue;
    const rate = rateFor(code);
    const key = rate ? null : code;
    if (rate) converted = true;
    out.set(key, (out.get(key) || 0) + (rate ? v * rate : v));
  }
  return { total: out, converted };
}

/**
 * "$1,200.00", or "$1,200.00 + €300.00" (yours first), or `empty`. The
 * currencies you have a rate for are added to yours: "≈ $1,530.00".
 */
export function fmtTotal(total, empty = '—') {
  if (isEmptyTotal(total)) return empty;
  const { total: shown, converted } = convertTotal(total);
  const text = [...shown.entries()]
    .filter(([, v]) => v > 0)
    .sort(([a], [b]) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)))
    .map(([code, v]) => (code ? moneyIn(v, code) : money(v)))
    .join(' + ');
  return converted ? `≈ ${text}` : text;
}
