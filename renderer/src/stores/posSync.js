/**
 * POS Sync Store
 *
 * Manages offline synchronization state and operations for the POS system.
 * Handles invoice caching, sync operations, and offline state management.
 *
 * Key Design Decision:
 * This store subscribes directly to offlineState instead of using the useOffline()
 * composable. This is intentional because Pinia stores are singletons that persist
 * across component remounts (e.g., when changing language). Using Vue lifecycle
 * hooks (onMounted/onUnmounted) from composables would cause the subscription to
 * break when components remount.
 *
 * @module stores/posSync
 */

import { useToast } from "@/composables/useToast"
import {
	cacheCustomersFromServer,
	cachePaymentMethodsFromServer,
	cacheCompanyAddress,
	syncOfflineInvoices,
	cacheInvoiceHistory,
	cacheUnpaidInvoices,
	cacheUnpaidSummary,
	getOfflineInvoices,
	saveOfflineInvoice as saveOfflineInvoiceUtil,
	deleteOfflineInvoice as deleteOfflineInvoiceUtil,
	retryOfflineInvoice as retryOfflineInvoiceUtil,
} from "@/utils/offline"
import { call } from "@/utils/apiWrapper"
import { logger } from "@/utils/logger"
import { offlineState } from "@/utils/offline/offlineState"
import { offlineWorker } from "@/utils/offline/workerClient"
import { defineStore } from "pinia"
import { computed, ref } from "vue"

const log = logger.create("POSSync")

