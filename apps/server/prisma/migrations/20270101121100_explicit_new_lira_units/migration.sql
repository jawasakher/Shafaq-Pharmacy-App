-- Existing numeric amounts are intentionally unchanged and unverified.
CREATE TYPE "CurrencyUnit" AS ENUM ('UNVERIFIED', 'NEW_LIRA');
ALTER TABLE "Order"
  ADD COLUMN "currencyUnit" "CurrencyUnit" NOT NULL DEFAULT 'UNVERIFIED',
  ADD COLUMN "pricingCurrencyUnit" "CurrencyUnit";
ALTER TABLE "Payment" ADD COLUMN "currencyUnit" "CurrencyUnit" NOT NULL DEFAULT 'UNVERIFIED';
ALTER TABLE "CashCollection" ADD COLUMN "currencyUnit" "CurrencyUnit" NOT NULL DEFAULT 'UNVERIFIED';
