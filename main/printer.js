const { ThermalPrinter, PrinterTypes } = require("node-thermal-printer");
const net = require("net");
const fs = require("fs");
const os = require("os");
const path = require("path");
const readline = require("readline");
const { execFile, spawn } = require("child_process");
const { buildCupLabelTSPL } = require("./cup-label-tspl");

/**
 * ESC/POS thermal receipt printing — replaces the old app's browser
 * `window.print()` (see C:\Users\User\pos\POS\src\utils\printInvoice.js,
 * which had NO real thermal/ESC-POS integration at all, just an HTML popup).
 *
 * Content is always built via node-thermal-printer (pure JS, no native
 * deps) and extracted as a raw ESC/POS byte buffer via getBuffer(), then
 * dispatched based on `printerInterface`:
 *   - "tcp://<ip>:<port>"   — network printer, sent over a plain TCP socket.
 *   - "printer:<Name>"      — Windows printer (USB or shared), sent via the
 *     RAW print spooler (Win32 WritePrinter through PowerShell's
 *     Add-Type/P-Invoke): a long-lived main/print-worker.ps1, with
 *     main/print-raw.ps1 as a one-shot fallback.
 *
 * Why not node-thermal-printer's own "printer:" interface + the `printer`
 * npm package? That package (v0.4.0, last touched years ago) doesn't
 * compile against modern MSVC/Node — its C++ source itself has a build
 * error unrelated to anything in this project. The PowerShell RAW-print
 * route needs ZERO native compilation (PowerShell/.NET ship with every
 * Windows install), which matters a lot for shipping to many outlets
 * without repeating this native-module pain on every machine.
 */
function num(v) {
  v = Math.floor(v || 0);
  const s = Math.abs(v).toString();
  return (v < 0 ? "-" : "") + s.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}
function rp(v) {
  return `Rp${num(v)}`;
}

// powershell.exe is an external process — it can't read files packed inside
// app.asar (that's a virtual archive only Electron/Node's patched fs can see
// into). electron-builder.yml's asarUnpack copies main/*.ps1 out to a real
// app.asar.unpacked/ directory alongside it; this resolves to that path when
// packaged, and is a no-op in dev (where __dirname never contains app.asar).
function scriptPath(filename) {
  const p = path.join(__dirname, filename);
  return p.includes("app.asar") ? p.replace("app.asar", "app.asar.unpacked") : p;
}

function paperCols(paperSize) {
  return paperSize === "80mm" ? 42 : 32;
}

function buildPrinter(paperSize = "58mm") {
  // Interface value is irrelevant here — we only ever call getBuffer(),
  // never execute() against this instance, so no real transport is opened.
  return new ThermalPrinter({
    type: PrinterTypes.EPSON,
    interface: "buffer-only",
    width: paperCols(paperSize),
    removeSpecialCharacters: false,
    lineCharacter: "-",
  });
}

// ESC p m t1 t2 — pulse the cash drawer port, pin 2 then pin 5 (drawers are
// wired to one or the other; a pulse to an empty pin is ignored). The old
// app never sent this itself: it printed through the Windows driver, whose
// own "open cash drawer" setting did the kick — RAW printing bypasses that.
// Not node-thermal-printer's openCashDrawer(): its EPSON CD_KICK_2/5 are
// only `ESC p m` with no t1/t2, so the printer eats the next two receipt
// bytes as pulse timing.
const CASH_DRAWER_KICK = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa, 0x1b, 0x70, 0x01, 0x19, 0xfa]);

async function sendOverNetwork(buffer, host, port) {
  await new Promise((resolve, reject) => {
    const socket = net.connect(port, host);
    socket.setTimeout(5000, () => socket.destroy(new Error("Printer tidak merespons (timeout)")));
    socket.on("connect", () => socket.end(buffer));
    socket.on("close", resolve);
    socket.on("error", reject);
  });
}

// Where RawPrinterHelper.dll is compiled to and cached. In userData, not
// %TEMP%: Windows' own cleanup (Storage Sense, Disk Cleanup) empties %TEMP%,
// and every receipt after that paid for a fresh compile.
function printCacheDir() {
  try {
    const { app } = require("electron");
    if (app?.getPath) return path.join(app.getPath("userData"), "print-cache");
  } catch {
    // Not running inside Electron (plain node) — fall through.
  }
  return path.join(os.tmpdir(), "nursapos-print");
}