export const usePOSSyncStore = defineStore("posSync", () => {
	// =========================================================================
	// STATE
	// =========================================================================

	/** Current offline status - synced with offlineState singleton */
	const isOffline = ref(offlineState.isOffline)

	/** True when internet is up but server process is returning 5xx errors */
	const isServerDown = ref(offlineState.isServerDown)

	/** Number of invoices pending sync */
	const pendingInvoicesCount = ref(0)

	/** A sync started from this renderer (Sync / Sync All) is in progress */
	const manualSyncing = ref(false)

	/** The local server's own background push is running (scheduler) */
	const backgroundSyncing = ref(false)

	/** ms timestamp of when an invoice last reached the ERP (null = never).
	 *  Shift closing waits a minute after this — see server/sync/lastInvoiceSync.js */
	const lastInvoiceSyncedAt = ref(null)

	/** Whether a sync operation is in progress — either kind, so the header
	 *  indicator keeps blinking for the whole time invoices are being sent */
	const isSyncing = computed(() => manualSyncing.value || backgroundSyncing.value)

	/** Current connection quality metrics */
	const connectionQuality = ref(offlineState.getConnectionQuality())

	/** List of pending invoices for display */
	const pendingInvoicesList = ref([])

	/** Track previous offline state for detecting online/offline transitions */
	let wasOffline = offlineState.isOffline

	// =========================================================================
	// TOAST NOTIFICATIONS
	// =========================================================================

	const { showSuccess, showError, showWarning } = useToast()

	// =========================================================================
	// OFFLINE STATE SUBSCRIPTION
	// =========================================================================

	/**
	 * Subscribe to offlineState changes at the store level.
	 * This subscription persists for the app's lifetime since Pinia stores are singletons.
	 */
	offlineState.subscribe(async (state) => {
		const nowOffline = state.isOffline

		// Update reactive state
		isOffline.value = nowOffline
		isServerDown.value = state.isServerDown || false
		connectionQuality.value =
			state.quality || offlineState.getConnectionQuality()

		// Auto-sync when transitioning from offline to online
		if (wasOffline && !nowOffline) {
			log.info("Transition to online detected, auto-syncing pending invoices")
			try {
				await syncPending()
			} catch (error) {
				log.error("Auto-sync failed on reconnection", error)
			}
		}

		wasOffline = nowOffline
	})

	// =========================================================================
	// COMPUTED
	// =========================================================================

	/** Whether there are any pending invoices to sync */
	const hasPendingInvoices = computed(() => pendingInvoicesCount.value > 0)

	// =========================================================================
	// INTERNAL HELPERS
	// =========================================================================

	/**
	 * Update the pending invoices count from the worker
	 */
	async function updatePendingCount() {
		try {
			const status = await offlineWorker.getQueueStatus()
			pendingInvoicesCount.value = (status.pending || 0) + (status.failed || 0)
			backgroundSyncing.value = !!status.syncing
			lastInvoiceSyncedAt.value = Date.parse(status.lastSyncedAt || "") || null
		} catch (error) {
			log.error("Failed to get pending invoice count", error)
		}
	}

	/**
	 * Sync pending invoices to the server
	 * @throws {Error} If called while offline
	 */
	async function syncPending() {
		if (isOffline.value) {
			throw new Error("Tidak bisa sync saat offline")
		}

		manualSyncing.value = true
		try {
			const result = await syncOfflineInvoices()
			await updatePendingCount()
			return result
		} catch (error) {
			log.error("Failed to sync invoices", error)
			throw error
		} finally {
			manualSyncing.value = false
		}
	}

	/**
	 * Get all pending invoices from the worker
	 */
	async function getPending() {
		return await getOfflineInvoices()
	}

	/**
	 * Delete a pending invoice by ID
	 * @param {string} id - Invoice ID to delete
	 */
	async function deletePending(id, opts) {
		await deleteOfflineInvoiceUtil(id, opts)
		await updatePendingCount()
	}

	/**
	 * Cache items and customers for offline use
	 * @param {Array} items - Items to cache
	 * @param {Array} customers - Customers to cache
	 */
	async function cacheData(items, customers) {
		try {
			if (items?.length > 0) {
				await offlineWorker.cacheItems(items)
			}
			if (customers?.length > 0) {
				await offlineWorker.cacheCustomers(customers)
			}
			return true
		} catch (error) {
			log.error("Failed to cache data", error)
			return false
		}
	}

	// =========================================================================
	// PUBLIC ACTIONS
	// =========================================================================

	/**
	 * Save an invoice offline for later sync
	 * @param {Object} invoiceData - Invoice data to save
	 */
	async function saveInvoiceOffline(invoiceData) {
		try {
			await saveOfflineInvoiceUtil(invoiceData)
			await updatePendingCount()
			log.info("Invoice saved offline successfully")
			return true
		} catch (error) {
			log.error("Failed to save invoice offline", error)
			throw error
		}
	}

	/**
	 * Load the list of pending invoices for display
	 */
	async function loadPendingInvoices() {
		try {
			pendingInvoicesList.value = await getPending()
		} catch (error) {
			log.error("Failed to load pending invoices", error)
			pendingInvoicesList.value = []
		}
	}

	/**
	 * Delete an offline invoice by ID with user feedback
	 * @param {string} invoiceId - Invoice ID to delete
	 */
	async function deleteOfflineInvoice(invoiceId, opts) {
		try {
			await deletePending(invoiceId, opts)
			await loadPendingInvoices()
			showSuccess(__("Offline invoice deleted successfully"))
		} catch (error) {
			log.error("Failed to delete offline invoice", error)
			showError(error.message || __("Gagal menghapus invoice offline"))
			throw error
		}
	}

	/**
	 * Re-queue a permanently-failed invoice (retry_count exhausted, see
	 * push.js's MAX_RETRY_COUNT) for another sync attempt, then immediately
	 * try to push it rather than waiting for the next scheduled sync cycle —
	 * pushQueuedInvoices() only picks up status='pending' rows, so without
	 * this a failed invoice has no path back regardless of how long the
	 * cashier waits.
	 */
	async function retryOfflineInvoice(invoiceId) {
		try {
			await retryOfflineInvoiceUtil(invoiceId)
			await syncOfflineInvoices()
			await loadPendingInvoices()
			await updatePendingCount()
			showSuccess(__("Retrying invoice sync..."))
		} catch (error) {
			log.error("Failed to retry offline invoice", error)
			showError(error.message || __("Gagal mengulang sync invoice"))
			throw error
		}
	}

	/**
	 * Sync all pending invoices with user feedback
	 * @returns {Object} Sync result with success/failed counts
	 */
	async function syncAllPending() {
		if (isOffline.value) {
			showWarning(__("Tidak bisa sync saat offline"))
			return { success: 0, failed: 0, errors: [] }
		}

		try {
			const result = await syncPending()

			if (result.success > 0) {
				showSuccess(__("{0} invoice(s) synced successfully", [result.success]))
			}
			// Always refresh: rows re-reviewed by this sync may have changed
			// status (failed → pending → synced) even when none succeeded.
			await loadPendingInvoices()

			return result
		} catch (error) {
			log.error("Sync all pending failed", error)
			throw error
		}
	}

	/**
	 * Preload data for offline use (payment methods, customers)
	 * @param {Object} currentProfile - Current POS profile
	 */
	let _preloadingProfile = null
	async function preloadDataForOffline(currentProfile) {
		if (!currentProfile || isOffline.value) {
			return
		}

		// Prevent duplicate concurrent preloads (e.g., from component remounts
		// triggered by language/translation version changes)
		if (_preloadingProfile === currentProfile.name) {
			log.debug(
				"Preload already in progress for this profile, skipping duplicate",
			)
			return
		}
		_preloadingProfile = currentProfile.name

		try {
			const cacheReady = await checkCacheReady()
			const stats = await getCacheStats()
			const needsRefresh =
				!stats.lastSync || Date.now() - stats.lastSync > 24 * 60 * 60 * 1000

			// Cache company address for offline print
			try {
				await cacheCompanyAddress(currentProfile.company, currentProfile.company_address)
			} catch (e) {
				log.warn("Could not cache company address", e)
			}

			// Always load payment methods for reliable offline support
			log.info("Loading payment methods for offline use")
			try {
				const paymentMethodsData = await cachePaymentMethodsFromServer(
					currentProfile.name,
				)

				if (paymentMethodsData.payment_methods?.length > 0) {
					const methodsWithProfile = paymentMethodsData.payment_methods.map(
						(method) => ({
							...method,
							pos_profile: currentProfile.name,
						}),
					)
					await offlineWorker.cachePaymentMethods(methodsWithProfile)
					log.success(`Cached ${methodsWithProfile.length} payment methods`)
				}
			} catch (error) {
				log.error("Failed to load payment methods", error)
				// Continue with other data loading
			}

			// Load customers if cache needs refresh
			if (!cacheReady || needsRefresh) {
				showSuccess(__("Loading customers for offline use..."))

				const customersData = await cacheCustomersFromServer(
					currentProfile.name,
				)
				await cacheData([], customersData.customers || [])

				showSuccess(__("Data is ready for offline use"))
			}

			// Preload invoice history and unpaid invoices in parallel for faster startup
			log.info("Loading invoice data for offline use")
			try {
				const [invoices, unpaidInvoices, unpaidSummary] = await Promise.all([
					call("pos_next.api.invoices.get_invoices", {
						pos_profile: currentProfile.name,
						limit: 100,
					}).catch((err) => {
						log.error("Failed to load invoice history", err)
						return []
					}),
					call("pos_next.api.partial_payments.get_unpaid_invoices", {
						pos_profile: currentProfile.name,
						limit: 100,
					}).catch((err) => {
						log.error("Failed to load unpaid invoices", err)
						return []
					}),
					call("pos_next.api.partial_payments.get_unpaid_summary", {
						pos_profile: currentProfile.name,
					}).catch((err) => {
						log.error("Failed to load unpaid summary", err)
						return null
					}),
				])

				// Cache results in parallel
				await Promise.all([
					invoices?.length > 0
						? cacheInvoiceHistory(invoices, currentProfile.name).then(() =>
								log.success(
									`Cached ${invoices.length} invoices for offline viewing`,
								),
							)
						: Promise.resolve(),
					unpaidInvoices?.length > 0
						? cacheUnpaidInvoices(unpaidInvoices, currentProfile.name).then(
								() =>
									log.success(
										`Cached ${unpaidInvoices.length} unpaid invoices for offline viewing`,
									),
							)
						: Promise.resolve(),
					unpaidSummary
						? cacheUnpaidSummary(unpaidSummary, currentProfile.name).then(() =>
								log.debug("Cached unpaid invoice summary"),
							)
						: Promise.resolve(),
				])
			} catch (error) {
				log.error("Failed to load invoice data for offline", error)
				// Continue - not critical for POS operation
			}
		} catch (error) {
			log.error("Failed to preload offline data", error)
			showWarning(__("Sebagian data mungkin tidak tersedia saat offline"))
		} finally {
			_preloadingProfile = null
		}
	}

	/**
	 * Check if offline cache is available and warn user if not
	 * @returns {boolean} Whether cache is ready
	 */
	async function checkOfflineCacheAvailability() {
		const cacheReady = await checkCacheReady()
		if (!cacheReady && isOffline.value) {
			showWarning(
				__("POS sedang offline dan belum ada data tersimpan. Sambungkan ke internet untuk sync."),
			)
		}
		return cacheReady
	}

	/**
	 * Check if the offline cache is ready
	 */
	async function checkCacheReady() {
		return await offlineWorker.isCacheReady()
	}

	/**
	 * Get cache statistics
	 */
	async function getCacheStats() {
		return await offlineWorker.getCacheStats()
	}

	// =========================================================================
	// INITIALIZATION
	// =========================================================================

	// Initialize pending count on store creation
	updatePendingCount()

	// Keep the header badge genuinely live. Previously this count only ever
	// refreshed after an action taken IN this renderer (manual sync, saving/
	// deleting an offline invoice) — it never learned about invoices synced
	// by the local server's OWN background scheduler (server/sync/
	// scheduler.js, runs every ~2 min independently of the renderer), so the
	// badge could sit on a stale number until the cashier happened to
	// trigger one of those actions or open the Sync Status dialog (which
	// does its own fresh fetch, which is why it always looked "already
	// synced" there). Polling here directly — rather than piggybacking on
	// offlineState's own 5s poll — because that one only notifies
	// subscribers on an actual online/offline value CHANGE, not every tick,
	// so it wouldn't have fired during normal steady-state online operation.
	setInterval(updatePendingCount, 5000)

	// =========================================================================
	// EXPORTS
	// =========================================================================

	return {
		// State
		isOffline,
		isServerDown,
		pendingInvoicesCount,
		isSyncing,
		pendingInvoicesList,
		lastInvoiceSyncedAt,

		// Computed
		hasPendingInvoices,

		// Actions
		updatePendingCount,
		saveInvoiceOffline,
		loadPendingInvoices,
		deleteOfflineInvoice,
		retryOfflineInvoice,
		syncAllPending,
		preloadDataForOffline,
		checkOfflineCacheAvailability,
		checkCacheReady,
		getCacheStats,
	}
})
