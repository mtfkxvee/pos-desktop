const express = require("express");
const { execFile } = require("child_process");
const { isPrinterReady, warmUpPrinter, printReceipt, printShiftClosing, printCupLabel } = require("../../main/printer");
const { loadDeviceConfig, saveDeviceConfig } = require("../../main/secure-store");
const { getDb } = require("../db/client");
const { markCheckoutActivity } = require("../sync/activity");

const router = express.Router();

// Cached by server/sync/pull.js's pullCompanyAddress(posProfile), keyed per
// POS Profile — this outlet chain has one Address per branch/profile (POS
// Profile's own `company_address` link field), so the address must be
// looked up for the SPECIFIC profile the invoice was created under, not a
// single global value. Read here instead of trusting whatever the renderer
// sends — the old renderer-side cache was never actually populated by
// anything, so it always sent nothing.
function getCachedCompanyAddress(posProfile) {
  const row = getDb()
    .prepare("SELECT value FROM settings WHERE key = ?")
    .get(`company_address:${posProfile}`);
  return row ? JSON.parse(row.value) : null;
}

// Kode pelanggan (Customer.custom_kode_pelanggan) for the receipt, falling
// back to the Customer ID when it has none. Looked up from the customers
// cache rather than trusted from the invoice: a reprint of a synced invoice
// comes straight from ERP's get_invoice, which may not carry the field, and
// offline-created customers sit in the same cache under their temp name.
function resolveCustomerCode(invoice) {
  const id = invoice?.customer;
  const fromInvoice = String(invoice?.custom_kode_pelanggan || "").trim();
  if (fromInvoice || !id) return fromInvoice;
  const row = getDb()
    .prepare("SELECT json_extract(data, '$.custom_kode_pelanggan') AS kode FROM customers WHERE name = ?")
    .get(id);
  return String(row?.kode || "").trim() || id;
}

// Lists Windows-installed printers (USB and shared) so the settings UI can
// offer a dropdown instead of asking the cashier/admin to type the exact
// Windows printer name by hand.
function listWindowsPrinters() {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "Get-Printer | Select-Object Name, PortName | ConvertTo-Json -Compress",
      ],
      { timeout: 10000 },
      (error, stdout, stderr) => {
        if (error) return reject(new Error(stderr?.trim() || error.message));
        try {
          const parsed = JSON.parse(stdout || "[]");
          const list = Array.isArray(parsed) ? parsed : [parsed];
          resolve(list.map((p) => ({ name: p.Name, port: p.PortName })));
        } catch (err) {
          reject(new Error(`Gagal membaca daftar printer: ${err.message}`));
        }
      }
    );
  });
}

// Lists COM ports Windows currently knows about, tagged with friendly names
// (Device Manager's "FriendlyName", e.g. "Standard Serial over Bluetooth
// link (COM5)") so a paired Bluetooth printer's port is recognizable in the
// dropdown instead of a bare "COM5" a cashier has to guess at.
function listComPorts() {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "Get-CimInstance -ClassName Win32_PnPEntity | Where-Object { $_.Name -match '\\(COM\\d+\\)' } | Select-Object Name | ConvertTo-Json -Compress",
      ],
      { timeout: 10000 },
      (error, stdout, stderr) => {
        if (error) return reject(new Error(stderr?.trim() || error.message));
        try {
          const parsed = JSON.parse(stdout || "[]");
          const list = Array.isArray(parsed) ? parsed : parsed && parsed.Name ? [parsed] : [];
          const ports = list
            .map((p) => {
              const match = /\((COM\d+)\)/.exec(p.Name || "");
              return match ? { port: match[1], label: p.Name } : null;
            })
            .filter(Boolean);
          resolve(ports);
        } catch (err) {
          reject(new Error(`Gagal membaca daftar COM port: ${err.message}`));
        }
      }
    );
  });
}

function printerConfig() {
  const device = loadDeviceConfig() || {};
  return {
    printerInterface: device.printerInterface || "printer:auto",
    paperSize: device.paperSize || "58mm",
    baudRate: device.baudRate || 9600,
    // On unless explicitly turned off: a kick to a printer with no drawer
    // attached does nothing, and outlets that have one expect it to open
    // like it did under the old app.
    cashDrawer: device.cashDrawer !== false,
  };
}

