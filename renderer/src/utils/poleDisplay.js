/**
 * Customer-facing pole/VFD display client.
 *
 * Talks to the local server's /pole-display/* endpoints (see
 * server/routes/pole-display.js, main/pole-display.js), which drive a 2-line
 * character display over a serial COM port. Everything here is best-effort:
 * if no display is configured, or the write fails, the POS must carry on
 * exactly as before — so every call swallows its error and never throws into
 * the cart/payment hot path.
 *
 * The two line strings are built HERE (not the server) so what the cashier's
 * screen shows and what the customer's display shows stay in step. The server
 * only pads/truncates to the display's column count.
 */
import { logger } from "@/utils/logger"

const log = logger.create("PoleDisplay")
const BASE = "http://127.0.0.1:8871"

// Mirrors main/printer.js num()/rp(): integer rupiah, dot thousands, no
// decimals — so the display reads like the receipt the customer gets.
function num(v) {
  v = Math.floor(Number(v) || 0)
  const s = Math.abs(v).toString()
  return (v < 0 ? "-" : "") + s.replace(/\B(?=(\d{3})+(?!\d))/g, ".")
}
function rp(v) {
  return `Rp${num(v)}`
}

// Column count of the connected display (CD5220-class units are 20). Fetched
// once so right-aligned amounts line up with the physical width; defaults to
// 20 until the config comes back, and updated if settings change.
let columns = 20
let enabled = null // null = unknown yet, false = off, true = on

export async function refreshPoleConfig() {
  try {
    const res = await fetch(`${BASE}/pole-display/config`)
    const data = await res.json()
    columns = Number(data.columns) > 0 ? Math.floor(Number(data.columns)) : 20
    enabled = !!data.configured
    return data
  } catch {
    enabled = false
    return null
  }
}

// Right-pads `left` and left-pads `right` so `right` sits flush against the
// display's right edge; truncates `left` first if the two can't both fit.
function justify(left, right) {
  const r = String(right || "")
  const maxLeft = Math.max(0, columns - r.length - (left && r ? 1 : 0))
  const l = String(left || "").slice(0, maxLeft)
  const gap = Math.max(0, columns - l.length - r.length)
  return (l + " ".repeat(gap) + r).slice(0, columns)
}

async function post(path, body) {
  // Skip the round-trip entirely when we already know no display is attached.
  if (enabled === false) return
  try {
    await fetch(`${BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    })
  } catch (err) {
    log.debug(`pole display ${path} skipped:`, err?.message)
  }
}

/** Raw two-line write. */
export function showLines(line1, line2) {
  return post("/pole-display/show", { line1, line2 })
}

/**
 * An item just added/changed in the cart: name on top, its line total
 * right-aligned below (so the customer sees the price of what was just rung up).
 */
export function showItem(name, lineTotal) {
  return showLines(String(name || "").slice(0, columns), justify("", rp(lineTotal)))
}

/** The running/grand total, shown while the cashier takes payment. */
export function showTotal(total) {
  return showLines("TOTAL", justify("", rp(total)))
}

/** Change due after payment. */
export function showChange(change) {
  return showLines("KEMBALI", justify("", rp(change)))
}

/** The configured idle text (store name/greeting) — cart empty / sale done. */
export function showIdle() {
  return post("/pole-display/idle", {})
}

export function clearPole() {
  return post("/pole-display/clear", {})
}
