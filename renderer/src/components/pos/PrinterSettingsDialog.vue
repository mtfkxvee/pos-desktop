<template>
	<div class="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
		<div class="relative w-full max-w-lg bg-white rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]" @click.stop>
			<div class="flex items-center justify-between px-6 py-4 border-b border-gray-100 bg-white">
				<h2 class="text-xl font-bold text-gray-900">{{ __('Printer Settings') }}</h2>
				<button @click="$emit('close')" class="p-2 text-gray-400 hover:text-gray-500 hover:bg-gray-100 rounded-lg transition-colors">
					<XMarkIcon class="w-6 h-6" />
				</button>
			</div>

			<!-- Local-only settings — no network/internet dependency, so the form
			     itself always renders immediately. Only the Windows printer list
			     (loadingPrinters, a PowerShell call) gets its own small inline
			     loading state below, not the whole dialog. -->
			<div class="flex-1 overflow-y-auto p-6 space-y-6">
				<!-- Tabs: Printer Struk vs Printer Cup Label -->
				<div class="flex gap-2 border-b border-gray-100 pb-3">
					<button
						@click="tab = 'receipt'"
						:class="['flex-1 px-3 py-2 rounded-lg text-sm font-semibold transition-colors',
							tab === 'receipt' ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200']"
					>
						{{ __('Printer Struk Kasir') }}
					</button>
					<button
						@click="tab = 'label'"
						:class="['flex-1 px-3 py-2 rounded-lg text-sm font-semibold transition-colors',
							tab === 'label' ? 'bg-purple-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200']"
					>
						{{ __('Printer Cup Label') }}
					</button>
					<button
						@click="tab = 'pole'"
						:class="['flex-1 px-3 py-2 rounded-lg text-sm font-semibold transition-colors',
							tab === 'pole' ? 'bg-green-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200']"
					>
						{{ __('Pole Display') }}
					</button>
				</div>

				<!-- ─────────── RECEIPT PRINTER ─────────── -->
				<div v-show="tab === 'receipt'" class="space-y-5">
					<p class="text-xs text-gray-500">
						{{ __('Printer untuk cetak struk penjualan & laporan closing shift (ESC/POS).') }}
					</p>

					<!-- Connection type -->
					<div>
						<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('Jenis Koneksi Printer') }}</label>
						<div class="flex gap-2">
							<button
								@click="recv.mode = 'usb'"
								:class="connBtn(recv.mode === 'usb')"
							>{{ __('USB / Windows Printer') }}</button>
							<button
								@click="recv.mode = 'network'"
								:class="connBtn(recv.mode === 'network')"
							>{{ __('Network / WiFi') }}</button>
							<button
								@click="recv.mode = 'bluetooth'"
								:class="connBtn(recv.mode === 'bluetooth')"
							>{{ __('Bluetooth') }}</button>
						</div>
					</div>

					<!-- USB / Windows printer picker -->
					<div v-if="recv.mode === 'usb'">
						<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('Pilih Printer') }}</label>
						<select v-model="recv.selectedWindowsPrinter" :disabled="loadingPrinters" class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm disabled:bg-gray-50 disabled:text-gray-400">
							<option value="" disabled>
								{{ loadingPrinters ? __('Memuat daftar printer...') : __('-- Pilih printer terdaftar di Windows --') }}
							</option>
							<option v-for="p in windowsPrinters" :key="p.name" :value="p.name">
								{{ p.name }} ({{ p.port }})
							</option>
						</select>
						<button @click="loadWindowsPrinters" class="mt-2 text-xs text-blue-600 hover:underline inline-flex items-center gap-1">
							<span v-if="loadingPrinters" class="animate-spin rounded-full h-3 w-3 border-b-2 border-blue-600"></span>
							{{ __('Muat ulang daftar printer') }}
						</button>
						<p v-if="!windowsPrinters.length && !loadingPrinters" class="mt-2 text-xs text-amber-600">
							{{ __('Tidak ada printer terdaftar di Windows. Colok printer & install driver-nya dulu (kebanyakan printer thermal USB otomatis muncul di sini setelah driver-nya di-install).') }}
						</p>
					</div>

					<!-- Network printer -->
					<div v-else-if="recv.mode === 'network'">
						<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('IP Printer') }}</label>
						<div class="flex gap-2">
							<input v-model="recv.networkIp" type="text" placeholder="192.168.1.50" class="flex-1 border border-gray-200 rounded-lg px-3 py-2 text-sm" />
							<input v-model="recv.networkPort" type="text" placeholder="9100" class="w-24 border border-gray-200 rounded-lg px-3 py-2 text-sm" />
						</div>
						<p class="mt-1 text-xs text-gray-500">{{ __('Port default ESC/POS network printer adalah 9100.') }}</p>
					</div>

					<!-- Bluetooth (COM/Serial) printer -->
					<div v-else>
						<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('Pilih Port Bluetooth') }}</label>
						<select v-model="recv.selectedComPort" :disabled="loadingComPorts" class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm disabled:bg-gray-50 disabled:text-gray-400">
							<option value="" disabled>
								{{ loadingComPorts ? __('Memuat daftar port...') : __('-- Pilih COM port --') }}
							</option>
							<option v-for="p in comPorts" :key="p.port" :value="p.port">{{ p.label }}</option>
						</select>
						<button @click="loadComPorts" class="mt-2 text-xs text-blue-600 hover:underline inline-flex items-center gap-1">
							<span v-if="loadingComPorts" class="animate-spin rounded-full h-3 w-3 border-b-2 border-blue-600"></span>
							{{ __('Muat ulang daftar port') }}
						</button>
						<p v-if="!comPorts.length && !loadingComPorts" class="mt-2 text-xs text-amber-600">
							{{ __('Belum ada printer Bluetooth ter-pair. Pair printer dulu lewat Windows Settings > Bluetooth & devices, baru muat ulang di sini.') }}
						</p>
						<label class="block text-sm font-medium text-gray-700 mt-3 mb-2">{{ __('Baud Rate') }}</label>
						<input v-model="recv.baudRate" type="text" placeholder="9600" class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
						<p class="mt-1 text-xs text-gray-500">{{ __('9600 cocok untuk hampir semua printer thermal Bluetooth. Cek manual printer kalau test print gagal/hasilnya acak.') }}</p>
					</div>

					<!-- Paper size -->
					<div>
						<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('Ukuran Kertas') }}</label>
						<div class="flex gap-2">
							<button @click="recv.paperSize = '58mm'" :class="connBtn(recv.paperSize === '58mm')">58mm</button>
							<button @click="recv.paperSize = '80mm'" :class="connBtn(recv.paperSize === '80mm')">80mm</button>
						</div>
					</div>

					<!-- Cash drawer (plugged into the printer's RJ11 drawer port) -->
					<label class="flex items-start gap-3 cursor-pointer">
						<input v-model="recv.cashDrawer" type="checkbox" class="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600" />
						<span>
							<span class="block text-sm font-medium text-gray-700">{{ __('Buka cash drawer saat cetak struk') }}</span>
							<span class="block text-xs text-gray-500">{{ __('Untuk laci uang yang dicolok ke printer. Aman dibiarkan aktif walau tidak ada laci.') }}</span>
						</span>
					</label>
				</div>

				<!-- ─────────── LABEL PRINTER ─────────── -->
				<div v-show="tab === 'label'" class="space-y-5">
					<p class="text-xs text-gray-500">
						{{ __('Printer untuk cetak label cup minuman (ESC/POS). Bisa printer terpisah dari printer struk.') }}
					</p>

					<!-- Dedicated label printer toggle -->
					<label class="flex items-start gap-3 cursor-pointer">
						<input v-model="lbl.enabled" type="checkbox" class="mt-0.5 h-4 w-4 rounded border-gray-300 text-purple-600" />
						<span>
							<span class="block text-sm font-medium text-gray-700">{{ __('Pakai printer khusus untuk cup label') }}</span>
							<span class="block text-xs text-gray-500">{{ __('Kalau dimatikan, label cup ikut dicetak di printer struk kasir.') }}</span>
						</span>
					</label>

					<template v-if="lbl.enabled">
						<!-- Connection type -->
						<div>
							<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('Jenis Koneksi Printer') }}</label>
							<div class="flex gap-2">
								<button @click="lbl.mode = 'usb'" :class="connBtn(lbl.mode === 'usb', 'purple')">{{ __('USB / Windows Printer') }}</button>
								<button @click="lbl.mode = 'network'" :class="connBtn(lbl.mode === 'network', 'purple')">{{ __('Network / WiFi') }}</button>
								<button @click="lbl.mode = 'bluetooth'" :class="connBtn(lbl.mode === 'bluetooth', 'purple')">{{ __('Bluetooth') }}</button>
							</div>
						</div>

						<!-- USB / Windows printer picker -->
						<div v-if="lbl.mode === 'usb'">
							<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('Pilih Printer') }}</label>
							<select v-model="lbl.selectedWindowsPrinter" :disabled="loadingPrinters" class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm disabled:bg-gray-50 disabled:text-gray-400">
								<option value="" disabled>
									{{ loadingPrinters ? __('Memuat daftar printer...') : __('-- Pilih printer terdaftar di Windows --') }}
								</option>
								<option v-for="p in windowsPrinters" :key="p.name" :value="p.name">
									{{ p.name }} ({{ p.port }})
								</option>
							</select>
							<button @click="loadWindowsPrinters" class="mt-2 text-xs text-purple-600 hover:underline inline-flex items-center gap-1">
								<span v-if="loadingPrinters" class="animate-spin rounded-full h-3 w-3 border-b-2 border-purple-600"></span>
								{{ __('Muat ulang daftar printer') }}
							</button>
						</div>

						<!-- Network printer -->
						<div v-else-if="lbl.mode === 'network'">
							<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('IP Printer') }}</label>
							<div class="flex gap-2">
								<input v-model="lbl.networkIp" type="text" placeholder="192.168.1.51" class="flex-1 border border-gray-200 rounded-lg px-3 py-2 text-sm" />
								<input v-model="lbl.networkPort" type="text" placeholder="9100" class="w-24 border border-gray-200 rounded-lg px-3 py-2 text-sm" />
							</div>
						</div>

						<!-- Bluetooth (COM/Serial) printer -->
						<div v-else>
							<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('Pilih Port Bluetooth') }}</label>
							<select v-model="lbl.selectedComPort" :disabled="loadingComPorts" class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm disabled:bg-gray-50 disabled:text-gray-400">
								<option value="" disabled>
									{{ loadingComPorts ? __('Memuat daftar port...') : __('-- Pilih COM port --') }}
								</option>
								<option v-for="p in comPorts" :key="p.port" :value="p.port">{{ p.label }}</option>
							</select>
							<button @click="loadComPorts" class="mt-2 text-xs text-purple-600 hover:underline inline-flex items-center gap-1">
								<span v-if="loadingComPorts" class="animate-spin rounded-full h-3 w-3 border-b-2 border-purple-600"></span>
								{{ __('Muat ulang daftar port') }}
							</button>
							<label class="block text-sm font-medium text-gray-700 mt-3 mb-2">{{ __('Baud Rate') }}</label>
							<input v-model="lbl.baudRate" type="text" placeholder="9600" class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
						</div>

						<!-- Label size -->
						<div>
							<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('Ukuran Label') }}</label>
							<div class="flex gap-2">
								<button @click="lbl.paperSize = '40x30'" :class="connBtn(lbl.paperSize === '40x30', 'purple')">40×30 mm</button>
								<button @click="lbl.paperSize = '60x40'" :class="connBtn(lbl.paperSize === '60x40', 'purple')">60×40 mm</button>
							</div>
						</div>
					</template>
				</div>

				<!-- ─────────── POLE DISPLAY (customer display) ─────────── -->
				<div v-show="tab === 'pole'" class="space-y-5">
					<p class="text-xs text-gray-500">
						{{ __('Layar pelanggan (pole display) 2 baris yang menampilkan item, total & kembalian. Tersambung lewat kabel serial / USB-to-serial (muncul sebagai COM port).') }}
					</p>

					<!-- Enable toggle -->
					<label class="flex items-start gap-3 cursor-pointer">
						<input v-model="pole.enabled" type="checkbox" class="mt-0.5 h-4 w-4 rounded border-gray-300 text-green-600" />
						<span>
							<span class="block text-sm font-medium text-gray-700">{{ __('Aktifkan pole display') }}</span>
							<span class="block text-xs text-gray-500">{{ __('Kalau dimatikan, layar pelanggan tidak digunakan sama sekali.') }}</span>
						</span>
					</label>

					<template v-if="pole.enabled">
						<!-- COM port -->
						<div>
							<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('Pilih COM Port') }}</label>
							<select v-model="pole.selectedComPort" :disabled="loadingComPorts" class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm disabled:bg-gray-50 disabled:text-gray-400">
								<option value="" disabled>
									{{ loadingComPorts ? __('Memuat daftar port...') : __('-- Pilih COM port --') }}
								</option>
								<option v-for="p in comPorts" :key="p.port" :value="p.port">{{ p.label }}</option>
							</select>
							<button @click="loadComPorts" class="mt-2 text-xs text-green-600 hover:underline inline-flex items-center gap-1">
								<span v-if="loadingComPorts" class="animate-spin rounded-full h-3 w-3 border-b-2 border-green-600"></span>
								{{ __('Muat ulang daftar port') }}
							</button>
							<p v-if="!comPorts.length && !loadingComPorts" class="mt-2 text-xs text-amber-600">
								{{ __('Tidak ada COM port terdeteksi. Colok pole display-nya dulu, lalu muat ulang di sini.') }}
							</p>
						</div>

						<!-- Baud rate & columns -->
						<div class="flex gap-3">
							<div class="flex-1">
								<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('Baud Rate') }}</label>
								<input v-model="pole.baudRate" type="text" placeholder="9600" class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
							</div>
							<div class="w-28">
								<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('Kolom') }}</label>
								<input v-model="pole.columns" type="text" placeholder="20" class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
							</div>
						</div>
						<p class="-mt-2 text-xs text-gray-500">{{ __('Mayoritas pole display 9600 baud, 20 kolom × 2 baris. Cek manual kalau tampilan acak.') }}</p>

						<!-- Idle text -->
						<div>
							<label class="block text-sm font-medium text-gray-700 mb-2">{{ __('Teks Saat Kosong (idle)') }}</label>
							<input v-model="pole.idleLine1" type="text" :maxlength="Number(pole.columns) || 20" placeholder="SELAMAT DATANG" class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm mb-2" />
							<input v-model="pole.idleLine2" type="text" :maxlength="Number(pole.columns) || 20" placeholder="Nama Toko Anda" class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
							<p class="mt-1 text-xs text-gray-500">{{ __('Ditampilkan saat tidak ada transaksi. Maksimal sesuai jumlah kolom per baris.') }}</p>
						</div>
					</template>
				</div>

				<div v-if="message" :class="['text-sm rounded-lg px-3 py-2', messageIsError ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700']">
					{{ message }}
				</div>
			</div>

			<div class="flex items-center justify-end gap-2 px-6 py-4 border-t border-gray-100 bg-gray-50">
				<Button v-if="tab === 'receipt'" variant="outline" :loading="testing" @click="testPrint">{{ __('Test Print Struk') }}</Button>
				<Button v-else-if="tab === 'label'" variant="outline" :loading="testingLabel" @click="testLabel">{{ __('Test Print Label') }}</Button>
				<Button v-else variant="outline" :loading="testingPole" @click="testPole">{{ __('Test Pole Display') }}</Button>
				<Button variant="solid" theme="blue" :loading="saving" @click="save">{{ __('Simpan') }}</Button>
			</div>
		</div>
	</div>
