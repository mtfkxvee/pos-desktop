<template>
	<div
		class="flex flex-col bg-gray-50 overflow-x-hidden"
		style="height: 100vh; max-height: 100vh"
	>
		<!-- App shell (header, sidebar, layout) always renders immediately —
		     only the content area that actually depends on init data (Products/
		     Customers panel below) shows its own loading state. Desktop apps
		     don't blank the whole window while data loads. -->
		<!-- Header -->
		<POSHeader
				:current-time="shiftStore.currentTime"
				:shift-duration="shiftStore.shiftDuration"
				:has-open-shift="shiftStore.hasOpenShift"
				:profile-name="shiftStore.profileName"
				:user-name="userName"
				:user-image="userImage"
				:is-offline="offlineStore.isOffline"
				:offline-reason="offlineReason"
				:is-syncing="offlineStore.isSyncing"
				:pending-invoices-count="offlineStore.pendingInvoicesCount"
				:is-any-dialog-open="uiStore.isAnyDialogOpen"
				:cache-syncing="itemStore.cacheSyncing"
				:cache-stats="itemStore.cacheStats"
				:stock-sync-active="isStockSyncActive"
				:is-refreshing="stockStore.refreshing"
				@sync-click="handleSyncClick"
				@printer-click="uiStore.showHistoryDialog = true"
				@refresh-click="handleRefresh"
				@clear-cache="handleClearCache"
				@print-format-change="setPrintFormat"
				:print-format="printFormat"
				@logout="uiStore.showLogoutDialog = true"
			>
				<template #menu-items>
					<button
						v-if="shiftStore.hasOpenShift"
						@click="uiStore.showOpenShiftDialog = true"
						class="w-full text-start px-4 py-2.5 text-sm text-gray-700 hover:bg-blue-50 flex items-center gap-3 transition-colors"
					>
						<svg
							class="w-5 h-5 text-blue-600"
							fill="none"
							stroke="currentColor"
							viewBox="0 0 24 24"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								stroke-width="2"
								d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
							/>
						</svg>
						<span>{{ __("View Shift") }}</span>
					</button>
					<button
						@click="uiStore.showDraftDialog = true"
						class="w-full text-start px-4 py-2.5 text-sm text-gray-700 hover:bg-purple-50 flex items-center gap-3 transition-colors relative"
					>
						<svg
							class="w-5 h-5 text-purple-600"
							fill="none"
							stroke="currentColor"
							viewBox="0 0 24 24"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								stroke-width="2"
								d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
							/>
						</svg>
						<span>{{ __("Draft Invoices") }}</span>
						<span
							v-if="draftsStore.draftsCount > 0"
							class="ms-auto text-xs bg-purple-600 text-white px-1.5 py-0.5 rounded-full"
						>
							{{ draftsStore.draftsCount }}
						</span>
					</button>
					<button
						@click="uiStore.showHistoryDialog = true"
						class="w-full text-start px-4 py-2.5 text-sm text-gray-700 hover:bg-indigo-50 flex items-center gap-3 transition-colors"
					>
						<svg
							class="w-5 h-5 text-indigo-600"
							fill="none"
							stroke="currentColor"
							viewBox="0 0 24 24"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								stroke-width="2"
								d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
							/>
						</svg>
						<span>{{ __("Invoice History") }}</span>
					</button>
					<button
						v-if="offlineStore.pendingInvoicesCount > 0"
						@click="
							uiStore.showOfflineInvoicesDialog = true;
							offlineStore.loadPendingInvoices();
						"
						class="w-full text-start px-4 py-2.5 text-sm text-gray-700 hover:bg-orange-50 flex items-center gap-3 transition-colors relative"
					>
						<svg
							class="w-5 h-5 text-orange-600"
							fill="none"
							stroke="currentColor"
							viewBox="0 0 24 24"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								stroke-width="2"
								d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
							/>
						</svg>
						<span>{{ __("Offline Invoices") }}</span>
						<span
							class="ms-auto text-xs bg-orange-600 text-white px-1.5 py-0.5 rounded-full"
						>
							{{ offlineStore.pendingInvoicesCount }}
						</span>
					</button>
					<button
						@click="uiStore.showReturnDialog = true"
						class="w-full text-start px-4 py-2.5 text-sm text-gray-700 hover:bg-red-50 flex items-center gap-3 transition-colors"
					>
						<svg
							class="w-5 h-5 text-red-600"
							fill="none"
							stroke="currentColor"
							viewBox="0 0 24 24"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								stroke-width="2"
								d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6"
							/>
						</svg>
						<span>{{ __("Return Invoice") }}</span>
					</button>
				</template>
				<template #additional-actions>
					<button
						@click="handleCloseShift()"
						class="w-full text-start px-4 py-2.5 text-sm text-gray-700 hover:bg-orange-50 flex items-center gap-3 transition-colors"
					>
						<svg
							class="w-5 h-5 text-orange-600"
							fill="none"
							stroke="currentColor"
							viewBox="0 0 24 24"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								stroke-width="2"
								d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
							/>
						</svg>
						<span>{{ __("Close Shift") }}</span>
					</button>
					<!-- Version -->
					<div class="px-4 py-2 text-center border-t border-gray-100">
						<span class="text-[10px] text-gray-400 font-mono">NursaPOS v{{ appVersion }}</span>
					</div>
				</template>
			</POSHeader>

			<!-- Main Content: Responsive Layout -->
			<div
				v-if="shiftStore.hasOpenShift"
				class="flex-1 flex overflow-hidden relative"
				style="max-height: calc(100vh - 60px - var(--header-height, 60px))"
			>
				<!-- Icon-Only Management Slider - Always Visible -->
				<ManagementSlider
					:pending-online-order-count="pendingOnlineOrderCount"
					@menu-clicked="handleManagementMenuClick"
					@sync-clicked="handleSyncClick"
				/>

				<!-- Main Content Container -->
				<div
					ref="containerRef"
					class="flex-1 flex flex-col lg:flex-row overflow-hidden relative"
				>
					<!-- Mobile Tab Navigation -->
					<div
						class="lg:hidden bg-white border-b border-gray-200 flex shadow-sm sticky top-0 z-[100]"
					>
						<button
							@click="handleTabSwitch('items')"
							:class="[
								'flex-1 px-3 py-3 text-sm font-semibold transition-[color,background-color,border-color] duration-100 relative touch-manipulation',
								uiStore.mobileActiveTab === 'items'
									? 'text-blue-600 border-b-3 border-blue-600 bg-blue-50'
									: 'text-gray-600 hover:text-gray-800 hover:bg-gray-50 active:bg-gray-100',
							]"
							:aria-label="__('View items')"
							:aria-selected="uiStore.mobileActiveTab === 'items'"
							role="tab"
						>
							<div class="flex items-center justify-center gap-1.5">
								<svg
									class="w-5 h-5"
									fill="none"
									stroke="currentColor"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										stroke-width="2"
										d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4"
									/>
								</svg>
								<span>{{ __("Items") }}</span>
							</div>
						</button>
						<button
							@click="handleTabSwitch('cart')"
							:class="[
								'flex-1 px-3 py-3 text-sm font-semibold transition-[color,background-color,border-color] duration-100 relative touch-manipulation',
								uiStore.mobileActiveTab === 'cart'
									? 'text-blue-600 border-b-3 border-blue-600 bg-blue-50'
									: 'text-gray-600 hover:text-gray-800 hover:bg-gray-50 active:bg-gray-100',
							]"
							:aria-label="__('View cart')"
							:aria-selected="uiStore.mobileActiveTab === 'cart'"
							role="tab"
						>
							<div class="flex items-center justify-center gap-1.5">
								<svg
									class="w-5 h-5"
									fill="none"
									stroke="currentColor"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										stroke-width="2"
										d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z"
									/>
								</svg>
								<span>{{ __("Cart") }}</span>
								<span
									v-if="cartStore.itemCount > 0"
									class="bg-blue-600 text-white text-[10px] font-bold rounded-full min-w-[20px] h-5 px-1.5 flex items-center justify-center shadow-sm"
								>
									{{ cartStore.itemCount }}
								</span>
							</div>
						</button>
					</div>

					<!-- Left: Items Selector / Customer Selector -->
					<div
						v-if="uiStore.isDesktop || uiStore.mobileActiveTab === 'items'"
						:style="{
							width: uiStore.isDesktop ? uiStore.leftPanelWidth + 'px' : '100%',
						}"
						:class="[
							'flex flex-col bg-white overflow-hidden',
							uiStore.isDesktop ? 'flex-shrink-0' : 'flex-1',
						]"
						style="contain: layout style paint"
					>
						<!-- Desktop Tabs -->
						<div v-if="uiStore.isDesktop" class="flex border-b border-gray-200 bg-white sticky top-0 z-10">
							<button 
								@click="activeLeftTab = 'items'" 
								:class="[
									'flex-1 py-3 text-sm font-medium border-b-2 transition-colors flex items-center justify-center gap-2',
									activeLeftTab === 'items' ? 'border-blue-600 text-blue-600 bg-blue-50/50' : 'border-transparent text-gray-500 hover:text-gray-700 hover:bg-gray-50'
								]"
							>
								<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4"/></svg>
								{{ __('Products') }}
							</button>
							<button 
								@click="activeLeftTab = 'customers'" 
								:class="[
									'flex-1 py-3 text-sm font-medium border-b-2 transition-colors flex items-center justify-center gap-2',
									activeLeftTab === 'customers' ? 'border-blue-600 text-blue-600 bg-blue-50/50' : 'border-transparent text-gray-500 hover:text-gray-700 hover:bg-gray-50'
								]"
							>
								<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"/></svg>
								{{ __('Customers (Online)') }}
							</button>
							<button
								v-if="posSettingsStore.enableOrderMonitor"
								@click="activeLeftTab = 'orders'"
								:class="[
									'flex-1 py-3 text-sm font-medium border-b-2 transition-colors flex items-center justify-center gap-2',
									activeLeftTab === 'orders' ? 'border-orange-500 text-orange-600 bg-orange-50/50' : 'border-transparent text-gray-500 hover:text-gray-700 hover:bg-gray-50'
								]"
							>
								<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"/></svg>
								{{ __('Order Monitor') }}
							</button>
						</div>

						<!-- Content Area -->
						<div class="flex-1 flex flex-col min-h-0 relative">
							<div v-if="uiStore.isLoading" class="flex-1 flex items-center justify-center">
								<LoadingSpinner />
							</div>
							<template v-else>
								<keep-alive>
									<ItemsSelector
										v-if="activeLeftTab === 'items'"
										ref="itemsSelectorRef"
										:pos-profile="shiftStore.profileName"
										:cart-items="cartStore.invoiceItems"
										:currency="shiftStore.profileCurrency"
										@item-selected="handleItemSelected"
									/>
								</keep-alive>

								<CustomerSelector
									v-if="activeLeftTab === 'customers'"
									:pos-profile="shiftStore.profileName"
									@customer-selected="handleCustomerSelected"
								/>

								<OrderMonitor
									v-if="activeLeftTab === 'orders' && posSettingsStore.enableOrderMonitor"
									:pos-profile="shiftStore.profileName"
								/>
							</template>
						</div>
					</div>

					<!-- Draggable Divider (Desktop Only) -->
					<div
						v-if="uiStore.isDesktop"
						ref="dividerRef"
						role="separator"
						aria-orientation="vertical"
						@pointerdown="startResize"
						class="w-1 bg-gray-200 hover:bg-blue-400 cursor-col-resize relative flex-shrink-0 transition-[background-color] duration-100 hidden lg:block"
						:class="{
							'bg-blue-500': uiStore.isResizing,
							'pointer-events-none opacity-0': uiStore.isAnyDialogOpen,
							'z-[1]': !uiStore.isAnyDialogOpen,
						}"
					>
						<div
							class="absolute inset-y-0 -left-2 -right-2"
							style="cursor: col-resize"
						></div>
						<div
							class="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 w-1 h-12 bg-gray-400 rounded-full"
							:class="{
								'bg-blue-600': uiStore.isResizing,
								'bg-blue-500': !uiStore.isResizing,
							}"
							style="transition: background-color 0.1s ease; opacity: 0.8"
						></div>
					</div>

					<!-- Right: Invoice Cart (Desktop) / Tab Content (Mobile) -->
					<keep-alive>
						<div
							v-if="uiStore.isDesktop || uiStore.mobileActiveTab === 'cart'"
							:class="[
								'flex flex-col bg-gray-50 overflow-hidden',
								uiStore.isDesktop ? 'flex-1' : 'flex-1',
							]"
							style="min-width: 300px; contain: layout style paint"
						>
							<InvoiceCart
								:items="cartStore.invoiceItems"
								:customer="cartStore.customer"
								:subtotal="cartStore.subtotal"
								:tax-amount="cartStore.totalTax"
								:discount-amount="cartStore.totalDiscount + (cartStore.promoTransactionDiscount || 0)"
								:grand-total="cartStore.grandTotal"
								:pos-profile="shiftStore.profileName"
								:currency="shiftStore.profileCurrency"
								:applied-offers="cartStore.appliedOffers"
								:warehouses="profileWarehouses"
								@update-quantity="cartStore.updateItemQuantity"
								@remove-item="
									(itemCode, uom) => cartStore.removeItem(itemCode, uom)
								"
								@select-customer="handleCustomerSelected"
								@create-customer="handleCreateCustomer"
								@edit-customer="handleEditCustomer"
								@proceed-to-payment="handleProceedToPayment"
								@clear-cart="handleClearCart"
								@save-draft="handleSaveDraft"
								@apply-coupon="uiStore.showCouponDialog = true"
								@show-offers="uiStore.showOffersDialog = true"
								@remove-offer="
									(offer) =>
										cartStore.removeOffer(
											offer,
											shiftStore.currentProfile,
											offersDialogRef.value
										)
								"
								@update-uom="cartStore.changeItemUOM"
								@edit-item="handleEditItem"
								@view-shift="uiStore.showOpenShiftDialog = true"
								@show-drafts="uiStore.showDraftDialog = true"
								@show-history="uiStore.showHistoryDialog = true"
								@show-return="uiStore.showReturnDialog = true"
								@close-shift="handleCloseShift()"
							/>
						</div>
					</keep-alive>

					<!-- Mobile Floating Cart Button -->
					<button
						v-if="
							!uiStore.isDesktop &&
							uiStore.mobileActiveTab === 'items' &&
							cartStore.itemCount > 0
						"
						@click="uiStore.setMobileTab('cart')"
						class="lg:hidden fixed bottom-20 end-4 bg-gradient-to-r from-blue-600 to-blue-700 text-white rounded-full p-4 shadow-2xl hover:shadow-3xl hover:from-blue-700 hover:to-blue-800 active:from-blue-800 active:to-blue-900 transition-[background,box-shadow,transform] duration-200 z-50 touch-manipulation active:scale-95 ring-4 ring-blue-100"
						:aria-label="__('View cart with {0} items', [cartStore.itemCount])"
					>
						<div class="relative">
							<svg
								class="w-7 h-7"
								fill="none"
								stroke="currentColor"
								viewBox="0 0 24 24"
								stroke-width="2.5"
							>
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z"
								/>
							</svg>
							<span
								class="absolute -top-2 -end-2 bg-red-500 text-white text-xs font-bold rounded-full min-w-[22px] h-[22px] px-1 flex items-center justify-center shadow-lg animate-pulse"
							>
								{{ cartStore.itemCount }}
							</span>
						</div>
					</button>

					<!-- PWA Install Badge (Mobile Only) -->
					<InstallAppBadge />
				</div>
			</div>

			<!-- No Shift Placeholder -->
			<div
				v-else
				class="flex-1 flex items-center justify-center bg-gray-50"
				style="max-height: calc(100vh - 60px - var(--header-height, 60px))"
			>
				<div class="text-center">
					<div
						class="mx-auto flex items-center justify-center h-24 w-24 rounded-full bg-blue-100"
					>
						<svg
							class="h-12 w-12 text-blue-600"
							fill="none"
							stroke="currentColor"
							viewBox="0 0 24 24"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								stroke-width="2"
								d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
							/>
						</svg>
					</div>
					<h3 class="mt-4 text-lg font-medium text-gray-900">
						{{ __("Welcome to NursaPOS") }}
					</h3>
					<p class="mt-2 text-sm text-gray-500">
						{{ __("Buka shift dulu untuk mulai transaksi") }}
					</p>
					<Button
						variant="solid"
						theme="blue"
						@click="uiStore.showOpenShiftDialog = true"
						class="mt-6"
					>
						{{ __("Open Shift") }}
					</Button>
				</div>
			</div>

			<!-- Payment Dialog -->
		<PaymentDialog
			ref="paymentDialogRef"
			v-model="uiStore.showPaymentDialog"
			:grand-total="cartStore.grandTotal"
			:subtotal="cartStore.subtotal"
			:pos-profile="shiftStore.profileName"
			:currency="shiftStore.profileCurrency"
			:is-offline="offlineStore.isOffline"
			:allow-partial-payment="posSettingsStore.allowPartialPayment"
			:allow-credit-sale="posSettingsStore.allowCreditSale"
			:allow-customer-credit-payment="posSettingsStore.allowCustomerCreditPayment"
			:allow-write-off="posSettingsStore.allowWriteOffChange"
			:write-off-limit="shiftStore.writeOffLimit"
			:customer="cartStore.customer"
			:company="shiftStore.profileCompany"
			:additional-discount="cartStore.additionalDiscount"
			:items="cartStore.invoiceItems"
			:tax-amount="cartStore.totalTax"
			:discount-amount="cartStore.totalDiscount + (cartStore.promoTransactionDiscount || 0)"
			:rounding-adjustment="cartStore.roundingAdjustment"
			:target-doctype="cartStore.targetDoctype"
			:is-submitting="cartStore.isSubmitting"
			@payment-completed="handlePaymentCompleted"
			@update-additional-discount="handleAdditionalDiscountUpdate"
			@request-discount-auth="showDiscountAuthDialog = true"
		/>
		<DiscountAuthDialog
			v-model="showDiscountAuthDialog"
			:correct-passwords="posSettingsStore.discountPasswords"
			@authorized="paymentDialogRef?.openDiscountDialog()"
		/>

		<!-- Auto cup label popup after transaction -->
		<CupLabelDialog
			v-model="showAutoLabelDialog"
			:items="autoLabelItems"
			:remarks="autoLabelRemarks"
			:serving="autoLabelServing"
		/>

			<!-- Customer Selection Dialog -->
			<CustomerDialog
				v-model="uiStore.showCustomerDialog"
				:pos-profile="shiftStore.profileName"
				@customer-selected="handleCustomerSelected"
			/>

			<!-- Shift Opening Dialog -->
			<ShiftOpeningDialog
				v-model="uiStore.showOpenShiftDialog"
				@shift-opened="handleShiftOpened"
			/>

			<!-- Shift Closing Dialog -->
			<ShiftClosingDialog
				v-model="uiStore.showCloseShiftDialog"
				:opening-shift="shiftStore.currentShift?.name"
				@shift-closed="handleShiftClosed"
			/>

			<!-- Draft Invoices Dialog -->
			<DraftInvoicesDialog
				v-model="uiStore.showDraftDialog"
				:currency="shiftStore.profileCurrency"
				@load-draft="handleLoadDraft"
				@drafts-updated="draftsStore.updateDraftsCount"
			/>

			<!-- Return Invoice Dialog -->
			<ReturnInvoiceDialog
				v-model="uiStore.showReturnDialog"
				:pos-profile="shiftStore.profileName"
				:pos-opening-shift="shiftStore.currentShift?.name"
				:currency="shiftStore.profileCurrency"
				@return-created="handleReturnCreated"
			/>

			<!-- Coupon Dialog -->
			<CouponDialog
				v-model="uiStore.showCouponDialog"
				:subtotal="cartStore.subtotal"
				:items="cartStore.invoiceItems"
				:pos-profile="shiftStore.profileName"
				:customer="cartStore.customer?.name || cartStore.customer"
				:company="shiftStore.profileCompany"
				:currency="shiftStore.profileCurrency"
				:applied-coupons="cartStore.appliedCoupons"
				:coupon-total="cartStore.couponDiscountAmount"
				@coupon-applied="cartStore.addCoupon"
				@coupon-removed="cartStore.removeCoupon"
			/>

			<!-- Offers Dialog -->
			<OffersDialog
				ref="offersDialogRef"
				v-model="uiStore.showOffersDialog"
				:subtotal="cartStore.subtotal"
				:items="cartStore.invoiceItems"
				:pos-profile="shiftStore.profileName"
				:customer="cartStore.customer?.name || cartStore.customer"
				:company="shiftStore.profileCompany"
				:currency="shiftStore.profileCurrency"
				:applied-offers="cartStore.appliedOffers"
				@apply-offer="handleApplyOffer"
				@remove-offer="
					(offer) =>
						cartStore.removeOffer(
							offer,
							shiftStore.currentProfile,
							offersDialogRef.value
						)
				"
			/>

			<!-- Batch/Serial Dialog -->
			<BatchSerialDialog
				v-model="uiStore.showBatchSerialDialog"
				:item="cartStore.pendingItem"
				:quantity="cartStore.pendingItemQty"
				:warehouse="shiftStore.profileWarehouse"
				:pos-profile="cartStore.posProfile"
				@batch-serial-selected="handleBatchSerialSelected"
			/>

			<!-- Generic Item Selection Dialog -->
			<ItemSelectionDialog
				v-model="uiStore.showItemSelectionDialog"
				:item="cartStore.pendingItem"
				:mode="cartStore.selectionMode"
				:pos-profile="shiftStore.profileName"
				:currency="shiftStore.profileCurrency"
				@option-selected="handleOptionSelected"
			/>

			<!-- Invoice History Dialog -->
			<InvoiceHistoryDialog
				v-model="uiStore.showHistoryDialog"
				:pos-profile="shiftStore.profileName"
				:pos-opening-shift="shiftStore.currentShift?.name"
				:currency="shiftStore.profileCurrency"
				@view-invoice="handleViewInvoice"
				@print-invoice="handlePrintInvoice"
				@return-created="handleReturnCreated"
			/>

			<!-- Offline Invoices Dialog -->
			<OfflineInvoicesDialog
				v-model="uiStore.showOfflineInvoicesDialog"
				:is-offline="offlineStore.isOffline"
				:pending-invoices="offlineStore.pendingInvoicesList"
				:is-syncing="offlineStore.isSyncing"
				:currency="shiftStore.profileCurrency"
				@sync-all="handleSyncAll"
				@delete-invoice="handleDeleteOfflineInvoice"
				@retry-invoice="handleRetryOfflineInvoice"
				@edit-invoice="handleEditOfflineInvoice"
				@print-invoice="handlePrintOfflineInvoice"
				@return-invoice="handleReturnOfflineInvoice"
				@refresh="offlineStore.loadPendingInvoices"
			/>

			<!-- Persetujuan leader outlet (via WhatsApp) sebelum edit/hapus transaksi
			     offline yang belum tersinkron. Menutup celah: kasir bisa mengubah/
			     menghapus penjualan sebelum tercatat. Offline = diblokir. -->
			<LeaderApprovalDialog
				v-model="showLeaderApprovalDialog"
				:invoice="approvalCtx.invoice"
				:action="approvalCtx.action"
				:pos-profile="shiftStore.profileName"
				:currency="shiftStore.profileCurrency"
				@approved="onLeaderApproved"
				@closed="onLeaderApprovalClosed"
			/>

			<!-- Create/Edit Customer Dialog -->
			<CreateCustomerDialog
				v-model="uiStore.showCreateCustomerDialog"
				:pos-profile="shiftStore.profileName"
				:initial-name="uiStore.initialCustomerName"
				:customer="editCustomer"
				@customer-created="handleCustomerCreated"
				@customer-updated="handleCustomerUpdated"
			/>

			<!-- Promotion Management -->
			<PromotionManagement
				v-model="showPromotionManagement"
				:pos-profile="shiftStore.profileName"
				:company="shiftStore.profileCompany"
				:currency="shiftStore.profileCurrency"
				@promotion-saved="handlePromotionSaved"
			/>

			<!-- POS Settings -->
			<POSSettings
				v-model="showPOSSettings"
				:pos-profile="shiftStore.profileName"
				:current-warehouse="shiftStore.profileWarehouse"
				@warehouse-changed="handleWarehouseChanged"
			/>

			<!-- Printer Settings -->
			<PrinterSettingsDialog
				v-if="showPrinterSettings"
				@close="showPrinterSettings = false"
			/>

			<!-- Valuation Rate Warning -->
			<ValuationWarningDialog />

			<!-- Stock Lookup Dialog (Products Menu) -->
			<WarehouseAvailabilityDialog
				v-model="showStockLookup"
				mode="search"
				:pos-profile="shiftStore.profileName"
				:company="shiftStore.profileCompany"
			/>

			<!-- Journal Entry -->
			<JournalEntryManagement
				v-model="showJournalEntry"
				:pos-profile="shiftStore.profileName"
				:currency="shiftStore.profileCurrency"
			/>

			<!-- POS Closing -->
			<POSClosingManagement
				v-model="showPOSClosing"
				:pos-profile="shiftStore.profileName"
				:currency="shiftStore.profileCurrency"
			/>

			<!-- Delivery Request -->
			<DeliveryRequestManagement
				v-model="showDeliveryNotes"
				:pos-profile="shiftStore.profileName"
				:currency="shiftStore.profileCurrency"
				:open-detail-name="deliveryRequestDetailToOpen"
			/>

			<!-- Online Order -->
			<OnlineOrderManagement
				v-model="showOnlineOrders"
				:pos-profile="shiftStore.profileName"
				:pos-opening-shift="shiftStore.currentShift?.name"
				:currency="shiftStore.profileCurrency"
			/>

			<!-- Invoice Management -->
			<InvoiceManagement
				v-model="showInvoiceManagement"
				:pos-profile="shiftStore.profileName"
				:pos-opening-shift="shiftStore.currentShift?.name"
				:currency="shiftStore.profileCurrency"
				:draft-invoices="draftsStore.drafts"
				@view-invoice="handleViewInvoice"
				@print-invoice="handlePrintInvoice"
				@print-delivery-note="handlePrintDeliveryNote"
				@load-draft="handleLoadDraftFromManagement"
				@delete-draft="handleDeleteDraft"
				@refresh-history="draftsStore.loadDrafts"
				@delivery-request-created="handleDeliveryRequestCreated"
			/>

			<!-- Invoice Detail Dialog -->
			<InvoiceDetailDialog
				v-model="showInvoiceDetail"
				:invoice-name="selectedInvoiceForView"
				:invoice-data="selectedInvoiceForViewData"
				:pos-profile="shiftStore.profileName"
				:currency="shiftStore.profileCurrency"
				@print-invoice="handlePrintInvoice"
			/>

			<!-- Sync Status Dialog -->
			<SyncStatusDialog
				v-if="showSyncStatusDialog"
				@close="showSyncStatusDialog = false"
				@open-offline-invoices="handleOpenOfflineInvoicesFromSync"
			/>

			<!-- Print Format Dialog -->
			<PrintFormatDialog
				v-model="showFormatDialog"
				:current-format="printFormat"
				@format-selected="setPrintFormat"
			/>

			<!-- Clear Cart Confirmation Dialog -->
			<Dialog
				v-model="uiStore.showClearCartDialog"
				:options="{ title: __('Clear Cart?'), size: 'xs' }"
			>
				<template #body-content>
					<div class="py-3">
						<p class="text-sm text-gray-600">
							{{ __("Remove all {0} items from cart?", [cartStore.itemCount]) }}
						</p>
					</div>
				</template>
				<template #actions>
					<div class="flex gap-2 w-full">
						<Button
							class="flex-1"
							variant="subtle"
							@click="uiStore.showClearCartDialog = false"
						>
							{{ __("Cancel") }}
						</Button>
						<Button
							class="flex-1"
							variant="solid"
							theme="red"
							@click="confirmClearCart"
						>
							{{ __("Clear All") }}
						</Button>
					</div>
				</template>
			</Dialog>

			<!-- Logout Confirmation Dialog -->
			<Dialog
				v-model="uiStore.showLogoutDialog"
				:options="{ title: __('Sign Out Confirmation'), size: 'md' }"
				:dismissable="!session.logout.loading"
			>
				<template #body-content>
					<!-- WITH SHIFT OPEN -->
					<div v-if="shiftStore.hasOpenShift" class="px-4 py-5">
						<div class="text-center mb-6">
							<div
								class="mx-auto flex items-center justify-center h-16 w-16 rounded-full bg-gradient-to-br from-red-100 to-red-200 shadow-md mb-4"
							>
								<svg
									class="h-8 w-8 text-red-600"
									fill="none"
									stroke="currentColor"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										stroke-width="2"
										d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
									/>
								</svg>
							</div>
							<h3 class="text-lg font-bold text-red-600 mb-2">
								{{ __("Your Shift is Still Open!") }}
							</h3>
							<p class="text-sm text-gray-600 max-w-sm mx-auto">
								{{
									__("Close your shift first to save all transactions properly")
								}}
							</p>
						</div>

						<!-- Action Buttons -->
						<div class="space-y-3 max-w-md mx-auto">
							<!-- Recommended Action - BLUE -->
							<button
								@click="logoutWithCloseShift"
								:disabled="session.logout.loading"
								class="w-full flex items-center justify-center px-5 py-4 bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white font-semibold rounded-lg shadow-lg hover:shadow-blue-500/30 transition-[background,box-shadow,opacity,transform] duration-200 disabled:opacity-50 disabled:cursor-not-allowed transform hover:scale-[1.02] active:scale-[0.98]"
							>
								<svg
									class="w-5 h-5 me-2"
									fill="none"
									stroke="currentColor"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										stroke-width="2"
										d="M9 12l2 2 4-4M7.835 4.697a3.42 3.42 0 001.946-.806 3.42 3.42 0 014.438 0 3.42 3.42 0 001.946.806 3.42 3.42 0 013.138 3.138 3.42 3.42 0 00.806 1.946 3.42 3.42 0 010 4.438 3.42 3.42 0 00-.806 1.946 3.42 3.42 0 01-3.138 3.138 3.42 3.42 0 00-1.946.806 3.42 3.42 0 01-4.438 0 3.42 3.42 0 00-1.946-.806 3.42 3.42 0 01-3.138-3.138 3.42 3.42 0 00-.806-1.946 3.42 3.42 0 010-4.438 3.42 3.42 0 00.806-1.946 3.42 3.42 0 013.138-3.138z"
									/>
								</svg>
								{{ __("Close Shift & Sign Out") }}
							</button>

							<!-- Alternative Actions -->
							<div class="grid grid-cols-2 gap-2">
								<button
									@click="confirmLogout"
									:disabled="session.logout.loading"
									class="px-4 py-3 bg-gradient-to-r from-red-500 to-red-600 hover:from-red-600 hover:to-red-700 text-white font-semibold text-sm rounded-lg shadow-md hover:shadow-red-500/30 transition-[background,box-shadow,opacity] duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
								>
									{{ __("Skip & Sign Out") }}
								</button>
								<button
									@click="uiStore.showLogoutDialog = false"
									:disabled="session.logout.loading"
									class="px-4 py-3 bg-white hover:bg-gray-50 text-gray-700 font-semibold text-sm rounded-lg transition-[background-color,border-color,opacity] duration-200 disabled:opacity-50 disabled:cursor-not-allowed border border-gray-300 hover:border-gray-400"
								>
									{{ __("Cancel") }}
								</button>
							</div>
						</div>
					</div>

					<!-- WITHOUT SHIFT (Simple confirmation) -->
					<div v-else class="px-4 py-5">
						<div class="text-center mb-6">
							<div
								class="mx-auto flex items-center justify-center h-16 w-16 rounded-full bg-gradient-to-br from-red-100 to-red-200 shadow-md mb-4"
							>
								<svg
									class="h-8 w-8 text-red-600"
									fill="none"
									stroke="currentColor"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										stroke-width="2"
										d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"
									/>
								</svg>
							</div>
							<h3 class="text-lg font-bold text-red-600 mb-2">
								{{ __("Sign Out?") }}
							</h3>
							<p class="text-sm text-gray-600">
								{{ __("You will be logged out of NursaPOS") }}
							</p>
						</div>

						<div class="grid grid-cols-2 gap-3 max-w-sm mx-auto">
							<button
								@click="uiStore.showLogoutDialog = false"
								:disabled="session.logout.loading"
								class="px-5 py-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg shadow-md hover:shadow-blue-500/30 transition-[background-color,box-shadow,opacity,transform] duration-200 disabled:opacity-50 transform hover:scale-[1.02] active:scale-[0.98]"
							>
								{{ __("Cancel") }}
							</button>
							<button
								@click="confirmLogout"
								:disabled="session.logout.loading"
								class="px-5 py-4 bg-gradient-to-r from-red-600 to-red-700 hover:from-red-700 hover:to-red-800 text-white font-semibold rounded-lg shadow-lg hover:shadow-red-500/30 transition-[background,box-shadow,opacity,transform] duration-200 disabled:opacity-50 disabled:cursor-not-allowed transform hover:scale-[1.02] active:scale-[0.98]"
							>
								<span v-if="!session.logout.loading">{{ __("Sign Out") }}</span>
								<span v-else class="flex items-center justify-center">
									<svg
										class="animate-spin h-5 w-5 me-2"
										fill="none"
										viewBox="0 0 24 24"
									>
										<circle
											class="opacity-25"
											cx="12"
											cy="12"
											r="10"
											stroke="currentColor"
											stroke-width="4"
										></circle>
										<path
											class="opacity-75"
											fill="currentColor"
											d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
										></path>
									</svg>
									{{ __("Signing Out...") }}
								</span>
							</button>
						</div>
					</div>
				</template>
			</Dialog>

			<!-- Success Dialog -->
			<Dialog
				v-model="uiStore.showSuccessDialog"
				:options="{ title: __('Invoice Created Successfully'), size: 'md' }"
			>
				<template #body-content>
					<div class="text-center py-6">
						<div
							class="mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-green-100"
						>
							<svg
								class="h-6 w-6 text-green-600"
								fill="none"
								stroke="currentColor"
								viewBox="0 0 24 24"
							>
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									stroke-width="2"
									d="M5 13l4 4L19 7"
								/>
							</svg>
						</div>
						<h3 class="mt-4 text-lg font-medium text-gray-900">
							{{
								__("Invoice {0} created successfully!", [uiStore.lastInvoiceName])
							}}
						</h3>
						<p class="mt-2 text-sm text-gray-500">
							{{ __("Paid: {0}", [formatCurrency(uiStore.lastPaidAmount)]) }}
						</p>
					</div>
				</template>
				<template #actions>
					<div class="flex gap-2">
						<Button variant="subtle" @click="uiStore.showSuccessDialog = false">
							{{ __("Close") }}
						</Button>
						<Button
							variant="solid"
							theme="blue"
							@click="
								() => {
									handlePrintInvoice({ name: uiStore.lastInvoiceName });
									uiStore.showSuccessDialog = false;
								}
							"
						>
							{{ __("Print Invoice") }}
						</Button>
					</div>
				</template>
			</Dialog>

			<!-- Error Dialog -->
			<Dialog
				v-model="uiStore.showErrorDialog"
				:options="{ title: uiStore.errorDialogTitle || __('Kesalahan'), size: 'md' }"
			>
				<template #body-content>
					<div class="py-3">
						<p class="text-sm text-gray-700 whitespace-pre-line">
							{{ uiStore.errorDialogMessage || __("Terjadi kesalahan yang tidak terduga.") }}
						</p>
						<div
							v-if="uiStore.errorDetails"
							class="mt-3 pt-3 border-t border-gray-200"
						>
							<p class="text-xs text-gray-500">{{ uiStore.errorDetails }}</p>
						</div>
					</div>
				</template>
				<template #actions>
					<div class="flex justify-between items-center w-full">
						<Button
							v-if="
								uiStore.errorRetryAction === 'sync' &&
								uiStore.errorRetryActionData?.failedInvoiceId
							"
							variant="outline"
							theme="red"
							@click="handleDeleteFailedInvoice"
						>
							{{ __("Delete Invoice") }}
						</Button>
						<div v-else></div>
						<div class="flex gap-2">
							<Button variant="subtle" @click="uiStore.clearError()">
								{{ __("Close") }}
							</Button>
							<Button
								v-if="uiStore.errorRetryAction"
								variant="solid"
								@click="handleErrorRetry"
							>
								{{ __("Try Again") }}
							</Button>
						</div>
					</div>
				</template>
			</Dialog>

			<!-- Clear Cache Overlay -->
			<ClearCacheOverlay
				ref="clearCacheOverlayRef"
				:show="showClearCacheDialog"
				@cancel="showClearCacheDialog = false"
				@confirm="confirmClearCache"
			/>

			<!-- Update Required Overlay -->
			<UpdateRequiredOverlay
				:show="versionCheck.updateRequired.value"
				@confirm="versionCheck.performHardRefresh"
			/>

			<!-- Order Reminder -->
			<Transition name="reminder-slide">
				<div
					v-if="showOrderReminder && posSettingsStore.enableOrderMonitor"
					class="fixed top-24 left-1/2 -translate-x-1/2 z-50 w-full max-w-sm px-4"
				>
					<div class="bg-white border-2 border-orange-400 rounded-2xl shadow-xl p-4">
						<div class="flex items-start gap-3">
							<div class="shrink-0 w-10 h-10 bg-orange-100 rounded-full flex items-center justify-center text-xl">⚠️</div>
							<div class="flex-1 min-w-0">
								<p class="text-sm font-bold text-gray-800">{{ pendingOrderCount }} pesanan belum selesai!</p>
								<p class="text-xs text-gray-500 mt-0.5">Jangan lupa tandai pesanan yang sudah selesai di Order Monitor.</p>
							</div>
						</div>
						<div class="flex gap-2 mt-3">
							<button
								@click="goToOrderMonitor"
								class="flex-1 py-2 text-xs font-semibold rounded-lg bg-orange-500 hover:bg-orange-600 text-white transition-colors"
							>
								Lihat Order
							</button>
							<button
								@click="dismissOrderReminder"
								class="px-4 py-2 text-xs font-semibold rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-600 transition-colors"
							>
								Tutup
							</button>
						</div>
					</div>
				</div>
			</Transition>

		<!-- Footer -->
		<POSFooter />
	</div>