// --- Long-lived printer process (main/print-worker.ps1) ---------------------
//
// Spawning powershell.exe for every receipt cost ~2-2.5s on outlet PCs and
// up to ~37s for the first receipt after boot (the "POS Slow Checkout
// Stage: print" Error Log rows). One process now stays up for the whole
// session, ~60-75 MB of RAM, and a receipt is one line written to its stdin.
const WORKER_START_TIMEOUT_MS = 60 * 1000;
const WORKER_JOB_TIMEOUT_MS = 30 * 1000;
// After the process fails to start, use the one-shot script for a while
// instead of paying for another failed start on every receipt.
const WORKER_RETRY_AFTER_MS = 10 * 60 * 1000;

let worker = null;
let workerFailedAt = 0;
let workerJobSeq = 0;

function stopWorker(w) {
  if (worker === w) worker = null;
  try {
    w.proc.kill();
  } catch {
    // already gone
  }
}

function startWorker() {
  if (worker) return worker;
  if (Date.now() - workerFailedAt < WORKER_RETRY_AFTER_MS) return null;

  const cacheDir = printCacheDir();
  fs.mkdirSync(cacheDir, { recursive: true });
  const proc = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath("print-worker.ps1"), "-CacheDir", cacheDir, "-ParentPid", String(process.pid)],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
  );
  const w = { proc, pending: new Map(), ready: null };
  worker = w;

  let stderr = "";
  proc.stderr.on("data", (d) => {
    stderr = (stderr + d).slice(-2000);
  });
  // Writes after the process died surface as an 'exit' below instead.
  proc.stdin.on("error", () => {});

  w.ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Proses printer tidak siap (timeout)")), WORKER_START_TIMEOUT_MS);
    readline.createInterface({ input: proc.stdout }).on("line", (line) => {
      const [id, status, message] = line.split("\t");
      if (id === "READY") {
        clearTimeout(timer);
        resolve();
        return;
      }
      if (id === "FATAL") {
        clearTimeout(timer);
        reject(new Error(status || "Proses printer gagal start"));
        return;
      }
      const job = w.pending.get(id);
      if (!job) return;
      w.pending.delete(id);
      if (status === "OK") job.resolve();
      else job.reject(new Error(message || "Print gagal"));
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      if (worker === w) worker = null;
      const reason = stderr.trim() || `exit code ${code}`;
      reject(new Error(`Proses printer berhenti: ${reason}`));
      for (const job of w.pending.values()) {
        job.reject(new Error(`Proses printer berhenti saat mencetak (${reason}). Silakan cetak ulang.`));
      }
      w.pending.clear();
    });
  });
  w.ready.catch((err) => {
    console.warn(`[printer] worker unavailable, using one-shot printing: ${err.message}`);
    workerFailedAt = Date.now();
    stopWorker(w);
  });
  return w;
}

// The process also exits on its own when its stdin closes; this just makes
// sure it doesn't outlive the app by even a moment (e.g. during an update).
process.on("exit", () => {
  if (worker) stopWorker(worker);
});