</template>

<script setup>
import { reactive, ref, onMounted, computed } from "vue"
import { XMarkIcon } from "@heroicons/vue/24/outline"
import { Button } from "frappe-ui"
import { __ } from "@/utils/translation"

const emit = defineEmits(["close"])

const BASE = "http://127.0.0.1:8871"

const loadingPrinters = ref(false)
const loadingComPorts = ref(false)
const saving = ref(false)
const testing = ref(false)
const testingLabel = ref(false)
const testingPole = ref(false)
const message = ref("")
const messageIsError = ref(false)

const tab = ref("receipt")
const windowsPrinters = ref([])
const comPorts = ref([])

// Receipt printer form state
const recv = reactive({
	mode: "usb",
	selectedWindowsPrinter: "",
	networkIp: "",
	networkPort: "9100",
	selectedComPort: "",
	baudRate: "9600",
	paperSize: "58mm",
	cashDrawer: true,
})

// Label printer form state. `enabled` off → label falls back to the receipt
// printer (we save an empty labelPrinterInterface for that).
const lbl = reactive({
	enabled: false,
	mode: "usb",
	selectedWindowsPrinter: "",
	networkIp: "",
	networkPort: "9100",
	selectedComPort: "",
	baudRate: "9600",
	paperSize: "40x30",
})