</template>

<script>
// Module-scoped init guard — prevents redundant heavy initialization
// when component remounts due to translationVersion changes.
// Tracks the profile name so a shift change correctly re-initializes.
// Both are reassigned elsewhere in this file (search _posInitPromise /
// _initializedProfile) — must be `let`, not `const`. Declaring them const
// was a pre-existing bug from the ported code: every reassignment threw
// "Assignment to constant variable", silently aborting init mid-way
// (caught by Vue's lifecycle-hook error handling, not a hard crash) and
// leaving the UI on stale/default state — e.g. an empty item catalog and a
// blank POS Profile, looking like the shift-opening dialog got bypassed.
let _initializedProfile = null
let _posInitPromise = null
</script>

<script setup>
import ShiftClosingDialog from "@/components/ShiftClosingDialog.vue";
import ShiftOpeningDialog from "@/components/ShiftOpeningDialog.vue";
import ClearCacheOverlay from "@/components/common/ClearCacheOverlay.vue";
import UpdateRequiredOverlay from "@/components/common/UpdateRequiredOverlay.vue";
import LoadingSpinner from "@/components/common/LoadingSpinner.vue";
import POSFooter from "@/components/common/POSFooter.vue";
import ManagementSlider from "@/components/pos/ManagementSlider.vue";
import POSHeader from "@/components/pos/POSHeader.vue";
import BatchSerialDialog from "@/components/sale/BatchSerialDialog.vue";
import CouponDialog from "@/components/sale/CouponDialog.vue";
import CreateCustomerDialog from "@/components/sale/CreateCustomerDialog.vue";
import CustomerDialog from "@/components/sale/CustomerDialog.vue";
import DraftInvoicesDialog from "@/components/sale/DraftInvoicesDialog.vue";
import InvoiceCart from "@/components/sale/InvoiceCart.vue";
import InvoiceHistoryDialog from "@/components/sale/InvoiceHistoryDialog.vue";
import ItemSelectionDialog from "@/components/sale/ItemSelectionDialog.vue";
import CustomerSelector from "@/components/sale/CustomerSelector.vue"
import ItemsSelector from "@/components/sale/ItemsSelector.vue";
import OrderMonitor from "@/components/sale/OrderMonitor.vue";
import OffersDialog from "@/components/sale/OffersDialog.vue";
import OfflineInvoicesDialog from "@/components/sale/OfflineInvoicesDialog.vue";
import LeaderApprovalDialog from "@/components/sale/LeaderApprovalDialog.vue";
import PaymentDialog from "@/components/sale/PaymentDialog.vue";
import DiscountAuthDialog from "@/components/sale/DiscountAuthDialog.vue";
import CupLabelDialog from "@/components/sale/CupLabelDialog.vue";
import PromotionManagement from "@/components/sale/PromotionManagement.vue";
import ReturnInvoiceDialog from "@/components/sale/ReturnInvoiceDialog.vue";
import ValuationWarningDialog from "@/components/sale/ValuationWarningDialog.vue";
import WarehouseAvailabilityDialog from "@/components/sale/WarehouseAvailabilityDialog.vue";
import POSSettings from "@/components/settings/POSSettings.vue";
import PrinterSettingsDialog from "@/components/pos/PrinterSettingsDialog.vue";
import InvoiceManagement from "@/components/invoices/InvoiceManagement.vue";
import JournalEntryManagement from "@/components/journal/JournalEntryManagement.vue";
import POSClosingManagement from "@/components/journal/POSClosingManagement.vue";
import DeliveryRequestManagement from "@/components/journal/DeliveryRequestManagement.vue";
import OnlineOrderManagement from "@/components/journal/OnlineOrderManagement.vue";
import InvoiceDetailDialog from "@/components/invoices/InvoiceDetailDialog.vue";
import { useRealtimeStock } from "@/composables/useRealtimeStock";
import { useSyncedDataRefresh } from "@/composables/useSyncedDataRefresh";
import { usePOSEvents } from "@/composables/usePOSEvents";
import { useLocale } from "@/composables/useLocale";
import { session } from "@/data/session";
import { useUserData } from "@/data/user";
import { parseError } from "@/utils/errorHandler";
import { offlineWorker } from "@/utils/offline/workerClient";
import { offlineState } from "@/utils/offline/offlineState";
import { cacheInvoiceHistory, getCachedInvoiceHistory } from "@/utils/offline/sync";
import { generateOfflineInvoiceId } from "@/utils/offline/invoiceId";
import { printInvoiceByName, printInvoiceCustom } from "@/utils/printInvoice";
import { refreshPoleConfig, showItem as poleShowItem, showIdle as poleShowIdle } from "@/utils/poleDisplay";
import { reportStage } from "@/utils/checkoutTiming";
import { findItemsWithoutName, formatItemsWithoutNameError } from "@/utils/invoice";
import { usePrintFormat } from "@/composables/usePrintFormat";
import { useVersionCheck } from "@/composables/useVersionCheck";
import PrintFormatDialog from "@/components/pos/PrintFormatDialog.vue";
import { Button, Dialog, createResource } from "frappe-ui";
import { call } from "@/utils/apiWrapper";
import { computed, onMounted, onUnmounted, ref, watch, toRaw } from "vue";
import { useToast } from "@/composables/useToast";

