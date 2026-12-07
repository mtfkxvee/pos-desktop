import { createResource } from "frappe-ui"
import { computed, ref, toRaw } from "vue"
import { isOffline } from "@/utils/offline"
import { useSerialNumberStore } from "@/stores/serialNumber"
import { CoalescingMutex } from "@/utils/mutex"
import { logger } from "@/utils/logger"
import { roundCurrency } from "@/utils/currency"
import { isParkingItem, parkingCardDescription } from "@/utils/parking"

const log = logger.create("Invoice")

// Shared mutex for invoice submission across all useInvoice instances
// This prevents duplicate invoice creation from rapid clicks or concurrent submissions
const submitMutex = new CoalescingMutex({
	timeout: 60000,
	name: "InvoiceSubmit",
})

export function useInvoice() {
	// Serial Number Store for returning serials when items are removed
	const serialStore = useSerialNumberStore()

	// State
	const invoiceItems = ref([])
	const customer = ref(null)
	const payments = ref([])
	const salesTeam = ref([]) // Sales team for Sales Invoice
	const posProfile = ref(null)
	const posOpeningShift = ref(null) // POS Opening Shift name
	const additionalDiscount = ref(0)
	const couponCode = ref(null)
	const complimentReason = ref("") // Reason text for an applied Compliment discount
	const remarks = ref("") // Invoice remarks
	const taxRules = ref([]) // Tax rules from POS Profile
	const taxInclusive = ref(false) // Tax inclusive setting from POS Settings

	// Submission state - prevents duplicate submissions
	const isSubmitting = ref(false)

	// Name of the draft invoice created by step 1 (update_invoice) of the most
	// recent submission attempt for the CURRENT cart. Kept around until step 2
	// (submit_invoice) succeeds or the cart is cleared/reset. If a retry happens
	// (e.g. after a lost-response/connection error), this is sent back as
	// `name` so the backend reuses/checks the SAME document instead of creating
	// a brand new invoice - preventing duplicate invoices in Invoice History.
	const lastInvoiceDraftName = ref(null)

	// Performance: Incrementally maintained aggregates (updated on add/remove/change)
	// This avoids O(n) array reductions on every reactive change
	const _cachedSubtotal = ref(0)
	const _cachedTotalTax = ref(0)
	const _cachedTotalDiscount = ref(0)
	const _cachedTotalPaid = ref(0)

	// Resources
	const updateInvoiceResource = createResource({
		url: "pos_next.api.invoices.update_invoice",
		makeParams(params) {
			return { data: JSON.stringify(params.data) }
		},
		auto: false,
	})

	const submitInvoiceResource = createResource({
		url: "pos_next.api.invoices.submit_invoice",
		makeParams(params) {
			return {
				invoice: JSON.stringify(params.invoice),
				data: JSON.stringify(params.data || {}),
			}
		},
		auto: false,
		onError(error) {
			// Store the full error details for later access
			console.error("submitInvoiceResource onError:", error)

			// Attach the resource's error data to the error object
			if (submitInvoiceResource.error) {
				error.resourceError = submitInvoiceResource.error
			}
		},
	})

	const validateCartItemsResource = createResource({
		url: "pos_next.api.invoices.validate_cart_items",
		makeParams({ items, pos_profile }) {
			return {
				items: JSON.stringify(items),
				pos_profile: pos_profile,
			}
		},
		auto: false,
	})

	const applyOffersResource = createResource({
		url: "pos_next.api.invoices.apply_offers",
		makeParams({ invoice_data, selected_offers }) {
			const params = {
				invoice_data: JSON.stringify(invoice_data),
			}

			if (selected_offers && selected_offers.length) {
				params.selected_offers = JSON.stringify(selected_offers)
			}

			return params
		},
		auto: false,
	})

	const getItemDetailsResource = createResource({
		url: "pos_next.api.items.get_item_details",
		auto: false,
	})

	const getTaxesResource = createResource({
		url: "pos_next.api.pos_profile.get_taxes",
		auto: false,
	})

	const getDefaultCustomerResource = createResource({
		url: "pos_next.api.pos_profile.get_default_customer",
		makeParams({ pos_profile }) {
			return { pos_profile }
		},
		auto: false,
	})

	// ========================================================================
	// COMPUTED TOTALS - IMPORTANT: Subtotal uses price_list_rate (original price)
	// ========================================================================
	// Formula depends on tax_inclusive mode:
	//
	// TAX EXCLUSIVE (default):
	// - Subtotal: Sum of (price_list_rate × quantity) = net amounts
	// - Tax: Calculated and added on top
	// - Grand Total = Subtotal - Discount + Tax
	//
	// TAX INCLUSIVE:
	// - Subtotal: Sum of (price_list_rate × quantity) = gross amounts (includes tax)
	// - Tax: Extracted from prices (for display only)
	// - Grand Total = Subtotal - Discount (tax already included!)
	//
	// This ensures tax is not double-counted in inclusive mode!
	// ========================================================================
	// Use roundCurrency for monetary totals to match ERPNext's currency precision (from System Settings)
	const subtotal = computed(() => roundCurrency(_cachedSubtotal.value))
	const totalTax = computed(() => roundCurrency(_cachedTotalTax.value))
	const totalDiscount = computed(() =>
		roundCurrency(_cachedTotalDiscount.value + (additionalDiscount.value || 0)),
	)
	const grandTotal = computed(() => {
		const discount =
			_cachedTotalDiscount.value + (additionalDiscount.value || 0)

		if (taxInclusive.value) {
			// Tax inclusive: Subtotal already includes tax, so don't add it again
			// Use roundCurrency to match ERPNext's currency precision (from System Settings)
			return roundCurrency(_cachedSubtotal.value - discount)
		} else {
			// Tax exclusive: Add tax on top of subtotal
			// Use roundCurrency to match ERPNext's currency precision (from System Settings)
			return roundCurrency(
				_cachedSubtotal.value + _cachedTotalTax.value - discount,
			)
		}
	})
	const totalPaid = computed(() => _cachedTotalPaid.value)

	const remainingAmount = computed(() => {
		return grandTotal.value - totalPaid.value
	})

	const canSubmit = computed(() => {
		return (
			invoiceItems.value.length > 0 && remainingAmount.value <= 0.01 // Allow small rounding differences
		)
	})

	// Actions
	function addItem(item, quantity = 1) {
		const itemUom = item.uom || item.stock_uom
		const existingItem = invoiceItems.value.find(
			(i) => i.item_code === item.item_code && i.uom === itemUom,
		)

		if (existingItem) {
			// Store old values before update for incremental cache adjustment
			// Use price_list_rate for subtotal calculations (before discount)
			// IMPORTANT: Calculate oldAmount using same rounding as cache to ensure consistency
			const oldPriceListRate = existingItem.price_list_rate || existingItem.rate
			const oldAmount = roundCurrency(
				existingItem.quantity * roundCurrency(oldPriceListRate),
			)
			const oldTax = existingItem.tax_amount || 0
			const oldDiscount = existingItem.discount_amount || 0

			// For serial items, merge the serial numbers
			if (existingItem.has_serial_no && item.serial_no) {
				const existingSerials = existingItem.serial_no
					? existingItem.serial_no.split("\n").filter((s) => s.trim())
					: []
				const newSerials = item.serial_no.split("\n").filter((s) => s.trim())
				// Combine serials (avoid duplicates)
				const allSerials = [...new Set([...existingSerials, ...newSerials])]
				existingItem.serial_no = allSerials.join("\n")
				// For serial items, quantity must match serial count
				existingItem.quantity = allSerials.length
			} else {
				existingItem.quantity += quantity
			}
			recalculateItem(existingItem)

			// Update cache incrementally (new values - old values)
			// Use rounded price_list_rate for subtotal to match ERPNext
			const priceListRate = existingItem.price_list_rate || existingItem.rate
			_cachedSubtotal.value +=
				roundCurrency(existingItem.quantity * roundCurrency(priceListRate)) -
				oldAmount
			_cachedTotalTax.value += (existingItem.tax_amount || 0) - oldTax
			_cachedTotalDiscount.value +=
				(existingItem.discount_amount || 0) - oldDiscount
		} else {
			const newItem = {
				item_code: item.item_code,
				item_name: item.item_name,
				rate: item.rate || item.price_list_rate || 0,
				price_list_rate: item.price_list_rate || item.rate || 0,
				quantity: quantity,
				discount_amount: 0,
				discount_percentage: 0,
				tax_amount: 0,
				amount: quantity * (item.rate || item.price_list_rate || 0),
				stock_qty: item.stock_qty || 0,
				image: item.image,
				uom: item.uom || item.stock_uom,
				stock_uom: item.stock_uom,
				conversion_factor: item.conversion_factor || 1,
				warehouse: item.warehouse,
				actual_batch_qty: item.actual_batch_qty || 0,
				has_batch_no: item.has_batch_no || 0,
				has_serial_no: item.has_serial_no || 0,
				batch_no: item.batch_no,
				serial_no: item.serial_no,
				item_uoms: item.item_uoms || [], // Available UOMs for this item
				uom_prices: item.uom_prices || {}, // Prices for each UOM (for offline use)
				// Add item_group and brand for offer eligibility checking
				item_group: item.item_group,
				brand: item.brand,
				// Resolved barcode flag - prevents editing qty/uom/rate for weighted/priced barcodes
				is_resolved_barcode: item.is_resolved_barcode || false,
			}
			invoiceItems.value.push(newItem)
			// Recalculate the newly added item to apply taxes
			recalculateItem(newItem)

			// Update cache incrementally (add new item values)
			// Use rounded price_list_rate for subtotal to match ERPNext
			const priceListRate = newItem.price_list_rate || newItem.rate
			_cachedSubtotal.value += roundCurrency(
				newItem.quantity * roundCurrency(priceListRate),
			)
			_cachedTotalTax.value += newItem.tax_amount || 0
			_cachedTotalDiscount.value += newItem.discount_amount || 0
		}
	}

	/**
	 * Removes an item from the invoice
	 * @param {string} itemCode - The item code to remove
	 * @param {string|null} uom - Optional UOM to match when same item exists with different UOMs.
	 *                            If provided, only removes the item with matching item_code AND uom.
	 *                            If null, removes the first item matching item_code.
	 */
	function removeItem(itemCode, uom = null) {
		let itemToRemove
		if (uom) {
			itemToRemove = invoiceItems.value.find(
				(i) => i.item_code === itemCode && i.uom === uom,
			)
		} else {
			itemToRemove = invoiceItems.value.find((i) => i.item_code === itemCode)
		}

		if (itemToRemove) {
			// Update cache incrementally (subtract removed item values)
			// Use rounded price_list_rate for subtotal to match ERPNext
			const priceListRate = itemToRemove.price_list_rate || itemToRemove.rate
			_cachedSubtotal.value -= roundCurrency(
				itemToRemove.quantity * roundCurrency(priceListRate),
			)
			_cachedTotalTax.value -= itemToRemove.tax_amount || 0
			_cachedTotalDiscount.value -= itemToRemove.discount_amount || 0

			// Return serial numbers back to cache if item has serials
			if (itemToRemove.serial_no && itemToRemove.has_serial_no) {
				serialStore.returnSerials(itemCode, itemToRemove.serial_no)
			}
		}

		if (uom) {
			invoiceItems.value = invoiceItems.value.filter(
				(i) => !(i.item_code === itemCode && i.uom === uom),
			)
		} else {
			invoiceItems.value = invoiceItems.value.filter(
				(i) => i.item_code !== itemCode,
			)
		}
	}

	/**
	 * Updates the quantity of an item in the invoice
	 * @param {string} itemCode - The item code to update
	 * @param {number} quantity - The new quantity value
	 * @param {string|null} uom - Optional UOM to match when same item exists with different UOMs.
	 *                            If provided, only updates the item with matching item_code AND uom.
	 *                            If null, updates the first item matching item_code.
	 */
	function updateItemQuantity(itemCode, quantity, uom = null) {
		let item
		if (uom) {
			item = invoiceItems.value.find(
				(i) => i.item_code === itemCode && i.uom === uom,
			)
		} else {
			item = invoiceItems.value.find((i) => i.item_code === itemCode)
		}

		if (item) {
			// Store old values before update for incremental cache adjustment
			// Use price_list_rate for subtotal calculations (before discount)
			// IMPORTANT: Calculate oldAmount using same rounding as cache to ensure consistency
			const oldPriceListRate = item.price_list_rate || item.rate
			const oldAmount = roundCurrency(
				item.quantity * roundCurrency(oldPriceListRate),
			)
			const oldTax = item.tax_amount || 0
			const oldDiscount = item.discount_amount || 0
			const oldQuantity = item.quantity

			const newQuantity = Number.parseFloat(quantity) || 1

			// Handle serial number items - adjust serials when quantity changes
			if (item.has_serial_no && item.serial_no) {
				const serialList = item.serial_no.split("\n").filter((s) => s.trim())

				if (newQuantity < oldQuantity) {
					// Quantity decreased - return excess serials to cache
					const serialsToReturn = serialList.slice(newQuantity)
					const serialsToKeep = serialList.slice(0, newQuantity)

					if (serialsToReturn.length > 0) {
						serialStore.returnSerials(itemCode, serialsToReturn)
						item.serial_no = serialsToKeep.join("\n")
					}
				}
				// Note: Increasing quantity for serial items requires selecting new serials
				// which should be handled by reopening the serial dialog
			}

			item.quantity = newQuantity
			recalculateItem(item)

			// Update cache incrementally (new values - old values)
			// Use rounded price_list_rate for subtotal to match ERPNext
			const priceListRate = item.price_list_rate || item.rate
			_cachedSubtotal.value +=
				roundCurrency(item.quantity * roundCurrency(priceListRate)) - oldAmount
			_cachedTotalTax.value += (item.tax_amount || 0) - oldTax
			_cachedTotalDiscount.value += (item.discount_amount || 0) - oldDiscount
		}
	}

	function updateItemRate(itemCode, rate) {
		const item = invoiceItems.value.find((i) => i.item_code === itemCode)
		if (item) {
			// Store old values before update for incremental cache adjustment
			// Use price_list_rate for subtotal calculations (before discount)
			// IMPORTANT: Calculate oldAmount using same rounding as cache to ensure consistency
			const oldPriceListRate = item.price_list_rate || item.rate
			const oldAmount = roundCurrency(
				item.quantity * roundCurrency(oldPriceListRate),
			)
			const oldTax = item.tax_amount || 0
			const oldDiscount = item.discount_amount || 0

			item.rate = Number.parseFloat(rate) || 0
			recalculateItem(item)

			// Update cache incrementally (new values - old values)
			// Use rounded price_list_rate for subtotal to match ERPNext
			const priceListRate = item.price_list_rate || item.rate
			_cachedSubtotal.value +=
				roundCurrency(item.quantity * roundCurrency(priceListRate)) - oldAmount
			_cachedTotalTax.value += (item.tax_amount || 0) - oldTax
			_cachedTotalDiscount.value += (item.discount_amount || 0) - oldDiscount
		}
	}

	function updateItemDiscount(itemCode, discountPercentage) {
		const item = invoiceItems.value.find((i) => i.item_code === itemCode)
		if (item) {
			// Validate discount percentage (0-100)
			let validDiscount = Number.parseFloat(discountPercentage) || 0
			if (validDiscount < 0) validDiscount = 0
			if (validDiscount > 100) validDiscount = 100

			// Store old values before update for incremental cache adjustment
			// Use price_list_rate for subtotal calculations (before discount)
			// IMPORTANT: Calculate oldAmount using same rounding as cache to ensure consistency
			const oldPriceListRate = item.price_list_rate || item.rate
			const oldAmount = roundCurrency(
				item.quantity * roundCurrency(oldPriceListRate),
			)
			const oldTax = item.tax_amount || 0
			const oldDiscount = item.discount_amount || 0

			item.discount_percentage = validDiscount
			item.discount_amount = 0 // Let recalculateItem compute it
			recalculateItem(item)

			// Update cache incrementally (new values - old values)
			// Use rounded price_list_rate for subtotal to match ERPNext
			const priceListRate = item.price_list_rate || item.rate
			_cachedSubtotal.value +=
				roundCurrency(item.quantity * roundCurrency(priceListRate)) - oldAmount
			_cachedTotalTax.value += (item.tax_amount || 0) - oldTax
			_cachedTotalDiscount.value += (item.discount_amount || 0) - oldDiscount
		}
	}

	function calculateDiscountAmount(discount, baseAmount = null) {
		/**
		 * ⭐ SINGLE SOURCE OF TRUTH FOR ALL DISCOUNT CALCULATIONS ⭐
		 *
		 * This function centralizes discount calculation logic.
		 * All components should use this for consistency.
		 *
		 * IMPORTANT: Discounts are ALWAYS calculated on SUBTOTAL (before tax)
		 * This ensures tax is applied AFTER discount, which is the correct order.
		 *
		 * Calculation Order:
		 * 1. Subtotal (item total)
		 * 2. - Discount (calculated here)
		 * 3. = Net Amount
		 * 4. + Tax (on net amount)
		 * 5. = Grand Total
		 *
		 * @param {Object} discount - { percentage, amount, offer }
		 * @param {Number} baseAmount - Base amount to calculate on (defaults to subtotal)
		 * @returns {Number} Calculated discount amount
		 */
		if (!discount) return 0

		const base = baseAmount !== null ? baseAmount : subtotal.value

		if (discount.percentage > 0) {
			// Percentage discount on SUBTOTAL (before tax)
			return roundCurrency((base * discount.percentage) / 100)
		} else if (discount.amount > 0) {
			// Fixed amount discount
			return roundCurrency(discount.amount)
		}

		return 0
	}

	function applyDiscount(discount) {
		/**
		 * Apply discount as Additional Discount (grand total level)
		 * This prevents conflicts with item-level pricing rules
		 * @param {Object} discount - { percentage, amount, name, code, apply_on }
		 */
		if (!discount) return

		// Store coupon code for tracking

		// Store coupon code for tracking, but not for manual discounts/compliments
		// Manual discounts should NOT be sent as coupon codes to prevent validation errors
		if (
			discount.is_manual ||
			discount.code === "MANUAL" ||
			discount.code === "COMPLIMENT"
		) {
			couponCode.value = null
		} else {
			couponCode.value = discount.code || discount.name
		}

		// Use centralized calculation to handle percentage/amount and clamping
		let discountAmount = calculateDiscountAmount(discount, subtotal.value)

		// Clamp discount to subtotal (cannot exceed total)
		if (discountAmount > subtotal.value) {
			discountAmount = subtotal.value
		}

		// Ensure non-negative
		if (discountAmount < 0) {
			discountAmount = 0
		}

		// Apply discount as Additional Discount on grand total
		// This preserves item-level pricing rules while applying coupon discount
		additionalDiscount.value = discountAmount

		// Rebuild cache after applying additional discount
		rebuildIncrementalCache()
	}

	function removeDiscount() {
		/**
		 * Remove additional discount (coupon discount)
		 */
		// Clear additional discount
		additionalDiscount.value = 0

		// Clear coupon code
		couponCode.value = null

		// Rebuild cache after removing discount
		rebuildIncrementalCache()
	}

	// Performance: Cache tax calculation to avoid repeated loops
	let cachedTaxRate = 0
	let taxRulesCacheKey = ""

	function calculateTotalTaxRate() {
		// Create cache key from tax rules
		const currentKey = JSON.stringify(taxRules.value)

		// Return cached value if tax rules haven't changed
		if (currentKey === taxRulesCacheKey && cachedTaxRate !== 0) {
			return cachedTaxRate
		}

		// Calculate total tax rate
		let totalRate = 0
		if (taxRules.value && taxRules.value.length > 0) {
			for (const taxRule of taxRules.value) {
				if (
					taxRule.charge_type === "On Net Total" ||
					taxRule.charge_type === "On Previous Row Total"
				) {
					totalRate += taxRule.rate || 0
				}
			}
		}

		// Cache the result
		cachedTaxRate = totalRate
		taxRulesCacheKey = currentKey

		return totalRate
	}

	function rebuildIncrementalCache() {
		/**
		 * Rebuild cache from scratch - used when bulk operations modify all items
		 * (e.g., loading tax rules, applying discounts to all items)
		 */
		_cachedSubtotal.value = 0
		_cachedTotalTax.value = 0
		_cachedTotalDiscount.value = 0

		for (const item of invoiceItems.value) {
			// Use rounded price_list_rate for subtotal to match ERPNext
			const priceListRate = item.price_list_rate || item.rate
			_cachedSubtotal.value += roundCurrency(
				item.quantity * roundCurrency(priceListRate),
			)
			_cachedTotalTax.value += item.tax_amount || 0
			_cachedTotalDiscount.value += item.discount_amount || 0
		}

		_cachedTotalPaid.value = 0
		for (const payment of payments.value) {
			_cachedTotalPaid.value += payment.amount || 0
		}
	}

	/**
	 * Recalculates all pricing fields for an invoice item.
	 *
	 * This function is the single source of truth for item-level calculations,
	 * ensuring consistency between UI display and backend invoice data.
	 *
	 * Calculation Flow:
	 * 1. Base Amount    = price_list_rate × quantity
	 * 2. Discount       = Applied based on percentage or fixed amount
	 * 3. Net Amount     = Base Amount - Discount (may include/exclude tax)
	 * 4. Tax Amount     = Calculated based on tax_inclusive mode
	 * 5. Final Amount   = Stored in item.amount for backend processing
	 *
	 * Important Design Decisions:
	 * - item.rate always reflects the original list price (price_list_rate)
	 * - Discounts are stored separately (discount_amount, discount_percentage)
	 * - This allows UI to display original prices with clear discount visibility
	 * - Backend receives calculated net rate (amount/quantity) for accurate totals
	 *
	 * Tax Modes:
	 * - Tax Inclusive: Price includes tax. Extract net = gross / (1 + tax_rate)
	 * - Tax Exclusive: Tax added on top. Tax = net × tax_rate
	 *
	 * @param {Object} item - Invoice item object with quantity, rates, and discount fields
	 */
	function recalculateItem(item) {
		// Determine the base unit price (original list price)
		// IMPORTANT: Round rate to currency precision FIRST to match ERPNext behavior
		const priceListRate = item.price_list_rate || item.rate
		const roundedRate = roundCurrency(priceListRate)
		const baseAmount = roundCurrency(item.quantity * roundedRate)

		// Calculate discount from either percentage or fixed amount
		let discountAmount = 0
		if (item.discount_percentage > 0) {
			discountAmount = roundCurrency(
				(baseAmount * item.discount_percentage) / 100,
			)
		} else if (item.discount_amount > 0) {
			discountAmount = roundCurrency(item.discount_amount)
			// Do NOT sync discount_percentage from discount_amount.
			// The rule is amount-based (e.g. Rp 3.000 off Rp 33.000 = 9.0909...%).
			// If we store that irrational % and ERPNext back-calculates:
			//   33.000 × (9.09/100) = 2.999,70 → rate = 30.000,30 (off by 0.30).
			// Keeping discount_percentage = 0 forces ERPNext to use the exact path:
			//   rate = price_list_rate - discount_amount = 33.000 - 3.000 = 30.000.
			item.discount_percentage = 0
		}
		item.discount_amount = discountAmount

		// Calculate tax based on inclusive/exclusive mode
		// Use currency precision for all monetary calculations to match ERPNext
		const totalTaxRate = calculateTotalTaxRate()
		let netAmount = 0
		let taxAmount = 0

		if (taxInclusive.value && totalTaxRate > 0) {
			// Tax-inclusive: Work backwards from gross to extract net and tax
			const grossAmount = roundCurrency(baseAmount - discountAmount)
			netAmount = roundCurrency(grossAmount / (1 + totalTaxRate / 100))
			taxAmount = roundCurrency(grossAmount - netAmount)
		} else {
			// Tax-exclusive: Calculate tax on top of net amount
			netAmount = roundCurrency(baseAmount - discountAmount)
			taxAmount = roundCurrency((netAmount * totalTaxRate) / 100)
		}

		// Update item fields with rounded values
		item.tax_amount = taxAmount
		item.rate = priceListRate // Preserve original price for display
		item.amount = netAmount // Net amount for backend calculations
	}

	/**
	 * Compute the rate to send to ERPNext based on tax mode.
	 * - Tax-inclusive: gross rate (price - discount, before tax extraction)
	 * - Tax-exclusive: net rate (amount / qty, after discount)
	 */
	function computeBackendRate(item) {
		const qty = item.quantity || item.qty || 1
		const priceListRate = item.price_list_rate || item.rate || 0
		const discountAmount = item.discount_amount || 0
		const discountPercentage = item.discount_percentage || 0

		if (taxInclusive.value) {
			// Gross rate: price minus per-unit discount
			return roundCurrency(priceListRate - discountAmount / qty)
		}

		// When item has explicit discount, send price_list_rate (full price).
		// ERPNext will compute: net = price_list_rate * qty - discount_amount.
		// Sending the already-discounted rate + discount_amount causes double-discounting.
		if (discountAmount > 0 || discountPercentage > 0) {
			return roundCurrency(priceListRate)
		}

		return qty > 0 ? roundCurrency((item.amount || 0) / qty) : priceListRate
	}

	/**
	 * Convert pricing_rules to comma-separated string.
	 * Handles: array, string, or empty value.
	 */
	function stringifyPricingRules(pricingRules) {
		if (!pricingRules) return ""
		if (Array.isArray(pricingRules)) return pricingRules.join(",")
		return String(pricingRules)
	}

	/**
	 * Format cart items for server submission.
	 * Used by both online and offline flows for consistent formatting.
	 *
	 * @param {Array} items - Raw cart items
	 * @returns {Array} Items formatted for ERPNext Sales Invoice
	 */
	function formatItemsForSubmission(items) {
		const formattedItems = []

		for (const item of items) {
			// Base item
			formattedItems.push({
				item_code: item.item_code,
				item_name: item.item_name,
				qty: item.quantity || item.qty || 1,
				rate: computeBackendRate(item),
				price_list_rate: roundCurrency(item.price_list_rate || item.rate),
				uom: item.uom,
				warehouse: item.warehouse,
				batch_no: item.batch_no,
				serial_no: item.serial_no,
				conversion_factor: item.conversion_factor || 1,
				discount_percentage: roundCurrency(item.discount_percentage || 0),
				discount_amount: roundCurrency(item.discount_amount || 0),
				pricing_rules: stringifyPricingRules(item.pricing_rules),
				...(item.is_free_item ? { is_free_item: 1 } : {}),
				...(isParkingItem(item) && item.parking_card_no
					? { description: parkingCardDescription(item.parking_card_no) }
					: {}),
			})

			// If offline calculation yielded free_qty, explicitly separate it for the backend
			if (item.free_qty && item.free_qty > 0) {
				// ERPNext's free-row shape: the list price stays on the row, rate 0,
				// 100% off. discount_amount is the LINE total, like every row this
				// function sends; the server turns it into the per-unit value
				// ERPNext stores (its GL posts discount_amount × qty).
				const freeUnitPrice = roundCurrency(item.price_list_rate || item.rate || 0)
				formattedItems.push({
					item_code: item.item_code,
					item_name: item.item_name,
					qty: item.free_qty,
					rate: 0, // Free items have 0 rate
					price_list_rate: freeUnitPrice,
					uom: item.uom,
					warehouse: item.warehouse,
					batch_no: item.batch_no,
					serial_no: item.serial_no,
					conversion_factor: item.conversion_factor || 1,
					discount_percentage: 100, // Important for backend validation
					discount_amount: roundCurrency(freeUnitPrice * item.free_qty),
					is_free_item: 1, // Crucial flag for ERPNext
					pricing_rules: stringifyPricingRules(item.pricing_rules),
				})
			}
		}

		return formattedItems
	}

	function addPayment(payment) {
		const amount = Number.parseFloat(payment.amount) || 0
		payments.value.push({
			mode_of_payment: payment.mode_of_payment,
			amount: amount,
			type: payment.type,
		})
		// Update cache incrementally
		_cachedTotalPaid.value += amount
	}

	function removePayment(index) {
		if (payments.value[index]) {
			// Update cache incrementally (subtract removed payment)
			_cachedTotalPaid.value -= payments.value[index].amount || 0
		}
		payments.value.splice(index, 1)
	}

	function clearPayments() {
		payments.value = []
		_cachedTotalPaid.value = 0
	}

	function updatePayment(index, amount) {
		if (payments.value[index]) {
			// Store old value before update for incremental cache adjustment
			const oldAmount = payments.value[index].amount || 0
			const newAmount = Number.parseFloat(amount) || 0

			payments.value[index].amount = newAmount

			// Update cache incrementally (new value - old value)
			_cachedTotalPaid.value += newAmount - oldAmount
		}
	}

	async function validateStock() {
		/**
		 * Validate stock availability before submission
		 * Returns array of errors if stock is insufficient
		 */
		// Use toRaw() to ensure we get current, non-reactive values (prevents stale cached quantities)
		const rawItems = toRaw(invoiceItems.value)

		const items = rawItems.map((item) => ({
			item_code: item.item_code,
			qty: item.quantity,
			warehouse: item.warehouse,
			conversion_factor: item.conversion_factor || 1,
			stock_qty: item.quantity * (item.conversion_factor || 1),
			is_stock_item: item.is_stock_item !== false, // default to true
		}))

		try {
			const result = await validateCartItemsResource.submit({
				items: items,
				pos_profile: posProfile.value,
			})
			return result || []
		} catch (error) {
			console.error("Stock validation error:", error)
			return []
		}
	}

	async function saveDraft(targetDoctype = "Sales Invoice") {
		/**
		 * Save invoice as draft (Step 1)
		 * This creates the invoice with docstatus=0
		 */
		// Use toRaw() to ensure we get current, non-reactive values (prevents stale cached quantities)
		const rawItems = toRaw(invoiceItems.value)
		const rawPayments = toRaw(payments.value)

		const invoiceData = {
			doctype: targetDoctype,
			pos_profile: posProfile.value,
			posa_pos_opening_shift: posOpeningShift.value,
			customer: customer.value?.name || customer.value,
			custom_kode_pelanggan: customer.value?.custom_kode_pelanggan || "",
			items: formatItemsForSubmission(rawItems),
			payments: rawPayments.map((p) => ({
				mode_of_payment: p.mode_of_payment,
				amount: p.amount,
				type: p.type,
			})),
			discount_amount: additionalDiscount.value || 0,
			apply_discount_on: "Grand Total",
			coupon_code: couponCode.value,
			custom_compliment_reason: complimentReason.value || undefined,
			is_pos: 1,
			update_stock: 1,
		}

		if (targetDoctype === "Sales Order") {
			const _d = new Date()
			const today = `${_d.getFullYear()}-${String(_d.getMonth() + 1).padStart(2, "0")}-${String(_d.getDate()).padStart(2, "0")}`
			invoiceData.delivery_date = today
			invoiceData.transaction_date = today
		}

		const result = await updateInvoiceResource.submit({ data: invoiceData })
		return result?.data || result
	}

	async function submitInvoice(
		targetDoctype = "Sales Invoice",
		deliveryDate = null,
		writeOffAmount = 0,
		loyaltyData = {},
		appliedTransactionRules = [],
		promoDiscountAmount = 0,
		uiGrandTotal = null,
	) {
		/**
		 * Two-step submission process with mutex protection:
		 * 1. Create/update draft invoice
		 * 2. Validate stock and submit
		 *
		 * The mutex prevents duplicate invoice creation from:
		 * - Rapid double-clicks on payment buttons
		 * - Concurrent submissions from multiple UI interactions
		 * - Credit sales where full amount goes on account
		 *
		 * @param {string} targetDoctype - The document type to create (Sales Invoice or Sales Order)
		 * @param {string|null} deliveryDate - Delivery date for Sales Orders
		 * @param {number} writeOffAmount - Amount to write off (small remaining balances)
		 */
		return await submitMutex.withLock(async () => {
			// Check if already submitting (belt and suspenders with mutex)
			if (isSubmitting.value) {
				log.warn(
					"Invoice submission already in progress, skipping duplicate request",
				)
				return null
			}

			isSubmitting.value = true

			try {
				// Step 1: Create invoice draft
				// Use toRaw() to ensure we get current, non-reactive values (prevents stale cached quantities)
				const rawItems = toRaw(invoiceItems.value)
				const rawPayments = toRaw(payments.value)
				const rawSalesTeam = toRaw(salesTeam.value)

				const invoiceData = {
					doctype: targetDoctype,
					pos_profile: posProfile.value,
					posa_pos_opening_shift: posOpeningShift.value,
					customer: customer.value?.name || customer.value,
					items: formatItemsForSubmission(rawItems),
					payments: rawPayments.map((p) => ({
						mode_of_payment: p.mode_of_payment,
						amount: p.amount,
						type: p.type,
					})),
					discount_amount: additionalDiscount.value || 0,
					apply_discount_on: "Grand Total",
					coupon_code: couponCode.value,
					custom_compliment_reason: complimentReason.value || undefined,
					is_pos: 1,
					update_stock: 1, // Critical: Ensures stock is updated
					...loyaltyData,
					remarks: remarks.value || undefined,
				}

				// Retry of a previous attempt for this same cart - reuse the same
				// draft invoice instead of letting the backend create a new one.
				if (lastInvoiceDraftName.value) {
					invoiceData.name = lastInvoiceDraftName.value
				}

	
				if (targetDoctype === "Sales Order" && deliveryDate) {
					invoiceData.delivery_date = deliveryDate
				}

				// Add sales_team if provided
				if (rawSalesTeam && rawSalesTeam.length > 0) {
					invoiceData.sales_team = rawSalesTeam.map((member) => ({
						sales_person: member.sales_person,
						allocated_percentage: member.allocated_percentage || 0,
					}))
				}

				const draftInvoice = await updateInvoiceResource.submit({
					data: invoiceData,
				})

				let invoiceDoc = draftInvoice
				if (
					draftInvoice &&
					typeof draftInvoice === "object" &&
					"data" in draftInvoice
				) {
					invoiceDoc = draftInvoice.data
				}

				if (!invoiceDoc || !invoiceDoc.name) {
					throw new Error(
						"Gagal membuat draft invoice - server tidak mengembalikan nomor invoice",
					)
				}

				// Remember this draft so a retry (if step 2 below fails) reuses it.
				lastInvoiceDraftName.value = invoiceDoc.name

				// Idempotent retry: the backend found that this draft was already
				// submitted by a previous attempt (whose response never reached us,
				// e.g. flaky connection) and returned it as-is without re-submitting.
				// Treat this as a successful submission - the sale already exists.
				if (Number(invoiceDoc.docstatus) === 1) {
					lastInvoiceDraftName.value = null
					resetInvoice()
					return invoiceDoc
				}

				const submitData = {
					change_amount:
						remainingAmount.value < 0 ? Math.abs(remainingAmount.value) : 0,
					write_off_amount: writeOffAmount || 0,
					// Backup payments in case update_invoice lost them (e.g. ERPNext cleared
					// payment rows without accounts during validate on some configurations)
					payments: rawPayments.map((p) => ({
						mode_of_payment: p.mode_of_payment,
						amount: p.amount,
						type: p.type,
					})),
					// Pass discount explicitly so submit_invoice can re-apply it
					// during the second save() before submit, in case ERPNext's
					// validate() resets discount_amount via set_pos_fields()
					discount_amount: additionalDiscount.value || 0,
					apply_discount_on: "Grand Total",
					// Grand total as displayed to / confirmed by the cashier.
					// Server uses this to anchor discount_amount so that ERPNext's
					// grand_total matches exactly what the cashier saw (absorbs any
					// float-rounding delta between frontend and ERPNext net_total).
					// Safe since lockOffersForCheckout() prevents async promo races.
					ui_grand_total: uiGrandTotal != null ? uiGrandTotal : (grandTotal.value || 0),
					// Applied pricing rules for audit trail [{rule, item_code}]
					applied_audit_rules: appliedTransactionRules,
					// Transaction-level promo discount amount (member/promo rules only)
					// Used to split GL between promo account and manual potongan penjualan
					promo_discount_amount: promoDiscountAmount || 0,
				}

	
				try {
					const result = await submitInvoiceResource.submit({
						invoice: invoiceDoc,
						data: submitData,
					})

					// Check if resource has error (frappe-ui pattern)
					if (submitInvoiceResource.error) {
						const resourceError = submitInvoiceResource.error
						console.error("Submit invoice resource error:", resourceError)

						// Create a detailed error object
						const detailedError = new Error(
							resourceError.message || "Invoice submission failed",
						)
						detailedError.exc_type = resourceError.exc_type
						detailedError._server_messages = resourceError._server_messages
						detailedError.httpStatus = resourceError.httpStatus
						detailedError.messages = resourceError.messages

						throw detailedError
					}

					lastInvoiceDraftName.value = null
					resetInvoice()
					return result
				} catch (error) {
					// Preserve original error object with all its properties
					console.error("Submit invoice error:", error)
					console.log(
						"submitInvoiceResource.error:",
						submitInvoiceResource.error,
					)

					// If resource has error data, extract and attach it
					if (submitInvoiceResource.error) {
						const resourceError = submitInvoiceResource.error
						console.log("Resource error details:", {
							exc_type: resourceError.exc_type,
							_server_messages: resourceError._server_messages,
							httpStatus: resourceError.httpStatus,
							messages: resourceError.messages,
							messagesContent: JSON.stringify(resourceError.messages),
							data: resourceError.data,
							exception: resourceError.exception,
							keys: Object.keys(resourceError),
						})

						// The messages array likely contains the detailed error info
						if (resourceError.messages && resourceError.messages.length > 0) {
							console.log("First message:", resourceError.messages[0])
						}

						// Attach all resource error properties to the error
						error.exc_type = resourceError.exc_type || error.exc_type
						error._server_messages = resourceError._server_messages
						error.httpStatus = resourceError.httpStatus
						error.messages = resourceError.messages
						error.exception = resourceError.exception
						error.data = resourceError.data

						console.log("After attaching, error.messages:", error.messages)
					}

					throw error
				}
			} catch (error) {
				// Outer catch to ensure error propagates
				console.error("Submit invoice outer error:", error)
				throw error
			} finally {
				isSubmitting.value = false
			}
		}) // End of submitMutex.withLock
	}

	/**
	 * Sets the default customer from POS Profile if available.
	 * This is called when resetting/clearing the cart to auto-select
	 * the default customer configured in the POS Profile.
	 */
	async function setDefaultCustomer() {
		// Reset to null first
		customer.value = null

		// Only fetch default customer if we have a POS Profile
		if (!posProfile.value) {
			return
		}

		try {
			const result = await getDefaultCustomerResource.submit({
				pos_profile: posProfile.value,
			})

			// Set the default customer if one is configured
			if (result && result.customer) {
				// Create customer object matching the structure from customer selection
				customer.value = {
					name: result.customer,
					customer_name: result.customer_name || result.customer,
					customer_group: result.customer_group,
				}
			}
		} catch (error) {
			// Silently fail - default customer is optional
			console.log("No default customer set in POS Profile")
		}
	}

	/**
	 * Resets the invoice to a clean state.
	 * If a POS Profile is active and has a default customer, it will be pre-selected.
	 */
	function resetInvoice() {
		invoiceItems.value = []
		payments.value = []
		additionalDiscount.value = 0
		couponCode.value = null
		complimentReason.value = ""
		lastInvoiceDraftName.value = null

		// Reset incremental cache
		_cachedSubtotal.value = 0
		_cachedTotalTax.value = 0
		_cachedTotalDiscount.value = 0
		_cachedTotalPaid.value = 0

		// Set default customer from POS Profile if available
		setDefaultCustomer()
	}

	/**
	 * Clears the cart and resets to default state.
	 * If a POS Profile is active and has a default customer, it will be pre-selected.
	 */
	async function clearCart() {
		// Return all serial numbers back to cache before clearing
		for (const item of invoiceItems.value) {
			if (item.has_serial_no && item.serial_no) {
				serialStore.returnSerials(item.item_code, item.serial_no)
			}
		}

		invoiceItems.value = []
		payments.value = []
		additionalDiscount.value = 0
		couponCode.value = null
		complimentReason.value = ""
		lastInvoiceDraftName.value = null

		// Reset incremental cache
		_cachedSubtotal.value = 0
		_cachedTotalTax.value = 0
		_cachedTotalDiscount.value = 0
		_cachedTotalPaid.value = 0

		// Set default customer from POS Profile if available
		setDefaultCustomer()
	}

	async function loadTaxRules(profileName, posSettings = null) {
		/**
		 * Load tax rules from POS Profile and tax inclusive setting from POS Settings
		 */
		try {
			const result = await getTaxesResource.submit({ pos_profile: profileName })
			taxRules.value = result?.data || result || []

			// Load tax inclusive setting from POS Settings if provided
			if (posSettings && posSettings.tax_inclusive !== undefined) {
				taxInclusive.value = posSettings.tax_inclusive || false
			}

			// Recalculate all items with new tax rules and tax inclusive setting
			invoiceItems.value.forEach((item) => recalculateItem(item))

			// Rebuild cache after bulk operation
			rebuildIncrementalCache()

			return taxRules.value
		} catch (error) {
			console.error("Error loading tax rules:", error)
			taxRules.value = []
			return []
		}
	}

	function setTaxInclusive(value) {
		/**
		 * Set tax inclusive mode and recalculate all items
		 */
		taxInclusive.value = value

		// Recalculate all items with new tax inclusive setting
		invoiceItems.value.forEach((item) => recalculateItem(item))

		// Rebuild cache after bulk operation
		rebuildIncrementalCache()
	}

	return {
		// State
		invoiceItems,
		customer,
		payments,
		salesTeam,
		posProfile,
		posOpeningShift,
		additionalDiscount,
		couponCode,
		complimentReason,
		remarks,
		taxRules,
		taxInclusive,
		isSubmitting,
		lastInvoiceDraftName,

		// Computed
		subtotal,
		totalTax,
		totalDiscount,
		grandTotal,
		totalPaid,
		remainingAmount,
		canSubmit,

		// Actions
		addItem,
		removeItem,
		updateItemQuantity,
		updateItemRate,
		updateItemDiscount,
		calculateDiscountAmount,
		applyDiscount,
		removeDiscount,
		addPayment,
		removePayment,
		clearPayments,
		updatePayment,
		validateStock,
		saveDraft,
		submitInvoice,
		resetInvoice,
		clearCart,
		setDefaultCustomer,
		loadTaxRules,
		setTaxInclusive,
		recalculateItem,
		rebuildIncrementalCache,
		formatItemsForSubmission,

		// Resources
		updateInvoiceResource,
		submitInvoiceResource,
		validateCartItemsResource,
		applyOffersResource,
		getItemDetailsResource,
		getTaxesResource,
	}
}