// Cup-label printer config — a SECOND physical ESC/POS printer, separate from
// the receipt printer. When no dedicated label printer has been configured,
// it falls back to the receipt printer so existing one-printer outlets keep
// printing labels exactly as before. Never kicks the cash drawer (labels
// aren't a sale), and carries its own paper width/baud so a 58mm sticker
// printer and an 80mm receipt printer can coexist.
function labelPrinterConfig() {
  const device = loadDeviceConfig() || {};
  return {
    printerInterface: device.labelPrinterInterface || device.printerInterface || "printer:auto",
    paperSize: device.labelPaperSize || device.paperSize || "58mm",
    baudRate: device.labelBaudRate || device.baudRate || 9600,
    cashDrawer: false,
  };
}

router.get("/status", async (req, res) => {
  const ready = await isPrinterReady(printerConfig());
  res.json({ ready, config: printerConfig() });
});

// Raw device config for the settings UI: both the receipt printer (flat, for
// back-compat) and the label printer's own raw fields (null when it still
// falls back to the receipt printer).
function printerConfigForUI() {
  const device = loadDeviceConfig() || {};
  return {
    ...printerConfig(),
    labelPrinterInterface: device.labelPrinterInterface || "",
    labelPaperSize: device.labelPaperSize || "40x30",
    labelBaudRate: device.labelBaudRate || 9600,
  };
}

// Windows printers (for a dropdown) — network printers aren't discoverable
// this way, the UI just takes a free-text IP:port for those.
router.get("/printers", async (req, res) => {
  try {
    const printers = await listWindowsPrinters();
    res.json({ printers });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Bluetooth (and any other serial) printers — pair the printer via Windows
// Bluetooth Settings FIRST, then it shows up here as a COM port.
router.get("/com-ports", async (req, res) => {
  try {
    const ports = await listComPorts();
    res.json({ ports });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/config", (req, res) => {
  res.json(printerConfigForUI());
});

router.post("/config", (req, res) => {
  const device = loadDeviceConfig();
  if (!device) return res.status(400).json({ error: "Device belum ter-setup" });
  // An empty string for the label printer is meaningful: it clears the
  // dedicated label printer so it falls back to the receipt printer. Only an
  // undefined field (the key absent from the request) leaves the stored value
  // untouched.
  const pick = (next, prev) => (next === undefined ? prev : next);
  saveDeviceConfig({
    ...device,
    printerInterface: req.body.printerInterface || device.printerInterface,
    paperSize: req.body.paperSize || device.paperSize,
    baudRate: req.body.baudRate || device.baudRate,
    cashDrawer: typeof req.body.cashDrawer === "boolean" ? req.body.cashDrawer : device.cashDrawer,
    labelPrinterInterface: pick(req.body.labelPrinterInterface, device.labelPrinterInterface),
    labelPaperSize: req.body.labelPaperSize || device.labelPaperSize,
    labelBaudRate: req.body.labelBaudRate || device.labelBaudRate,
  });
  const config = printerConfig();
  warmUpPrinter(config);
  warmUpPrinter(labelPrinterConfig());
  res.json({ success: true, config: printerConfigForUI() });
});

// Called once the local server is up (server/index.js).
router.warmUp = () => {
  try {
    warmUpPrinter(printerConfig());
    warmUpPrinter(labelPrinterConfig());
  } catch (err) {
    console.warn(`[printer] warm-up skipped: ${err.message}`);
  }
};

router.post("/receipt", async (req, res) => {
  markCheckoutActivity();
  try {
    const { invoice } = req.body || {};
    const result = await printReceipt(
      { ...invoice, customer_code: resolveCustomerCode(invoice) },
      getCachedCompanyAddress(invoice?.pos_profile),
      printerConfig()
    );
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/shift-closing", async (req, res) => {
  try {
    const result = await printShiftClosing(req.body?.closingData, printerConfig());
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/cup-label", async (req, res) => {
  try {
    const result = await printCupLabel(req.body || {}, labelPrinterConfig());
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
