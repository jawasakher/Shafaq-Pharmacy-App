// The string SYP alone cannot distinguish historical old and new lira amounts.
export function isNewLira(currency?: string | null, unit?: string | null) {
  return currency === 'SYP' && unit === 'NEW_LIRA';
}
export function currencyLabel(currency?: string | null, unit?: string | null) {
  return isNewLira(currency, unit) ? 'ليرة سورية جديدة' : 'وحدة نقدية غير مؤكدة';
}

export function quoteCurrencyLabel(currency?: string | null, unit?: string | null, pricingUnit?: string | null) {
  return currencyLabel(currency, unit === pricingUnit ? unit : undefined);
}
