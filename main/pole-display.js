const fs = require("fs");
const os = require("os");
const path = require("path");
const readline = require("readline");
const { spawn } = require("child_process");

/**
 * Customer-facing pole/VFD display support.
 *
 * The display is a serial device (a USB-to-serial adapter shows up as a COM
 * port, e.g. a Prolific PL2303 on COM3), NOT an ESC/POS printer. It is driven
 * the zero-native-module way this project already uses for Bluetooth serial
 * printers: .NET's System.IO.Ports.SerialPort through PowerShell (see
 * main/print-serial.ps1's docstring for why Web Bluetooth / `noble` /
 * `serialport` native addons were all dead ends here).
 *
 * Unlike a receipt (printed once per sale), the display refreshes on every
 * item the cashier adds, so a fresh powershell.exe per update (~1-2s) would
 * lag badly. Instead a long-lived main/pole-display-worker.ps1 holds the port
 * open and each update is one line on its stdin — the same design, and for
 * the same reason, as main/print-worker.ps1 for receipts.
 *
 * Text layout: most 2x20 character displays (CD5220 / Epson / generic) accept
 * plain ASCII and auto-wrap at the column count. We clear with 0x0C, then pad
 * line 1 to exactly `columns` so the cursor lands on line 2, then write line
 * 2. This is the layout already confirmed working on the connected unit.
 */

const DEFAULT_COLUMNS = 20;

function cacheDir() {
  try {
    const { app } = require("electron");
    if (app?.getPath) return path.join(app.getPath("userData"), "print-cache");
  } catch {
    // Not inside Electron (plain node / tests) — fall through.
  }
  return path.join(os.tmpdir(), "nursapos-print");
}

// Same asar-unpack resolution as main/printer.js: powershell.exe can't read a
// .ps1 packed inside app.asar, so point at the unpacked copy when packaged.
function scriptPath(filename) {
  const p = path.join(__dirname, filename);
  return p.includes("app.asar") ? p.replace("app.asar", "app.asar.unpacked") : p;
}

function normalizeConfig(config = {}) {
  const columns = Number(config.columns) > 0 ? Math.floor(Number(config.columns)) : DEFAULT_COLUMNS;
  return {
    enabled: config.enabled !== false,
    port: String(config.port || "").trim(),
    baudRate: Number(config.baudRate) > 0 ? Number(config.baudRate) : 9600,
    columns,
  };
}

function isConfigured(config) {
  const c = normalizeConfig(config);
  return c.enabled && /^COM\d+$/i.test(c.port);
}

// Display ROM is ASCII/CP437-ish; strip anything above 0x7E to a space so a
// stray accented/Unicode char can't desync the line. Rupiah formatting only
// ever produces digits, dots and letters, so nothing meaningful is lost.
function toDisplayBytes(text, width) {
  const s = String(text == null ? "" : text);
  const out = [];
  for (let i = 0; i < width; i++) {
    const code = i < s.length ? s.charCodeAt(i) : 0x20;
    out.push(code >= 0x20 && code <= 0x7e ? code : 0x20);
  }
  return out;
}

// 0x0C clears the whole display and homes the cursor (confirmed on the unit).
// Line 1 is padded to the full width so the cursor wraps to line 2 col 1.
function buildFrame(line1, line2, columns) {
  return Buffer.from([0x0c, ...toDisplayBytes(line1, columns), ...toDisplayBytes(line2, columns)]);
}

// --- Long-lived worker (main/pole-display-worker.ps1) -----------------------

const WORKER_START_TIMEOUT_MS = 30 * 1000;
const WORKER_JOB_TIMEOUT_MS = 8 * 1000;
const WORKER_RETRY_AFTER_MS = 5 * 60 * 1000;

let worker = null; // { proc, pending, ready, port, baudRate }
let workerFailedAt = 0;
let jobSeq = 0;

function stopWorker(w) {
  if (worker === w) worker = null;
  try {
    w.proc.kill();
  } catch {
    // already gone
  }
}

