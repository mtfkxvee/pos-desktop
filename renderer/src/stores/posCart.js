import { useInvoice } from "@/composables/useInvoice"
import { usePOSOffersStore } from "@/stores/posOffers"
import { usePOSSettingsStore } from "@/stores/posSettings"
import { parseError } from "@/utils/errorHandler"
import { roundCurrency } from "@/utils/currency"
import { findItemsWithoutName, formatItemsWithoutNameError } from "@/utils/invoice"
import {
	checkStockAvailability,
	formatStockError,
} from "@/utils/stockValidator"
import { offlineState } from "@/utils/offline/offlineState"
import { useToast } from "@/composables/useToast"
import { defineStore } from "pinia"
import { computed, nextTick, ref, toRaw, watch } from "vue"

/**
 * Creates an async task queue that ensures only one operation runs at a time.
 * Subsequent calls while processing will be queued and the latest one executed.
 */
function createAsyncQueue() {
	let isProcessing = false
	let pendingTask = null // { taskFn, resolve }
	let currentAbortController = null

	async function runTask(taskFn) {
		isProcessing = true
		currentAbortController = new AbortController()

		try {
			await taskFn(currentAbortController.signal)
		} finally {
			isProcessing = false
			currentAbortController = null

			// Process pending task if any — chained separately (not awaited
			// here) so ITS OWN promise settles independently, once it
			// actually runs.
			if (pendingTask) {
				const next = pendingTask
				pendingTask = null
				runTask(next.taskFn).finally(next.resolve)
			}
		}
	}

	return {
		/**
		 * Enqueue a task. If already processing, replaces any pending task.
		 * @param {Function} taskFn - Async function to execute
		 * @returns {Promise<void>} Resolves once taskFn has ACTUALLY run
		 *   (immediately, or later if queued as pending) — or once it's been
		 *   superseded/cancelled without ever running. Never resolves before
		 *   the work it represents has been settled one way or the other.
		 *
		 *   BUG FIXED (see posOffers/applyOffer callers): the previous
		 *   implementation returned immediately (resolving with undefined)
		 *   the moment a task got deferred to `pendingTask`, without waiting
		 *   for it to actually execute. A caller like applyOffer() — which
		 *   sets a local `result` flag inside taskFn and returns it after
		 *   `await enqueue(...)` — would then read `result` before the
		 *   deferred task ever ran, silently reporting failure/no-op even
		 *   though the task (e.g. the manually-tapped "Tap to Apply" offer)
		 *   WOULD apply moments later in the background. Confirmed live via
		 *   automated testing: this let a POS transaction reach checkout and
		 *   submit at full price although the cashier had genuinely tapped
		 *   to apply a discount, because that tap raced an auto-triggered
		 *   offer re-evaluation from the item having just been added to the
		 *   cart (both go through this same queue).
		 */
		enqueue(taskFn) {
			if (isProcessing) {
				// A previous call may already be waiting here as pendingTask —
				// it's about to be replaced (only the latest superseding call
				// actually runs), so resolve ITS promise now rather than
				// leaving that earlier caller awaiting forever.
				pendingTask?.resolve()
				return new Promise((resolve) => {
					pendingTask = { taskFn, resolve }
				})
			}
			return runTask(taskFn)
		},

		/**
		 * Cancel current operation and clear pending tasks
		 */
		cancel() {
			if (currentAbortController) {
				currentAbortController.abort()
			}
			pendingTask?.resolve()
			pendingTask = null
		},

		/**
		 * Check if queue is currently processing
		 */
		get isProcessing() {
			return isProcessing
		},

		/**
		 * Check if there's a pending task
		 */
		get hasPending() {
			return pendingTask !== null
		},
	}
}

