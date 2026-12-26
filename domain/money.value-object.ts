import { z } from "zod";

const ZERO_DECIMAL_CURRENCIES = new Set(["XTR", "JPY", "KRW"]);

export const MoneySchema = z.object({
	amount: z.number().nonnegative(),
	currency: z
		.string()
		.length(3)
		.transform((c) => c.toUpperCase()),
});

export type Money = z.infer<typeof MoneySchema>;

export function minorUnitsForCurrency(currency: string): number {
	return ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase()) ? 0 : 2;
}

/**
 * Converts a Money value object into provider minor units.
 * Example: 250 XTR -> 250, 990 RUB -> 99000, 19.99 USD -> 1999.
 */
export function toMinorUnits(money: Money): number {
	const factor = 10 ** minorUnitsForCurrency(money.currency);
	return Math.round(money.amount * factor);
}

export function moneyEquals(a: Money, b: Money): boolean {
	return (
		a.currency.toUpperCase() === b.currency.toUpperCase() &&
		Math.abs(a.amount - b.amount) <= 0.01
	);
}

export function formatMoney(money: Money): string {
	return `${money.amount} ${money.currency.toUpperCase()}`;
}