import { useCustomerSearchStore } from "@/stores/customerSearch";
import { useItemSearchStore } from "@/stores/itemSearch";
import { useStockStore } from "@/stores/stock";
// Pinia Stores
import { usePOSCartStore } from "@/stores/posCart";
import { usePOSDraftsStore } from "@/stores/posDrafts";
import { usePOSOffersStore } from "@/stores/posOffers";
import { usePOSSettingsStore } from "@/stores/posSettings";
import { usePOSShiftStore } from "@/stores/posShift";
import { usePOSSyncStore } from "@/stores/posSync";
import { usePOSUIStore } from "@/stores/posUI";
import SyncStatusDialog from "@/components/pos/SyncStatusDialog.vue";
import { logger } from "@/utils/logger";

// Initialize stores
const cartStore = usePOSCartStore();
const shiftStore = usePOSShiftStore();
const uiStore = usePOSUIStore();
const offlineStore = usePOSSyncStore();
const draftsStore = usePOSDraftsStore();
const posSettingsStore = usePOSSettingsStore();
const itemStore = useItemSearchStore();
const stockStore = useStockStore();
const customerSearchStore = useCustomerSearchStore();
const offersStore = usePOSOffersStore();
// Note: settingsStore is an alias to posSettingsStore (same Pinia store singleton)
const settingsStore = posSettingsStore;

// ── Customer pole display ──────────────────────────────────────────────────
// Mirror the cart onto a serial customer-facing display when one is configured
// (Pengaturan Printer → Pole Display). Every call is best-effort and no-ops
// when no display is attached, so this never affects checkout. The payment
// screen (total/change) is driven from PaymentDialog.vue; here we show the
// item just rung up, and the idle text when the cart is empty.
// `quantity × price_list_rate` — the same per-line gross the receipt prints.
function poleLineTotal(item) {
	const qty = item?.quantity ?? item?.qty ?? 0;
	const rate = item?.price_list_rate ?? item?.rate ?? 0;
	return Math.trunc(qty * rate);
}
// Show the current cart on the customer display: the most recently added line
// (it sits at the end of the cart) so the customer sees the price of what was
// just scanned/tapped, or the idle text when the cart is empty.
function refreshPoleFromCart() {
	// While the payment dialog is open it owns the display (total/change).
	if (uiStore.showPaymentDialog) return;
	const items = cartStore.invoiceItems;
	if (!items || items.length === 0) {
		poleShowIdle();
		return;
	}
	const last = items[items.length - 1];
	poleShowItem(last.item_name || last.item_code, poleLineTotal(last));
}
// Show idle/the restored cart once the display config is known at startup.
refreshPoleConfig().then(refreshPoleFromCart);
watch(() => cartStore.invoiceItems, refreshPoleFromCart, { deep: true });
// The payment dialog closing without completing (cashier cancelled) leaves the
// cart unchanged, so the item watcher won't re-fire — restore the view here.
watch(
	() => uiStore.showPaymentDialog,
	(open) => {
		if (!open) refreshPoleFromCart();
	},
);

// Print Format Composable
const { printFormat, showFormatDialog, setPrintFormat, promptForFormat, getEffectiveFormat, getPaperSize } = usePrintFormat();

// Real-time stock updates
const { onStockUpdate } = useRealtimeStock();

// Pick up promos pulled by the 2-minute background sync without a restart
useSyncedDataRefresh("offers", async () => {
	const changed = await offersStore.reloadFromCache(shiftStore.profileName);
	if (changed) cartStore.reevaluateOffersAfterSync();
});

// POS Events system
const {
	onWarehouseChanged,
	onPricingChanged,
	onStockPolicyChanged,
	onSettingsChanged,
	onSalesOperationsChanged,
} = usePOSEvents();

// Initialize toast
const { showSuccess, showError, showWarning } = useToast();
const versionCheck = useVersionCheck();

// Initialize logger
const log = logger.create("POSSale");

// App version
// Set from the root package.json at build time (renderer/vite.config.js).
const appVersion = __APP_VERSION__;

// User data composable
const { userName, userImage } = useUserData();

// Offline reason text — used by POSHeader to distinguish "server down" from "no internet"
const offlineReason = computed(() => {
	if (!offlineStore.isOffline) return ""
	if (offlineStore.isServerDown) return __("Server sedang tidak tersedia")
	return __("Tidak ada koneksi internet")
});

// Locale composable for RTL support
const { isRTL } = useLocale();

// Component refs
const itemsSelectorRef = ref(null);
const offersDialogRef = ref(null);
const containerRef = ref(null);
const dividerRef = ref(null);
const pendingPaymentAfterCustomer = ref(false);
const logoutAfterClose = ref(false);
const editCustomer = ref(null); // Customer being edited (null for create mode)
const showClearCacheDialog = ref(false);
const clearCacheOverlayRef = ref(null);

// Invoice detail dialog state
const showInvoiceDetail = ref(false);
const selectedInvoiceForView = ref(null);
const selectedInvoiceForViewData = ref(null);

// Debounce timer for offer reapplication
const offerReapplyTimer = ref(null);

// Performance: Cache previous cart state to avoid unnecessary reapplications
let previousCartHash = "";

// Helper function to compute cart hash
function computeCartHash() {
	return cartStore.invoiceItems
		.map(
			(i) =>
				`${i.item_code}-${i.quantity}-${i.rate}-${i.discount_percentage || 0}-${
					i.discount_amount || 0
				}-${i.uom || ""}-${i.warehouse || ""}`
		)
		.join("|");
}

// Promotion dialog
const showPromotionManagement = ref(false);

// Settings dialog
const showPOSSettings = ref(false);
const showPrinterSettings = ref(false);