// Pole/customer display form state. Serial-only (COM port). Saved to its own
// endpoint (/pole-display/config), not the printer config.
const pole = reactive({
	enabled: false,
	selectedComPort: "",
	baudRate: "9600",
	columns: "20",
	idleLine1: "",
	idleLine2: "",
})

function connBtn(active, color = "blue") {
	const on = color === "purple" ? "bg-purple-50 border-purple-400 text-purple-700" : "bg-blue-50 border-blue-400 text-blue-700"
	return [
		"flex-1 px-3 py-2 rounded-lg border text-sm font-medium transition-colors",
		active ? on : "border-gray-200 text-gray-600 hover:bg-gray-50",
	]
}

// Fills a form-state object from a stored printerInterface string.
function parseInterface(printerInterface, state) {
	if (!printerInterface || printerInterface === "printer:auto") return
	const tcpMatch = /^tcp:\/\/([^:/]+)(?::(\d+))?/i.exec(printerInterface)
	if (tcpMatch) {
		state.mode = "network"
		state.networkIp = tcpMatch[1]
		state.networkPort = tcpMatch[2] || "9100"
		return
	}
	const comMatch = /^com:(.+)$/i.exec(printerInterface)
	if (comMatch) {
		state.mode = "bluetooth"
		state.selectedComPort = comMatch[1]
		return
	}
	const printerMatch = /^printer:(.+)$/i.exec(printerInterface)
	if (printerMatch) {
		state.mode = "usb"
		state.selectedWindowsPrinter = printerMatch[1]
	}
}