function startWorker(port, baudRate) {
  // A port/baud change means the open handle is for the wrong device — drop
  // the old worker so the new one opens the right port.
  if (worker && (worker.port !== port || worker.baudRate !== baudRate)) {
    stopWorker(worker);
  }
  if (worker) return worker;
  if (Date.now() - workerFailedAt < WORKER_RETRY_AFTER_MS) return null;

  const dir = cacheDir();
  fs.mkdirSync(dir, { recursive: true });
  const proc = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      scriptPath("pole-display-worker.ps1"),
      "-PortName",
      port,
      "-BaudRate",
      String(baudRate),
      "-CacheDir",
      dir,
      "-ParentPid",
      String(process.pid),
    ],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
  );
  const w = { proc, pending: new Map(), ready: null, port, baudRate };
  worker = w;

  let stderr = "";
  proc.stderr.on("data", (d) => {
    stderr = (stderr + d).slice(-2000);
  });
  proc.stdin.on("error", () => {});

  w.ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Pole display tidak siap (timeout)")), WORKER_START_TIMEOUT_MS);
    readline.createInterface({ input: proc.stdout }).on("line", (line) => {
      const [id, status, message] = line.split("\t");
      if (id === "READY") {
        clearTimeout(timer);
        resolve();
        return;
      }
      if (id === "FATAL") {
        clearTimeout(timer);
        reject(new Error(status || "Pole display gagal start"));
        return;
      }
      const job = w.pending.get(id);
      if (!job) return;
      w.pending.delete(id);
      if (status === "OK") job.resolve();
      else job.reject(new Error(message || "Gagal menulis ke pole display"));
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      if (worker === w) worker = null;
      const reason = stderr.trim() || `exit code ${code}`;
      reject(new Error(`Proses pole display berhenti: ${reason}`));
      for (const job of w.pending.values()) job.reject(new Error(reason));
      w.pending.clear();
    });
  });
  w.ready.catch((err) => {
    console.warn(`[pole-display] worker unavailable: ${err.message}`);
    workerFailedAt = Date.now();
    stopWorker(w);
  });
  return w;
}

async function sendFrame(buffer, port, baudRate) {
  const w = startWorker(port, baudRate);
  if (!w) throw new Error("Pole display tidak tersedia (percobaan koneksi ditunda)");
  await w.ready;
  if (worker !== w) throw new Error("Pole display sedang dimulai ulang, coba lagi");

  return new Promise((resolve, reject) => {
    const id = String(++jobSeq);
    const timer = setTimeout(() => {
      w.pending.delete(id);
      stopWorker(w);
      reject(new Error("Pole display tidak merespons (timeout)"));
    }, WORKER_JOB_TIMEOUT_MS);
    w.pending.set(id, {
      resolve: () => {
        clearTimeout(timer);
        resolve();
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    w.proc.stdin.write(`${id}\t${buffer.toString("base64")}\n`);
  });
}

// --- Public API -------------------------------------------------------------

/**
 * Show two lines on the display. Silently no-ops when the display is disabled
 * or unconfigured, so callers in the hot path (cart updates) never need to
 * guard. Throws only when a configured display actually fails — the caller
 * decides whether that matters (a settings "Test" cares, a cart update does not).
 */
async function showPoleDisplay(line1, line2, config) {
  const c = normalizeConfig(config);
  if (!isConfigured(c)) return { success: false, skipped: true };
  await sendFrame(buildFrame(line1, line2, c.columns), c.port, c.baudRate);
  return { success: true };
}

async function clearPoleDisplay(config) {
  const c = normalizeConfig(config);
  if (!isConfigured(c)) return { success: false, skipped: true };
  await sendFrame(Buffer.from([0x0c]), c.port, c.baudRate);
  return { success: true };
}

// Start the worker ahead of the first sale so the first item doesn't wait for
// PowerShell/.NET to load and the port to open.
function warmUpPoleDisplay(config) {
  const c = normalizeConfig(config);
  if (!isConfigured(c)) return;
  const w = startWorker(c.port, c.baudRate);
  w?.ready.catch(() => {});
}

module.exports = {
  showPoleDisplay,
  clearPoleDisplay,
  warmUpPoleDisplay,
  isPoleDisplayConfigured: isConfigured,
  buildFrame,
  normalizeConfig,
  DEFAULT_COLUMNS,
};