// Stock Lookup dialog (Products menu)
const showStockLookup = ref(false);

// Invoice Management dialog
const showInvoiceManagement = ref(false);

// Journal Entry dialog
const showJournalEntry = ref(false);
const showPOSClosing = ref(false);
const showDeliveryNotes = ref(false);
const showOnlineOrders = ref(false);
const pendingOnlineOrderCount = ref(0);
const deliveryRequestDetailToOpen = ref("");

// Discount auth dialog (rendered here, outside PaymentDialog, to avoid frappe-ui focus trap)
const paymentDialogRef = ref(null);
const showDiscountAuthDialog = ref(false);

// Auto cup label popup after transaction
const showAutoLabelDialog = ref(false);
const autoLabelItems = ref([]);
const autoLabelRemarks = ref("");
const autoLabelServing = ref("");

// Warehouse availability dialog state
const showWarehouseDialog = ref(false)
const warehouseDialogItem = ref(null)

const activeLeftTab = ref('items')

// ============================================================================
// ORDER REMINDER
// ============================================================================
const REMINDER_THRESHOLD = 5
const REMINDER_COOLDOWN_MS = 3 * 60 * 1000 // 3 minutes
const REMINDER_POLL_MS = 60 * 1000 // check every 1 minute

const showOrderReminder = ref(false)
const pendingOrderCount = ref(0)
let reminderLastDismissed = 0
let reminderPollTimer = null

async function checkPendingOrders() {
	if (!posSettingsStore.enableOrderMonitor) return
	try {
		const now = new Date()
		const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
		const result = await call("pos_next.api.order_tracking.get_order_tracking", {
			date: localDate,
			pos_profile: shiftStore.profileName || undefined,
		})
		const count = (result || []).length
		pendingOrderCount.value = count
		const cooldownExpired = Date.now() - reminderLastDismissed > REMINDER_COOLDOWN_MS
		if (count >= REMINDER_THRESHOLD && cooldownExpired) {
			showOrderReminder.value = true
		} else if (count < REMINDER_THRESHOLD) {
			showOrderReminder.value = false
		}
	} catch (_) {}
}

function dismissOrderReminder() {
	showOrderReminder.value = false
	reminderLastDismissed = Date.now()
}

function goToOrderMonitor() {
	showOrderReminder.value = false
	reminderLastDismissed = Date.now()
	activeLeftTab.value = "orders"
}

onMounted(() => {
	if (posSettingsStore.enableOrderMonitor) {
		// Initial check after a short delay to let POS finish loading
		setTimeout(checkPendingOrders, 3000)
		// Periodic poll every minute — no Socket.IO channel to push this
		// instead (see server/sync/scheduler.js), so polling is the only
		// way other terminals' progress shows up here.
		reminderPollTimer = setInterval(checkPendingOrders, REMINDER_POLL_MS)
	}
})

onUnmounted(() => {
	if (reminderPollTimer) clearInterval(reminderPollTimer)
})

// Infinite scroll refstory data (used by InvoiceManagement component)
const invoiceHistoryData = ref([]);

// Sync Status Dialog
const showSyncStatusDialog = ref(false);

// Add a watcher for offline mode to prompt for print format
watch(
	() => offlineStore.isOffline,
	(isNwOffline) => {
		if (isNwOffline) {
			promptForFormat();
		}
	}
);

// Freeze promo/offer recalculation while the payment dialog is open so the
// grand total the cashier sees and confirms cannot silently drift (via async
// debounced offer re-evaluation) before it is captured for submission.
watch(
	() => uiStore.showPaymentDialog,
	(isOpen) => {
		if (isOpen) {
			cartStore.lockOffersForCheckout();
		} else {
			cartStore.unlockOffersForCheckout();
		}
	}
);

// Stock sync status
const isStockSyncActive = ref(false);

// Warehouses state and resource
const warehousesList = ref([]);

const warehousesResource = createResource({
	url: "pos_next.api.pos_profile.get_warehouses",
	makeParams() {
		return {
			pos_profile: shiftStore.profileName,
		};
	},
	auto: false,
	onSuccess(data) {
		const warehouses = data?.message || data || [];
		warehousesList.value = warehouses;
	},
	onError(error) {
		log.error("Error loading warehouses:", error);
		warehousesList.value = [];
	},
});

// Watch for profile changes to load warehouses
watch(
	() => shiftStore.profileName,
	(newProfile) => {
		if (newProfile) {
			warehousesResource.reload();
		}
	},
	{ immediate: true }
);

// Computed for warehouses - returns all warehouses for the company
const profileWarehouses = computed(() => {
	if (warehousesList.value.length > 0) {
		return warehousesList.value.map((w) => ({
			name: w.name,
			warehouse: w.warehouse_name || w.name,
		}));
	}
	// Fallback to profile warehouse if API hasn't loaded yet
	if (shiftStore.profileWarehouse) {
		return [
			{
				name: shiftStore.profileWarehouse,
				warehouse: shiftStore.profileWarehouse,
			},
		];
	}
	return [];
});

// Resize state
let resizeState = null;
let bodyStyleSnapshot = null;

onMounted(async () => {
	// Window resize listeners (passive for better performance)
	const handleResize = () => {
		uiStore.setWindowWidth(window.innerWidth);
		updateLayoutBounds();
	};
	window.addEventListener("resize", handleResize, { passive: true });

	// Keyboard shortcuts for POS operations
	const handleKeyboard = (e) => {
		const activeEl = document.activeElement;
		const isInputFocused = ["INPUT", "TEXTAREA", "SELECT"].includes(activeEl?.tagName);
		const isSearchFocused = activeEl?.id === "item-search";

		// Skip if user is typing in an input/textarea — EXCEPT End when search input is focused
		if (isInputFocused && !(e.key === "End" && isSearchFocused)) return;
		// Skip if any dialog is open (payment dialog has its own shortcuts)
		if (uiStore.showPaymentDialog) return;

		switch (e.key) {
			case "F1":
				e.preventDefault();
				document.getElementById("item-search")?.focus();
				break;
			case "End":
				e.preventDefault();
				handleProceedToPayment();
				break;
			case "F5":
				e.preventDefault();
				if (!cartStore.isEmpty) handleSaveDraft();
				break;
			case "F6":
				e.preventDefault();
				uiStore.showDraftDialog = true;
				break;
		}
	};
	window.addEventListener("keydown", handleKeyboard);

	// Clean up keyboard listener
	onUnmounted(() => {
		window.removeEventListener("keydown", handleKeyboard);
		window.removeEventListener("resize", handleResize);
	});

	// Set up real-time stock update listener
	const cleanup = onStockUpdate(async (stockUpdates) => {
		// Filter updates to only include items from our warehouse(s)
		const profileWarehouses = shiftStore.profileWarehouse
			? [shiftStore.profileWarehouse]
			: warehousesList.value.map((w) => w.warehouse_name || w.name);

		const relevantUpdates = stockUpdates.filter((update) =>
			profileWarehouses.includes(update.warehouse)
		);

		if (relevantUpdates.length > 0) {
			// Apply stock updates - Pinia auto-updates UI!
			stockStore.update(relevantUpdates);
			await offlineWorker.updateStockQuantities(relevantUpdates);
		}
	});

	// Set up POS events listeners
	// Listen to warehouse changes from settings
	onWarehouseChanged(async ({ newWarehouse, oldWarehouse }) => {
		log.info(`Event: Warehouse changed from ${oldWarehouse} to ${newWarehouse}`);
		await handleWarehouseChanged(newWarehouse);
	});

	// Listen to pricing changes from settings
	onPricingChanged(async ({ changes }) => {
		log.info("Event: Pricing settings changed", changes);

		// Update tax_inclusive setting if it changed
		if (changes.hasOwnProperty("tax_inclusive")) {
			const newTaxInclusive = changes.tax_inclusive.new;
			log.info(
				`Updating tax_inclusive from ${changes.tax_inclusive.old} to ${newTaxInclusive}`
			);

			// Update the cart store tax inclusive setting
			cartStore.setTaxInclusive(newTaxInclusive);

			// Reload tax rules to ensure they're applied with the new setting
			// This is critical because tax_inclusive affects how taxes are calculated
			try {
				log.info("Reloading tax rules with new tax_inclusive setting...");
				await cartStore.loadTaxRules(shiftStore.currentShift?.pos_profile, {
					tax_inclusive: newTaxInclusive,
				});
				log.info("Tax rules reloaded successfully");
			} catch (error) {
				log.error("Failed to reload tax rules:", error);
			}
		}

		// Recalculate cart items if there are any
		if (cartStore.invoiceItems.length > 0) {
			cartStore.invoiceItems.forEach((item) => {
				cartStore.recalculateItem(item);
			});
			cartStore.rebuildIncrementalCache();

			const message = changes.hasOwnProperty("tax_inclusive")
				? __("Tax mode updated. Cart recalculated with new tax settings.")
				: __("Discount settings changed. Cart recalculated.");

			showSuccess(message);
		} else if (changes.hasOwnProperty("tax_inclusive")) {
			// Show feedback even if cart is empty
			showSuccess(
				changes.tax_inclusive.new
					? __(
							"Prices are now tax-inclusive. This will apply to new items added to cart."
					  )
					: __(
							"Prices are now tax-exclusive. This will apply to new items added to cart."
					  )
			);
		}
	});

	// Listen to stock policy changes
	onStockPolicyChanged(({ changes, requiresReload }) => {
		log.info("Event: Stock policy changed", changes);

		if (changes.allow_negative_stock) {
			const isNowAllowed = changes.allow_negative_stock.new;

			const message = isNowAllowed
				? __("Negative stock sales are now allowed")
				: __("Negative stock sales are now restricted");

			showSuccess(message);
		}
	});

	// Listen to sales operations changes
	onSalesOperationsChanged(({ changes }) => {
		log.info("Event: Sales operations settings changed", changes);

		// Reload settings in the store to get fresh values
		posSettingsStore.reloadSettings();

		// Show notification for specific important changes
		const changeLabels = {
			allow_credit_sale: __("Credit Sale"),
			allow_return: __("Returns"),
			allow_write_off_change: __("Write Off Change"),
			allow_partial_payment: __("Partial Payment"),
			silent_print: __("Silent Print"),
		};

		const changedSettings = Object.keys(changes)
			.map((key) => changeLabels[key])
			.filter(Boolean)
			.join(", ");

		if (changedSettings) {
			showSuccess(__("{0} settings applied immediately", [changedSettings]));
		}
	});

	// Listen to general settings changes (catch-all for any setting change)
	onSettingsChanged(async ({ changes }) => {
		log.info("Event: Settings changed", changes);

		// Reload settings to ensure all computed properties are fresh
		await posSettingsStore.reloadSettings();
	});

	// Store cleanup function for unmount
	onUnmounted(cleanup);

	try {
		// Start timers for current time and shift duration
		shiftStore.startTimers();

		// Skip heavy initialization if already completed for this profile
		// (e.g., remount from translationVersion change). Pinia stores are
		// singletons — their state survives component remounts.
		const currentProfileName = shiftStore.profileName;
		if (_initializedProfile && _initializedProfile === currentProfileName) {
			log.debug("Skipping init — already initialized (remount)");
			updateLayoutBounds();
			return;
		}

		// If another mount is already running init, wait for it instead of duplicating
		if (_posInitPromise) {
			log.debug("Init already in progress, waiting...");
			try {
				await _posInitPromise;
			} catch {
				// Original caller handles errors; this mount just waits
			}
			updateLayoutBounds();
			return;
		}

		_posInitPromise = initPOS();
		await _posInitPromise;
		_posInitPromise = null;

		updateLayoutBounds();
	} catch (error) {
		_posInitPromise = null;
		log.error("Error checking shift:", error);
	} finally {
		uiStore.setLoading(false);
	}

	async function initPOS() {
		const { hasShift, serverReachable } = await shiftStore.checkShift();

		// If checkShift fell back to cached data, tell offlineState immediately
		// so the preload step below uses the correct code path without waiting
		// for the background ping to complete (which has a 150 ms debounce).
		if (!serverReachable) {
			offlineState.setServerOnline(false)
		}

		if (!hasShift) {
			uiStore.showOpenShiftDialog = true;
			return;
		}

		if (!shiftStore.currentProfile) return;

		cartStore.posProfile = shiftStore.profileName;
		cartStore.posOpeningShift = shiftStore.currentShift?.name;

		// Set warehouse context early (synchronous, no API call)
		if (shiftStore.profileWarehouse) {
			stockStore.setWarehouse(shiftStore.profileWarehouse);
		}

		// Reveal the item grid now, not after settings/tax rules finish below.
		// uiStore.isLoading is the ONLY thing gating <ItemsSelector> (see the
		// v-if a few hundred lines up), and browsing/searching items has no
		// actual dependency on POS Settings or tax rules — those only matter
		// once an item is in the cart, where they're already applied
		// reactively as they arrive. Measured live: this sequential chain
		// (checkShift -> settings -> tax rules) was adding 30-40s before the
		// item search box became usable, none of it item-catalog-related.
		// The outer onMounted's `finally { uiStore.setLoading(false) }` still
		// runs after full completion too — harmless, already false by then.
		uiStore.setLoading(false);

		// Fast-path: server is down — skip all server-dependent calls (settings,
		// tax rules) and go straight to offline mode using cached IndexedDB data.
		// This prevents another 10-second wait after checkShift already detected
		// that the server is unreachable.
		if (!serverReachable) {
			await Promise.allSettled([
				cartStore.setDefaultCustomer(),
				offlineStore.checkOfflineCacheAvailability(),
				draftsStore.updateDraftsCount(),
				// Best-effort even offline — falls back to whatever's cached in
				// IndexedDB from a previous session (see both stores' offline
				// branches). Not guaranteed to have anything, but costs nothing
				// to try, and puts the cart in a warm state immediately if it does.
				customerSearchStore.loadAllCustomers(shiftStore.profileName),
				offersStore.ensureOffersFetched(shiftStore.profileName).catch(() => {}),
			]);
			_initializedProfile = shiftStore.profileName;
			return;
		}

		// Server is reachable — normal initialization path.
		// Fire independent operations in parallel while settings load.
		// Settings must complete before tax rules, but the rest are independent.
		const settingsPromise = posSettingsStore.loadSettings(shiftStore.profileName);

		const backgroundOps = Promise.allSettled([
			cartStore.setDefaultCustomer(),
			offlineStore.preloadDataForOffline(shiftStore.currentProfile),
			draftsStore.updateDraftsCount(),
			// Warm these up right at shift-open, while the connection has just
			// been confirmed reachable, instead of waiting for the cashier's
			// first search/cart-add to discover a promo/customer fetch is slow
			// or failing. InvoiceCart.vue's own on-mount calls become no-ops
			// once these resolve (loadAllCustomers/ensureOffersFetched both
			// skip re-fetching once they already have data) — this just gives
			// them a head start with the best chance of a healthy connection,
			// and a full retry budget before the cashier can even reach the
			// cart. Failures here still get a real second shot later — the
			// offer's own retry/banner (triggerOfferProcessing) and the
			// customer store's own retry (loadAllCustomers) both still run on
			// their normal triggers regardless of how this attempt goes.
			customerSearchStore.loadAllCustomers(shiftStore.profileName),
			offersStore.ensureOffersFetched(shiftStore.profileName).catch(() => {}),
		]);

		// Wait for settings (required for tax rules) + all background ops
		const [settingsResult] = await Promise.allSettled([settingsPromise, backgroundOps]);

		if (settingsResult.status === "rejected") {
			log.error("Failed to load POS settings:", settingsResult.reason);
			return;
		}

		log.info("POS Settings loaded:", {
			allowPartialPayment: posSettingsStore.allowPartialPayment,
		});

		// Load tax rules (depends on settings being loaded)
		await cartStore.loadTaxRules(shiftStore.profileName, posSettingsStore.settings);

		_initializedProfile = shiftStore.profileName;
	}
});

watch(
	() => shiftStore.hasOpenShift,
	(value) => {
		if (value && typeof window !== "undefined") {
			updateLayoutBounds();
		}
	}
);