// Builds a printerInterface string from a form-state object.
function buildInterface(state) {
	if (state.mode === "network") {
		return state.networkIp ? `tcp://${state.networkIp}:${state.networkPort || 9100}` : ""
	}
	if (state.mode === "bluetooth") {
		return state.selectedComPort ? `com:${state.selectedComPort}` : ""
	}
	return state.selectedWindowsPrinter ? `printer:${state.selectedWindowsPrinter}` : ""
}

const receiptInterface = computed(() => buildInterface(recv))
const labelInterface = computed(() => (lbl.enabled ? buildInterface(lbl) : ""))

async function loadWindowsPrinters() {
	loadingPrinters.value = true
	try {
		const res = await fetch(`${BASE}/print/printers`)
		const data = await res.json()
		windowsPrinters.value = data.printers || []
	} catch (err) {
		message.value = __("Gagal memuat daftar printer: {0}", [err.message])
		messageIsError.value = true
	} finally {
		loadingPrinters.value = false
	}
}

async function loadComPorts() {
	loadingComPorts.value = true
	try {
		const res = await fetch(`${BASE}/print/com-ports`)
		const data = await res.json()
		comPorts.value = data.ports || []
	} catch (err) {
		message.value = __("Gagal memuat daftar port Bluetooth: {0}", [err.message])
		messageIsError.value = true
	} finally {
		loadingComPorts.value = false
	}
}

