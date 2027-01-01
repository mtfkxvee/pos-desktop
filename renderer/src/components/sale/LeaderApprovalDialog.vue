<template>
	<Dialog v-model="show" :options="{ title: __('Persetujuan Leader'), size: 'sm' }">
		<template #body-content>
			<div class="px-2 pb-2">
				<!-- Icon + desc -->
				<div class="flex flex-col items-center mb-4">
					<div class="w-12 h-12 rounded-full flex items-center justify-center mb-3"
						:class="iconWrapClass">
						<component :is="iconComponent" class="w-6 h-6" :class="iconClass" />
					</div>
					<p class="text-sm text-gray-600 text-center font-medium">{{ headline }}</p>
					<p v-if="subline" class="text-xs text-gray-500 text-center mt-1">{{ subline }}</p>
				</div>

				<!-- Transaction summary -->
				<div v-if="invoice" class="bg-gray-50 rounded-lg p-3 text-xs sm:text-sm flex flex-col gap-1 mb-3">
					<div class="flex justify-between gap-2">
						<span class="text-gray-500">{{ __('Aksi') }}</span>
						<span class="font-semibold">{{ action === 'Delete' ? __('Hapus transaksi') : __('Edit transaksi') }}</span>
					</div>
					<div class="flex justify-between gap-2">
						<span class="text-gray-500">{{ __('Customer') }}</span>
						<span class="font-semibold truncate">{{ invoice.data?.customer_name || invoice.data?.customer || __('Walk-in') }}</span>
					</div>
					<div class="flex justify-between gap-2">
						<span class="text-gray-500">{{ __('Grand Total') }}</span>
						<span class="font-semibold">{{ formatCurrency(invoice.data?.grand_total || 0) }}</span>
					</div>
				</div>

				<!-- Approver -->
				<div v-if="leaderNama" class="flex items-center gap-2 text-xs sm:text-sm text-gray-600 mb-3">
					<svg class="w-4 h-4 flex-shrink-0 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
						<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/>
					</svg>
					<span>{{ __('Menunggu') }} <b>{{ leaderNama }}</b><span v-if="approverRole"> · {{ approverRole }}</span></span>
				</div>

				<!-- Error detail -->
				<p v-if="state === 'rejected' && alasan" class="text-xs text-red-600 text-center mb-2">
					{{ __('Alasan') }}: {{ alasan }}
				</p>
				<p v-if="state === 'error'" class="text-xs text-red-600 text-center mb-2">{{ errorMsg }}</p>

				<!-- Actions -->
				<div class="flex gap-3 mt-2">
					<button
						@click="cancel"
						class="flex-1 py-2.5 text-sm text-gray-600 border border-gray-300 rounded-xl hover:bg-gray-50 transition-colors"
						type="button"
					>
						{{ closeLabel }}
					</button>
					<button
						v-if="state === 'error'"
						@click="start"
						class="flex-1 py-2.5 text-sm bg-orange-500 hover:bg-orange-600 text-white rounded-xl font-medium transition-colors"
						type="button"
					>
						{{ __('Coba lagi') }}
					</button>
				</div>
			</div>
		</template>
	</Dialog>
</template>

<script setup>
import { DEFAULT_CURRENCY, formatCurrency as formatCurrencyUtil } from "@/utils/currency"
import { call } from "@/utils/apiWrapper"
import { logger } from "@/utils/logger"
import { Dialog } from "frappe-ui"
import {
	ClockIcon,
	CheckCircleIcon,
	XCircleIcon,
	ExclamationTriangleIcon,
} from "@heroicons/vue/24/outline"
import { computed, ref, watch } from "vue"

const log = logger.create("LeaderApproval")

const M =
	"custom_reports.custom_reports.doctype.pos_offline_edit_approval.pos_offline_edit_approval"
const POLL_MS = 3000
const MAX_POLL_MS = 10 * 60 * 1000 // berhenti polling setelah 10 menit

const props = defineProps({
	modelValue: Boolean,
	invoice: { type: Object, default: null },
	action: { type: String, default: "Delete" }, // 'Edit' | 'Delete'
	posProfile: { type: String, default: "" },
	currency: { type: String, default: DEFAULT_CURRENCY },
})
const emit = defineEmits(["update:modelValue", "approved", "closed"])