// Resolves true once printed. Resolves false when the worker couldn't take
// the job at all (nothing was sent), so the caller can fall back. Rejects
// when the job reached the printer process and failed there: falling back
// then could print the receipt twice.
async function printViaWorker(buffer, printerName) {
  const w = startWorker();
  if (!w) return false;
  try {
    await w.ready;
  } catch {
    return false;
  }
  if (worker !== w) return false;

  return new Promise((resolve, reject) => {
    const id = String(++workerJobSeq);
    const timer = setTimeout(() => {
      w.pending.delete(id);
      // The process is stuck; a fresh one is started for the next receipt.
      stopWorker(w);
      reject(new Error("Printer tidak merespons (timeout)"));
    }, WORKER_JOB_TIMEOUT_MS);
    w.pending.set(id, {
      resolve: () => {
        clearTimeout(timer);
        resolve(true);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    const name = Buffer.from(printerName, "utf8").toString("base64");
    w.proc.stdin.write(`${id}\t${name}\t${buffer.toString("base64")}\n`);
  });
}

// Start the printer process ahead of the first receipt, so the first sale of
// the day doesn't wait for PowerShell and .NET to load. Only for Windows
// printers; network and Bluetooth printers don't use it.
function warmUpPrinter(config) {
  if (!/^printer:.+/i.test(config?.printerInterface || "") || /^printer:auto$/i.test(config.printerInterface)) return;
  const w = startWorker();
  w?.ready.catch(() => {});
}

async function sendToWindowsPrinter(buffer, printerName) {
  if (await printViaWorker(buffer, printerName)) return;

  const tmpDir = printCacheDir();
  fs.mkdirSync(tmpDir, { recursive: true });
  const tmpFile = path.join(tmpDir, `pos-receipt-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
  fs.writeFileSync(tmpFile, buffer);
  try {
    await new Promise((resolve, reject) => {
      execFile(
        "powershell.exe",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          scriptPath("print-raw.ps1"),
          "-PrinterName",
          printerName,
          "-FilePath",
          tmpFile,
          "-CacheDir",
          tmpDir,
        ],
        (error, stdout, stderr) => {
          if (error) return reject(new Error(stderr?.trim() || error.message));
          resolve();
        }
      );
    });
  } finally {
    fs.unlink(tmpFile, () => {});
  }
}

// Bluetooth thermal printers: paired over classic SPP, Windows hands it a
// normal virtual COM port (see main/print-serial.ps1's docstring for why
// this is the zero-native-module path instead of Web Bluetooth/`noble`).
async function sendToSerialPort(buffer, portName, baudRate) {
  const tmpFile = path.join(os.tmpdir(), `pos-receipt-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
  fs.writeFileSync(tmpFile, buffer);
  try {
    await new Promise((resolve, reject) => {
      execFile(
        "powershell.exe",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          scriptPath("print-serial.ps1"),
          "-PortName",
          portName,
          "-FilePath",
          tmpFile,
          "-BaudRate",
          String(baudRate || 9600),
        ],
        { timeout: 10000 },
        (error, stdout, stderr) => {
          if (error) return reject(new Error(stderr?.trim() || error.message));
          resolve();
        }
      );
    });
  } finally {
    fs.unlink(tmpFile, () => {});
  }
}

async function sendBuffer(buffer, { printerInterface, baudRate }) {
  if (!printerInterface || printerInterface === "printer:auto") {
    throw new Error(
      "Printer belum dikonfigurasi. Set printerInterface via POST /print/config — " +
        'contoh network: "tcp://192.168.1.50:9100", Windows/USB: "printer:Nama Printer Persis Seperti di Windows", ' +
        'atau Bluetooth: "com:COM5" (pair printer dulu lewat Windows Bluetooth Settings).'
    );
  }

  const tcpMatch = /^tcp:\/\/([^:/]+)(?::(\d+))?/i.exec(printerInterface);
  if (tcpMatch) {
    await sendOverNetwork(buffer, tcpMatch[1], Number(tcpMatch[2] || 9100));
    return;
  }

  const comMatch = /^com:(.+)$/i.exec(printerInterface);
  if (comMatch) {
    await sendToSerialPort(buffer, comMatch[1], baudRate);
    return;
  }

  const printerMatch = /^printer:(.+)$/i.exec(printerInterface);
  if (printerMatch) {
    await sendToWindowsPrinter(buffer, printerMatch[1]);
    return;
  }

  throw new Error(`Format printerInterface tidak dikenali: "${printerInterface}"`);
}

async function isPrinterReady(config) {
  if (!config.printerInterface || config.printerInterface === "printer:auto") return false;
  // A cheap reachability check: TCP printers we can probe directly; Windows
  // printer names and Bluetooth COM ports we just trust exist if configured
  // (no cheap way to probe a COM port without opening it, and opening it
  // just to check readiness risks colliding with an in-flight print).
  const tcpMatch = /^tcp:\/\/([^:/]+)(?::(\d+))?/i.exec(config.printerInterface);
  if (tcpMatch) {
    return new Promise((resolve) => {
      const socket = net.connect(Number(tcpMatch[2] || 9100), tcpMatch[1]);
      socket.setTimeout(2000, () => {
        socket.destroy();
        resolve(false);
      });
      socket.on("connect", () => {
        socket.end();
        resolve(true);
      });
      socket.on("error", () => resolve(false));
    });
  }
  return /^printer:.+/i.test(config.printerInterface) || /^com:.+/i.test(config.printerInterface);
}

// Truncates a customer name the same way the real "58 TEST" Print Format's
// Jinja does: `customer_name.split(' XS')[0].split(' XSA')[0]
// .split(' XPY')[0].split(' - ')[0]`. Splitting on ' XS' first already
// catches ' XSA'/' XPY' (both start with ' XS'), so those two splits are
// redundant in practice — kept anyway for exact behavioral parity in case
// that ever stops being true.
function truncateCustomerName(name) {
  return String(name || "")
    .split(" XS")[0]
    .split(" XSA")[0]
    .split(" XPY")[0]
    .split(" - ")[0];
}

// Two-digit HH:MM from a "HH:MM:SS" (or Date-parsable) time value.
function shortTime(t) {
  const s = String(t || "");
  const match = /^(\d{2}:\d{2})/.exec(s);
  if (match) return match[1];
  const d = new Date(t);
  return isNaN(d) ? "" : d.toTimeString().slice(0, 5);
}

/**
 * @param {object} invoiceData - Sales/POS Invoice-shaped data: {name, owner,
 *   posting_date, posting_time, customer_name, customer, customer_code
 *   (resolved by server/routes/print.js), items[] (each with
 *   item_name/item_code, qty, price_list_rate, discount_amount, serial_no),
 *   total, taxes[] (description, rate, tax_amount, included_in_print_rate),
 *   discount_amount, loyalty_amount, grand_total, rounded_total, payments[]
 *   (mode_of_payment, amount), paid_amount, change_amount,
 *   outstanding_amount, loyalty_points, redeem_loyalty_points, terms,
 *   remarks}
 * @param {object} companyAddress - {address_title, address_line1, address_line2, city, phone}
 * @param {object} config - {printerInterface, paperSize, cashDrawer}
 *
 * Field-for-field port of the real "58 TEST" Print Format's Jinja (fetched
 * via server/sync/pull.js's pullPrintFormat, cached per POS Profile under
 * settings key "print_format:<profile>" — see there for why this isn't a
 * live Jinja interpreter). Keep this in sync by hand if that format is
 * edited in ERP. companyAddress is resolved per-invoice from its own
 * pos_profile (server/routes/print.js), not a single global address.
 */
async function printReceipt(invoiceData, companyAddress, config) {
  // A sale with parking items also gets a parking slip, sent as its own print
  // job after the receipt (the auto-cutter cuts each job cleanly; one combined
  // job came out with the slip half cut). A sale of nothing but parking gets
  // only the slip.
  const parkingItems = invoiceData.is_return
    ? []
    : (invoiceData.items || []).filter((i) => PARKING_ITEM_CODES.has(i.item_code));
  const onlyParking = parkingItems.length > 0 && parkingItems.length === (invoiceData.items || []).length;

  if (!onlyParking) await sendBuffer(buildReceiptBuffer(invoiceData, companyAddress, config), config);
  if (parkingItems.length) {
    await sendBuffer(buildParkingSlipBuffer(invoiceData, parkingItems, companyAddress, config, onlyParking), config);
  }
  return { success: true };
}

function buildReceiptBuffer(invoiceData, companyAddress, config) {
  const printer = buildPrinter(config.paperSize);

  // Kick first so the drawer is already open while the receipt prints.
  if (config.cashDrawer) printer.append(CASH_DRAWER_KICK);

  // ── Company address header ──
  printer.alignCenter();
  if (companyAddress?.address_title) {
    printer.bold(true);
    printer.println(companyAddress.address_title);
    printer.bold(false);
  }
  if (companyAddress?.address_line1) printer.println(companyAddress.address_line1);
  if (companyAddress?.address_line2) printer.println(companyAddress.address_line2);
  const cityPhone = [companyAddress?.city, companyAddress?.phone].filter(Boolean).join(" | ");
  if (cityPhone) printer.println(cityPhone);

  // ── No / Ksr+Tgl / Pel ──
  printer.drawLine();
  // Daily queue/order number — mirrors the web "UIN FORMAT PRINT" Print Format:
  //   {%- if doc.order_number -%}<p class="tc">No. Order: {{ doc.order_number }}</p>{%- endif -%}
  // centered, right under the header rule and above "No :". Only printed when
  // present: it's assigned server-side (enable_order_number) at submit/sync, so
  // an immediate offline receipt may not carry it yet — a reprint after sync
  // does. Still center-aligned here from the header block above.
  if (invoiceData.order_number) {
    printer.bold(true);
    printer.println(`No. Order: ${invoiceData.order_number}`);
    printer.bold(false);
  }
  printer.alignLeft();
  printer.println(`No : ${invoiceData.name}`);
  printer.println(
    `Ksr: ${String(invoiceData.owner || "").slice(0, 8)} Tgl: ${invoiceData.posting_date || ""} ${shortTime(invoiceData.posting_time)}`
  );
  printer.println(`Pel: ${truncateCustomerName(invoiceData.customer_name || invoiceData.customer || "Guest")}`);
  if (invoiceData.customer_code) printer.println(`Kode Pel: ${invoiceData.customer_code}`);
  printer.drawLine();

  // ── Items ── (price_list_rate, not rate — matches what the format prints).
  // price_list_rate already includes any Pricing Rule margin (the cart raises
  // it), so the receipt shows the raised price as the price — the margin is
  // never printed as its own line. A discount is printed under the item.
  // The totals section mirrors the cashier's payment screen: Total (items
  // before any discount, the screen's "Subtotal"), then Diskon Item and
  // Diskon Faktur, then Pembulatan. Summed here from the lines — the cart's
  // print data has no `total`, and ERPNext's `total` is after item discounts.
  let grossTotal = 0;
  let itemDiscountTotal = 0;
  for (const item of invoiceData.items || []) {
    const qty = item.qty ?? item.quantity ?? 0;
    printer.println(item.item_name || item.item_code);
    // A promo's free item (buy X get Y) is already priced at 0; its
    // discount_amount is just what the item would have cost, so printing it
    // as a discount would take it off a second time.
    if (item.is_free_item) {
      printer.leftRight(`${qty} x GRATIS`, "0");
      continue;
    }
    const rate = item.price_list_rate ?? item.rate ?? 0;
    const baseAmount = Math.trunc(qty * rate);
    printer.leftRight(`${qty} x ${num(rate)}`, num(baseAmount));
    // discount_amount is the LINE total here (the cart's format). A doc
    // fetched from ERPNext carries it per unit — printInvoiceByName converts
    // it before it gets here.
    const lineDiscount = item.discount_amount > 0 ? Number(item.discount_amount) : 0;
    if (lineDiscount) {
      printer.leftRight("  Diskon", `-${num(lineDiscount)}`);
    }
    grossTotal += baseAmount;
    itemDiscountTotal += lineDiscount;
    if (item.serial_no) {
      printer.println(`S/N: ${String(item.serial_no).replace(/\n/g, ", ")}`);
    }
  }
  printer.drawLine();

  // ── Totals ──
  printer.leftRight("Subtotal", num(grossTotal));
  if (itemDiscountTotal) printer.leftRight("Diskon Item", `-${num(itemDiscountTotal)}`);
  let extraTax = 0;
  for (const tax of invoiceData.taxes || []) {
    if (tax.included_in_print_rate) continue;
    const desc = tax.description || "Pajak";
    const label = desc.includes("%") ? desc : `${desc}@${tax.rate}%`;
    printer.leftRight(label, num(tax.tax_amount));
    extraTax += Number(tax.tax_amount) || 0;
  }
  // The cashier's screen rounds the discounted total to 100 ("Pembulatan").
  // The receipt has no rounding line: it is folded into Diskon Faktur, the
  // way ERP stores it (e.g. 754 off, rounded up +50 → Diskon Faktur 704).
  // The cart's print data has the discount before rounding and the grand
  // total after it; a doc from ERP has it folded already (gap 0). Rounding is
  // always under 100 — a bigger gap is something else and is left alone.
  // (Points redeemed don't lower grand_total — they are paid like a payment.)
  const discount = Number(invoiceData.discount_amount || 0);
  const rounding = Math.round(Number(invoiceData.grand_total || 0) - (grossTotal - itemDiscountTotal + extraTax - discount));
  const invoiceDiscount = Math.abs(rounding) < 100 ? discount - rounding : discount;
  if (invoiceDiscount) {
    printer.leftRight("Diskon Faktur", `${invoiceDiscount > 0 ? "-" : "+"}${num(Math.abs(invoiceDiscount))}`);
  }
  if (invoiceData.loyalty_amount) printer.leftRight("Tukar Poin", `-${num(invoiceData.loyalty_amount)}`);

  printer.bold(true);
  printer.leftRight("Grand Total", rp(invoiceData.grand_total));
  printer.bold(false);
  if (invoiceData.rounded_total) printer.leftRight("Dibulatkan", rp(invoiceData.rounded_total));

  for (const payment of invoiceData.payments || []) {
    printer.leftRight(payment.mode_of_payment, num(payment.amount));
  }
  const paidAmount =
    invoiceData.paid_amount ?? (invoiceData.payments || []).reduce((s, p) => s + Number(p.amount || 0), 0);
  printer.leftRight("Bayar", num(paidAmount));
  if (invoiceData.change_amount > 0) printer.leftRight("Kembali", num(invoiceData.change_amount));
  if (invoiceData.outstanding_amount > 0) printer.leftRight("Sisa Tagihan", num(invoiceData.outstanding_amount));

  // ── Loyalty points. loyalty_points_balance (the running total, e.g. from
  // pos_next.api.invoices.get_invoice_loyalty_points) is only available when
  // printing has a live connection to look it up — an immediate print right
  // after an offline sale won't have it, a reprint (renderer/src/utils/
  // printInvoice.js's printInvoiceByName) does. ──
  if (invoiceData.loyalty_points && !invoiceData.redeem_loyalty_points) {
    printer.drawLine();
    printer.alignCenter();
    printer.println("-- LOYALTY POINTS --");
    printer.alignLeft();
    printer.leftRight("Poin Didapat", `+${invoiceData.loyalty_points}`);
    if (invoiceData.loyalty_points_balance != null) {
      printer.leftRight("Total Poin", `${invoiceData.loyalty_points_balance}`);
    }
  } else if (invoiceData.redeem_loyalty_points && invoiceData.loyalty_points) {
    printer.drawLine();
    printer.alignCenter();
    printer.println("-- LOYALTY POINTS --");
    printer.alignLeft();
    printer.leftRight("Poin Ditukar", `-${invoiceData.loyalty_points}`);
    if (invoiceData.loyalty_points_balance != null) {
      printer.leftRight("Total Poin", `${invoiceData.loyalty_points_balance}`);
    }
  }

  printer.drawLine();
  if (invoiceData.terms) printer.println(invoiceData.terms);
  if (invoiceData.remarks) printer.println(invoiceData.remarks);
  printer.alignCenter();
  printer.println("Terima kasih, sampai jumpa lagi.");
  printer.cut();

  return printer.getBuffer();
}

// The only items in ERP that are parking fees (checked against the live Item
// list: every other "park" match is unrelated stock, e.g. a toy named
// "PARKING LOT"). Matched by code, not name, for that reason.
const PARKING_ITEM_CODES = new Set([
  "STO-ITEM-2026-00294", // PARKIR MOTOR
  "STO-ITEM-2026-00295", // PARKIR MOBIL
]);

// "yyyy-mm-dd" → "dd/mm/yyyy".
function slashDate(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ""));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(d || "");
}

// The parking card number the cashier typed in (renderer/src/utils/parking.js
// writes it into the item's description as "No. Kartu: <no>", which is also
// what a reprint gets back from ERP). Description is a Text Editor field, so
// tags are stripped first.
function parkingCardNo(item) {
  const text = String(item.description || "").replace(/<[^>]*>/g, " ");
  const m = /No\. Kartu:\s*([^\n]+?)\s*$/m.exec(text);
  return m ? m[1].trim() : "";
}

/**
 * "BUKTI BAYAR PARKIR": the slip the customer hands to the parking attendant
 * on the way out. When the sale is only parking it is the sole print, so it
 * carries the cash drawer kick and the change.
 */
function buildParkingSlipBuffer(invoiceData, parkingItems, companyAddress, config, onlyParking) {
  const printer = buildPrinter(config.paperSize);
  if (onlyParking && config.cashDrawer) printer.append(CASH_DRAWER_KICK);

  printer.alignCenter();
  printer.bold(true);
  printer.println(companyAddress?.address_title || invoiceData.company || "");
  printer.bold(false);
  if (companyAddress?.address_line1) printer.println(companyAddress.address_line1);
  printer.drawLine();
  printer.bold(true);
  printer.println("BUKTI BAYAR PARKIR");
  printer.bold(false);
  printer.drawLine();

  printer.alignLeft();
  printer.println(`No. Nota : ${invoiceData.name}`);
  printer.println(`Tanggal  : ${slashDate(invoiceData.posting_date)} ${shortTime(invoiceData.posting_time)}`);
  printer.println(`Kasir    : ${String(invoiceData.owner || "").split("@")[0]}`);
  printer.drawLine();

  // Card number printed huge (3x) so the attendant can read it at a glance.
  // At 3x a 58mm line fits ~10 characters; longer numbers just wrap.
  const cards = [...new Set(parkingItems.map(parkingCardNo).filter(Boolean))];
  if (cards.length) {
    printer.alignCenter();
    printer.println("No. Kartu");
    printer.bold(true);
    printer.setTextSize(2, 2);
    for (const card of cards) printer.println(card);
    printer.setTextNormal();
    printer.bold(false);
    printer.alignLeft();
    printer.drawLine();
  }

  let total = 0;
  for (const item of parkingItems) {
    const qty = item.qty ?? item.quantity ?? 0;
    const rate = item.price_list_rate ?? item.rate ?? 0;
    const amount = Math.trunc(qty * rate) - (item.discount_amount > 0 ? item.discount_amount : 0);
    total += amount;
    printer.bold(true);
    printer.leftRight(item.item_name || item.item_code, num(amount));
    printer.bold(false);
    printer.println(`${qty} x ${num(rate)}`);
  }
  printer.drawLine();

  printer.bold(true);
  printer.leftRight("TOTAL", rp(total));
  printer.bold(false);
  const payments = (invoiceData.payments || []).filter((p) => Number(p.amount));
  if (onlyParking) {
    for (const p of payments) printer.leftRight(p.mode_of_payment, num(p.amount));
    if (invoiceData.change_amount > 0) printer.leftRight("Kembali", num(invoiceData.change_amount));
  } else {
    const modes = [...new Set(payments.map((p) => p.mode_of_payment))];
    if (modes.length) printer.leftRight(modes.join("/"), num(total));
  }
  printer.drawLine();

  printer.alignCenter();
  printer.bold(true);
  printer.println("Serahkan nota ini ke petugas");
  printer.println("parkir saat keluar");
  printer.bold(false);
  printer.println("Berlaku 1 kali, hari ini saja");
  printer.println("Terima kasih");
  printer.cut();

  return printer.getBuffer();
}

// "dd-mm-yyyy hh:mm", the closing report's date style.
function fmtDateTime(d) {
  if (!d) return "-";
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt)) return "-";
  const p = (n) => String(n).padStart(2, "0");
  return `${p(dt.getDate())}-${p(dt.getMonth() + 1)}-${dt.getFullYear()} ${p(dt.getHours())}:${p(dt.getMinutes())}`;
}

