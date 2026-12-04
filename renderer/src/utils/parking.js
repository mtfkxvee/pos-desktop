/**
 * Parking items and their card numbers.
 *
 * The codes are the only parking items in ERP (checked against the live Item
 * list; other "park" matches are unrelated stock). Keep in sync with
 * PARKING_ITEM_CODES in main/printer.js, which prints the parking slip.
 */
export const PARKING_ITEM_CODES = new Set([
	"STO-ITEM-2026-00294", // PARKIR MOTOR
	"STO-ITEM-2026-00295", // PARKIR MOBIL
])

export function isParkingItem(item) {
	return PARKING_ITEM_CODES.has(item?.item_code)
}

/**
 * The cashier's parking card number travels to ERP in the invoice item's
 * description, as "No. Kartu: <no>" — Sales Invoice Item has no field of its
 * own for it, and this way a reprint fetched from ERP still has it.
 * main/printer.js reads it back with the same prefix.
 */
export function parkingCardDescription(cardNo) {
	const card = String(cardNo || "").trim()
	return card ? `No. Kartu: ${card}` : ""
}