async function loadConfig() {
	try {
		const res = await fetch(`${BASE}/print/config`)
		const config = await res.json()
		parseInterface(config.printerInterface, recv)
		recv.paperSize = config.paperSize || "58mm"
		recv.baudRate = String(config.baudRate || 9600)
		recv.cashDrawer = config.cashDrawer !== false
		if (config.labelPrinterInterface) {
			lbl.enabled = true
			parseInterface(config.labelPrinterInterface, lbl)
		}
		lbl.paperSize = config.labelPaperSize || "40x30"
		lbl.baudRate = String(config.labelBaudRate || 9600)
	} catch (err) {
		message.value = __("Gagal memuat konfigurasi printer: {0}", [err.message])
		messageIsError.value = true
	}
}

async function postConfig() {
	const res = await fetch(`${BASE}/print/config`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			printerInterface: receiptInterface.value,
			paperSize: recv.paperSize,
			baudRate: Number(recv.baudRate) || 9600,
			cashDrawer: recv.cashDrawer,
			labelPrinterInterface: labelInterface.value,
			labelPaperSize: lbl.paperSize,
			labelBaudRate: Number(lbl.baudRate) || 9600,
		}),
	})
	const data = await res.json()
	if (!res.ok) throw new Error(data.error || "Gagal menyimpan")
	return data
}

async function save() {
	if (!receiptInterface.value) {
		tab.value = "receipt"
		message.value = __("Pilih printer struk atau isi IP dulu.")
		messageIsError.value = true
		return
	}
	if (lbl.enabled && !labelInterface.value) {
		tab.value = "label"
		message.value = __("Pilih printer cup label atau isi IP dulu (atau matikan 'Pakai printer khusus').")
		messageIsError.value = true
		return
	}
	if (pole.enabled && !pole.selectedComPort) {
		tab.value = "pole"
		message.value = __("Pilih COM port pole display dulu (atau matikan pole display).")
		messageIsError.value = true
		return
	}
	saving.value = true
	message.value = ""
	try {
		await postConfig()
		await postPoleConfig()
		message.value = __("Tersimpan.")
		messageIsError.value = false
	} catch (err) {
		message.value = err.message
		messageIsError.value = true
	} finally {
		saving.value = false
	}
}