// Watch for cart changes to re-apply offers
// Comprehensive watcher that detects all cart changes including:
// - Items added/removed (length changes)
// - Quantity changes
// - Rate/price changes
// - Discount changes
// - Item properties that affect offers
watch(
	() => computeCartHash(),
	(newHash) => {
		// Only proceed if there are applied offers
		if (cartStore.appliedOffers.length === 0) {
			return;
		}

		// Skip if cart content hasn't actually changed
		if (newHash === previousCartHash) {
			return;
		}

		previousCartHash = newHash;

		// Clear existing timer to prevent multiple API calls
		if (offerReapplyTimer.value) {
			clearTimeout(offerReapplyTimer.value);
		}

		// Set new timer - reapply offers after 500ms of no changes
		offerReapplyTimer.value = setTimeout(async () => {
			// reapplyOffer now rethrows on failure (see posCart.js) so its
			// primary caller, triggerOfferProcessing, can retry/warn — this
			// is a separate, supplementary trigger, so just log rather than
			// leaving an unhandled rejection.
			try {
				await cartStore.reapplyOffer(shiftStore.currentProfile);
			} catch (err) {
				log.error("reapplyOffer (cart watcher) failed", err);
			}
		}, 500);
	}
);

// Watch for customer changes - customer affects which offers are applicable
watch(
	() => cartStore.customer,
	(newCustomer, oldCustomer) => {
		const newCustomerName = newCustomer?.name || newCustomer;
		const oldCustomerName = oldCustomer?.name || oldCustomer;

		// Only reapply if customer actually changed
		if (newCustomerName !== oldCustomerName) {
			// Clear existing timer
			if (offerReapplyTimer.value) {
				clearTimeout(offerReapplyTimer.value);
			}

			// Reapply offers immediately when customer changes
			// This will discover newly eligible offers even if cart has no current offers
			offerReapplyTimer.value = setTimeout(async () => {
				try {
					await cartStore.reapplyOffer(shiftStore.currentProfile);
				} catch (err) {
					log.error("reapplyOffer (customer watcher) failed", err);
				}
			}, 300);
		}
	},
	{ deep: true }
);

// Watch for applied offers changes - handle when offers are added/removed
watch(
	() => cartStore.appliedOffers.length,
	() => {
		// When offers are added or removed, update the cart hash to reflect new state
		if (cartStore.invoiceItems.length > 0) {
			previousCartHash = computeCartHash();
		}
	}
);

// ============================================================================
// PERIODIC STOCK SYNC - Setup when items are loaded
// ============================================================================

// Track if periodic sync has been initialized
let periodicSyncConfigured = false;
let lastSyncWarehouse = null;
let lastSyncItemSignature = "";

// Watch for items to be loaded or changed, then configure periodic stock sync
watch(
	() => {
		const items = itemStore.allItems;
		const warehouse = shiftStore.profileWarehouse;
		const count = items.length;

		// Create signature from item codes to detect catalog changes even with same count
		const signature =
			count > 0
				? `${items[0]?.item_code || ""}-${items[Math.floor(count / 2)]?.item_code || ""}-${
						items[count - 1]?.item_code || ""
				  }`
				: "";

		return { count, warehouse, signature };
	},
	async ({ count, warehouse, signature }, oldValue) => {
		// Only proceed if we have a warehouse and items are loaded
		if (!warehouse || count === 0) return;

		const warehouseChanged = warehouse !== lastSyncWarehouse;
		const itemsChanged = signature !== lastSyncItemSignature;

		// Initial configuration when items first load
		if (!periodicSyncConfigured && count > 0) {
			log.info(`Items loaded (${count}), configuring periodic stock sync`);
			await setupPeriodicStockSync(warehouse);
			periodicSyncConfigured = true;
			lastSyncWarehouse = warehouse;
			lastSyncItemSignature = signature;
		}
		// Update configuration when warehouse changes or items change (including replacements)
		else if (periodicSyncConfigured && (warehouseChanged || itemsChanged)) {
			if (warehouseChanged) {
				log.info(
					`Warehouse changed (${lastSyncWarehouse} → ${warehouse}), updating periodic stock sync`
				);
			} else {
				log.info(
					`Items changed (catalog replacement or new items), updating periodic stock sync`
				);
			}
			await updatePeriodicStockSyncItems(warehouse);
			lastSyncWarehouse = warehouse;
			lastSyncItemSignature = signature;
		}
	}
);

onUnmounted(() => {
	// Note: resize and keyboard listeners are cleaned up in the inner onUnmounted
	// registered inside onMounted (which has access to the named handler references)
	stopResize();

	// Stop periodic stock sync on unmount
	offlineWorker.stopStockSync().catch(() => {});
});

// ============================================================================
// PERIODIC STOCK SYNC
// ============================================================================

/**
 * Setup and start periodic stock sync from worker (called when items first load)
 */
async function setupPeriodicStockSync(warehouse) {
	try {
		// Check if user has enabled stock sync in settings
		let syncEnabled = false;
		let syncIntervalMs = 60000; // Default 60 seconds

		try {
			const savedSettings = localStorage.getItem("pos_stock_sync_settings");
			if (savedSettings) {
				const parsed = JSON.parse(savedSettings);
				syncEnabled = parsed.enabled ?? false;
				syncIntervalMs = (parsed.intervalSeconds ?? 60) * 1000;
			}
		} catch (error) {
			log.error("Failed to load stock sync settings:", error);
		}

		// Get all currently loaded item codes from the item store
		const itemCodes = itemStore.allItems.map((item) => item.item_code);

		// Configure stock sync with warehouse and items
		const config = await offlineWorker.configureStockSync({
			warehouse,
			itemCodes,
			intervalMs: syncIntervalMs,
		});

		log.info("Periodic stock sync configured:", config);

		// Only start sync if user has enabled it
		if (syncEnabled) {
			const result = await offlineWorker.startStockSync();
			log.success("Periodic stock sync started:", result.status);
			isStockSyncActive.value = true;
		} else {
			log.info("Stock sync is disabled in settings (not starting)");
			isStockSyncActive.value = false;
		}

		// Listen for stock sync completion events (regardless of enabled state)
		window.addEventListener("stockSyncComplete", handleStockSyncComplete);
		window.addEventListener("stockSyncError", handleStockSyncError);

		// Poll stock sync status every 10 seconds to update the indicator
		const statusPollInterval = setInterval(async () => {
			try {
				const status = await offlineWorker.getStockSyncStatus();
				isStockSyncActive.value = status.enabled;
			} catch (error) {
				// Ignore errors
			}
		}, 10000);

		// Cleanup on unmount
		onUnmounted(() => {
			clearInterval(statusPollInterval);
		});
	} catch (error) {
		log.error("Failed to setup periodic stock sync:", error);
	}
}

/**
 * Handle stock sync completion from worker
 */
async function handleStockSyncComplete(event) {
	const { updated, total, duration } = event.detail;

	log.success(`Background stock sync: ${updated}/${total} items updated in ${duration}ms`);

	// The worker has already updated IndexedDB
	// Now we need to refresh the Pinia stock store from IndexedDB or server
	if (updated > 0) {
		// Trigger a refresh of displayed stock
		// Note: refresh() now preserves reservations internally
		try {
			await stockStore.refresh(null, shiftStore.profileWarehouse);
		} catch (err) {
			log.error("Failed to refresh stock after background sync:", err);
		}

		// Refresh cache stats to update the "Last Sync" timestamp in the tooltip
		try {
			const stats = await offlineWorker.getCacheStats();
			itemStore.cacheStats = stats;
		} catch (error) {
			log.error("Failed to refresh cache stats:", error);
		}
	}
}

/**
 * Handle stock sync errors from worker
 */
function handleStockSyncError(event) {
	const { message } = event.detail;
	log.warn("Background stock sync error:", message);
}

/**
 * Update periodic stock sync with newly loaded items
 * Called when more items are loaded dynamically (pagination, background cache)
 */
async function updatePeriodicStockSyncItems(warehouse) {
	try {
		// Get all currently loaded item codes
		const itemCodes = itemStore.allItems.map((item) => item.item_code);

		// Reconfigure worker with updated item list
		await offlineWorker.configureStockSync({
			warehouse,
			itemCodes,
			// Keep existing interval setting
		});

		log.info(`Updated periodic stock sync with ${itemCodes.length} items`);
	} catch (error) {
		log.error("Failed to update periodic stock sync items:", error);
	}
}

// Cleanup event listeners on unmount
onUnmounted(() => {
	window.removeEventListener("stockSyncComplete", handleStockSyncComplete);
	window.removeEventListener("stockSyncError", handleStockSyncError);
});

// Handlers
async function handleShiftOpened() {
	uiStore.showOpenShiftDialog = false;
	if (shiftStore.currentProfile) {
		cartStore.posProfile = shiftStore.profileName;
		cartStore.posOpeningShift = shiftStore.currentShift?.name;
		// Load POS Settings first to get tax_inclusive setting
		await posSettingsStore.loadSettings(shiftStore.profileName);
		// Load tax rules with tax_inclusive setting
		await cartStore.loadTaxRules(shiftStore.profileName, posSettingsStore.settings);
	}
	showSuccess(__("You can now start making sales"));
}

function handleShiftClosed() {
	uiStore.showCloseShiftDialog = false;
	showSuccess(__("Shift closed successfully"));

	// Check if logout should happen after closing shift
	if (logoutAfterClose.value) {
		logoutAfterClose.value = false;
		// Clear all dialog states to prevent stale state on next login
		uiStore.resetAllDialogs();
		session.logout.submit();
	} else {
		setTimeout(() => {
			uiStore.showOpenShiftDialog = true;
		}, 500);
	}
}

function handleItemSelected(item, autoAdd = false) {
	// Auto-add mode
	if (autoAdd) {
		try {
			// Check if item has resolved barcode data (weighted/priced)
			if (item.resolved_qty && item.resolved_barcode_type) {
				// Get the unit price for the resolved UOM from uom_prices, or fall back to item rate
				const resolvedUom = item.resolved_uom || item.uom;
				const unitRate = item.uom_prices?.[resolvedUom] || item.rate;

				const resolvedItem = {
					...item,
					uom: resolvedUom,
					rate: unitRate,
					price_list_rate: unitRate,
					is_resolved_barcode: true, // Mark as readonly
				};
				cartStore.addItem(resolvedItem, item.resolved_qty, true, shiftStore.currentProfile);
			} else {
				cartStore.addItem(item, 1, true, shiftStore.currentProfile);
			}
		} catch (error) {
			uiStore.showError(
				__("Gagal Menambahkan Item"),
				error.message,
				__("Item: {0}", [item.item_code])
			);
		}
		return;
	}

	// Check stock availability first (before any dialogs)
	// Skip validation for:
	// - batch/serial items (they have their own validation in the dialog)
	// - template items with variants (variants carry their own stock)
	// Product Bundles have calculated stock based on component availability
	if (
		settingsStore.shouldEnforceStockValidation() &&
		(item.is_stock_item || item.is_bundle) &&
		!item.has_serial_no &&
		!item.has_batch_no &&
		!item.has_variants
	) {
		const actualQty = Math.floor(item.actual_qty ?? item.stock_qty ?? 0);

		if (actualQty <= 0) {
			showError(
				item.is_bundle
					? __(
							'"{0}" tidak bisa dimasukkan ke keranjang. Stok bundle habis dan stok minus tidak diizinkan.',
							[item.item_name]
					  )
					: __(
							'"{0}" tidak bisa dimasukkan ke keranjang. Stok item habis dan stok minus tidak diizinkan.',
							[item.item_name]
					  )
			);
			return;
		}
	}

	// Check for variants
	if (item.has_variants) {
		cartStore.setPendingItem(item, 1, "variant");
		uiStore.showItemSelectionDialog = true;
		return;
	}

	// Check for UOMs
	if (item.item_uoms && item.item_uoms.length > 0) {
		cartStore.setPendingItem(item, 1, "uom");
		uiStore.showItemSelectionDialog = true;
		return;
	}

	// Check for batch/serial
	if (item.has_batch_no || item.has_serial_no) {
		cartStore.setPendingItem(item, 1);
		uiStore.showBatchSerialDialog = true;
		return;
	}

	// Add to cart
	try {
		cartStore.addItem(item, 1, false, shiftStore.currentProfile);
	} catch (error) {
		uiStore.showError(
			__("Gagal Menambahkan Item"),
			error.message,
			__("Item: {0}", [item.item_code])
		);
	}
}

async function handleEditItem(updatedItem) {
	await cartStore.updateItemDetails(updatedItem.item_code, updatedItem);
}

function handleAdditionalDiscountUpdate(discountAmount) {
	// Update the additional discount value in the cart store
	cartStore.additionalDiscount = discountAmount;

	// Rebuild the cache to recalculate totals
	cartStore.rebuildIncrementalCache();
}

function handleCustomerSelected(selectedCustomer) {
	if (selectedCustomer) {
		cartStore.setCustomer(selectedCustomer);
		uiStore.showCustomerDialog = false;
		showSuccess(__("{0} selected", [selectedCustomer.customer_name]));

		if (pendingPaymentAfterCustomer.value) {
			pendingPaymentAfterCustomer.value = false;
			handleProceedToPayment();
		}
	} else {
		cartStore.setCustomer(null);
	}
}

function handleCreateCustomer(searchValue) {
	editCustomer.value = null; // Clear edit mode
	uiStore.setInitialCustomerName(searchValue || "");
	uiStore.showCreateCustomerDialog = true;
}

function handleEditCustomer(customer) {
	editCustomer.value = customer; // Set customer for edit mode
	uiStore.setInitialCustomerName("");
	uiStore.showCreateCustomerDialog = true;
}

// Promos are re-read from the ERP right before payment, so the total the
// cashier is about to collect reflects the promos as they are in ERP right now.
// Bounded and never throws: a slow or failing ERP must not hold up checkout —
// the list already in memory (or the cache) is used instead.
async function refreshOffersBeforePayment() {
	if (offlineStore.isOffline || !shiftStore.profileName) return;
	const within = (promise, ms) =>
		Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms))]);
	try {
		const changed = await within(offersStore.refreshOffers(shiftStore.profileName), 3000);
		// The dialog freezes offer recalculation when it opens, so a changed
		// list has to be applied to the cart first
		if (changed === true) await within(cartStore.reevaluateOffersAfterSync(), 4000);
	} catch (error) {
		log.warn("Could not refresh promos before payment", error);
	}
}

async function handleProceedToPayment() {
	if (versionCheck.updateRequired.value) {
		showWarning(__("Sistem perlu diperbarui sebelum dapat melanjutkan transaksi. Silakan refresh halaman."));
		return;
	}

	if (cartStore.isEmpty) {
		showWarning(__("Tambahkan item ke keranjang sebelum lanjut ke pembayaran"));
		return;
	}

	const customerValue = cartStore.customer?.name || cartStore.customer;
	if (!customerValue && !shiftStore.profileCustomer) {
		showWarning(__("Pilih pelanggan sebelum melanjutkan"));
		uiStore.showCustomerDialog = true;
		pendingPaymentAfterCustomer.value = true;
		return;
	}

	await refreshOffersBeforePayment();
	uiStore.showPaymentDialog = true;
}

async function handleDeleteFailedInvoice() {
	if (!uiStore.errorRetryActionData?.failedInvoiceId) return;

	const invoiceId = uiStore.errorRetryActionData.failedInvoiceId;
	uiStore.clearError();

	try {
		// Same leader-approval gate as the Offline Invoices dialog: a failed
		// invoice is still an unsynced sale, so deleting it needs approval too.
		const invoice = offlineStore.pendingInvoicesList.find((i) => i.id === invoiceId);
		const approvalName = await requestLeaderApproval(invoice, "Delete");
		if (!approvalName) return;
		await offlineStore.deleteOfflineInvoice(invoiceId, {
			approvalName,
			action: "Delete",
		});
	} catch (error) {
		// Error is handled in the store
	}
}

async function handleErrorRetry() {
	uiStore.clearError();
	if (uiStore.errorRetryAction === "payment") {
		setTimeout(() => {
			uiStore.showPaymentDialog = true;
		}, 300);
	} else if (uiStore.errorRetryAction === "sync") {
		await offlineStore.loadPendingInvoices();
		setTimeout(() => {
			handleSyncClick();
		}, 300);
	}
}

/**
 * Save the current cart as an offline invoice (queued for sync), print/show
 * success, and clear the cart. Used for the normal offline checkout flow.
 */
// Deleting a draft takes a row lock on tabSeries that every checkout shares,
// so it can lose to a lock timeout under load. Retry in the background with a
// growing, jittered delay instead of failing silently and orphaning the draft
// (the server also sweeps leftover drafts on a schedule).
async function deleteServerDraftWithRetry(draftName, attempts = 3) {
	for (let i = 0; i < attempts; i++) {
		try {
			await call("pos_next.api.invoices.delete_invoice", { invoice: draftName });
			return true;
		} catch (e) {
			if (i === attempts - 1) {
				log.warn("Failed to delete server draft " + draftName, e);
				return false;
			}
			await new Promise((r) => setTimeout(r, 3000 * (i + 1) + Math.random() * 1500));
		}
	}
	return false;
}