// Signed difference: "+1.000" / "-1.000" / "+0".
function signedNum(v) {
  return (v >= 0 ? "+" : "") + num(v);
}

/**
 * Port of the old app's shift-closing receipt (pos/POS/src/utils/
 * bluetoothPrinter.js buildShiftClosingData), so both apps print the same layout.
 *
 * @param {object} closingData - {pos_profile, owner, period_start_date, sales_total,
 *   returns_total, loyalty_redemption_total, taxes[] (amount), grand_total, sales_count,
 *   returns_count, visitor, payment_reconciliation[] (mode_of_payment, opening_amount,
 *   expected_amount, closing_amount, returns_amount)}
 */
async function printShiftClosing(closingData, config) {
  const printer = buildPrinter(config.paperSize);
  const cols = paperCols(config.paperSize);
  const sep = (ch = "-") => printer.println(ch.repeat(cols));
  const title = (text) => {
    printer.bold(true);
    printer.println(text);
    printer.bold(false);
  };

  const salesTotal = closingData.sales_total ?? closingData.grand_total ?? 0;
  const taxesTotal = (closingData.taxes || []).reduce((s, t) => s + (Number.parseFloat(t.amount) || 0), 0);
  const payments = (closingData.payment_reconciliation || []).filter(
    (p) => Number(p.expected_amount) > 0 || Number(p.closing_amount) > 0
  );
  const hasReturns = (closingData.returns_count || 0) > 0;
  const totalExpected = payments.reduce((s, p) => s + (Number.parseFloat(p.expected_amount) || 0), 0);
  const totalActual = payments.reduce((s, p) => s + (Number.parseFloat(p.closing_amount) || 0), 0);
  const now = new Date();

  printer.alignCenter();
  title("CLOSING SHIFT");
  title(closingData.pos_profile || "");

  printer.alignLeft();
  sep("=");
  printer.println(`User : ${closingData.owner || "-"}`);
  printer.println(`Start: ${fmtDateTime(closingData.period_start_date)}`);
  printer.println(`End  : ${fmtDateTime(now)}`);
  sep();

  title("RINGKASAN PENJUALAN");
  printer.leftRight("Penjualan Kotor", num(salesTotal));
  if (closingData.returns_total) printer.leftRight("Return", `-${num(closingData.returns_total)}`);
  if (closingData.loyalty_redemption_total) {
    printer.leftRight("Loyalty Ditukar", `-${num(closingData.loyalty_redemption_total)}`);
  }
  if (taxesTotal) printer.leftRight("Pajak", num(taxesTotal));
  sep("=");
  printer.bold(true);
  printer.leftRight("NET SALES", num(closingData.grand_total));
  printer.bold(false);
  sep("=");
  printer.println(`Transaksi: ${closingData.sales_count || 0} jual, ${closingData.returns_count || 0} return`);
  if (closingData.visitor) printer.println(`Pengunjung: ${closingData.visitor}`);
  sep();

  title("PEMBAYARAN");
  for (const p of payments) {
    const returnsAmt = Number.parseFloat(p.returns_amount || 0);
    sep();
    title(p.mode_of_payment || "");
    printer.leftRight("  Saldo Awal", num(p.opening_amount));
    if (hasReturns && returnsAmt !== 0) {
      printer.leftRight("  Sebelum Retur", num(Number.parseFloat(p.expected_amount || 0) - returnsAmt));
      printer.leftRight("  Dipotong", `-${num(Math.abs(returnsAmt))}`);
    }
    printer.leftRight("  Expected", num(p.expected_amount));
    printer.leftRight("  Aktual", num(p.closing_amount));
    printer.leftRight(
      "  Selisih",
      signedNum(Number.parseFloat(p.closing_amount || 0) - Number.parseFloat(p.expected_amount || 0))
    );
  }
  sep("=");
  printer.bold(true);
  printer.leftRight("TOTAL EXPECTED", num(totalExpected));
  printer.leftRight("TOTAL AKTUAL", num(totalActual));
  printer.leftRight("SELISIH", signedNum(totalActual - totalExpected));
  printer.bold(false);
  sep("=");

  if (closingData.jenis_catatan || closingData.deskripsi_catatan) {
    title("CATATAN SHIFT");
    if (closingData.jenis_catatan) printer.println(closingData.jenis_catatan);
    const desc = String(closingData.deskripsi_catatan || "").trim();
    if (desc) printer.println(desc);
    sep("=");
  }

  printer.alignCenter();
  printer.println(fmtDateTime(now));
  printer.cut();

  await sendBuffer(printer.getBuffer(), config);
  return { success: true };
}