async function testPrint() {
	if (!receiptInterface.value) {
		message.value = __("Pilih printer struk atau isi IP dulu, lalu Simpan, sebelum Test Print.")
		messageIsError.value = true
		return
	}
	testing.value = true
	message.value = ""
	try {
		await postConfig()
		const res = await fetch(`${BASE}/print/receipt`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				invoice: {
					name: "TEST-PRINT",
					owner: "Test",
					customer_name: "Test Print",
					items: [{ item_name: "Contoh Barang", qty: 1, rate: 10000, amount: 10000 }],
					grand_total: 10000,
					payments: [{ mode_of_payment: "Cash", amount: 10000 }],
				},
				companyAddress: {},
			}),
		})
		const data = await res.json()
		if (!res.ok) throw new Error(data.error || "Test print gagal")
		message.value = __("Test print struk terkirim ke printer.")
		messageIsError.value = false
	} catch (err) {
		message.value = err.message
		messageIsError.value = true
	} finally {
		testing.value = false
	}
}

async function testLabel() {
	if (lbl.enabled && !labelInterface.value) {
		message.value = __("Pilih printer cup label atau isi IP dulu, lalu Simpan, sebelum Test Print.")
		messageIsError.value = true
		return
	}
	testingLabel.value = true
	message.value = ""
	try {
		await postConfig()
		const res = await fetch(`${BASE}/print/cup-label`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				itemName: "Es Kopi Susu",
				remarks: "Less Sugar",
				copyNum: 1,
				totalCopies: 1,
			}),
		})
		const data = await res.json()
		if (!res.ok) throw new Error(data.error || "Test print label gagal")
		message.value = lbl.enabled
			? __("Test label terkirim ke printer cup label.")
			: __("Test label terkirim ke printer struk (belum ada printer label khusus).")
		messageIsError.value = false
	} catch (err) {
		message.value = err.message
		messageIsError.value = true
	} finally {
		testingLabel.value = false
	}
}

async function loadPoleConfig() {
	try {
		const res = await fetch(`${BASE}/pole-display/config`)
		const config = await res.json()
		pole.enabled = config.enabled === true
		pole.selectedComPort = config.port || ""
		pole.baudRate = String(config.baudRate || 9600)
		pole.columns = String(config.columns || 20)
		pole.idleLine1 = config.idleLine1 || ""
		pole.idleLine2 = config.idleLine2 || ""
	} catch (err) {
		message.value = __("Gagal memuat konfigurasi pole display: {0}", [err.message])
		messageIsError.value = true
	}
}

async function postPoleConfig() {
	const res = await fetch(`${BASE}/pole-display/config`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			enabled: pole.enabled,
			port: pole.selectedComPort,
			baudRate: Number(pole.baudRate) || 9600,
			columns: Number(pole.columns) || 20,
			idleLine1: pole.idleLine1,
			idleLine2: pole.idleLine2,
		}),
	})
	const data = await res.json()
	if (!res.ok) throw new Error(data.error || "Gagal menyimpan pole display")
	return data
}

async function testPole() {
	if (!pole.selectedComPort) {
		message.value = __("Pilih COM port pole display dulu.")
		messageIsError.value = true
		return
	}
	testingPole.value = true
	message.value = ""
	try {
		const res = await fetch(`${BASE}/pole-display/test`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				port: pole.selectedComPort,
				baudRate: Number(pole.baudRate) || 9600,
				columns: Number(pole.columns) || 20,
			}),
		})
		const data = await res.json()
		if (!res.ok) throw new Error(data.error || "Test pole display gagal")
		message.value = __("Teks tes terkirim ke pole display. Cek layarnya.")
		messageIsError.value = false
	} catch (err) {
		message.value = err.message
		messageIsError.value = true
	} finally {
		testingPole.value = false
	}
}

onMounted(() => {
	// Independent — run in parallel, neither blocks the form from rendering.
	loadConfig()
	loadPoleConfig()
	loadWindowsPrinters()
	loadComPorts()
})
</script>