async function saveCurrentTransactionOffline(paymentData, customerValue, draftIdToDelete) {
	// Use the same item transformation as online flow for consistency
	// This ensures rate, discount_percentage, discount_amount, and pricing_rules
	// are all correctly formatted for ERPNext
	const preparedItems = cartStore.formatItemsForSubmission(cartStore.invoiceItems);

	const now = new Date();
	const offlineName = generateOfflineInvoiceId(shiftStore.profileName, userName.value, now);

	const _offlinePromoDiscount = cartStore.promoTransactionDiscount || 0
	const invoiceData = {
		pos_profile: cartStore.posProfile,
		posa_pos_opening_shift: cartStore.posOpeningShift,
		customer: customerValue || shiftStore.profileCustomer,
		items: preparedItems,
		payments: JSON.parse(JSON.stringify(cartStore.payments)),
		sales_team: JSON.parse(JSON.stringify(cartStore.salesTeam || [])),
		grand_total: cartStore.grandTotal,
		total_tax: cartStore.totalTax,
		total_discount: cartStore.totalDiscount,
		// Mirror the online path: promoTransactionDiscount is folded into
		// discount_amount so ERPNext applies the full promo+manual discount
		// to grand_total during validate. Without this, the cashier-facing
		// total and the synced invoice total diverge, leaving an outstanding.
		discount_amount: (cartStore.additionalDiscount || 0) + _offlinePromoDiscount,
		promo_discount_amount: _offlinePromoDiscount,
		apply_discount_on: "Grand Total",
		// Every stacked POS Coupon (pos_coupons), plus coupon_code /
		// coupon_discount_amount for the first one and the total.
		...cartStore.couponPayload(),
		write_off_amount: paymentData.write_off_amount || 0,
		redeem_loyalty_points: paymentData.redeem_loyalty_points || 0,
		loyalty_points: paymentData.loyalty_points || 0,
		loyalty_amount: paymentData.loyalty_amount || 0,
		loyalty_points_balance: paymentData.loyalty_points_balance ?? null,
		loyalty_program: paymentData.loyalty_program || null,
		loyalty_redemption_account: paymentData.loyalty_redemption_account || null,
		loyalty_redemption_cost_center: paymentData.loyalty_redemption_cost_center || null,
		remarks: paymentData.remarks || null,
		custom_serving: paymentData.serving || null,

		// Keep real posting time when synced — use local date (not UTC) so
		// midnight transactions in UTC+7 don't land on yesterday's date.
		set_posting_time: 1,
		posting_date: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`,
		posting_time: now.toTimeString().split(" ")[0],

		// Custom offline invoice ID — persists to ERPNext on sync
		name: offlineName,
	};

	// Daily queue/order number — assigned by the LOCAL server at checkout (not
	// the ERP, which is offline-first and only numbers at sync) so it can be
	// printed on the receipt right now. The backend keeps a client-set
	// order_number instead of reassigning it, so this is the final number.
	// Best-effort: a failure here must never block the sale.
	if (posSettingsStore.enableOrderNumber) {
		try {
			const res = await fetch("http://127.0.0.1:8871/invoices/next-order-number", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					pos_profile: invoiceData.pos_profile,
					posting_date: invoiceData.posting_date,
					// Let the local server decide if this basket needs a queue
					// number: only sales with a made-to-order (café) item get
					// one; pure FMCG/retail baskets are skipped.
					item_codes: preparedItems.map((i) => i.item_code),
				}),
			});
			const d = await res.json().catch(() => ({}));
			if (res.ok && d.order_number) invoiceData.order_number = d.order_number;
		} catch (e) {
			log.warn("Failed to assign local order number:", e);
		}
	}

	const saveStartedAt = performance.now();
	await offlineStore.saveInvoiceOffline(invoiceData);
	reportStage("local-save", saveStartedAt, { invoice: offlineName, items: preparedItems.length });
	uiStore.showPaymentDialog = false;

	// Capture items for the auto cup-label popup before cart is cleared.
	const pendingLabelItems = posSettingsStore.allowCupLabelPrint
		? cartStore.invoiceItems
			.filter((i) => !i.is_free_item)
			.map((i) => ({ item_name: i.item_name || i.item_code, qty: i.quantity || i.qty || 1 }))
		: [];

	// Build print data BEFORE clearing cart (cart data will be gone after clear)
	const offlinePrintData = {
		...invoiceData,
		company: shiftStore.company || invoiceData.company || "POS",
		customer_name: cartStore.customer?.customer_name || cartStore.customer?.name || cartStore.customer || invoiceData.customer,
		owner: userName.value || "Administrator",
		paid_amount: paymentData.paid_amount || 0,
		change_amount: paymentData.change_amount || 0,
		outstanding_amount: paymentData.outstanding_amount || 0,
	};

	cartStore.clearCart();
	// Reset cart hash after successful payment
	previousCartHash = "";

	// Delete draft after successful save
	if (draftIdToDelete) {
		if (cartStore.currentDraftIsServer && !offlineStore.isOffline) {
			deleteServerDraftWithRetry(draftIdToDelete);
		} else {
			draftsStore.deleteDraft(draftIdToDelete);
		}
	}

	// Auto-print: print directly, show toast only (no success dialog)
	// No auto-print: show success dialog (has its own Print button)
	if (shiftStore.autoPrintEnabled) {
		try {
			const printStartedAt = performance.now();
			await printInvoiceCustom(offlinePrintData, getPaperSize() === "80mm" ? "80 PRINTER" : "58 PRINTER");
			reportStage("print", printStartedAt, { invoice: offlineName, paper_size: getPaperSize() });
			showSuccess(__("Invoice saved offline and sent to printer"));
		} catch (printError) {
			log.warn("Offline print failed:", printError);
			showWarning(__("Invoice tersimpan offline, tapi gagal dicetak"));

			// Record this in the ERP Error Log so support can see WHY printing
			// failed at a given outlet (driver issue, printer offline, wrong
			// port, etc.) without needing the cashier's console — same
			// mechanism used for offline invoice/customer sync failures (see
			// server/sync/push.js's handleSyncFailure). Best-effort: a failed
			// log call must never surface as a second error on top of the
			// print failure itself.
			call("pos_next.api.utilities.log_client_error", {
				title: "POS Print Failed After Checkout",
				message: printError?.message || String(printError),
				context: JSON.stringify({
					invoice: offlineName,
					pos_profile: shiftStore.profileName || null,
					paper_size: getPaperSize(),
					offline: offlineStore.isOffline,
				}),
			}).catch(() => {});
		}
	} else {
		uiStore.showSuccess(
			offlineName,
			invoiceData.grand_total,
			paymentData.paid_amount
		);
		showSuccess(__("Invoice saved offline. Will sync when online"));
	}

	// Auto-show cup label popup when it's enabled for this POS profile
	if (pendingLabelItems.length > 0) {
		autoLabelItems.value = pendingLabelItems;
		autoLabelRemarks.value = paymentData.remarks || "";
		autoLabelServing.value = paymentData.serving || "";
		showAutoLabelDialog.value = true;
	}
}

// Re-entrancy guard: on a lagging machine the cashier hits Enter several times
// while the first checkout is still awaiting, and every queued Enter used to
// save its own copy of the same cart (5 identical invoices).
let isCheckingOut = false;

async function handlePaymentCompleted(paymentData) {
	if (isCheckingOut) {
		log.warn("Checkout already in progress, ignoring duplicate submit");
		return;
	}
	isCheckingOut = true;
	try {
		const customerValue = cartStore.customer?.name || cartStore.customer;
		if (!customerValue && !shiftStore.profileCustomer) {
			showWarning(__("Pilih pelanggan sebelum melanjutkan"));
			uiStore.showPaymentDialog = false;
			uiStore.showCustomerDialog = true;
			return;
		}

		// Block checkout before the sale is queued — a nameless row is only
		// rejected later by ERPNext at sync time, after the customer has left.
		const itemsWithoutName = findItemsWithoutName(cartStore.invoiceItems);
		if (itemsWithoutName.length > 0) {
			showError(formatItemsWithoutNameError(itemsWithoutName));
			uiStore.showPaymentDialog = false;
			return;
		}

		// The payment dialog normally guarantees a fully-covered cart, but a
		// delayed/duplicate submit from the PREVIOUS sale's dialog can arrive
		// after the cart was refilled (TASMAR281019040096: new 23.500 cart saved
		// with the old sale's 15.900 payment). Verify against the live cart.
		if (cartStore.invoiceItems.length === 0) {
			log.warn("Checkout ignored: cart is empty");
			uiStore.showPaymentDialog = false;
			return;
		}
		if (!posSettingsStore.allowPartialPayment && !paymentData.is_credit_sale) {
			const covered =
				(paymentData.payments || []).reduce((sum, p) => sum + (Number.parseFloat(p.amount) || 0), 0) +
				(paymentData.loyalty_amount || 0) +
				(paymentData.write_off_amount || 0);
			if (covered + 1 < cartStore.grandTotal) {
				log.warn("Checkout blocked: payment does not cover cart total", {
					covered,
					grandTotal: cartStore.grandTotal,
				});
				showError(__("Pembayaran tidak sesuai dengan total keranjang. Silakan ulangi pembayaran."));
				uiStore.showPaymentDialog = false;
				return;
			}
		}

		cartStore.clearPayments();
		if (paymentData.payments && Array.isArray(paymentData.payments)) {
			paymentData.payments.forEach((p) => {
				cartStore.addPayment({
					mode_of_payment: p.mode_of_payment,
					amount: p.amount,
					type: p.type,
				});
			});
		}

		// Store sales team data if provided
		cartStore.setSalesTeam(paymentData.sales_team || []);

		// Set delivery date for Sales Orders
		if (paymentData.delivery_date) {
			cartStore.setDeliveryDate(paymentData.delivery_date);
		}

		// Set write-off amount if provided
		if (paymentData.write_off_amount && paymentData.write_off_amount > 0) {
			cartStore.setWriteOffAmount(paymentData.write_off_amount);
		}

		// Set loyalty data if provided
		cartStore.setLoyaltyData({
			redeem_loyalty_points: paymentData.redeem_loyalty_points || 0,
			loyalty_points: paymentData.loyalty_points || 0,
			loyalty_amount: paymentData.loyalty_amount || 0,
			loyalty_program: paymentData.loyalty_program || null,
			loyalty_redemption_account: paymentData.loyalty_redemption_account || null,
			loyalty_redemption_cost_center: paymentData.loyalty_redemption_cost_center || null,
		});

		// Store remarks for invoice
		if (paymentData.remarks) {
			cartStore.setRemarks(paymentData.remarks);
		}

		// Delete draft if it exists (since we're submitting/saving invoice)
		const draftIdToDelete = cartStore.currentDraftId;

		// Offline-first, always: every sale is written to the local queue
		// immediately (no network round-trip on the critical checkout path)
		// and pushed to the real Frappe server later by the background sync
		// scheduler (server/sync/push.js + scheduler.js, every ~2 minutes and
		// on app start) — never blocking or delaying checkout on a live
		// server call. This used to only happen when offlineStore.isOffline
		// was true; the online branch (direct update_invoice/submit_invoice)
		// is intentionally no longer used for the main sale path.
		await saveCurrentTransactionOffline(paymentData, customerValue, draftIdToDelete);
	} catch (error) {
		// Checkout always writes to the local queue now (see above) — this
		// only fires if that local write itself failed (e.g. local server
		// down), not a real Frappe server error, so there's no "retry
		// online, fall back to a server draft" case to handle here anymore.
		log.error("Error saving invoice offline:", error);

		const errorContext = parseError(error);

		uiStore.showPaymentDialog = false;
		uiStore.showError(
			errorContext.title || __("Kesalahan"),
			errorContext.message || __("Terjadi kesalahan yang tidak terduga"),
			errorContext.technicalDetails || null,
			errorContext.retryable ? "payment" : null
		);

		if (errorContext.type === "error") {
			showError(errorContext.message);
		} else if (errorContext.type === "warning") {
			showWarning(errorContext.message);
		} else {
			showWarning(errorContext.message);
		}
	} finally {
		isCheckingOut = false;
	}
}

function handleClearCart() {
	if (cartStore.isEmpty) return;
	uiStore.showClearCartDialog = true;
}

function confirmClearCart() {
	cartStore.clearCart();
	// Reset cart hash when cart is cleared
	previousCartHash = "";
	uiStore.showClearCartDialog = false;
	showSuccess(__("All items removed from cart"));
}

async function handleOptionSelected(option) {
	if (!cartStore.pendingItem) return;

	try {
		if (option.type === "variant") {
			const variant = option.data;

			// Stock validation for variants (same as regular items)
			if (
				settingsStore.shouldEnforceStockValidation() &&
				variant.is_stock_item &&
				!variant.has_serial_no &&
				!variant.has_batch_no
			) {
				const actualQty = Math.floor(variant.actual_qty ?? 0);
				if (actualQty <= 0) {
					showError(
						__('"{0}" tidak bisa dimasukkan ke keranjang. Stok item habis dan stok minus tidak diizinkan.', [variant.item_name])
					);
					return;
				}
			}

			if (variant.item_uoms && variant.item_uoms.length > 0) {
				cartStore.setPendingItem(variant, cartStore.pendingItemQty, "uom");
				return;
			}

			if (variant.has_batch_no || variant.has_serial_no) {
				cartStore.setPendingItem(variant, cartStore.pendingItemQty);
				uiStore.showItemSelectionDialog = false;
				uiStore.showBatchSerialDialog = true;
			} else {
				try {
					cartStore.addItem(
						variant,
						cartStore.pendingItemQty,
						false,
						shiftStore.currentProfile
					);
					uiStore.showItemSelectionDialog = false;
					cartStore.clearPendingItem();
					showSuccess(__("{0} added to cart", [variant.item_name]));
				} catch (error) {
					showError(error.message);
				}
			}
		} else if (option.type === "uom") {
			// Snapshot before the await below: a double-tap on a UOM option runs this
			// twice, and by the time the second call resumes the first has already
			// added the item and cleared pendingItem — spreading the cleared value
			// produced a row with only uom/rate (no item_code/item_name).
			const pendingItem = cartStore.pendingItem;
			const qty = option.quantity || cartStore.pendingItemQty;
			let rate = pendingItem.rate || 0;
			let price_list_rate = pendingItem.price_list_rate || 0;

			if (offlineStore.isOffline) {
				// Use cached UOM prices when offline
				if (pendingItem.uom_prices && option.uom in pendingItem.uom_prices) {
					rate = pendingItem.uom_prices[option.uom];
					price_list_rate = rate;
				} else if (pendingItem.stock_uom && pendingItem.uom_prices && pendingItem.stock_uom in pendingItem.uom_prices) {
					const basePrice = pendingItem.uom_prices[pendingItem.stock_uom];
					rate = basePrice * option.conversion_factor;
					price_list_rate = rate;
				} else {
					rate = (pendingItem.rate || 0) * option.conversion_factor;
					price_list_rate = (pendingItem.price_list_rate || 0) * option.conversion_factor;
				}
			} else {
				// Make API call when online
				const itemDetails = await cartStore.getItemDetailsResource.submit({
					item_code: pendingItem.item_code,
					pos_profile: cartStore.posProfile,
					customer: cartStore.customer?.name || cartStore.customer,
					qty: qty,
					uom: option.uom,
				});
				if (cartStore.pendingItem !== pendingItem) return;
				rate = itemDetails.price_list_rate || itemDetails.rate || option.rate || 0;
				price_list_rate = itemDetails.price_list_rate || option.rate || 0;
			}

			const itemToAdd = {
				...pendingItem,
				uom: option.uom,
				conversion_factor: option.conversion_factor,
				rate: rate,
				price_list_rate: price_list_rate,
			};

			if (itemToAdd.has_batch_no || itemToAdd.has_serial_no) {
				cartStore.setPendingItem(itemToAdd, qty);
				uiStore.showItemSelectionDialog = false;
				uiStore.showBatchSerialDialog = true;
			} else {
				try {
					cartStore.addItem(itemToAdd, qty, false, shiftStore.currentProfile);
					uiStore.showItemSelectionDialog = false;
					cartStore.clearPendingItem();
					showSuccess(__("{0} ({1}) added to cart", [itemToAdd.item_name, option.uom]));
				} catch (error) {
					showError(error.message);
				}
			}
		}
	} catch (error) {
		log.error("Error handling option selection:", error);
		showError(__("Gagal memproses pilihan. Silakan coba lagi."));
	}
}

function handleCloseShift() {
	uiStore.showCloseShiftDialog = true;
}

function formatCurrency(amount) {
	return Number.parseFloat(amount || 0).toFixed(2);
}

function confirmLogout() {
	logoutAfterClose.value = false;
	// Clear cart to prevent stale items on next login
	cartStore.clearCart();
	// Clear all dialog states to prevent stale state on next login
	uiStore.resetAllDialogs();
	session.logout.submit();
}

function logoutWithCloseShift() {
	// Open close shift dialog and remember to logout after closing
	logoutAfterClose.value = true;
	uiStore.showLogoutDialog = false;
	uiStore.showCloseShiftDialog = true;
}

async function handleSaveDraft() {
	if (cartStore.invoiceItems.length === 0) {
		showWarning(__("Keranjang kosong tidak bisa disimpan sebagai draft"));
		return;
	}
	const itemsWithoutName = findItemsWithoutName(cartStore.invoiceItems);
	if (itemsWithoutName.length > 0) {
		showError(formatItemsWithoutNameError(itemsWithoutName));
		return;
	}

	try {
		let saved = false;
		if (!offlineStore.isOffline) {
			try {
				const invoiceData = {
					doctype: cartStore.targetDoctype || "Sales Invoice",
					pos_profile: cartStore.posProfile,
					posa_pos_opening_shift: shiftStore.posOpeningShift, // Required to link to current shift
					customer: cartStore.customer?.name || cartStore.customer,
					items: cartStore.formatItemsForSubmission(toRaw(cartStore.invoiceItems)),
					discount_amount: cartStore.additionalDiscount || 0,
					...cartStore.couponPayload(),
					is_pos: 1,
					docstatus: 0, // Save as Draft
					update_stock: 0, // Do NOT update stock for draft!
					remarks: "Draft - POS Hold Transaction",
					...cartStore.loyaltyData,
				};

				const draftInvoice = await cartStore.updateInvoiceResource.submit({
					data: invoiceData,
				});

				if (draftInvoice && (draftInvoice.name || draftInvoice.data?.name)) {
					const invoiceName = draftInvoice.name || draftInvoice.data?.name;
					
					// Optional: Delete local draft if we were continuing from one
					if (cartStore.currentDraftId) {
						if (cartStore.currentDraftIsServer && !offlineStore.isOffline) {
							deleteServerDraftWithRetry(cartStore.currentDraftId);
						} else {
							draftsStore.deleteDraft(cartStore.currentDraftId);
						}
					}
					
					showSuccess(__("Invoice {0} saved as draft successfully", [invoiceName]));
					cartStore.clearCart();
					previousCartHash = "";
					saved = true;
				} else {
					log.warn("Failed to create draft invoice - no invoice name returned, falling back");
				}
			} catch (err) {
				const serverError = err.messages ? err.messages.join(", ") : err.message || err;
				log.error("Error creating draft online, falling back to local. Server details:", serverError);
				showError(__("Server menolak draft: {0}", [serverError]));
			}
		} 

		if (!saved) {
			// Fallback to local IndexedDB Draft store when offline or when online fails
			const savedDraft = await draftsStore.saveDraftInvoice(
				cartStore.invoiceItems,
				cartStore.customer,
				cartStore.posProfile,
				cartStore.appliedOffers,
				cartStore.currentDraftId,
				{
					additionalDiscount: cartStore.additionalDiscount,
					appliedCoupon: cartStore.appliedCoupon,
					appliedCoupons: cartStore.appliedCoupons,
					loyaltyData: cartStore.loyaltyData
				}
			);

			if (savedDraft) {
				showSuccess(__("Invoice saved as draft locally"));
				cartStore.clearCart();
				previousCartHash = "";
			}
		}
	} catch (error) {
		log.error("Error saving draft:", error);
		showError(__("Gagal menyimpan draft invoice."));
	}
}

async function handleLoadDraft(draft) {
	try {
		// If current cart has items, save it as draft before loading new one
		if (!cartStore.isEmpty) {
			const itemsWithoutName = findItemsWithoutName(cartStore.invoiceItems);
			if (itemsWithoutName.length > 0) {
				showError(formatItemsWithoutNameError(itemsWithoutName));
				return;
			}
			let saved = false;
			if (!offlineStore.isOffline) {
				try {
					const invoiceData = {
						doctype: cartStore.targetDoctype || "Sales Invoice",
						pos_profile: cartStore.posProfile,
						posa_pos_opening_shift: shiftStore.posOpeningShift,
						customer: cartStore.customer?.name || cartStore.customer,
						items: cartStore.formatItemsForSubmission(toRaw(cartStore.invoiceItems)),
						discount_amount: cartStore.additionalDiscount || 0,
						...cartStore.couponPayload(),
						is_pos: 1,
						docstatus: 0,
						update_stock: 0,
						remarks: "Draft - POS Hold Transaction",
						...cartStore.loyaltyData,
					};

					const draftInvoice = await cartStore.updateInvoiceResource.submit({
						data: invoiceData,
					});

					if (draftInvoice && (draftInvoice.name || draftInvoice.data?.name)) {
						if (cartStore.currentDraftId) {
							if (cartStore.currentDraftIsServer && !offlineStore.isOffline) {
								deleteServerDraftWithRetry(cartStore.currentDraftId);
							} else {
								draftsStore.deleteDraft(cartStore.currentDraftId);
							}
						}
						saved = true;
					}
				} catch (err) {
					log.error("Failed to auto-save online draft", err);
				}
			}

			// Fallback to offline store if online failed or offline
			if (!saved) {
				const localSaved = await draftsStore.saveDraftInvoice(
					cartStore.invoiceItems,
					cartStore.customer,
					cartStore.posProfile,
					cartStore.appliedOffers,
					cartStore.currentDraftId,
					{
						additionalDiscount: cartStore.additionalDiscount,
						appliedCoupon: cartStore.appliedCoupon,
						appliedCoupons: cartStore.appliedCoupons,
						loyaltyData: cartStore.loyaltyData
					}
				);
				saved = !!localSaved;
			}

			if (!saved) {
				showError(
					__(
						"Gagal menyimpan keranjang saat ini. Membuka draft dibatalkan agar data tidak hilang."
					)
				);
				return;
			}
			// No need to clear here as we're about to overwrite cart contents
		}

		// Server drafts come from Sales Invoice documents (ERPNext field names).
		// Cart uses `quantity` but Sales Invoice uses `qty` — map it explicitly.
		// Customer is stored as a string ID on the invoice; reconstruct a minimal object.
		const draftData = draft.is_server
			? {
				items: (draft.items || []).filter(item => {
					// Drop promo-generated free rows: forceRefreshOffers() below
					// regenerates them from the purchased rows. Keeping them would let
					// recursive rules (B1G1) count their qty as purchased again and
					// double it on every save/reopen cycle. Also drops legacy ghost
					// rows saved before is_free_item was returned (rate 0 + pricing rule).
					if (Number(item.is_free_item)) return false
					const hasPrice = Number(item.price_list_rate) || Number(item.rate)
					const hasRule = String(item.pricing_rules || "").trim().length > 0
					return !(hasRule && !hasPrice)
				}).map(item => {
					// Restore the ORIGINAL (pre-discount) price as both rate and
					// price_list_rate, and clear any persisted item-level discount.
					// The saved invoice's `rate`/`discount_amount` reflect a promo
					// that was already applied — reusing them here would let
					// forceRefreshOffers() apply the same promo again on top of
					// the already-discounted rate (double discount).
					// The saved price_list_rate also includes any margin a pricing
					// rule added (margin_amount, per unit): take it off for the same
					// reason — the refreshed offers add it again.
					const savedRate = Number(item.price_list_rate) || Number(item.rate) || 0
					const originalRate = Math.max(0, savedRate - (Number(item.margin_amount) || 0))
					return {
						...item,
						quantity: Number(item.qty) || Number(item.quantity) || 0,
						rate: originalRate,
						price_list_rate: originalRate,
						margin_amount: 0,
						discount_percentage: 0,
						discount_amount: 0,
						pricing_rules: "",
					}
				}),
				customer: draft.customer
					? {
						name: draft.customer,
						customer_name: draft.customer_name || draft.customer,
						customer_group: draft.customer_group || null,
					}
					: null,
				additionalDiscount: draft.discount_amount || 0,
			}
			: await draftsStore.loadDraft(draft);

		cartStore.invoiceItems = draftData.items;
		cartStore.setCustomer(draftData.customer);
		cartStore.currentDraftId = draft.draft_id; // Set current draft ID
		cartStore.currentDraftIsServer = draft.is_server || false;
		
		// Restore additional state
		cartStore.additionalDiscount = draftData.additionalDiscount || 0;
		cartStore.restoreCoupons(draftData);
		if (draftData.loyaltyData && Object.keys(draftData.loyaltyData).length > 0) {
			cartStore.setLoyaltyData(draftData.loyaltyData);
		}

		// Rebuild incremental cache to recalculate totals
		cartStore.rebuildIncrementalCache();

		// Restore applied offer codes if they were saved (local drafts only —
		// server drafts don't carry this, so start from empty and let the
		// recalculation below rediscover eligible offers from the cart itself)
		cartStore.appliedOffers = draftData.applied_offers || [];

		// Force a full recalculation of item-level and transaction-level promo
		// discounts against the restored cart. The draft snapshot does not
		// capture promoTransactionDiscount, and reapplyOffer() is a no-op when
		// the restored offers are still eligible (it only acts on invalid
		// offers) — so without this, promo discounts stay inactive until the
		// cart is touched again (e.g. removing/re-adding the customer or item).
		if (cartStore.invoiceItems.length > 0) {
			cartStore.forceRefreshOffers();
		}

		// Initialize cart hash for the loaded cart so watchers work correctly
		previousCartHash = computeCartHash();

		uiStore.showDraftDialog = false;
	} catch (error) {
		log.error("Error loading draft:", error);
	}
}

function handleReturnCreated(returnInvoice) {
	// Success message is already shown by ReturnInvoiceDialog
	log.debug("Return invoice created:", returnInvoice.name)
}

async function handleApplyOffer(offer) {
	const success = await cartStore.applyOffer(
		offer,
		shiftStore.currentProfile,
		offersDialogRef.value
	);
	if (success) {
		// Failure paths inside cartStore.applyOffer() already call
		// offersDialogRef.resetApplyingState() themselves; the success path
		// doesn't (the offer switches to its "Applied" badge instead, which
		// visually replaces the spinner) — but the dialog component can stay
		// mounted-but-hidden across opens, so clear it here too rather than
		// relying on that being true.
		offersDialogRef.value?.resetApplyingState();
		uiStore.showOffersDialog = false;
	}
}

function handleBatchSerialSelected(batchSerial) {
	if (cartStore.pendingItem) {
		// Use quantity from batchSerial if provided (for multiple serial numbers), otherwise use pendingItemQty
		const qty = batchSerial.quantity || cartStore.pendingItemQty;
		const itemToAdd = {
			...cartStore.pendingItem,
			quantity: qty,
			...batchSerial,
		};
		try {
			cartStore.addItem(itemToAdd, qty, false, shiftStore.currentProfile);
			cartStore.clearPendingItem();
		} catch (error) {
			showError(error.message);
		}
	}
}

async function handleCustomerCreated(newCustomer) {
	cartStore.setCustomer(newCustomer);
	uiStore.showCreateCustomerDialog = false;
	editCustomer.value = null; // Clear edit mode

	// Add new customer to IndexedDB cache for instant search availability
	await customerSearchStore.addCustomerToCache(newCustomer);

	showSuccess(__("{0} created and selected", [newCustomer.customer_name]));
}

async function handleCustomerUpdated(updatedCustomer) {
	cartStore.setCustomer(updatedCustomer);
	uiStore.showCreateCustomerDialog = false;
	editCustomer.value = null; // Clear edit mode

	// Update customer in IndexedDB cache for instant search availability
	await customerSearchStore.addCustomerToCache(updatedCustomer);

	showSuccess(__("{0} updated", [updatedCustomer.customer_name]));
}

async function handleRefresh() {
	try {
		log.info("Manual stock refresh initiated");

		// Refresh stock from server
		// Note: refresh() now preserves reservations internally
		await stockStore.refresh(null, shiftStore.profileWarehouse);

		// Refresh cache stats to update "Last Updated" timestamp
		const stats = await offlineWorker.getCacheStats();
		itemStore.cacheStats = stats;

		log.success("Manual stock refresh completed");
	} catch (error) {
		log.error("Manual stock refresh failed:", error);
	}
}

function handleClearCache() {
	showClearCacheDialog.value = true;
}

async function confirmClearCache() {
	try {
		// Keep overlay open to show clearing animation
		log.info("Clearing cached data...");

		// Import the clear functions from db.js
		const { clearCachedData, clearBrowserCache } = await import("@/utils/offline/db.js");

		// Clear IndexedDB cache (preserves invoices, drafts, and settings by default)
		const dbResult = await clearCachedData({
			preserveInvoices: true,
			preserveDrafts: true,
			preserveSettings: true,
		});

		// Clear browser localStorage and sessionStorage
		const browserResult = clearBrowserCache();

		if (dbResult.success && browserResult.success) {
			log.success("Cache cleared successfully", {
				db: dbResult.cleared,
				browser: browserResult.cleared,
			});

			// Invalidate item store cache
			itemStore.invalidateCache();

			// Reload items to fetch fresh data
			if (itemsSelectorRef.value) {
				await itemsSelectorRef.value.loadItems();
			}

			// Refresh stock
			await stockStore.refresh(null, shiftStore.profileWarehouse);

			// Update cache stats
			const stats = await offlineWorker.getCacheStats();
			itemStore.cacheStats = stats;

			// Close overlay and reset state
			showClearCacheDialog.value = false;
			if (clearCacheOverlayRef.value) {
				clearCacheOverlayRef.value.reset();
			}

			showSuccess(__("All cached data has been cleared successfully"));
		} else {
			throw new Error("Gagal menghapus cache sepenuhnya");
		}
	} catch (error) {
		log.error("Error clearing cache:", error);

		// Close overlay on error
		showClearCacheDialog.value = false;
		if (clearCacheOverlayRef.value) {
			clearCacheOverlayRef.value.reset();
		}

		showError(__("Gagal menghapus cache. Silakan coba lagi."));
	}
}

// "Lihat & Transaksi Ulang" button on the Sync Status dialog's failed-queue
// card — jumps straight to the Offline Invoices dialog (which already has
// per-invoice detail, retry, and the edit-to-cart re-transact flow below)
// instead of leaving the cashier stuck looking at a bare failure count with
// no way to act on it.
function handleOpenOfflineInvoicesFromSync() {
	showSyncStatusDialog.value = false;
	uiStore.showOfflineInvoicesDialog = true;
	// OfflineInvoicesDialog only displays whatever it's handed via
	// pendingInvoices — it never fetches on its own (see its `watch(show, ...)`,
	// which just re-reads the prop). Every other entry point into this dialog
	// pairs the `show = true` with this same call; missing it here is what
	// made the dialog open to a false "No pending offline invoices" even
	// though server/routes/invoices.js's /queue had real rows.
	offlineStore.loadPendingInvoices();
}

// --- Persetujuan leader outlet untuk edit/hapus transaksi offline ----------
// Celah yang ditutup: transaksi di antrian offline (belum sampai server) dulu
// bisa langsung diedit/dihapus kasir tanpa pengawasan. Sekarang wajib disetujui
// leader outlet lewat link WhatsApp (resolusi leader + kirim WA di backend).
// Offline diblokir total karena link WA hanya bisa dikirim/diklik saat online.
const showLeaderApprovalDialog = ref(false);
const approvalCtx = ref({ invoice: null, action: "Delete", resolve: null });

function requestLeaderApproval(invoice, action) {
	if (offlineStore.isOffline) {
		showWarning(
			__("Sedang offline. Edit/hapus transaksi yang belum tersinkron butuh koneksi internet dan persetujuan leader outlet.")
		);
		return Promise.resolve(null);
	}
	if (!invoice) return Promise.resolve(null);
	return new Promise((resolve) => {
		approvalCtx.value = { invoice, action, resolve };
		showLeaderApprovalDialog.value = true;
	});
}

function onLeaderApproved(approvalName) {
	const ctx = approvalCtx.value;
	approvalCtx.value = { invoice: null, action: "Delete", resolve: null };
	if (ctx.resolve) ctx.resolve(approvalName);
}

function onLeaderApprovalClosed() {
	const ctx = approvalCtx.value;
	approvalCtx.value = { invoice: null, action: "Delete", resolve: null };
	if (ctx.resolve) ctx.resolve(null);
}

async function handleEditOfflineInvoice(invoice) {
	try {
		// Minta izin leader dulu; kalau ditolak/dibatalkan, jangan sentuh keranjang.
		const approvalName = await requestLeaderApproval(invoice, "Edit");
		if (!approvalName) return;

		// Hapus baris antrian (server memverifikasi + "consume" persetujuan) SEBELUM
		// memuat ke keranjang, supaya kalau verifikasi gagal kita berhenti bersih.
		await offlineStore.deleteOfflineInvoice(invoice.id, {
			approvalName,
			action: "Edit",
		});

		cartStore.clearCart();

		const invoiceData = invoice.data;

		if (invoiceData.customer) {
			cartStore.setCustomer(invoiceData.customer);
		}

		if (invoiceData.items && invoiceData.items.length > 0) {
			// Rows without item_code/item_name can't be re-added (addItem rejects
			// them) and are what made the invoice fail to sync — load the rest
			// and tell the cashier which rows to re-enter.
			const itemsWithoutName = findItemsWithoutName(invoiceData.items);
			const skippedRows = new Set(itemsWithoutName.map((m) => m.row));
			if (itemsWithoutName.length > 0) {
				showWarning(
					__("Baris {0} tidak punya nama item, jadi tidak dimuat ke keranjang. Tambahkan ulang item tersebut sebelum bayar.", [
						itemsWithoutName.map((m) => `#${m.row}`).join(", "),
					])
				);
			}
			for (const [index, item] of invoiceData.items.entries()) {
				if (skippedRows.has(index + 1)) continue;
				// Use autoAdd=true to skip stock validation when loading saved invoices
				// Check both quantity and qty fields since items are stored with 'quantity'
				cartStore.addItem(
					item,
					item.quantity || item.qty || 1,
					true,
					shiftStore.currentProfile
				);
			}
		}

		// Initialize cart hash for the loaded cart so watchers work correctly
		previousCartHash = computeCartHash();

		// Baris antrian sudah dihapus di awal (setelah persetujuan) — tidak
		// dihapus lagi di sini.

		showSuccess(__("Invoice loaded to cart for editing"));
	} catch (error) {
		log.error("Error editing offline invoice:", error);
		showError(error.message || __("Gagal mengedit invoice offline"));
	}
}