const show = computed({
	get: () => props.modelValue,
	set: (v) => emit("update:modelValue", v),
})

const state = ref("requesting") // requesting | waiting | approved | rejected | expired | error
const approvalName = ref(null)
const leaderNama = ref("")
const approverRole = ref("")
const alasan = ref("")
const errorMsg = ref("")
let pollTimer = null
let pollStartedAt = 0

function formatCurrency(amount) {
	return formatCurrencyUtil(amount, props.currency)
}

const headline = computed(() => {
	switch (state.value) {
		case "requesting": return __("Mengirim permintaan ke leader…")
		case "waiting": return __("Menunggu persetujuan leader via WhatsApp")
		case "approved": return __("Disetujui")
		case "rejected": return __("Ditolak leader")
		case "expired": return __("Permintaan kedaluwarsa")
		default: return __("Gagal meminta persetujuan")
	}
})
const subline = computed(() => {
	if (state.value === "waiting") return __("Link persetujuan sudah dikirim. Mohon tunggu leader menekan setuju.")
	if (state.value === "expired") return __("Leader belum merespons. Silakan minta ulang.")
	return ""
})
const closeLabel = computed(() =>
	["approved", "rejected", "expired", "error"].includes(state.value) ? __("Tutup") : __("Batal"),
)

const iconComponent = computed(() => {
	switch (state.value) {
		case "approved": return CheckCircleIcon
		case "rejected": return XCircleIcon
		case "expired":
		case "error": return ExclamationTriangleIcon
		default: return ClockIcon
	}
})
const iconClass = computed(() => {
	switch (state.value) {
		case "approved": return "text-green-600"
		case "rejected": return "text-red-600"
		case "expired":
		case "error": return "text-amber-500"
		default: return "text-orange-500"
	}
})
const iconWrapClass = computed(() => {
	switch (state.value) {
		case "approved": return "bg-green-100"
		case "rejected": return "bg-red-100"
		case "expired":
		case "error": return "bg-amber-100"
		default: return "bg-orange-100"
	}
})

function stopPolling() {
	if (pollTimer) {
		clearTimeout(pollTimer)
		pollTimer = null
	}
}

async function poll() {
	pollTimer = null
	if (!approvalName.value) return
	try {
		const r = await call(`${M}.get_status`, { name: approvalName.value })
		if (r.status === "Disetujui") {
			state.value = "approved"
			// Beri jeda singkat supaya kasir lihat status hijau, lalu lanjut.
			setTimeout(() => {
				emit("approved", approvalName.value)
				show.value = false
			}, 700)
			return
		}
		if (r.status === "Ditolak") {
			state.value = "rejected"
			alasan.value = r.alasan_ditolak || ""
			return
		}
		if (r.status === "Kadaluarsa") {
			state.value = "expired"
			return
		}
	} catch (err) {
		log.error("poll status error", err)
		// jangan hentikan polling untuk error sementara (jaringan), kecuali sudah lewat batas
	}
	if (Date.now() - pollStartedAt > MAX_POLL_MS) {
		state.value = "expired"
		return
	}
	pollTimer = setTimeout(poll, POLL_MS)
}

async function start() {
	stopPolling()
	state.value = "requesting"
	alasan.value = ""
	errorMsg.value = ""
	approvalName.value = null
	leaderNama.value = ""
	approverRole.value = ""
	try {
		const inv = props.invoice?.data || {}
		const res = await call(`${M}.create_request`, {
			pos_profile: props.posProfile,
			action: props.action,
			offline_id: props.invoice?.offline_id,
			invoice: JSON.stringify(inv),
		})
		approvalName.value = res.name
		leaderNama.value = res.leader_nama || ""
		approverRole.value = res.approver_role || ""
		state.value = "waiting"
		pollStartedAt = Date.now()
		pollTimer = setTimeout(poll, POLL_MS)
	} catch (err) {
		log.error("create_request error", err)
		state.value = "error"
		// Offline / fitur butuh koneksi -> pesan dari server sudah jelas.
		errorMsg.value = err.message || __("Tidak bisa menghubungi server.")
	}
}

function cancel() {
	stopPolling()
	const wasApproved = state.value === "approved"
	show.value = false
	if (!wasApproved) emit("closed")
}

watch(
	() => props.modelValue,
	(open) => {
		if (open) start()
		else stopPolling()
	},
)
</script>
