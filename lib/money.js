'use strict';
// All money is integer minor units (paise for INR, poisha for BDT). No floating point arithmetic anywhere.
// The store currency is a setting: 'INR' (India, ₹) or 'BDT' (Bangladesh, ৳). Prices are stored
// in minor units in the existing price_paise columns so old data keeps working unchanged.
class MoneyError extends Error {}

function parsePaise(input) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new MoneyError('Invalid amount');
    input = String(input);
  }
  if (typeof input !== 'string') throw new MoneyError('Invalid amount');
  const s = input.trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) throw new MoneyError('Amount must be a number with at most 2 decimals');
  const [whole, frac = ''] = s.split('.');
  return parseInt(whole, 10) * 100 + parseInt((frac + '00').slice(0, 2), 10);
}
const parseMinor = parsePaise;
const parseTaka = parsePaise;

function formatPaise(p) {
  const neg = p < 0; const a = Math.abs(p);
  return (neg ? '-' : '') + Math.floor(a / 100) + '.' + String(a % 100).padStart(2, '0');
}
const formatMinor = formatPaise;
const formatTaka = formatPaise;

const CURRENCIES = {
  INR: { code: 'INR', symbol: '₹', label: 'Indian Rupee (₹)' },
  BDT: { code: 'BDT', symbol: '৳', label: 'Bangladeshi Taka (৳)' },
};

function currencyInfo(code) {
  return CURRENCIES[String(code || 'INR').toUpperCase()] || CURRENCIES.INR;
}

/** Server-side display string, e.g. ₹1,250.50 or ৳1,250.50 (lakh grouping, works for both regions). */
function formatMoney(minor, code) {
  const c = currencyInfo(code);
  const neg = minor < 0; const a = Math.abs(Math.round(minor));
  const whole = Math.floor(a / 100).toLocaleString('en-IN');
  return (neg ? '-' : '') + c.symbol + whole + '.' + String(a % 100).padStart(2, '0');
}

module.exports = { parsePaise, formatPaise, parseMinor, formatMinor, parseTaka, formatTaka, formatMoney, currencyInfo, CURRENCIES, MoneyError };