async function handleDeleteOfflineInvoice(invoiceId) {
	try {
		const invoice = offlineStore.pendingInvoicesList.find((i) => i.id === invoiceId);
		const approvalName = await requestLeaderApproval(invoice, "Delete");
		if (!approvalName) return;
		await offlineStore.deleteOfflineInvoice(invoiceId, {
			approvalName,
			action: "Delete",
		});
	} catch (error) {
		log.error("Error deleting offline invoice:", error);
	}
}

async function handleRetryOfflineInvoice(invoiceId) {
	try {
		await offlineStore.retryOfflineInvoice(invoiceId);
	} catch (error) {
		log.error("Error retrying offline invoice:", error);
	}
}

async function handlePrintOfflineInvoice(invoiceData) {
	try {
		// The queued copy has no owner (ERP sets it on sync), so the receipt's
		// "Ksr:" came out blank. One account per device: the logged-in cashier
		// is who rang it up.
		await printInvoiceCustom(
			{ ...invoiceData, owner: invoiceData.owner || userName.value },
			getPaperSize() === "80mm" ? "80 PRINTER" : "58 PRINTER",
		);
	} catch (error) {
		log.error("Error printing offline invoice:", error);
		showError(error.message || __("Gagal mencetak invoice"));
	}
}

function handleReturnOfflineInvoice(invoice) {
	if (!invoice.synced) {
		showError(__('Invoice belum tersinkronisasi. Sync terlebih dahulu untuk melakukan return.'));
		return;
	}
	uiStore.showReturnDialog = true;
}