export const usePOSCartStore = defineStore("posCart", () => {
	// Use the existing invoice composable for core functionality
	const {
		invoiceItems,
		customer,
		subtotal,
		totalTax,
		totalDiscount,
		grandTotal,
		posProfile,
		posOpeningShift,
		payments,
		salesTeam,
		additionalDiscount,
		complimentReason,
		remarks,
		taxInclusive,
		isSubmitting,
		lastInvoiceDraftName,
		addItem: addItemToInvoice,
		removeItem,
		updateItemQuantity,
		submitInvoice: baseSubmitInvoice,
		clearCart: clearInvoiceCart,
		loadTaxRules,
		setTaxInclusive,
		setDefaultCustomer,
		applyDiscount,
		removeDiscount,
		calculateDiscountAmount,
		applyOffersResource,
		getItemDetailsResource,
		recalculateItem,
		rebuildIncrementalCache,
		formatItemsForSubmission,
		updateInvoiceResource,
		addPayment,
		removePayment,
		clearPayments,
		updatePayment,
	} = useInvoice()

	const offersStore = usePOSOffersStore()
	const settingsStore = usePOSSettingsStore()

	// Additional cart state
	const pendingItem = ref(null)
	const pendingItemQty = ref(1)
	const appliedOffers = ref([])
	// The manual discount (code "MANUAL"); POS Coupons live in appliedCoupons.
	const appliedCoupon = ref(null)
	// POS Coupons stacked on this transaction, in the order applied:
	// [{ code, name, type, percentage, value, max_amount, min_amount, apply_on, amount }]
	const appliedCoupons = ref([])
	const appliedCompliment = ref(null)
	// Keep the compliment reason in sync for submission - sent to the backend
	// as custom_compliment_reason so it's stored on the Sales Invoice
	watch(appliedCompliment, (val) => {
		complimentReason.value = val?.description || ""
	})
	const manualDiscountAmount = ref(0)
	const complimentDiscountAmount = ref(0)
	// Transaction-level promo discount preview (applied at invoice level by ERPNext,
	// not per-item — tracked separately so it doesn't get double-submitted)
	const promoTransactionDiscount = ref(0)
	const selectionMode = ref("uom") // 'uom' or 'variant'
	const suppressOfferReapply = ref(false)
	// When true, offer/promo recalculation is frozen — set while the payment
	// dialog is open so the totals the cashier sees and confirms cannot drift
	// (asynchronously, via debounced offer re-evaluation) before submission.
	// Without this, promoTransactionDiscount could change between the moment
	// the cashier sees/confirms the grand total and the moment submitInvoice
	// captures it, causing a mismatch (e.g. displayed 95,000 vs submitted 94,100).
	const checkoutLocked = ref(false)
	const valuationWarning = ref(null) // { item_name, rate, valuation_rate, onConfirm, onCancel }
	const currentDraftId = ref(null)
	const currentDraftIsServer = ref(false)
	const targetDoctype = ref("Sales Invoice")

	// Offer processing state management
	const offerProcessingState = ref({
		isProcessing: false, // True while any offer operation is running
		isAutoProcessing: false, // True during automatic offer processing
		lastProcessedAt: 0, // Timestamp of last successful processing
		lastCartHash: "", // Hash of cart state when last processed
		error: null, // Last error if any
		retryCount: 0, // Number of consecutive failures
	})

	const loyaltyData = ref({
		redeem_loyalty_points: 0,
		loyalty_points: 0,
		loyalty_amount: 0,
		loyalty_program: null,
		loyalty_redemption_account: null,
		loyalty_redemption_cost_center: null,
	})

	// Generation counter to track cart changes and invalidate stale operations
	let cartGeneration = 0

	// Async queue for sequential offer processing
	const offerQueue = createAsyncQueue()

	// Computed for backward compatibility and UI binding
	const isProcessingOffers = computed(
		() => offerProcessingState.value.isProcessing,
	)

	/**
	 * Generates a comprehensive hash of the current cart state.
	 * Used to detect ANY change that might affect offer eligibility.
	 */
	function generateCartHash() {
		const items = invoiceItems.value
		const parts = [
			// Item details: code, quantity, uom, discount
			items
				.map(
					(i) =>
						`${i.item_code}:${i.quantity}:${i.uom || ""}:${i.discount_percentage || 0}`,
				)
				.join("|"),
			// Total item count
			items.length.toString(),
			// Subtotal (rounded to avoid floating point issues)
			Math.round((subtotal.value || 0) * 100).toString(),
			// Customer
			customer.value?.name || customer.value || "none",
			// Applied offers count
			appliedOffers.value.length.toString(),
		]
		return parts.join("::")
	}

	// Toast composable
	const { showSuccess, showError, showWarning } = useToast()

	// Computed
	const itemCount = computed(() => invoiceItems.value.length)
	const isEmpty = computed(() => invoiceItems.value.length === 0)
	const hasCustomer = computed(() => !!customer.value)

	// Actions

	function showValuationWarning(item_name, rate, valuation_rate) {
		return new Promise((resolve) => {
			valuationWarning.value = {
				item_name,
				rate,
				valuation_rate,
				onConfirm: () => { valuationWarning.value = null; resolve(true) },
				onCancel: () => { valuationWarning.value = null; resolve(false) },
			}
		})
	}

	function addItem(item, qty = 1, autoAdd = false, currentProfile = null) {
		// Never let a row without item_code/item_name into the cart — ERPNext
		// rejects the whole invoice at sync time ("Value missing for: Item Name").
		if (findItemsWithoutName([item]).length > 0) {
			throw new Error(
				__("Item {0} tidak punya nama, jadi tidak bisa dimasukkan ke keranjang. Pilih ulang itemnya.", [item?.item_code || ""]),
			)
		}

		// Check stock availability before adding to cart
		// Skip validation for batch/serial items - they have their own validation in the dialog
		// Check for stock items AND Product Bundles (bundles now have calculated stock)
		// Also check items with actual_qty defined (catches misconfigured items)

		// Determine if this item should be validated for stock
		// Include: stock items, bundles, OR items with actual_qty defined (catches misconfigured items)
		// CRITICAL: If is_stock_item is explicitly false/0, we must skip validation even if actual_qty exists
		const isNonStockItem =
			item.is_stock_item === 0 || item.is_stock_item === false
		const hasActualQty =
			item.actual_qty !== undefined || item.stock_qty !== undefined
		const shouldValidateStock =
			!isNonStockItem && (item.is_stock_item || item.is_bundle || hasActualQty)

		if (
			currentProfile &&
			!autoAdd &&
			settingsStore.shouldEnforceStockValidation() &&
			shouldValidateStock &&
			!item.has_serial_no &&
			!item.has_batch_no
		) {
			const warehouse = item.warehouse || currentProfile.warehouse
			const actualQty =
				item.actual_qty !== undefined ? item.actual_qty : item.stock_qty || 0

			if (warehouse && actualQty !== undefined && actualQty !== null) {
				const stockCheck = checkStockAvailability({
					itemCode: item.item_code,
					qty: qty,
					warehouse: warehouse,
					actualQty: actualQty,
				})

				if (!stockCheck.available) {
					throw new Error(
						formatStockError(item.item_name, qty, stockCheck.actualQty, warehouse),
					)
				}
			}
		}

		// Check valuation rate — warn if selling below cost
		// Skip for returns (negative qty), free items, and items without cost data
		const itemRate = item.rate || 0
		const valRate = item.valuation_rate || 0
		if (valRate > 0 && itemRate < valRate && qty > 0 && !item.is_free_item) {
			valuationWarning.value = {
				item_name: item.item_name,
				rate: itemRate,
				valuation_rate: valRate,
				onConfirm: () => { valuationWarning.value = null; addItemToInvoice(item, qty) },
				onCancel: () => { valuationWarning.value = null },
			}
			return
		}

		// Add item to cart - no toast notification for performance
		addItemToInvoice(item, qty)
	}

	function clearCart() {
		// Cancel any pending offer processing
		debouncedProcessOffers.cancel()
		offerQueue.cancel()

		clearInvoiceCart()
		customer.value = null
		appliedOffers.value = []
		appliedCoupon.value = null
		appliedCoupons.value = []
		appliedCompliment.value = null
		manualDiscountAmount.value = 0
		complimentDiscountAmount.value = 0
		promoTransactionDiscount.value = 0
		currentDraftId.value = null
		targetDoctype.value = "Sales Invoice"
		remarks.value = ""

		// Reset offer processing state
		suppressOfferReapply.value = false
		checkoutLocked.value = false
		offerProcessingState.value.lastCartHash = ""
		offerProcessingState.value.error = null
		offerProcessingState.value.retryCount = 0

		// Sync the empty snapshot
		syncOfferSnapshot()

		// Re-apply default customer from POS Profile after clearing cart
		setDefaultCustomer()
	}

	function setTargetDoctype(doctype) {
		targetDoctype.value = doctype
	}

	const deliveryDate = ref("")
	const writeOffAmount = ref(0)

	function setDeliveryDate(date) {
		deliveryDate.value = date
	}

	function setWriteOffAmount(amount) {
		writeOffAmount.value = amount || 0
	}

	function setSalesTeam(team) {
		salesTeam.value = Array.isArray(team) ? team : []
	}

	function setRemarks(text) {
		remarks.value = text || ""
	}

	function setLoyaltyData(data) {
		loyaltyData.value = {
			redeem_loyalty_points: data.redeem_loyalty_points || 0,
			loyalty_points: data.loyalty_points || 0,
			loyalty_amount: data.loyalty_amount || 0,
			loyalty_program: data.loyalty_program || null,
			loyalty_redemption_account: data.loyalty_redemption_account || null,
			loyalty_redemption_cost_center:
				data.loyalty_redemption_cost_center || null,
		}
	}

	async function submitInvoice() {
		if (invoiceItems.value.length === 0) {
			showWarning(__("Keranjang kosong"))
			return
		}
		if (!customer.value) {
			showWarning(__("Pilih pelanggan"))
			return
		}
		const itemsWithoutName = findItemsWithoutName(invoiceItems.value)
		if (itemsWithoutName.length > 0) {
			showError(formatItemsWithoutNameError(itemsWithoutName))
			return
		}

		// Snapshot the grand total EXACTLY as the cashier sees/confirms it in the
		// payment dialog (cartStore.grandTotal === adjustedGrandTotal), BEFORE any
		// mutation below. adjustedGrandTotal is a computed that derives from
		// additionalDiscount — mutating additionalDiscount first (as we do next)
		// would cause promoTransactionDiscount to be subtracted twice when
		// adjustedGrandTotal.value is read afterwards, silently deflating the
		// captured "UI showed" value and producing false-positive mismatch logs.
		const uiGrandTotalAtConfirm = adjustedGrandTotal.value

		// Temporarily include promoTransactionDiscount in additionalDiscount so
		// baseSubmitInvoice sends the full invoice-level discount to the backend.
		// Item-level discounts (e.g. 3.000 pricing rule) are now correctly baked
		// into item.rate by applyDiscountsFromServer, so they don't need to be
		// in discount_amount.  Only promoTransactionDiscount (transaction-level,
		// e.g. DISKON MEMBER 1%) is NOT in item.rate and must travel as
		// additional discount_amount.
		const origAdditional = additionalDiscount.value
		additionalDiscount.value = roundCurrency(
			origAdditional + (promoTransactionDiscount.value || 0)
		)
		let result
		try {
			// Build structured list of all applied pricing rules for audit trail.
			// Format: [{rule, item_code}] — item_code blank for transaction-level.
			const auditRules = []
			const seenRules = new Set()
			// Item-level rules from cart items
			for (const item of invoiceItems.value) {
				const rulesRaw = item.pricing_rules
				if (!rulesRaw) continue
				const names = typeof rulesRaw === "string"
					? rulesRaw.split(",").map((r) => r.trim()).filter(Boolean)
					: [String(rulesRaw)]
				for (const rule of names) {
					const key = `${rule}::${item.item_code}`
					if (!seenRules.has(key)) {
						seenRules.add(key)
						auditRules.push({ rule, item_code: item.item_code || "" })
					}
				}
			}
			// Transaction-level rules from appliedOffers
			for (const offer of appliedOffers.value) {
				const rule = offer.code || offer.name
				if (!rule) continue
				const key = `${rule}::`
				if (!seenRules.has(key)) {
					seenRules.add(key)
					auditRules.push({ rule, item_code: "" })
				}
			}
			result = await baseSubmitInvoice(
				targetDoctype.value,
				deliveryDate.value,
				writeOffAmount.value,
				toRaw(loyaltyData.value),
				auditRules,
				promoTransactionDiscount.value || 0,
				uiGrandTotalAtConfirm,
			)
		} finally {
			// Always restore — even on error — so cart state is consistent
			additionalDiscount.value = origAdditional
		}
		// Reset write-off and loyalty amount after successful submission
		if (result) {
			writeOffAmount.value = 0
			loyaltyData.value = {
				redeem_loyalty_points: 0,
				loyalty_points: 0,
				loyalty_amount: 0,
				loyalty_program: null,
				loyalty_redemption_account: null,
				loyalty_redemption_cost_center: null,
			}
		}
		return result
	}

	async function createSalesOrder() {
		return await submitInvoice()
	}

	function setCustomer(selectedCustomer) {
		customer.value = selectedCustomer
	}

	function setPendingItem(item, qty = 1, mode = "uom") {
		pendingItem.value = item
		pendingItemQty.value = qty
		selectionMode.value = mode
	}

	function clearPendingItem() {
		pendingItem.value = null
		pendingItemQty.value = 1
		selectionMode.value = "uom"
	}

	// Discount & Offer Management

	/** A discount object that is a POS Coupon (not the manual discount or a compliment). */
	function isPosCoupon(discount) {
		return (
			!!discount &&
			!discount.is_manual &&
			discount.code !== "MANUAL" &&
			discount.code !== "COMPLIMENT"
		)
	}

	/**
	 * Work out each stacked coupon's discount, in the order they were applied:
	 * every coupon takes from what the coupons before it left of the subtotal
	 * (10% + 10% on 100.000 = 10.000 + 9.000), within its own Maximum Discount.
	 */
	function computeCouponAmounts(coupons, base) {
		let remaining = Math.max(0, Number(base) || 0)
		return coupons.map((coupon) => {
			let amount =
				coupon.type === "Percentage"
					? (remaining * (Number(coupon.percentage) || 0)) / 100
					: Number(coupon.value) || 0
			const max = Number(coupon.max_amount) || 0
			if (max > 0) amount = Math.min(amount, max)
			amount = roundCurrency(Math.max(0, Math.min(amount, remaining)))
			remaining = roundCurrency(remaining - amount)
			return { ...coupon, amount }
		})
	}

	const couponDiscountAmount = computed(() =>
		roundCurrency(appliedCoupons.value.reduce((sum, c) => sum + (Number(c.amount) || 0), 0)),
	)

	/**
	 * Recalculate the stacked coupons against the current subtotal and move
	 * the difference into additionalDiscount, leaving the manual discount and
	 * compliment parts of it alone. A coupon whose minimum purchase the cart
	 * no longer meets is taken off.
	 */
	function refreshCouponDiscounts() {
		const before = couponDiscountAmount.value
		const base = subtotal.value || 0
		const kept = appliedCoupons.value.filter((c) => {
			const min = Number(c.min_amount) || 0
			if (min > 0 && base < min) {
				showWarning(__("Kupon {0} dilepas: belanja di bawah minimum", [c.code]))
				return false
			}
			return true
		})
		appliedCoupons.value = computeCouponAmounts(kept, base)
		const delta = couponDiscountAmount.value - before
		if (delta !== 0) {
			additionalDiscount.value = roundCurrency(
				Math.min(Math.max(0, (additionalDiscount.value || 0) + delta), base),
			)
		}
		rebuildIncrementalCache()
	}

	/** Add a validated POS Coupon on top of those already applied. */
	function addCoupon(discount) {
		const code = String(discount.code || "").toUpperCase()
		if (!code) return false
		if (appliedCoupons.value.some((c) => c.code === code)) {
			showWarning(__("Kupon {0} sudah dipakai di transaksi ini", [code]))
			return false
		}
		const coupon = discount.coupon || {}
		appliedCoupons.value = [
			...appliedCoupons.value,
			{
				code,
				name: discount.name || code,
				type: discount.type || coupon.discount_type,
				percentage: Number(discount.percentage ?? coupon.discount_percentage) || 0,
				value: Number(coupon.discount_amount) || 0,
				max_amount: Number(coupon.max_amount) || 0,
				min_amount: Number(coupon.min_amount) || 0,
				apply_on: discount.apply_on || coupon.apply_on,
				amount: 0,
			},
		]
		refreshCouponDiscounts()
		const added = appliedCoupons.value.find((c) => c.code === code)
		if (added) showSuccess(__("{0} applied successfully", [code]))
		return !!added
	}

	function removeCoupon(code) {
		appliedCoupons.value = appliedCoupons.value.filter((c) => c.code !== code)
		refreshCouponDiscounts()
	}

	/** Coupon fields for an invoice payload: every coupon plus the older single-coupon fields. */
	function couponPayload() {
		const coupons = appliedCoupons.value
		return {
			coupon_code: coupons[0]?.code || undefined,
			coupon_discount_amount: couponDiscountAmount.value || 0,
			pos_coupons: coupons.map((c) => ({ coupon_code: c.code, discount_amount: c.amount })),
		}
	}

	/**
	 * Restore coupon state from a draft. A draft saved before coupons could be
	 * stacked kept its coupon in appliedCoupon (shared with the manual discount).
	 */
	function restoreCoupons({ appliedCoupon: single, appliedCoupons: list } = {}) {
		if (Array.isArray(list) && list.length) {
			appliedCoupons.value = list
			appliedCoupon.value = isPosCoupon(single) ? null : single || null
		} else if (isPosCoupon(single)) {
			appliedCoupons.value = [
				{
					code: String(single.code || single.name).toUpperCase(),
					name: single.name,
					type: single.type,
					percentage: Number(single.percentage) || 0,
					value: Number(single.coupon?.discount_amount) || 0,
					max_amount: Number(single.coupon?.max_amount) || 0,
					min_amount: Number(single.coupon?.min_amount) || 0,
					apply_on: single.apply_on,
					amount: Number(single.amount) || 0,
				},
			]
			appliedCoupon.value = null
		} else {
			appliedCoupons.value = []
			appliedCoupon.value = single || null
		}
	}

	function applyDiscountToCart(discount) {
		if (isPosCoupon(discount)) {
			addCoupon(discount)
			return
		}

		const isCompliment = discount.code === "COMPLIMENT"
		const amount = calculateDiscountAmount(discount, subtotal.value)

		if (isCompliment) {
			complimentDiscountAmount.value = amount
			appliedCompliment.value = discount
		} else {
			manualDiscountAmount.value = amount
			appliedCoupon.value = discount
		}

		// Stack the manual discount, compliment and coupons
		const combined =
			manualDiscountAmount.value + complimentDiscountAmount.value + couponDiscountAmount.value
		additionalDiscount.value = Math.min(combined, subtotal.value)
		rebuildIncrementalCache()

		showSuccess(__("{0} applied successfully", [discount.name]))
	}

	function removeDiscountFromCart() {
		suppressOfferReapply.value = true
		appliedOffers.value = []
		additionalDiscount.value = 0
		manualDiscountAmount.value = 0
		complimentDiscountAmount.value = 0
		promoTransactionDiscount.value = 0
		appliedCoupon.value = null
		appliedCoupons.value = []
		appliedCompliment.value = null
		rebuildIncrementalCache()
		showSuccess(__("Discount has been removed from cart"))
	}

	// A percentage coupon follows the cart: re-price the stacked coupons
	// whenever the subtotal changes (items added, removed, promos re-applied).
	watch(subtotal, () => {
		if (appliedCoupons.value.length) refreshCouponDiscounts()
	})

	function buildOfferEvaluationPayload(currentProfile) {
		// Use toRaw() to ensure we get current, non-reactive values (prevents stale cached quantities)
		const rawItems = toRaw(invoiceItems.value).filter(i => !i.is_free_item)

		return {
			doctype: "Sales Invoice",
			pos_profile: posProfile.value,
			customer:
				customer.value?.name || customer.value || currentProfile?.customer,
			// customer_name carries the human-readable name alongside the link key.
			// Critically needed when customer is an offline-only temp record (OFL-CUST-*)
			// so the backend can create a properly named Customer fallback during sync.
			customer_name: customer.value?.customer_name || null,
			company: currentProfile?.company,
			selling_price_list: currentProfile?.selling_price_list,
			currency: currentProfile?.currency,
			discount_amount: additionalDiscount.value || 0,
			coupon_code: appliedCoupons.value[0]?.code || "",
			// Offers are always evaluated on the list price: a margin a rule
			// already added to the cart price is taken off again here, so the
			// server never adds it on top of itself.
			items: rawItems.map((item) => ({
				item_code: item.item_code,
				item_name: item.item_name,
				qty: item.quantity,
				rate: item.margin_amount ? listPriceOf(item) : item.rate,
				uom: item.uom,
				warehouse: item.warehouse,
				conversion_factor: item.conversion_factor || 1,
				price_list_rate: item.margin_amount
					? listPriceOf(item)
					: item.price_list_rate || item.rate,
				discount_percentage: item.discount_percentage || 0,
				discount_amount: item.discount_amount || 0,
			})),
		}
	}

	/**
	 * Check if pricing_rules has a value (handles string or array).
	 */
	function hasPricingRules(value) {
		if (!value) return false
		if (Array.isArray(value)) return value.length > 0
		return typeof value === "string" && value.trim().length > 0
	}

	/**
	 * A Pricing Rule margin raises an item's unit price. The cart keeps the
	 * raised price in price_list_rate / rate — every total, the receipt and the
	 * submitted invoice price off those — and records how much of it is margin
	 * in margin_amount (per unit), so the list price can always be recovered.
	 */
	function listPriceOf(item) {
		const price = Number.parseFloat(item.price_list_rate || item.rate) || 0
		return roundCurrency(price - (Number.parseFloat(item.margin_amount) || 0))
	}

	/**
	 * Set the per-unit margin on a cart item (0 removes it), repricing the item
	 * from its list price.
	 */
	function setItemMargin(item, marginPerUnit) {
		const margin = Math.max(0, Number.parseFloat(marginPerUnit) || 0)
		if (!margin && !item.margin_amount) return
		const listPrice = listPriceOf(item)
		const price = roundCurrency(listPrice + margin)
		item.margin_amount = roundCurrency(price - listPrice)
		item.price_list_rate = price
		item.rate = price
	}

	/**
	 * Per-unit margin an offer adds to a list price (offline calculation;
	 * the server works it out the same way in apply_offers).
	 */
	function offerMarginPerUnit(offer, listPrice) {
		if (offer.apply_on === "Transaction") return 0
		const value = Number.parseFloat(offer.margin_rate_or_amount) || 0
		if (value <= 0) return 0
		if (offer.margin_type === "Percentage") return (listPrice * value) / 100
		if (offer.margin_type === "Amount") return value
		return 0
	}

	/**
	 * Sync discounts from server response to cart items.
	 * Server returns items in same order as sent (handles duplicate SKUs).
	 */
	function applyDiscountsFromServer(serverItems) {
		if (!Array.isArray(serverItems)) return false

		let hasDiscounts = false

		// serverItems mirrors buildOfferEvaluationPayload(), which excludes free
		// rows — so align by position among non-free rows only. Indexing by the
		// full cart position shifted every row after a free item and applied the
		// wrong row's discount to the wrong item.
		let serverIndex = 0
		invoiceItems.value.forEach((item) => {
			if (item.is_free_item) return
			const serverItem = serverItems[serverIndex++] || {}
			const discountPct = Number.parseFloat(serverItem.discount_percentage) || 0
			const discountAmt = Number.parseFloat(serverItem.discount_amount) || 0

			// Rule margin: raise (or restore) the unit price before the discount
			// below is taken from it.
			setItemMargin(item, serverItem.margin_amount)

			// Only update if server applied a pricing rule or discount
			if (
				hasPricingRules(serverItem.pricing_rules) ||
				discountPct > 0 ||
				discountAmt > 0
			) {
				item.discount_percentage = discountPct
				item.discount_amount = discountAmt
				item.pricing_rules = serverItem.pricing_rules
				hasDiscounts = discountPct > 0 || discountAmt > 0

				// Update item.rate to the DISCOUNTED rate so ERPNext computes
				// net_total correctly from rate × qty (not from price_list_rate).
				// Without this, item.rate stays at full price and the item-level
				// discount is lost in the submitted invoice.
				//
				// Prefer discount_amount (a LINE TOTAL) over discount_percentage when both
				// are present: when apply_offers stacks multiple pricing rules on one item,
				// discount_amount always reflects the combined total, but discount_percentage
				// can lag behind at an earlier rule's value (see apply_offers backend) — using
				// amount first avoids pricing off that stale, smaller percentage.
				const plr = item.price_list_rate || item.rate
				if (discountAmt > 0) {
					// apply_offers returns discount_amount as a LINE TOTAL (price_list_rate × qty × pct).
					// Divide by qty to get per-unit discount before computing item.rate.
					const qty = item.quantity || item.qty || 1
					item.rate = roundCurrency(Math.max(0, plr - discountAmt / qty))
				} else if (discountPct > 0) {
					item.rate = roundCurrency(plr * (1 - discountPct / 100))
				}
			}
			// Otherwise preserve existing manual discount

			recalculateItem(item)
		})

		rebuildIncrementalCache()
		return hasDiscounts
	}

	/**
	 * Parses the backend offer response and applies free item quantities to cart items
	 *
	 * @param {Array} freeItems - Array of free items from backend (e.g., [{item_code, qty, uom}])
	 * @returns {void}
	 *
	 * @example
	 * // Backend returns: [{ item_code: "SKU001", qty: 1, uom: "Nos" }]
	 * // Cart has: [{ item_code: "SKU001", quantity: 2, uom: "Nos" }]
	 * // Result: Cart item gets free_qty = 1 (shown as "2 items + 1 FREE")
	 */
	function processFreeItems(freeItems) {
		// Keep track of existing free items to detect newly added ones
		const existingFreeItems = invoiceItems.value.filter(item => item.is_free_item)
		const existingFreeItemCodes = existingFreeItems.map(item => item.item_code)
		
		// First, remove any previously added "is_free_item" from the cart
		// We filter them out completely instead of just resetting
		invoiceItems.value = invoiceItems.value.filter(item => !item.is_free_item)

		// Reset free_qty for existing normal items
		invoiceItems.value.forEach((item) => {
			item.free_qty = 0
		})

		// Early return if no free items
		if (!Array.isArray(freeItems) || freeItems.length === 0) {
			return
		}

		// Deduplicate free items by (item_code, uom) — multiple pricing rules may
		// each return the same free item; show it once (first occurrence wins)
		const seenFreeKeys = new Set()
		const dedupedFreeItems = []
		for (const fi of freeItems) {
			const key = fi.item_code + ":" + (fi.uom || fi.stock_uom || "")
			if (!seenFreeKeys.has(key)) {
				seenFreeKeys.add(key)
				dedupedFreeItems.push(fi)
			}
		}

		let newlyAddedFreeItems = []

		// Match free items to cart items and set free_qty OR add as new item
		for (const freeItem of dedupedFreeItems) {
			const freeQty = Number.parseFloat(freeItem.qty) || 0
			if (freeQty <= 0) continue

			// Find matching cart item by item_code and uom (that is NOT a free item line).
			// A free item returned without a uom matches on item_code alone — otherwise
			// it became a second, separate row of the same item.
			const freeUom = freeItem.uom || freeItem.stock_uom
			const sameCodeItems = invoiceItems.value.filter(
				(item) => !item.is_free_item && item.item_code === freeItem.item_code,
			)
			const cartItem = sameCodeItems.find(
				(item) => !freeUom || (item.uom || item.stock_uom) === freeUom,
			)

			if (cartItem) {
				// Same-item BOGO: just increment free_qty badge
				cartItem.free_qty = (cartItem.free_qty || 0) + freeQty
			} else {
				// Different-item BOGO (or item not in cart): add to cart as a free item line.
				// The backend doesn't always send item_name for free items; borrow it
				// from a cart row of the same item so the line can be submitted.
				const itemName = freeItem.item_name || sameCodeItems[0]?.item_name
				if (!freeItem.item_code || !itemName) {
					console.warn("Skipping free item without item_code/item_name", freeItem)
					continue
				}
				const newFreeItem = {
					...freeItem,
					item_name: itemName,
					is_free_item: true,
					quantity: freeQty,
					rate: 0,
					price_list_rate: freeItem.rate || 0, // Fallback if rate is missing
					discount_percentage: 100,
					discount_amount: (freeItem.rate || 0) * freeQty,
					amount: 0,
					tax_amount: 0,
				}
				
				// Push to cart
				invoiceItems.value.push(newFreeItem)
				
				// Track if this is a newly added free item to notify user later
				if (!existingFreeItemCodes.includes(freeItem.item_code)) {
					newlyAddedFreeItems.push(freeItem)
				}
			}
		}
		
		// Ensure cache is rebuilt to reflect new free items
		rebuildIncrementalCache()
		
		// Notify user about new free items
		if (newlyAddedFreeItems.length > 0) {
			const itemNames = newlyAddedFreeItems.map(item => item.item_name || item.item_code).join(", ")
			showSuccess(__("Free item added: " + itemNames))
		}
	}

	/**
	 * Extracts and normalizes the offer response from backend
	 *
	 * @param {Object} response - Raw API response from backend
	 * @returns {Object} Normalized response with items, freeItems, and appliedRules
	 *
	 * IMPORTANT: No fallback for appliedRules - we trust the backend's response.
	 * If backend returns empty applied_pricing_rules, it means NO offers were applied.
	 * Previously we had a fallback that caused false "applied" status.
	 */
	function parseOfferResponse(response) {
		const payload = response?.message || response || {}

		return {
			items: Array.isArray(payload.items) ? payload.items : [],
			freeItems: Array.isArray(payload.free_items) ? payload.free_items : [],
			// CRITICAL: Only trust explicitly returned rules - NO FALLBACK
			// If backend doesn't return applied_pricing_rules, NO offers were applied
			appliedRules: Array.isArray(payload.applied_pricing_rules)
				? payload.applied_pricing_rules
				: [],
			// Transaction-level pricing rules return a separate discount amount
			// (not per-item) so ERPNext can apply it at validate time without double-discount
			transactionDiscountAmount: Math.round(Number.parseFloat(payload.transaction_discount_amount) || 0),
		}
	}

	function getAppliedOfferCodes() {
		return appliedOffers.value.map((entry) => entry.code)
	}

	function filterActiveOffers(appliedRuleNames = []) {
		if (!Array.isArray(appliedRuleNames) || appliedRuleNames.length === 0) {
			appliedOffers.value = []
			promoTransactionDiscount.value = 0
			return
		}

		appliedOffers.value = appliedOffers.value.filter((entry) =>
			appliedRuleNames.includes(entry.code),
		)
	}

	async function applyOffer(offer, currentProfile, offersDialogRef = null) {
		if (!offer) {
			console.error("No offer provided")
			offersDialogRef?.resetApplyingState()
			return false
		}

		const offerCode = offer.name
		const existingCodes = getAppliedOfferCodes()
		const alreadyApplied = existingCodes.includes(offerCode)

		if (alreadyApplied) {
			return await removeOffer(offerCode, currentProfile, offersDialogRef)
		}

		if (!posProfile.value || invoiceItems.value.length === 0) {
			showWarning(__("Tambahkan item ke keranjang sebelum memakai promo."))
			offersDialogRef?.resetApplyingState()
			return false
		}

		// Genuinely offline: compute client-side immediately, no point
		// attempting a network call at all (see applyOfferOffline above).
		if (offlineState.isOffline) {
			const applied = applyOfferOffline(offer)
			offersDialogRef?.resetApplyingState()
			return applied
		}

		// Cancel any pending auto-processing since user is manually applying
		debouncedProcessOffers.cancel()
		offerQueue.cancel()

		let result = false

		await offerQueue.enqueue(async (signal) => {
			// Check if operation was cancelled
			if (signal?.aborted) return

			try {
				offerProcessingState.value.isProcessing = true
				offerProcessingState.value.error = null

				const invoiceData = buildOfferEvaluationPayload(currentProfile)
				const offerNames = [...new Set([...existingCodes, offerCode])]

				const response = await applyOffersResource.submit({
					invoice_data: invoiceData,
					selected_offers: offerNames,
				})

				// Check if cancelled during API call
				if (signal?.aborted) return

				const {
					items: responseItems,
					freeItems,
					appliedRules,
					transactionDiscountAmount: tda,
				} = parseOfferResponse(response)

				suppressOfferReapply.value = true
				applyDiscountsFromServer(responseItems)
				processFreeItems(freeItems)
				filterActiveOffers(appliedRules)
				promoTransactionDiscount.value = tda > 0 ? tda : 0
				rebuildIncrementalCache()

				const offerApplied = appliedRules.includes(offerCode)

				if (!offerApplied) {
					// No new offer applied - restore previous state without new offer
					if (existingCodes.length) {
						try {
							const rollbackResponse = await applyOffersResource.submit({
								invoice_data: invoiceData,
								selected_offers: existingCodes,
							})
							const {
								items: rollbackItems,
								freeItems: rollbackFreeItems,
								appliedRules: rollbackRules,
								transactionDiscountAmount: rollbackTda,
							} = parseOfferResponse(rollbackResponse)

							applyDiscountsFromServer(rollbackItems)
							processFreeItems(rollbackFreeItems)
							filterActiveOffers(rollbackRules)
							promoTransactionDiscount.value = rollbackTda > 0 ? rollbackTda : 0
							rebuildIncrementalCache()
						} catch (rollbackError) {
							console.error("Error rolling back offers:", rollbackError)
						}
					}

					showWarning(
						__("Keranjang belum memenuhi syarat promo ini."),
					)
					offersDialogRef?.resetApplyingState()
					result = false
					return
				}

				const offerRuleCodes = appliedRules.includes(offerCode)
					? appliedRules.filter((ruleName) => ruleName === offerCode)
					: [offerCode]

				const updatedEntries = appliedOffers.value.filter(
					(entry) => entry.code !== offerCode,
				)
				updatedEntries.push({
					name: offer.title || offer.name,
					code: offerCode,
					offer, // Store full offer object for validation
					source: "manual",
					applied: true,
					rules: offerRuleCodes,
					// Store constraints for quick validation
					min_qty: offer.min_qty,
					max_qty: offer.max_qty,
					min_amt: offer.min_amt,
					max_amt: offer.max_amt,
				})
				appliedOffers.value = updatedEntries

				offerProcessingState.value.lastProcessedAt = Date.now()

				// Wait for Vue reactivity to propagate before showing toast
				await nextTick()

				showSuccess(__("{0} applied successfully", [offer.title || offer.name]))
				result = true
			} catch (error) {
				if (signal?.aborted) return
				console.error("Error applying offer, falling back to offline computation:", error)
				offerProcessingState.value.error = error.message
				// The online attempt failed to even reach the server (network
				// error/timeout/502/503) rather than a legitimate server-side
				// rejection — fall back to the same client-side computation
				// used when genuinely offline, instead of just giving up. This
				// is what makes manual apply resilient to a flaky connection,
				// not only a fully-detected-offline one.
				try {
					result = applyOfferOffline(offer)
					if (!result) {
						showError(__("Gagal memakai promo. Silakan coba lagi."))
					}
				} catch (fallbackError) {
					console.error("Offline fallback for applyOffer also failed:", fallbackError)
					showError(__("Gagal memakai promo. Silakan coba lagi."))
					result = false
				}
				offersDialogRef?.resetApplyingState()
			} finally {
				offerProcessingState.value.isProcessing = false
			}
		})

		return result
	}

	async function removeOffer(
		offer,
		currentProfile = null,
		offersDialogRef = null,
	) {
		const offerCode =
			typeof offer === "string" ? offer : offer?.name || offer?.code

		// Cancel any pending auto-processing
		debouncedProcessOffers.cancel()

		if (!offerCode) {
			// Remove all offers - immediate operation, no queue needed
			offerQueue.cancel()
			suppressOfferReapply.value = true
			appliedOffers.value = []
			processFreeItems([]) // Remove all free items
			removeDiscount()
			await nextTick()
			showSuccess(__("Offer has been removed from cart"))
			offersDialogRef?.resetApplyingState()
			return true
		}

		const remainingOffers = appliedOffers.value.filter(
			(entry) => entry.code !== offerCode,
		)
		const remainingCodes = remainingOffers.map((entry) => entry.code)

		if (remainingCodes.length === 0) {
			// All offers removed - immediate operation
			offerQueue.cancel()
			suppressOfferReapply.value = true
			appliedOffers.value = []
			processFreeItems([]) // Remove all free items
			removeDiscount()
			await nextTick()
			showSuccess(__("Offer has been removed from cart"))
			offersDialogRef?.resetApplyingState()
			return true
		}

		let result = false

		await offerQueue.enqueue(async (signal) => {
			if (signal?.aborted) return

			try {
				offerProcessingState.value.isProcessing = true
				offerProcessingState.value.error = null

				const invoiceData = buildOfferEvaluationPayload(currentProfile)

				const response = await applyOffersResource.submit({
					invoice_data: invoiceData,
					selected_offers: remainingCodes,
				})

				if (signal?.aborted) return

				const {
					items: responseItems,
					freeItems,
					appliedRules,
				} = parseOfferResponse(response)

				suppressOfferReapply.value = true
				applyDiscountsFromServer(responseItems)
				processFreeItems(freeItems)
				filterActiveOffers(appliedRules)

				appliedOffers.value = appliedOffers.value.filter((entry) =>
					remainingCodes.includes(entry.code),
				)

				offerProcessingState.value.lastProcessedAt = Date.now()

				await nextTick()
				showSuccess(__("Offer has been removed from cart"))
				offersDialogRef?.resetApplyingState()
				result = true
			} catch (error) {
				if (signal?.aborted) return
				console.error("Error removing offer:", error)
				offerProcessingState.value.error = error.message
				showError(__("Gagal memperbarui keranjang setelah promo dihapus."))
				offersDialogRef?.resetApplyingState()
				result = false
			} finally {
				offerProcessingState.value.isProcessing = false
			}
		})

		return result
	}

	/**
	 * Validates applied offers and removes invalid ones when cart changes
	 * This function is called automatically when items are added/removed or quantities change
	 * @param {Object} currentProfile - Current POS profile
	 * @param {AbortSignal} signal - Optional abort signal for cancellation
	 */
	/**
	 * Validates applied offers and removes invalid ones when cart changes.
	 * This function is called from processOffersInternal - it does NOT manage
	 * suppressOfferReapply flag (that's handled by the caller).
	 * @param {Object} currentProfile - Current POS profile
	 * @param {AbortSignal} signal - Optional abort signal for cancellation
	 * @returns {boolean} True if any offers were removed
	 */
	async function reapplyOffer(currentProfile, signal = null) {
		// Clear offers if cart is empty
		if (invoiceItems.value.length === 0 && appliedOffers.value.length) {
			appliedOffers.value = []
			processFreeItems([]) // Remove all free items when cart is empty
			return true
		}

		// Only validate if there are applied offers
		if (appliedOffers.value.length === 0 || invoiceItems.value.length === 0) {
			return false
		}

		// Check if operation was cancelled
		if (signal?.aborted) return false

		try {
			// Build current cart snapshot for validation
			const cartSnapshot = buildCartSnapshot()

			// Check each applied offer against current cart state
			const invalidOffers = []
			for (const appliedOffer of appliedOffers.value) {
				const offer = appliedOffer.offer
				if (!offer) continue

				// Use offersStore to check eligibility
				offersStore.updateCartSnapshot(cartSnapshot)
				const { eligible, reason } = offersStore.checkOfferEligibility(offer)

				if (!eligible) {
					invalidOffers.push({
						...appliedOffer,
						reason,
					})
				}
			}

			// Check for cancellation
			if (signal?.aborted) return false

			// If any offers are invalid, remove them and reapply remaining
			if (invalidOffers.length > 0) {
				const validOfferCodes = appliedOffers.value
					.filter((o) => !invalidOffers.find((inv) => inv.code === o.code))
					.map((o) => o.code)

				if (validOfferCodes.length === 0) {
					// All offers invalid - clear everything
					appliedOffers.value = []
					promoTransactionDiscount.value = 0
					processFreeItems([])

					// Reset all item rates to original (remove discounts)
					invoiceItems.value.forEach((item) => {
						if (item.pricing_rules && item.pricing_rules.length > 0) {
							item.discount_percentage = 0
							item.discount_amount = 0
							item.pricing_rules = []
							setItemMargin(item, 0)
							recalculateItem(item)
						}
					})
					rebuildIncrementalCache()
				} else {
					// Reapply only valid offers
					const invoiceData = buildOfferEvaluationPayload(currentProfile)
					const response = await applyOffersResource.submit({
						invoice_data: invoiceData,
						selected_offers: validOfferCodes,
					})

					if (signal?.aborted) return false

					const {
						items: responseItems,
						freeItems,
						appliedRules,
						transactionDiscountAmount: reapplyTda,
					} = parseOfferResponse(response)

					applyDiscountsFromServer(responseItems)
					processFreeItems(freeItems)
					filterActiveOffers(appliedRules)

					// Sync promoTransactionDiscount with the new response.
					// filterActiveOffers() only zeroes it when ALL rules are gone;
					// if some item-level rules remain valid but the transaction-level
					// rule (e.g. DISKON MEMBER min_amt) was just removed, the old
					// promoTransactionDiscount would stick — causing stale discount display.
					promoTransactionDiscount.value = reapplyTda > 0 ? reapplyTda : 0
					rebuildIncrementalCache()

					// Update appliedOffers to only include valid ones
					appliedOffers.value = appliedOffers.value.filter((entry) =>
						appliedRules.includes(entry.code),
					)
				}

				// Wait for Vue to update before showing toast
				await nextTick()

				// Show warning about removed offers
				const offerNames = invalidOffers.map((o) => o.name).join(", ")
				showWarning(
					__("Promo dihapus: {0}. Keranjang sudah tidak memenuhi syarat.", [
						offerNames,
					]),
				)
				return true
			}
			return false
		} catch (error) {
			if (signal?.aborted) return false
			console.error("Error validating offers:", error)
			// Rethrow (see the matching comment in autoApplyEligibleOffers) so
			// callers that go through triggerOfferProcessing get its bounded
			// retry/backoff instead of giving up after one failed attempt.
			// Direct callers outside that pipeline (POSSale.vue's cart-hash/
			// customer watchers) catch this themselves.
			throw error
		}
	}

	/**
	 * Automatically applies ALL eligible offers when cart changes.
	 * This function is called from processOffersInternal - it does NOT check
	 * suppressOfferReapply flag (that's handled by the caller).
	 * @param {Object} currentProfile - Current POS profile
	 * @param {AbortSignal} signal - Optional abort signal for cancellation
	 */
	async function autoApplyEligibleOffers(currentProfile, signal = null) {
		// Skip if cart is empty or no offers available
		if (invoiceItems.value.length === 0 || !offersStore.hasFetched) {
			return
		}

		// Check for cancellation
		if (signal?.aborted) return

		try {
			// Build current cart snapshot
			const cartSnapshot = buildCartSnapshot()
			offersStore.updateCartSnapshot(cartSnapshot)

			// Get ALL eligible offers (not just auto-offers)
			const allEligibleOffers = offersStore.allEligibleOffers

			if (allEligibleOffers.length === 0) {
				return
			}

			// Find offers that are not yet applied, excluding those that require
			// manual activation (validate_applied_rule = 1)
			const appliedOfferCodes = new Set(appliedOffers.value.map((o) => o.code))
			const newOffers = allEligibleOffers.filter(
				(offer) => !appliedOfferCodes.has(offer.name) && !offer.validate_applied_rule,
			)

			const existingCodes = appliedOffers.value.map((entry) => entry.code)

			// If no new offers AND no existing offers, nothing to do
			if (newOffers.length === 0 && existingCodes.length === 0) {
				return
			}

			// If no new offers but existing ones are applied, still call the API to
			// recalculate discount amounts for the current cart (e.g. 1% of new total
			// after adding items). Without this, transaction discounts stay stale.
			if (newOffers.length === 0 && existingCodes.length > 0) {
				const invoiceData = buildOfferEvaluationPayload(currentProfile)
				if (signal?.aborted) return
				const recalcResponse = await applyOffersResource.submit({
					invoice_data: invoiceData,
					selected_offers: existingCodes,
				})
				if (signal?.aborted) return
				const {
					items: recalcItems,
					freeItems: recalcFreeItems,
					appliedRules: recalcRules,
					transactionDiscountAmount: recalcTda,
				} = parseOfferResponse(recalcResponse)
				applyDiscountsFromServer(recalcItems)
				processFreeItems(recalcFreeItems)
				filterActiveOffers(recalcRules)
				if (recalcTda > 0) {
					promoTransactionDiscount.value = recalcTda
				} else if (recalcRules.length === 0) {
					promoTransactionDiscount.value = 0
				}
				rebuildIncrementalCache()
				return
			}

			// Check for cancellation before API call
			if (signal?.aborted) return

			// Apply all new eligible offers in a single batch
			const newOfferCodes = newOffers.map((offer) => offer.name)
			const allCodes = [...existingCodes, ...newOfferCodes]

			const invoiceData = buildOfferEvaluationPayload(currentProfile)

			const response = await applyOffersResource.submit({
				invoice_data: invoiceData,
				selected_offers: allCodes,
			})

			// Check for cancellation after API call
			if (signal?.aborted) return

			const {
				items: responseItems,
				freeItems,
				appliedRules,
				transactionDiscountAmount,
			} = parseOfferResponse(response)

			applyDiscountsFromServer(responseItems)
			processFreeItems(freeItems)
			filterActiveOffers(appliedRules)

			// Apply transaction-level promo discount for UI preview
			// (ERPNext applies this at invoice validate time, so we only track it here
			// for display — it is NOT included in the submission payload)
			if (transactionDiscountAmount > 0) {
				promoTransactionDiscount.value = transactionDiscountAmount
			} else if (appliedRules.length === 0) {
				promoTransactionDiscount.value = 0
			}
			rebuildIncrementalCache()

			// Collect newly applied offers for notification
			const newlyAppliedOffers = []

			// Add newly applied offers to the list
			for (const offer of newOffers) {
				const offerCode = offer.name
				// Check if the offer was actually applied by ERPNext
				if (!appliedRules.includes(offerCode)) {
					continue
				}

				const offerRuleCodes = appliedRules.filter(
					(ruleName) => ruleName === offerCode,
				)
				appliedOffers.value.push({
					name: offer.title || offer.name,
					code: offerCode,
					offer, // Store full offer object for validation
					source: "auto",
					applied: true,
					rules: offerRuleCodes,
					min_qty: offer.min_qty,
					max_qty: offer.max_qty,
					min_amt: offer.min_amt,
					max_amt: offer.max_amt,
				})

				newlyAppliedOffers.push(offer.title || offer.name)
			}

			offerProcessingState.value.lastProcessedAt = Date.now()

			// Wait for Vue reactivity to propagate before showing toast
			// This ensures the UI reflects the discount when the toast appears
			await nextTick()

			// Show consolidated toast for all newly applied offers
			if (newlyAppliedOffers.length > 0) {
				if (newlyAppliedOffers.length === 1) {
					showSuccess(__("Offer applied: {0}", [newlyAppliedOffers[0]]))
				} else {
					showSuccess(
						__("Offers applied: {0}", [newlyAppliedOffers.join(", ")]),
					)
				}
			}
		} catch (error) {
			if (signal?.aborted) return
			console.error("Error auto-applying offers:", error)
			// Rethrow instead of swallowing here — this used to only get ONE
			// attempt (no retry) before offerProcessingState.error was set,
			// bypassing the bounded retry/backoff that triggerOfferProcessing
			// (the caller several frames up) is set up to do. Letting it
			// propagate means a transient 502 on pos_next.api.invoices.
			// apply_offers gets the same multiple-attempts-then-warn
			// treatment as every other offer-processing failure, instead of
			// giving up after a single try.
			throw error
		}
	}

	/**
	 * Apply offers when offline using cached offer data.
	 * Calculates discounts client-side based on offer rules.
	 *
	 * In offline mode, we:
	 * 1. Check eligibility using posOffers.checkOfferEligibility
	 * 2. Apply discount percentage/amount directly to cart items
	 * 3. Handle free items (product discounts) by setting free_qty
	 * 4. Mark offers as applied (with source: "offline")
	 *
	 * Supports:
	 * - Discount Percentage (e.g., 10% off)
	 * - Discount Amount (e.g., $5 off)
	 * - Free Items (e.g., Buy 2 Get 1 Free)
	 */
	/**
	 * Resolves which cart items a given offer's discount/free-item logic
	 * should act on, based on its apply_on scope. Shared by the auto-apply
	 * offline loop (applyOffersOffline) and the manual "Tap to Apply" offline
	 * path (applyOfferOffline) so both compute eligibility identically.
	 */
	function resolveEligibleItemsForOffer(offer) {
		// Free rows are never eligible: counting their qty would make
		// recursive rules multiply the free qty on top of itself.
		const purchasedItems = invoiceItems.value.filter((item) => !item.is_free_item)

		if (offer.apply_on === "Item Code") {
			const eligibleCodes = offer.eligible_items || []
			return purchasedItems.filter((item) => eligibleCodes.includes(item.item_code))
		}
		if (offer.apply_on === "Item Group") {
			const eligibleGroups = offer.eligible_item_groups || []
			return purchasedItems.filter((item) => eligibleGroups.includes(item.item_group))
		}
		if (offer.apply_on === "Brand") {
			const eligibleBrands = offer.eligible_brands || []
			return purchasedItems.filter((item) => eligibleBrands.includes(item.brand))
		}
		if (offer.apply_on === "Transaction") {
			return purchasedItems
		}
		return []
	}

	/**
	 * Client-side computation for a SINGLE offer — the manual "Tap to Apply"
	 * counterpart to applyOffersOffline() (which only ever handles
	 * auto-apply offers). Used both when genuinely offline and as a fallback
	 * when the online apply_offers call fails (see applyOffer's catch block)
	 * — previously manual apply had NO offline path at all, so a "Tap to
	 * Apply" offer (e.g. a member discount) always failed outright whenever
	 * the server couldn't be reached, unlike auto-apply offers.
	 */
	function applyOfferOffline(offer) {
		const isProductDiscount = offer.offer === "Give Product"
		const eligibleItems = resolveEligibleItemsForOffer(offer)

		if (eligibleItems.length === 0) {
			showWarning(__("Keranjang belum memenuhi syarat promo ini."))
			return false
		}

		const applied = isProductDiscount
			? applyOfflineFreeItem(offer, eligibleItems)
			: applyOfflinePriceDiscount(offer, eligibleItems)

		if (!applied) {
			showWarning(__("Keranjang belum memenuhi syarat promo ini."))
			return false
		}

		appliedOffers.value = appliedOffers.value.filter((entry) => entry.code !== offer.name)
		appliedOffers.value.push({
			name: offer.title || offer.name,
			code: offer.name,
			offer,
			source: "offline",
			applied: true,
			rules: [offer.name],
			min_qty: offer.min_qty,
			max_qty: offer.max_qty,
			min_amt: offer.min_amt,
			max_amt: offer.max_amt,
		})
		rebuildIncrementalCache()
		showSuccess(__("Offline: {0} applied", [offer.title || offer.name]))
		return true
	}

	function applyOffersOffline() {
		// Skip if cart is empty or no offers available
		if (invoiceItems.value.length === 0 || !offersStore.hasFetched) {
			return
		}

		// Verify we're actually offline
		if (!offlineState.isOffline) {
			return // Use online mode instead
		}

		try {
			// Build current cart snapshot
			const cartSnapshot = buildCartSnapshot()
			offersStore.updateCartSnapshot(cartSnapshot)

			// Get eligible auto offers
			const eligibleOffers = offersStore.autoEligibleOffers

			if (eligibleOffers.length === 0) {
				return
			}

			// Find new offers to apply (both price and product discounts)
			const appliedOfferCodes = new Set(appliedOffers.value.map((o) => o.code))
			const newOffers = eligibleOffers.filter(
				(offer) => !appliedOfferCodes.has(offer.name),
			)

			if (newOffers.length === 0) {
				return
			}

			const newlyAppliedOffers = []

			for (const offer of newOffers) {
				// Determine offer type: "Item Price" (discount) or "Give Product" (free item)
				const isProductDiscount = offer.offer === "Give Product"
				const eligibleItems = resolveEligibleItemsForOffer(offer)

				if (eligibleItems.length === 0) continue

				let offerApplied = false

				if (isProductDiscount) {
					// === PRODUCT DISCOUNT (FREE ITEMS) ===
					offerApplied = applyOfflineFreeItem(offer, eligibleItems)
				} else {
					// === PRICE DISCOUNT ===
					offerApplied = applyOfflinePriceDiscount(offer, eligibleItems)
				}

				if (offerApplied) {
					// Mark offer as applied
					appliedOffers.value.push({
						name: offer.title || offer.name,
						code: offer.name,
						offer,
						source: "offline",
						applied: true,
						rules: [offer.name],
						min_qty: offer.min_qty,
						max_qty: offer.max_qty,
						min_amt: offer.min_amt,
						max_amt: offer.max_amt,
					})

					newlyAppliedOffers.push(offer.title || offer.name)
				}
			}

			// Rebuild cache after bulk changes
			if (newlyAppliedOffers.length > 0) {
				rebuildIncrementalCache()
				showSuccess(__("Offline: {0} applied", [newlyAppliedOffers.join(", ")]))
			}
		} catch (error) {
			console.error("Error applying offers offline:", error)
		}
	}

	/**
	 * Re-validate already-applied offers against the current cart/customer when
	 * offline (e.g. customer changed from a Member group to a non-Member one).
	 *
	 * applyOffersOffline() only ever ADDS newly-eligible offers — it never removes
	 * ones that stopped qualifying, because eligibility is only checked against
	 * offers not yet in appliedOffers. Online mode handles removal via
	 * reapplyOffer(), but that function calls the server (applyOffersResource),
	 * which isn't available offline. This is the offline-safe equivalent: it uses
	 * the same client-side offersStore.checkOfferEligibility() used to apply
	 * offers in the first place, so it requires no network access.
	 *
	 * @returns {boolean} True if any offer was removed (caller can skip the
	 *   subsequent "apply newly eligible offers" pass since this already re-derives them)
	 */
	function validateOffersOffline() {
		if (appliedOffers.value.length === 0) return false

		const cartSnapshot = buildCartSnapshot()
		offersStore.updateCartSnapshot(cartSnapshot)

		const invalidOffers = []
		for (const appliedOffer of appliedOffers.value) {
			const offer = appliedOffer.offer
			if (!offer) continue
			const { eligible, reason } = offersStore.checkOfferEligibility(offer)
			if (!eligible) {
				invalidOffers.push({ ...appliedOffer, reason })
			}
		}

		if (invalidOffers.length === 0) return false

		// Reset every item touched by an offline-applied promo back to its
		// original price, then let applyOffersOffline() re-derive — from
		// scratch — which offers (if any) are still eligible and reapply
		// only those. This avoids partial-state bugs from selectively
		// un-applying individual offers.
		appliedOffers.value = []
		promoTransactionDiscount.value = 0
		processFreeItems([])
		invoiceItems.value.forEach((item) => {
			if (hasPricingRules(item.pricing_rules)) {
				item.discount_percentage = 0
				item.discount_amount = 0
				item.pricing_rules = []
				setItemMargin(item, 0)
				item.rate = item.price_list_rate || item.rate
				recalculateItem(item)
			}
		})
		rebuildIncrementalCache()

		applyOffersOffline()

		const offerNames = invalidOffers.map((o) => o.name || o.code).join(", ")
		showWarning(
			__("Promo dihapus: {0}. Keranjang sudah tidak memenuhi syarat.", [offerNames]),
		)

		return true
	}

	/**
	 * Apply price discount (percentage or amount) to eligible items offline
	 * @param {Object} offer - The offer to apply
	 * @param {Array} eligibleItems - Items eligible for the discount
	 * @returns {boolean} True if discount was applied
	 */
	function applyOfflinePriceDiscount(offer, eligibleItems) {
		const discountType = offer.discount_type || offer.rate_or_discount
		const discountPercentage = Number.parseFloat(offer.discount_percentage) || 0
		const discountAmount = Number.parseFloat(offer.discount_amount) || 0
		const rate = Number.parseFloat(offer.rate) || 0

		let applied = false

		// A Transaction-level fixed amount is granted once per cart, not once per
		// line: put it on the single largest line instead of every eligible item.
		if (
			offer.apply_on === "Transaction" &&
			discountType === "Discount Amount" &&
			discountAmount > 0
		) {
			const lineBase = (item) =>
				(Number.parseFloat(item.price_list_rate || item.rate) || 0) *
				(Number.parseFloat(item.quantity ?? item.qty) || 0)
			const target = eligibleItems
				.filter((item) => !(item.pricing_rules && item.pricing_rules.length > 0))
				.sort((a, b) => lineBase(b) - lineBase(a))[0]
			if (!target || lineBase(target) <= 0) return false
			target.discount_percentage = 0
			target.discount_amount = Math.min(discountAmount, lineBase(target))
			target.pricing_rules = [offer.name]
			recalculateItem(target)
			return true
		}

		if (offer.apply_on !== "Transaction") {
			return applyOfflineItemPriceRule(offer, eligibleItems)
		}

		for (const item of eligibleItems) {
			// Only apply if no existing pricing rule
			if (item.pricing_rules && item.pricing_rules.length > 0) continue

			if (discountType === "Discount Percentage" && discountPercentage > 0) {
				item.discount_percentage = discountPercentage
				item.pricing_rules = [offer.name]
				recalculateItem(item)
				applied = true
			} else if (discountType === "Discount Amount" && discountAmount > 0) {
				// Apply fixed discount amount
				item.discount_amount = discountAmount
				item.pricing_rules = [offer.name]
				recalculateItem(item)
				applied = true
			} else if (discountType === "Rate" && rate > 0) {
				// Apply fixed rate (override price)
				item.rate = rate
				item.pricing_rules = [offer.name]
				recalculateItem(item)
				applied = true
			}
		}

		return applied
	}

	function pricingRulesOf(item) {
		const raw = item.pricing_rules
		if (!raw) return []
		if (Array.isArray(raw)) return raw.map((r) => String(r).trim()).filter(Boolean)
		return String(raw).split(",").map((r) => r.trim()).filter(Boolean)
	}

	function offerPriority(name) {
		const offer = (offersStore.availableOffers || []).find((o) => o.name === name)
		return Number.parseInt(offer?.priority) || 0
	}

	/**
	 * Item-level promo, offline. Promos that overlap on one item follow the same
	 * store policy as the server's apply_offers (_resolve_item_price_rules), so
	 * the cashier sees the same price online and offline:
	 * - none of them has a priority -> they all apply (stack);
	 * - otherwise only the highest priority applies (equal top priorities stack).
	 * The line is capped at its own value: a stack can make an item free, never
	 * negative. Discounts are kept as a line-total discount_amount (a fixed
	 * amount is per unit, x qty — as ERPNext and apply_offers do).
	 */
	function applyOfflineItemPriceRule(offer, eligibleItems) {
		const discountType = offer.discount_type || offer.rate_or_discount
		const pct = Number.parseFloat(offer.discount_percentage) || 0
		const amt = Number.parseFloat(offer.discount_amount) || 0
		const fixedRate = Number.parseFloat(offer.rate) || 0
		const priority = Number.parseInt(offer.priority) || 0

		const hasDiscount =
			(discountType === "Discount Percentage" && pct > 0) ||
			(discountType === "Discount Amount" && amt > 0) ||
			(discountType === "Rate" && fixedRate > 0)

		let applied = false
		for (const item of eligibleItems) {
			const qty = Number.parseFloat(item.quantity ?? item.qty) || 0
			if (qty <= 0 || listPriceOf(item) <= 0) continue

			// The offer's margin raises the unit price; its discount is then
			// taken from the raised price (as ERPNext and apply_offers do).
			const margin = offerMarginPerUnit(offer, listPriceOf(item))
			if (!hasDiscount && margin <= 0) continue

			let rules = pricingRulesOf(item)
			if (rules.includes(offer.name)) continue
			let current = rules.length ? Number.parseFloat(item.discount_amount) || 0 : 0
			let currentMargin = rules.length ? Number.parseFloat(item.margin_amount) || 0 : 0
			if (rules.length) {
				const existingTop = Math.max(...rules.map(offerPriority))
				if (priority < existingTop) continue
				if (priority > existingTop) {
					// A higher priority replaces what was there.
					rules = []
					current = 0
					currentMargin = 0
				}
			}

			if (margin > 0 || currentMargin !== (Number.parseFloat(item.margin_amount) || 0)) {
				setItemMargin(item, currentMargin + margin)
			}
			const plr = Number.parseFloat(item.price_list_rate || item.rate) || 0
			const base = roundCurrency(plr * qty)

			let line = 0
			if (discountType === "Discount Percentage" && pct > 0) line = (base * pct) / 100
			else if (discountType === "Discount Amount" && amt > 0) line = amt * qty
			else if (discountType === "Rate" && fixedRate > 0) line = Math.max(0, (plr - fixedRate) * qty)
			if (line <= 0 && margin <= 0) continue

			item.discount_percentage = 0
			item.discount_amount = roundCurrency(Math.min(base, current + line))
			item.pricing_rules = [...rules, offer.name]
			recalculateItem(item)
			applied = true
		}
		return applied
	}

	/**
	 * Apply free item (product discount) offer offline
	 * Handles: same_item (free item = purchased item) or specific free_item
	 *
	 * Recursive logic:
	 * - recurse_for: Give free item for every N quantity
	 * - apply_recursion_over: Qty for which recursion isn't applicable
	 * - Example: recurse_for=2, apply_recursion_over=0, free_qty=1
	 *   -> For 6 items: (6-0)/2 * 1 = 3 free items
	 *
	 * @param {Object} offer - The offer to apply
	 * @param {Array} eligibleItems - Items eligible for the free item
	 * @returns {boolean} True if free item was applied
	 */
	function applyOfflineFreeItem(offer, eligibleItems) {
		const freeQty = Number.parseFloat(offer.free_qty) || 0
		const sameItem = offer.same_item === 1
		const isRecursive = offer.is_recursive === 1
		const recurseFor = Number.parseFloat(offer.recurse_for) || 0
		const applyRecursionOver =
			Number.parseFloat(offer.apply_recursion_over) || 0
		const freeItemCode = offer.free_item

		if (freeQty <= 0) return false

		let applied = false

		if (sameItem) {
			// Free item is the same as the purchased item
			// E.g., "Buy 2 Get 1 Free" - the free item is the same item
			for (const item of eligibleItems) {
				let freeItemsToGive = freeQty

				if (isRecursive && recurseFor > 0) {
					// Recursive: for every recurseFor quantity, give freeQty free
					// Formula: floor((qty - apply_recursion_over) / recurse_for) * free_qty
					// E.g., Buy 2 Get 1 Free: recurse_for=2, free_qty=1
					//   For 6 items: floor((6-0)/2) * 1 = 3 free items
					const effectiveQty = Math.max(0, item.quantity - applyRecursionOver)
					const multiplier = Math.floor(effectiveQty / recurseFor)
					freeItemsToGive = multiplier * freeQty
				} else if (!isRecursive && offer.min_qty > 0) {
					// Non-recursive: just check if min_qty is met, give freeQty once
					// E.g., Buy 2 Get 1 Free (non-recursive): for 6 items, still give 1 free
					if (item.quantity >= offer.min_qty) {
						freeItemsToGive = freeQty
					} else {
						freeItemsToGive = 0
					}
				}

				if (freeItemsToGive > 0 && (!item.free_qty || item.free_qty === 0)) {
					item.free_qty = freeItemsToGive
					item.pricing_rules = item.pricing_rules || []
					if (!item.pricing_rules.includes(offer.name)) {
						item.pricing_rules.push(offer.name)
					}
					applied = true
				}
			}
		} else if (freeItemCode) {
			// Free item is a specific different item
			// Find if the free item is already in the cart
			const freeItemInCart = invoiceItems.value.find(
				(item) => item.item_code === freeItemCode,
			)

			if (freeItemInCart) {
				// Calculate free qty (same recursive logic applies)
				let freeItemsToGive = freeQty

				if (isRecursive && recurseFor > 0) {
					// Calculate based on total eligible quantity
					const totalEligibleQty = eligibleItems.reduce(
						(sum, item) => sum + (item.quantity || 0),
						0,
					)
					const effectiveQty = Math.max(
						0,
						totalEligibleQty - applyRecursionOver,
					)
					const multiplier = Math.floor(effectiveQty / recurseFor)
					freeItemsToGive = multiplier * freeQty
				}

				// Mark existing cart item as having free quantity
				if (
					freeItemsToGive > 0 &&
					(!freeItemInCart.free_qty || freeItemInCart.free_qty === 0)
				) {
					freeItemInCart.free_qty = freeItemsToGive
					freeItemInCart.pricing_rules = freeItemInCart.pricing_rules || []
					if (!freeItemInCart.pricing_rules.includes(offer.name)) {
						freeItemInCart.pricing_rules.push(offer.name)
					}
					applied = true
				}
			}
			// Note: We don't add new items to cart offline - that would require
			// fetching item details. The free item will be added when back online.
		}

		return applied
	}

	/**
	 * Builds cart snapshot for offer validation
	 */
	function buildCartSnapshot() {
		const items = invoiceItems.value.filter(i => !i.is_free_item)
		const totalQty = items.reduce((sum, item) => sum + (item.quantity || 0), 0)
		const itemCodes = items.map((item) => item.item_code)
		const itemGroups = items.map((item) => item.item_group).filter(Boolean)
		const brands = items.map((item) => item.brand).filter(Boolean)

		// Build quantity maps for accurate offer validation
		// itemQuantities: { item_code: total_qty } - quantity per item code
		const itemQuantities = {}
		// itemGroupQuantities: { item_group: total_qty } - quantity per item group
		const itemGroupQuantities = {}
		// brandQuantities: { brand: total_qty } - quantity per brand
		const brandQuantities = {}

		for (const item of items) {
			const qty = item.quantity || 0

			// Aggregate by item code
			if (item.item_code) {
				itemQuantities[item.item_code] =
					(itemQuantities[item.item_code] || 0) + qty
			}

			// Aggregate by item group
			if (item.item_group) {
				itemGroupQuantities[item.item_group] =
					(itemGroupQuantities[item.item_group] || 0) + qty
			}

			// Aggregate by brand
			if (item.brand) {
				brandQuantities[item.brand] = (brandQuantities[item.brand] || 0) + qty
			}
		}

		return {
			subtotal: subtotal.value,
			itemCount: totalQty,
			itemCodes: [...new Set(itemCodes)],
			itemGroups: [...new Set(itemGroups)],
			brands: [...new Set(brands)],
			// New: quantity maps for accurate min_qty/max_qty validation
			itemQuantities,
			itemGroupQuantities,
			brandQuantities,
			customerGroup: customer.value?.customer_group || null,
		}
	}

	/**
	 * Find a cart item by item_code and optionally by UOM
	 * @param {string} itemCode - Item code to find
	 * @param {string|null} uom - Optional UOM to match
	 * @returns {Object|undefined} Cart item or undefined
	 */
	function findCartItem(itemCode, uom = null) {
		return invoiceItems.value.find(
			(item) => item.item_code === itemCode && (!uom || item.uom === uom),
		)
	}

	/**
	 * Find an existing cart item with target UOM (for merge detection)
	 * @param {string} itemCode - Item code
	 * @param {string} targetUom - Target UOM to find
	 * @param {Object} excludeItem - Item to exclude from search
	 * @returns {Object|undefined} Existing item or undefined
	 */
	function findItemWithUom(itemCode, targetUom, excludeItem = null) {
		return invoiceItems.value.find(
			(item) =>
				item.item_code === itemCode &&
				item.uom === targetUom &&
				item !== excludeItem,
		)
	}

	/**
	 * Remove an item from the cart
	 * @param {Object} cartItem - Item to remove
	 */
	function removeCartItem(cartItem) {
		const index = invoiceItems.value.indexOf(cartItem)
		if (index > -1) {
			invoiceItems.value.splice(index, 1)
		}
	}

	/**
	 * Merge source item into target item
	 * @param {Object} sourceItem - Item to merge from (will be removed)
	 * @param {Object} targetItem - Item to merge into
	 * @param {number} quantity - Quantity to add to target
	 * @returns {number} New total quantity
	 */
	function mergeItems(sourceItem, targetItem, quantity) {
		targetItem.quantity += quantity
		recalculateItem(targetItem)
		removeCartItem(sourceItem)
		rebuildIncrementalCache()
		return targetItem.quantity
	}

	/**
	 * Fetch and apply UOM details from server
	 * @param {Object} cartItem - Cart item to update
	 * @param {string} newUom - New UOM
	 * @param {number} qty - Quantity for pricing
	 */
	async function applyUomChange(cartItem, newUom, qty) {
		const uomData = cartItem.item_uoms?.find((u) => u.uom === newUom)
		let newRate, newPriceListRate, newConversionFactor

		if (offlineState.isOffline) {
			newConversionFactor = uomData?.conversion_factor || 1
			if (cartItem.uom_prices && newUom in cartItem.uom_prices) {
				newRate = cartItem.uom_prices[newUom]
				newPriceListRate = newRate
			} else if (
				cartItem.stock_uom &&
				cartItem.uom_prices &&
				cartItem.stock_uom in cartItem.uom_prices
			) {
				const basePrice = cartItem.uom_prices[cartItem.stock_uom]
				newRate = basePrice * newConversionFactor
				newPriceListRate = newRate
			} else {
				newRate = cartItem.rate || 0
				newPriceListRate = cartItem.price_list_rate || 0
			}
		} else {
			const itemDetails = await getItemDetailsResource.submit({
				item_code: cartItem.item_code,
				pos_profile: posProfile.value,
				customer: customer.value?.name || customer.value,
				qty,
				uom: newUom,
			})
			const localRate =
				cartItem.uom_prices?.[newUom] ||
				(cartItem.uom_prices?.[cartItem.stock_uom]
					? cartItem.uom_prices[cartItem.stock_uom] * (uomData?.conversion_factor || 1)
					: null)
			newRate = itemDetails.price_list_rate || itemDetails.rate || localRate || 0
			newPriceListRate = itemDetails.price_list_rate || localRate || 0
			newConversionFactor = uomData?.conversion_factor || itemDetails.conversion_factor || 1
		}

		// Check valuation rate before applying mutation
		const valRate = cartItem.valuation_rate || 0
		if (valRate > 0 && newRate < valRate) {
			const confirmed = await showValuationWarning(cartItem.item_name, newRate, valRate)
			if (!confirmed) return false // user cancelled — leave UOM unchanged
		}

		cartItem.uom = newUom
		cartItem.conversion_factor = newConversionFactor
		// A freshly looked-up price is a list price: the margin a rule added to
		// the old one no longer applies (offers are re-evaluated after this).
		if (newPriceListRate !== cartItem.price_list_rate) cartItem.margin_amount = 0
		cartItem.rate = newRate
		cartItem.price_list_rate = newPriceListRate
		return true
	}

	/**
	 * Change item UOM - merges if target UOM already exists
	 * @param {string} itemCode - Item code
	 * @param {string} newUom - New UOM to change to
	 * @param {string|null} currentUom - Current UOM (required when same item has multiple UOMs)
	 */
	async function changeItemUOM(itemCode, newUom, currentUom = null) {
		try {
			const cartItem = findCartItem(itemCode, currentUom)
			if (!cartItem || cartItem.uom === newUom) return

			// Check for existing item to merge with
			const existingItem = findItemWithUom(itemCode, newUom, cartItem)
			if (existingItem) {
				const totalQty = mergeItems(cartItem, existingItem, cartItem.quantity)
				showSuccess(__("Merged into {0} (Total: {1})", [newUom, totalQty]))
				return
			}

			// Apply UOM change (returns false if user cancelled valuation warning)
			const applied = await applyUomChange(cartItem, newUom, cartItem.quantity)
			if (applied === false) return
			recalculateItem(cartItem)
			rebuildIncrementalCache()
			showSuccess(__("Unit changed to {0}", [newUom]))
		} catch (error) {
			console.error("Error changing UOM:", error)
			showError(__("Gagal mengubah satuan. Silakan coba lagi."))
		}
	}

	/**
	 * Update item details - handles UOM changes with merging
	 * @param {string} itemCode - Item code
	 * @param {Object} updates - Updated details
	 * @param {string|null} currentUom - Current UOM (required when same item has multiple UOMs)
	 */
	async function updateItemDetails(itemCode, updates, currentUom = null) {
		try {
			const cartItem = findCartItem(itemCode, currentUom)
			if (!cartItem) {
				throw new Error("Item tidak ditemukan di keranjang")
			}

			// Handle UOM change with potential merge
			if (updates.uom && updates.uom !== cartItem.uom) {
				const existingItem = findItemWithUom(itemCode, updates.uom, cartItem)
				if (existingItem) {
					const qtyToMerge = updates.quantity ?? cartItem.quantity
					const totalQty = mergeItems(cartItem, existingItem, qtyToMerge)
					showSuccess(
						__("Merged into {0} (Total: {1})", [updates.uom, totalQty]),
					)
					return true
				}

				// Apply UOM change with new rate
				try {
					await applyUomChange(
						cartItem,
						updates.uom,
						updates.quantity ?? cartItem.quantity,
					)
				} catch {
					// Fallback: just change UOM without rate update
					cartItem.uom = updates.uom
				}
			}

			// Apply other updates
			if (updates.quantity !== undefined) cartItem.quantity = updates.quantity
			if (updates.warehouse !== undefined)
				cartItem.warehouse = updates.warehouse
			if (updates.discount_percentage !== undefined)
				cartItem.discount_percentage = updates.discount_percentage
			if (updates.discount_amount !== undefined)
				cartItem.discount_amount = updates.discount_amount
			if (updates.price_list_rate !== undefined) {
				// A changed price is a new list price, without the rule margin.
				if (updates.price_list_rate !== cartItem.price_list_rate)
					cartItem.margin_amount = 0
				cartItem.price_list_rate = updates.price_list_rate
			}
			if (updates.serial_no !== undefined)
				cartItem.serial_no = updates.serial_no
			if (updates.parking_card_no !== undefined)
				cartItem.parking_card_no = updates.parking_card_no

			recalculateItem(cartItem)
			rebuildIncrementalCache()
			showSuccess(__("{0} updated", [cartItem.item_name]))
			return true
		} catch (error) {
			console.error("Error updating item:", error)
			showError(parseError(error) || __("Gagal memperbarui item."))
			return false
		}
	}

	// Performance: Cache previous item codes hash to avoid unnecessary recalculations
	let previousItemCodesHash = ""
	let cachedItemCodes = []
	let cachedItemGroups = []
	let cachedBrands = []
	let cachedItemQuantities = {}
	let cachedItemGroupQuantities = {}
	let cachedBrandQuantities = {}

	function syncOfferSnapshot() {
		// Only sync if values are initialized
		if (subtotal.value !== undefined && invoiceItems.value) {
			const activeItems = invoiceItems.value.filter(i => !i.is_free_item)
			
			// Create hash for item codes and quantities to detect actual changes
			const currentHash = activeItems
				.map((item) => `${item.item_code}:${item.quantity}`)
				.join(",")

			// Only recalculate expensive operations if items actually changed
			if (currentHash !== previousItemCodesHash) {
				cachedItemCodes = activeItems.map((item) => item.item_code)
				cachedItemGroups = [
					...new Set(
						activeItems.map((item) => item.item_group).filter(Boolean),
					),
				]
				cachedBrands = [
					...new Set(
						activeItems.map((item) => item.brand).filter(Boolean),
					),
				]

				// Build quantity maps for accurate offer validation
				cachedItemQuantities = {}
				cachedItemGroupQuantities = {}
				cachedBrandQuantities = {}

				for (const item of activeItems) {
					const qty = item.quantity || 0

					if (item.item_code) {
						cachedItemQuantities[item.item_code] =
							(cachedItemQuantities[item.item_code] || 0) + qty
					}
					if (item.item_group) {
						cachedItemGroupQuantities[item.item_group] =
							(cachedItemGroupQuantities[item.item_group] || 0) + qty
					}
					if (item.brand) {
						cachedBrandQuantities[item.brand] =
							(cachedBrandQuantities[item.brand] || 0) + qty
					}
				}

				previousItemCodesHash = currentHash
			}

			// Calculate total quantity (sum of all item quantities, not line count)
			const totalQty = activeItems.reduce((sum, item) => {
				return sum + (item.quantity || 0)
			}, 0)

			offersStore.updateCartSnapshot({
				subtotal: subtotal.value,
				itemCount: totalQty, // Total quantity, not number of line items
				itemCodes: cachedItemCodes,
				itemGroups: cachedItemGroups,
				brands: cachedBrands,
				itemQuantities: cachedItemQuantities,
				itemGroupQuantities: cachedItemGroupQuantities,
				brandQuantities: cachedBrandQuantities,
				customerGroup: customer.value?.customer_group || null,
			})
		}
	}

	/**
	 * Core offer processing function that validates and auto-applies offers.
	 * Runs through the queue to ensure sequential execution.
	 * Uses offline mode when network is unavailable.
	 * @param {AbortSignal} signal - Abort signal for cancellation
	 * @param {number} generation - Cart generation when this was triggered
	 * @param {boolean} force - If true, process even if cart hash matches
	 */
	async function processOffersInternal(
		signal = null,
		generation = 0,
		force = false,
	) {
		// CRITICAL: Always reset suppression flag FIRST, before any early returns
		// This ensures the flag never gets stuck in a true state
		suppressOfferReapply.value = false

		// Check cancellation early
		if (signal?.aborted) return

		// Check if this operation is stale (cart changed since this was queued)
		if (generation > 0 && generation < cartGeneration) {
			return // Skip stale operation
		}

		// Only process offers if we have a POS profile
		// posProfile.value is the profile NAME (a string), not an object
		if (!posProfile.value) {
			return
		}

		// Ensure offers are fetched before processing
		// This is critical for mobile view where InvoiceCart may not be mounted yet
		// IMPORTANT: This must happen BEFORE hash check, because if offers weren't
		// fetched on previous runs, we need to re-process even if cart hash matches
		const wasFetched = offersStore.hasFetched
		const offersVersionBefore = offersStore.offersVersion
		// posProfile.value is the profile name string directly
		const profileName = posProfile.value
		await offersStore.ensureOffersFetched(profileName)

		// Check cancellation after fetch
		if (signal?.aborted) return

		// Generate current cart hash
		const currentHash = generateCartHash()

		// Skip if cart hasn't changed since last successful processing (unless forced)
		// Also force re-processing if offers were just fetched for the first time
		// ...or if the ERP's promo list changed since the last run (it is
		// re-read at least once a minute while online)
		const justFetched =
			(!wasFetched && offersStore.hasFetched) ||
			offersStore.offersVersion !== offersVersionBefore
		if (
			!force &&
			!justFetched &&
			currentHash === offerProcessingState.value.lastCartHash
		) {
			return
		}

		// Update offer snapshot for eligibility checking
		syncOfferSnapshot()

		// === OFFLINE MODE ===
		// When offline, use cached offers and apply discounts client-side
		if (offlineState.isOffline) {
			// Wipe any orphaned free items before re-evaluating
			if (appliedOffers.value.length === 0) {
				processFreeItems([])
			}
			// Remove any applied offers that no longer qualify (e.g. customer
			// changed away from the required customer group) BEFORE looking for
			// newly-eligible ones — validateOffersOffline() already re-derives
			// and reapplies remaining-eligible offers when it removes any.
			if (!validateOffersOffline()) {
				applyOffersOffline()
			}
			// Use hash captured at START so a cart change during async processing
			// doesn't cause the next trigger to be skipped (the cart that was processed
			// was currentHash, not whatever generateCartHash() returns now).
			offerProcessingState.value.lastCartHash = currentHash
			offerProcessingState.value.lastProcessedAt = Date.now()
			return
		}

		// === ONLINE MODE ===
		// Get current profile from posProfile
		const currentProfile = {
			customer: customer.value?.name || customer.value,
			company: posProfile.value.company,
			selling_price_list: posProfile.value.selling_price_list,
			currency: posProfile.value.currency,
		}

		// Validate and auto-remove invalid offers (if any are applied)
		if (appliedOffers.value.length > 0) {
			await reapplyOffer(currentProfile, signal)
		} else {
			// No offers applied - forcibly wipe out any orphaned free items
			processFreeItems([])
		}

		// Check cancellation before auto-apply
		if (signal?.aborted) return

		// Check again if stale after reapply
		if (generation > 0 && generation < cartGeneration) {
			return
		}

		// Auto-apply eligible offers (always check for new eligible offers)
		await autoApplyEligibleOffers(currentProfile, signal)

		// Use hash captured at START (not generateCartHash() at end) so a cart change
		// that arrived during this async processing is not silently skipped by the next
		// trigger — the next run will see its hash differs from currentHash and will process.
		offerProcessingState.value.lastCartHash = currentHash
		offerProcessingState.value.lastProcessedAt = Date.now()
		offerProcessingState.value.retryCount = 0
	}

	/**
	 * Triggers offer processing with proper state management.
	 * @param {boolean} force - If true, bypass hash check and force processing
	 */
	function triggerOfferProcessing(force = false) {
		// Frozen for checkout — don't let totals drift while the cashier is
		// looking at / confirming the payment dialog (see checkoutLocked).
		if (checkoutLocked.value) return

		// Increment generation to invalidate any in-flight operations
		const currentGen = ++cartGeneration

		// Auto-retry ceiling for a flaky-but-not-fully-offline server (502/503
		// bursts, slow gateway). Previously 3 tries with a ~500-1500ms backoff
		// (~2s total) — too short to ride out a real gateway blip, and once
		// exhausted the failure was only ever written to
		// offerProcessingState.error, which no UI ever read. That meant an
		// auto-apply offer (discount_amount / free_item — no "Tap to Apply"
		// step to fail loudly) could silently never apply while Checkout
		// stayed fully clickable, letting a cashier charge full price with
		// zero warning. Longer retries buy real transient blips a chance to
		// resolve on their own; InvoiceCart.vue now also reads isProcessing/
		// error to gate Checkout and show a warning banner instead of staying
		// silent once retries are exhausted.
		const MAX_AUTO_RETRIES = 6

		// Enqueue the processing task - queue handles concurrency. Returned so
		// a caller that must see the result (checkout) can wait for it.
		return offerQueue.enqueue(async (signal) => {
			offerProcessingState.value.isProcessing = true
			offerProcessingState.value.isAutoProcessing = true
			offerProcessingState.value.error = null

			try {
				await processOffersInternal(signal, currentGen, force)
				offerProcessingState.value.isProcessing = false
				offerProcessingState.value.isAutoProcessing = false
			} catch (error) {
				if (signal?.aborted) {
					offerProcessingState.value.isProcessing = false
					offerProcessingState.value.isAutoProcessing = false
					return
				}

				console.error("Error in offer processing:", error)
				offerProcessingState.value.error = error.message
				offerProcessingState.value.retryCount++

				if (offerProcessingState.value.retryCount < MAX_AUTO_RETRIES) {
					// isProcessing stays true across the retry gap on purpose —
					// the UI should keep showing "checking offers", not flash
					// back to idle between attempts.
					setTimeout(() => {
						triggerOfferProcessing(true)
					}, Math.min(1000 * offerProcessingState.value.retryCount, 5000))
				} else {
					// Gave up. Leave isProcessing false + error set so the UI
					// can warn the cashier that the offer could not be
					// verified, instead of silently proceeding as if nothing
					// was wrong.
					offerProcessingState.value.isProcessing = false
					offerProcessingState.value.isAutoProcessing = false
				}
			}
		})
	}

	/**
	 * Force refresh offers - clears state and reprocesses from scratch.
	 * Call this when you suspect offers are out of sync.
	 */
	function forceRefreshOffers() {
		// Cancel any pending operations
		debouncedProcessOffers.cancel()
		offerQueue.cancel()

		// Clear the hash to force reprocessing
		offerProcessingState.value.lastCartHash = ""
		offerProcessingState.value.error = null
		offerProcessingState.value.retryCount = 0

		// Reset suppression
		suppressOfferReapply.value = false

		// Trigger immediate processing
		triggerOfferProcessing(true)
	}

	/**
	 * Re-evaluate the cart after the offer list itself changed (a sync pulled
	 * new/edited Pricing Rules). Unlike forceRefreshOffers() this keeps
	 * suppressOfferReapply, so a promo the cashier removed by hand isn't put
	 * back just because a background sync ran.
	 */
	function reevaluateOffersAfterSync() {
		if (invoiceItems.value.length === 0) return
		offerProcessingState.value.lastCartHash = ""
		return triggerOfferProcessing(true)
	}

	/**
	 * Calculate dynamic debounce delay based on cart size.
	 * Small carts (1-3 items): 100ms - fast response
	 * Medium carts (4-10 items): 200ms - balanced
	 * Large carts (11+ items): 300ms - reduce API load
	 */
	function getDynamicDebounceDelay() {
		const itemCount = invoiceItems.value.length
		if (itemCount <= 3) return 100
		if (itemCount <= 10) return 200
		return 300
	}

	/**
	 * Debounced offer processing with dynamic delay based on cart size.
	 * Prevents race conditions while staying responsive for small carts.
	 */
	let debounceTimeoutId = null
	function debouncedProcessOffers() {
		// Frozen for checkout — see checkoutLocked / triggerOfferProcessing
		if (checkoutLocked.value) return

		if (debounceTimeoutId) {
			clearTimeout(debounceTimeoutId)
		}
		debounceTimeoutId = setTimeout(() => {
			debounceTimeoutId = null
			triggerOfferProcessing(false)
		}, getDynamicDebounceDelay())
	}

	/**
	 * Freezes offer/promo recalculation for checkout.
	 * Cancels any pending/in-flight offer evaluation so promoTransactionDiscount
	 * (and therefore adjustedGrandTotal) cannot change between the moment the
	 * cashier sees the total in the payment dialog and the moment it is
	 * captured for submission.
	 */
	function lockOffersForCheckout() {
		debouncedProcessOffers.cancel()
		offerQueue.cancel()
		checkoutLocked.value = true
	}

	/**
	 * Resumes normal offer/promo recalculation (e.g. payment dialog closed
	 * without completing the sale).
	 */
	function unlockOffersForCheckout() {
		checkoutLocked.value = false
	}

	// Add cancel and flush methods for compatibility
	debouncedProcessOffers.cancel = () => {
		if (debounceTimeoutId) {
			clearTimeout(debounceTimeoutId)
			debounceTimeoutId = null
		}
	}

	debouncedProcessOffers.flush = () => {
		if (debounceTimeoutId) {
			clearTimeout(debounceTimeoutId)
			debounceTimeoutId = null
			triggerOfferProcessing(false)
		}
	}

	// Watch for ANY cart changes that might affect offer eligibility
	// This includes: items, quantities, customer, subtotal, etc.
	watch(
		[
			// Watch item count (additions/removals)
			() => invoiceItems.value.length,
			// Watch item details (quantity, code, uom changes)
			() =>
				invoiceItems.value
					.map(
						(item) =>
							`${item.item_code}:${item.quantity}:${item.uom || ""}:${item.discount_percentage || 0}`,
					)
					.join(","),
			// Watch subtotal changes
			subtotal,
			// Watch customer changes (some offers are customer-specific)
			() => customer.value?.name || customer.value,
		],
		(_newVals, oldVals) => {
			// Safeguard: If the cart ONLY has free items (no regular items), nuke it entirely.
			// This covers the case where the user deleted the last regular item that was a trigger.
			const regularItems = invoiceItems.value.filter((i) => !i.is_free_item)
			if (regularItems.length === 0 && invoiceItems.value.length > 0) {
				invoiceItems.value = []
				appliedOffers.value = []
				appliedCoupon.value = null
				appliedCoupons.value = []
				appliedCompliment.value = null
				manualDiscountAmount.value = 0
				complimentDiscountAmount.value = 0
				promoTransactionDiscount.value = 0
				rebuildIncrementalCache()
			}

			// Skip if this is initial render with empty cart
			if (!oldVals && invoiceItems.value.length === 0) {
				return
			}

			// Use debounced processing to prevent race conditions
			// This batches rapid cart changes and ensures only one offer
			// processing operation runs at a time
			debouncedProcessOffers()
		},
		{ immediate: true, flush: "post" },
	)

	// Additional watcher for applied offers changes (to handle removal edge cases)
	watch(
		() => appliedOffers.value.length,
		(newLen, oldLen) => {
			// If offers were removed externally, sync the snapshot
			if (newLen < oldLen) {
				syncOfferSnapshot()
			}
		},
	)

	// When customer changes, re-sync snapshot so customer_group restriction is re-evaluated
	watch(
		() => customer.value?.customer_group,
		() => { syncOfferSnapshot() },
	)

	// Grand total adjusted for transaction-level promo discounts (for UI display only).
	// promoTransactionDiscount is NOT sent at submission — ERPNext applies it via
	// apply_pricing_rule_on_transaction during invoice validate.
	const adjustedGrandTotal = computed(() => {
		const base = Math.max(0, (grandTotal.value || 0) - (promoTransactionDiscount.value || 0))
		const hasDiscount =
			(totalDiscount.value || 0) > 0 ||
			(promoTransactionDiscount.value || 0) > 0 ||
			(manualDiscountAmount.value || 0) > 0 ||
			(complimentDiscountAmount.value || 0) > 0
		if (!hasDiscount || base <= 0) return base
		return Math.round(base / 100) * 100
	})

	// Difference between rounded grand total and pre-rounding base.
	// Positive = rounded up, negative = rounded down.
	const roundingAdjustment = computed(() => {
		const base = Math.max(0, (grandTotal.value || 0) - (promoTransactionDiscount.value || 0))
		return adjustedGrandTotal.value - base
	})

	return {
		// State
		invoiceItems,
		customer,
		subtotal,
		totalTax,
		totalDiscount,
		grandTotal: adjustedGrandTotal, // override: includes promo transaction discount
		roundingAdjustment,
		posProfile,
		posOpeningShift,
		payments,
		salesTeam,
		additionalDiscount,
		taxInclusive,
		pendingItem,
		pendingItemQty,
		appliedOffers,
		appliedCoupon,
		appliedCoupons,
		couponDiscountAmount,
		appliedCompliment,
		manualDiscountAmount,
		complimentDiscountAmount,
		promoTransactionDiscount,
		selectionMode,
		suppressOfferReapply,
		checkoutLocked,
		currentDraftId,
		currentDraftIsServer,
		lastInvoiceDraftName,
		offerProcessingState, // Offer processing state for UI feedback

		// Computed
		itemCount,
		isEmpty,
		hasCustomer,
		isProcessingOffers, // True when any offer operation is in progress
		isSubmitting, // True when invoice submission is in progress (mutex protected)

		// Actions
		addItem,
		removeItem,
		updateItemQuantity,
		clearCart,
		setCustomer,
		setDefaultCustomer,
		setPendingItem,
		clearPendingItem,
		loadTaxRules,
		setTaxInclusive,
		submitInvoice,
		applyDiscountToCart,
		removeDiscountFromCart,
		addCoupon,
		removeCoupon,
		couponPayload,
		restoreCoupons,
		applyOffer,
		removeOffer,
		reapplyOffer,
		autoApplyEligibleOffers,
		lockOffersForCheckout,
		unlockOffersForCheckout,
		changeItemUOM,
		updateItemDetails,
		getItemDetailsResource,
		recalculateItem,
		rebuildIncrementalCache,
		applyOffersResource,
		buildOfferEvaluationPayload,
		formatItemsForSubmission,
		updateInvoiceResource,

		// Sales Order feature
		targetDoctype,
		setTargetDoctype,
		createSalesOrder,
		deliveryDate,
		setDeliveryDate,

		// Write-off feature
		writeOffAmount,
		setWriteOffAmount,

		// Loyalty feature
		loyaltyData,
		setLoyaltyData,

		// Remarks
		remarks,
		setRemarks,
		complimentReason,
		setSalesTeam,

		// Payment methods
		addPayment,
		removePayment,
		clearPayments,
		updatePayment,

		// Valuation warning
		valuationWarning,

		// Utilities
		cancelPendingOfferProcessing: () => {
			debouncedProcessOffers.cancel()
			offerQueue.cancel()
		},
		forceRefreshOffers, // Force reprocess offers from scratch
		reevaluateOffersAfterSync,
	}
})