// The two label sizes the cup-label template supports (matches the web POS
// and main/cup-label-tspl.js's LABEL_SIZE_PRESETS). Anything else (e.g. a
// stale "58mm" from an older build) falls back to 40x30.
const LABEL_SIZES = new Set(["40x30", "60x40"]);

/**
 * Cup/kitchen label printing — port of the old app's
 * C:\Users\User\pos\POS\src\utils\usbPrinter.js printLabelUSB. That path
 * spoke TSPL (TSC/Xprinter-class label printers), NOT ESC/POS: a label
 * printer fed a blank label when handed ESC/POS text. So the label body is
 * built as TSPL here (main/cup-label-tspl.js, generated from the web file so
 * the logo/layout match byte-for-byte) and sent through the same
 * TCP/Windows-spooler RAW transport as receipts (sendBuffer) — RAW print
 * passes the TSPL bytes straight to the printer, which renders them.
 *
 * `config` here is the LABEL printer's config (server/routes/print.js
 * labelPrinterConfig), a separate physical printer from the receipt one.
 * `config.paperSize` carries the label size ("40x30"/"60x40"), not a receipt
 * paper width.
 *
 * One label per call — the old app looped per-copy client-side and passed a
 * copy/total pair for a running "x of y" footer; we keep that same "one call
 * per physical label" shape so the caller controls pacing between labels.
 */
async function printCupLabel({ itemName, remarks, copyNum, totalCopies }, config) {
  const labelSize = LABEL_SIZES.has(config.paperSize) ? config.paperSize : "40x30";
  const buffer = buildCupLabelTSPL(itemName, remarks, copyNum || 1, totalCopies || 1, labelSize);
  await sendBuffer(buffer, config);
  return { success: true };
}

module.exports = { isPrinterReady, warmUpPrinter, printReceipt, printShiftClosing, printCupLabel, num, rp };