async function handleSyncClick() {
	// Show the detailed sync status dialog
	showSyncStatusDialog.value = true;
}

async function handleSyncAll() {
	if (offlineStore.isOffline) {
		showWarning(__("Tidak bisa sync saat offline"));
		return;
	}

	try {
		const result = await offlineStore.syncAllPending();

		// Refresh stock after successful sync (when online)
		if (result.success > 0 && itemsSelectorRef.value) {
			await itemsSelectorRef.value.loadItems();
		}

		if (result.failed > 0 && result.errors && result.errors.length > 0) {
			const firstError = result.errors[0];
			const errorContext = parseError(firstError.error);

			uiStore.showError(
				errorContext.title,
				__(
					"Gagal sync invoice untuk {0}\n\n{1}\n\nInvoice ini bisa dihapus dari antrian offline kalau memang tidak diperlukan.",
					[firstError.customer, errorContext.message]
				),
				errorContext.technicalDetails || __("ID Invoice: {0}", [firstError.invoiceId]),
				"sync",
				{ failedInvoiceId: firstError.invoiceId }
			);
		} else if (result.failed > 0) {
			showWarning(__("{0} invoice gagal sync", [result.failed]));
		}
	} catch (error) {
		log.error("Sync error:", error);
		const errorContext = parseError(error);
		uiStore.showError(
			errorContext.title,
			errorContext.message,
			errorContext.technicalDetails,
			"sync"
		);
	}
}

// Resizable layout helpers
function updateLayoutBounds() {
	if (!containerRef.value) return;
	const containerWidth = containerRef.value.offsetWidth;
	uiStore.updateLayoutBounds(containerWidth);
}

function startResize(event) {
	if (!containerRef.value || !dividerRef.value) {
		return;
	}
	if (event.isPrimary === false) {
		return;
	}
	if (event.button !== undefined && event.button !== 0 && event.pointerType !== "touch") {
		return;
	}

	updateLayoutBounds();

	resizeState = {
		pointerId: event.pointerId,
		startX: event.clientX,
		startWidth: uiStore.leftPanelWidth,
		containerWidth: containerRef.value?.offsetWidth ?? 1120,
	};

	uiStore.setResizing(true);

	bodyStyleSnapshot = {
		cursor: document.body.style.cursor,
		userSelect: document.body.style.userSelect,
	};

	// Add document-level event listeners for dragging
	document.addEventListener("pointermove", handleResize);
	document.addEventListener("pointerup", stopResize);
	document.addEventListener("pointercancel", stopResize);

	dividerRef.value.setPointerCapture?.(event.pointerId);
	document.body.style.cursor = "col-resize";
	document.body.style.userSelect = "none";
	event.preventDefault();
}

function handleResize(event) {
	if (
		!uiStore.isResizing ||
		!resizeState ||
		(event.pointerId ?? resizeState.pointerId) !== resizeState.pointerId
	) {
		return;
	}

	event.preventDefault();

	const containerWidth = containerRef.value?.offsetWidth ?? resizeState.containerWidth;
	resizeState.containerWidth = containerWidth;

	const deltaX = event.clientX - resizeState.startX;
	// In RTL, dragging right should decrease width, so invert deltaX
	const adjustedDelta = isRTL.value ? -deltaX : deltaX;
	const rawWidth = resizeState.startWidth + adjustedDelta;

	uiStore.setLeftPanelWidth(rawWidth, containerWidth);
}

function stopResize(event) {
	if (!uiStore.isResizing || !resizeState) {
		return;
	}

	if (event?.pointerId !== undefined && event.pointerId !== resizeState.pointerId) {
		return;
	}

	if (event?.preventDefault) {
		event.preventDefault();
	}

	// Remove document-level event listeners
	document.removeEventListener("pointermove", handleResize);
	document.removeEventListener("pointerup", stopResize);
	document.removeEventListener("pointercancel", stopResize);

	if (dividerRef.value?.hasPointerCapture?.(resizeState.pointerId)) {
		dividerRef.value.releasePointerCapture(resizeState.pointerId);
	}

	uiStore.setResizing(false);
	resizeState = null;
	restoreBodyStyles();
	updateLayoutBounds();
}

function restoreBodyStyles() {
	if (!bodyStyleSnapshot) {
		return;
	}

	document.body.style.cursor = bodyStyleSnapshot.cursor || "";
	document.body.style.userSelect = bodyStyleSnapshot.userSelect || "";
	bodyStyleSnapshot = null;
}

// Management and Promotion handlers
function handleManagementMenuClick(menuItem) {
	if (menuItem === "promotions") {
		showPromotionManagement.value = true;
	} else if (menuItem === "settings") {
		showPOSSettings.value = true;
	} else if (menuItem === "printer-settings") {
		showPrinterSettings.value = true;
	} else if (menuItem === "invoices") {
		// Load invoice history data before showing
		loadInvoiceHistoryData();
		// Load drafts data
		draftsStore.loadDrafts();
		showInvoiceManagement.value = true;
	} else if (menuItem === "products") {
		// Open Stock Lookup dialog in search mode
		showStockLookup.value = true;
	} else if (menuItem === "journal") {
		showJournalEntry.value = true;
	} else if (menuItem === "pos_closing") {
		showPOSClosing.value = true;
	} else if (menuItem === "delivery_notes") {
		showDeliveryNotes.value = true;
	} else if (menuItem === "online_orders") {
		showOnlineOrders.value = true;
	}
}

// Online Order badge count (Sales Orders not yet invoiced, for this outlet)
async function loadPendingOnlineOrderCount() {
	if (!shiftStore.profileName) return;
	try {
		pendingOnlineOrderCount.value = await call(
			"pos_next.api.sales_orders.get_pending_sales_orders_count",
			{ pos_profile: shiftStore.profileName },
		) || 0;
	} catch (error) {
		log.error("Failed to load pending online order count:", error);
	}
}

watch(() => shiftStore.profileName, (profile) => {
	if (profile) loadPendingOnlineOrderCount();
}, { immediate: true });

// Refresh the badge count after the Online Order dialog is closed (Siapkan
// inside it may have reduced how many orders are still pending).
watch(showOnlineOrders, (isOpen, wasOpen) => {
	if (!isOpen && wasOpen) loadPendingOnlineOrderCount();
});

// Opens the Delivery Request popup straight at the just-created record, so
// the outlet team can fill in delivery location/details right away.
function handleDeliveryRequestCreated(deliveryRequestName) {
	deliveryRequestDetailToOpen.value = deliveryRequestName;
	showDeliveryNotes.value = true;
}

// Clear the "open straight to this detail" target once the dialog is closed,
// so a normal sidebar click next time opens the list as usual.
watch(showDeliveryNotes, (isOpen, wasOpen) => {
	if (!isOpen && wasOpen) deliveryRequestDetailToOpen.value = "";
});

// Load invoice history data
async function loadInvoiceHistoryData() {
	log.info("Loading invoice history data for profile:", shiftStore.profileName);

	// Also reload drafts
	await draftsStore.loadDrafts();

	// Check if offline - use cached data
	if (offlineStore.isOffline) {
		log.info("Offline mode - loading invoice history from cache");
		try {
			const cachedInvoices = await getCachedInvoiceHistory(shiftStore.profileName, {
				limit: 100,
			});
			invoiceHistoryData.value = cachedInvoices || [];
			log.info("Loaded", invoiceHistoryData.value.length, "invoices from offline cache");
		} catch (error) {
			log.error("Error loading cached invoice history:", error);
			invoiceHistoryData.value = [];
		}
		return;
	}

	try {
		// Use custom API from pos_next.api.invoices
		const result = await call("pos_next.api.invoices.get_invoices", {
			pos_profile: shiftStore.profileName,
			limit: 100,
		});

		invoiceHistoryData.value = result || [];
		log.info("Loaded invoice history:", invoiceHistoryData.value.length, "invoices");

		// Cache invoices for offline use
		if (result && result.length > 0) {
			cacheInvoiceHistory(result, shiftStore.profileName);
		}
	} catch (error) {
		log.error("Error loading invoice history:", error);

		// Fallback to cached data on error
		try {
			const cachedInvoices = await getCachedInvoiceHistory(shiftStore.profileName, {
				limit: 100,
			});
			if (cachedInvoices && cachedInvoices.length > 0) {
				invoiceHistoryData.value = cachedInvoices;
				log.info("Loaded", cachedInvoices.length, "invoices from cache (fallback)");
				return;
			}
		} catch (cacheError) {
			log.error("Error loading fallback cache:", cacheError);
		}

		invoiceHistoryData.value = [];
	}
}

// Handle invoice actions from InvoiceManagement
function handleViewInvoice(invoice) {
	selectedInvoiceForView.value = invoice.name || invoice;
	selectedInvoiceForViewData.value = typeof invoice === "object" ? invoice : null;
	showInvoiceDetail.value = true;
}

// Centralized print handler for REAL (already-synced) Sales Invoices — see
// handlePrintOfflineInvoice for still-queued offline invoices, which don't
// exist server-side yet and can't go through this path.
//
// Always re-fetches by name via printInvoiceByName rather than reusing
// invoiceData.items straight from the history list: that list object doesn't
// carry loyalty_points/redeem_loyalty_points reliably (it's a summary-ish
// query result, not necessarily the full doc), and only printInvoiceByName
// fetches the authoritative earned-points + running balance
// (pos_next.api.invoices.get_invoice_loyalty_points). Reprinting isn't a hot
// path, so the extra round-trip is worth the correctness.
async function handlePrintInvoice(invoiceData) {
	// Not-yet-synced sales (shown in history too) don't exist on the server —
	// print from the queued copy, same as the Offline Invoices dialog does.
	if (invoiceData?.is_offline_pending && invoiceData.offline_data) {
		return handlePrintOfflineInvoice(invoiceData.offline_data);
	}
	try {
		const paperSize = getPaperSize()
		await printInvoiceByName(invoiceData.name, null, null, paperSize)
	} catch (error) {
		log.error("Error printing invoice:", error);
		showError(error.message || __("Gagal mencetak invoice"));
	}
}

// Print "Surat Jalan" (Delivery Note) format for an invoice
async function handlePrintDeliveryNote(invoiceData) {
	if (invoiceData?.is_offline_pending) {
		showWarning(__("Invoice belum tersinkronisasi. Sync terlebih dahulu untuk mencetak surat jalan."));
		return;
	}
	try {
		const paperSize = getPaperSize()
		await printInvoiceByName(invoiceData.name, "POS Next Delivery Note", null, paperSize)
	} catch (error) {
		log.error("Error printing delivery note:", error);
		showError(error.message || __("Gagal mencetak surat jalan"));
	}
}

// Note: handleLoadDraft already exists above, will delegate to it
function handleLoadDraftFromManagement(draft) {
	handleLoadDraft(draft);
	showInvoiceManagement.value = false;
}

function handleDeleteDraft(draftId) {
	draftsStore.deleteDraft(draftId);
}

async function handleWarehouseChanged(newWarehouse) {
	log.info("Warehouse changed to:", newWarehouse);

	try {
		// Update the shift store with new warehouse
		if (shiftStore.currentProfile) {
			shiftStore.currentProfile.warehouse = newWarehouse;
		}

		// Clear item search cache to force reload from new warehouse
		itemStore.invalidateCache();

		// Reload items with new warehouse stock quantities
		if (itemsSelectorRef.value) {
			await itemsSelectorRef.value.loadItems();
		}

		showSuccess(__("Switched to {0}. Stock quantities refreshed.", [newWarehouse]));
	} catch (error) {
		log.error("Error handling warehouse change:", error);
		showWarning(__("Gudang berhasil diubah, tapi stok gagal dimuat ulang. Silakan refresh manual."));
	}
}

function handlePromotionSaved(data) {
	showSuccess(data.message || __("Promotion saved successfully"));
}

// Optimized tab switching for mobile with RAF for smooth transitions
function handleTabSwitch(tab) {
	// Use requestAnimationFrame to ensure smooth transitions
	requestAnimationFrame(() => {
		uiStore.setMobileTab(tab);
	});
}
</script>

<style scoped>
.reminder-slide-enter-active,
.reminder-slide-leave-active {
	transition: all 0.3s ease;
}
.reminder-slide-enter-from,
.reminder-slide-leave-to {
	opacity: 0;
	transform: translate(-50%, -16px);
}
</style>
