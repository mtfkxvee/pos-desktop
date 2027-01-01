const express = require("express");
const crypto = require("crypto");
const { getDb } = require("../db/client");
const { callMethod } = require("../frappe-client");
const { pingServer } = require("../sync/ping");
const { loadDeviceConfig } = require("../auth/device-setup");
const { markCheckoutActivity } = require("../sync/activity");
const { markInvoiceReachedServer } = require("../sync/lastInvoiceSync");

const router = express.Router();

function generateOfflineId(outletCode) {
  return `OFFLINE-${outletCode || "UNKNOWN"}-${crypto.randomUUID()}`;
}

function queueInvoiceLocally({ invoice, data, device, draftName }) {
  markCheckoutActivity();
  const offlineId = generateOfflineId(device?.outletCode);
  const db = getDb();
  const now = new Date().toISOString();
  const payload = {
    // draftName: draft already created on the server by a failed online
    // attempt. Carrying it into the queue lets submit_invoice reuse that
    // draft instead of update_invoice creating a second one (which left the
    // first orphaned and piled up drafts that then contended on tabSeries).
    invoice: { ...invoice, offline_id: offlineId, ...(draftName ? { name: draftName } : {}) },
    data: data || {},
  };
  db.prepare(
    `INSERT INTO invoice_queue (offline_id, pos_profile, status, payload, created_at, updated_at)
     VALUES (?, ?, 'pending', ?, ?, ?)`
  ).run(offlineId, invoice.pos_profile || device?.posProfile || null, JSON.stringify(payload), now, now);
  return offlineId;
}

// Submit a sale. Online: goes straight to update_invoice + submit_invoice.
// Offline (or if the online attempt itself fails to reach the server): falls
// back to the local queue so the cashier is never blocked mid-sale.
router.post("/", async (req, res) => {
  const { invoice, data } = req.body || {};
  if (!invoice?.items?.length) {
    return res.status(400).json({ error: "invoice.items tidak boleh kosong" });
  }

  const device = loadDeviceConfig();
  const online = await pingServer();

  if (online) {
    let draftName;
    try {
      const draft = await callMethod("pos_next.api.invoices.update_invoice", {
        data: JSON.stringify(invoice),
      });
      draftName = draft?.name || invoice.name;
      const submitted = await callMethod("pos_next.api.invoices.submit_invoice", {
        data: JSON.stringify({ invoice: { ...invoice, name: draftName }, data: data || {} }),
      });
      markInvoiceReachedServer();
      return res.json({
        ok: true,
        online: true,
        sales_invoice: submitted?.name || submitted?.message,
      });
    } catch (err) {
      const offlineId = queueInvoiceLocally({ invoice, data, device, draftName });
      return res.json({
        ok: true,
        online: false,
        offline_id: offlineId,
        note: `Submit online gagal (${err.message}), disimpan ke antrian offline`,
      });
    }
  }

  const offlineId = queueInvoiceLocally({ invoice, data, device });
  res.json({ ok: true, online: false, offline_id: offlineId });
});

router.get("/queue-status", (req, res) => {
  const { getQueueStatus } = require("../sync/push");
  res.json(getQueueStatus());
});

// List pending (not-yet-synced) queued invoices, for the "Offline Invoices"
// dialog — same shape saveOfflineInvoice()/getOfflineInvoices() used to
// return from the old Dexie queue.
router.get("/queue", (req, res) => {
  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM invoice_queue WHERE status != 'synced' ORDER BY id DESC")
    .all();
  res.json(
    rows.map((r) => ({
      id: r.id,
      offline_id: r.offline_id,
      data: JSON.parse(r.payload).invoice,
      timestamp: new Date(r.created_at).getTime(),
      synced: false,
      status: r.status, // 'pending' (will auto-retry) or 'failed' (retries exhausted, see push.js)
      retry_count: r.retry_count,
      error: r.last_error,
    }))
  );
});

// Direct enqueue — used by the renderer when it has already decided (via
// /sync/status) that it's offline, equivalent to the old saveOfflineInvoice().
router.post("/queue", (req, res) => {
  const device = loadDeviceConfig();
  const { invoice, data } = req.body || {};
  if (!invoice?.items?.length) {
    return res.status(400).json({ error: "invoice.items tidak boleh kosong" });
  }
  const offlineId = queueInvoiceLocally({ invoice, data, device });
  res.json({ success: true, offline_id: offlineId });
});

// Deleting a not-yet-synced invoice (edit reloads it to the cart, or a plain
// delete) is a skim risk: the sale isn't on the server yet, so a cashier could
// shrink/erase it before it's ever recorded. The desktop now requires an outlet
// leader's WhatsApp approval first (see POSSale.vue + LeaderApprovalDialog); this
// endpoint enforces it server-side too so a direct call can't bypass the UI. The
// approval doc is "consumed" here (one approval = one action, anti-replay).
const APPROVAL_CONSUME_METHOD =
  "custom_reports.custom_reports.doctype.pos_offline_edit_approval.pos_offline_edit_approval.consume";

router.delete("/queue/:id", async (req, res) => {
  const db = getDb();
  const row = db.prepare("SELECT * FROM invoice_queue WHERE id = ?").get(req.params.id);
  if (!row) return res.json({ success: true }); // already gone — nothing to do

  // A synced row (should be rare in this table) carries no skim risk and needs
  // no approval. Anything still pending/failed must be approved by the leader.
  if (row.status !== "synced") {
    const approvalName = req.query.approval;
    const action = req.query.action === "Edit" ? "Edit" : "Delete";
    if (!approvalName) {
      return res.status(403).json({
        error:
          "Persetujuan leader outlet diperlukan untuk mengubah/menghapus transaksi yang belum tersinkron.",
      });
    }
    try {
      // Fails closed: offline (no network) or a mismatched/used/expired approval
      // all throw here, and the row is kept. Matches offline_id+action on the
      // server side so an approval for one transaction can't delete another.
      await callMethod(APPROVAL_CONSUME_METHOD, {
        name: approvalName,
        offline_id: row.offline_id,
        action,
      });
    } catch (err) {
      return res.status(403).json({ error: err.message || "Persetujuan tidak valid." });
    }
  }

  db.prepare("DELETE FROM invoice_queue WHERE id = ?").run(req.params.id);
  res.json({ success: true });
});

// Re-queue a permanently-failed invoice (status='failed', see push.js's
// MAX_RETRY_COUNT) for another sync attempt. pushQueuedInvoices() only ever
// looks at status='pending' rows, so a failed one is otherwise stuck forever
// with no path back — this is the manual "Retry Now" action surfaced in the
// Offline Invoices dialog. Resets retry_count so it gets the full 3 attempts
// again rather than being re-marked failed on its very next miss.
router.post("/queue/:id/retry", (req, res) => {
  const db = getDb();
  const row = db.prepare("SELECT * FROM invoice_queue WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Invoice tidak ditemukan di antrian" });
  if (row.status === "synced") {
    return res.status(400).json({ error: "Invoice ini sudah tersinkron" });
  }
  db.prepare(
    "UPDATE invoice_queue SET status='pending', retry_count=0, last_error=NULL, updated_at=? WHERE id=?"
  ).run(new Date().toISOString(), req.params.id);
  res.json({ success: true });
});

// Daily POS queue/order number, assigned LOCALLY at checkout so pos-desktop
// can print it on the receipt before the invoice ever reaches the server
// (offline-first — the server would otherwise only assign it at sync time).
// The counter is per POS Profile and resets when the posting_date changes,
// mirroring pos_next.api.invoices.submit_invoice's own SQL counter; the
// backend was changed to NOT overwrite an order_number the client already set,
// so this number is the one that sticks. Atomic within this single-process
// server (node:sqlite is synchronous) — safe for the one terminal per outlet
// this feature targets. Stored in the settings KV table under
// order_number_counter:<profile> as {date, last}.
function nextOrderNumber(posProfile, postingDate) {
  const db = getDb();
  const key = `order_number_counter:${posProfile}`;
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  let state = null;
  try {
    state = row ? JSON.parse(row.value) : null;
  } catch {
    state = null;
  }
  const next = state && state.date === postingDate ? (Number(state.last) || 0) + 1 : 1;
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(key, JSON.stringify({ date: postingDate, last: next }));
  return String(next).padStart(3, "0");
}

// Cached flat set of Item Group names that count as "made-to-order" (a café
// item that has to be prepared), resolved server-side from the
// custom_needs_preparation flag plus its nested-set descendants and stored by
// the sync pull under settings key `preparation_item_groups`. Empty set means
// the backend hasn't synced the list yet (or nothing is flagged) — in that
// case we fall back to assigning a number so the feature degrades to its old
// "every sale gets a queue number" behaviour instead of silently giving none.
function preparationGroupSet() {
  const row = getDb().prepare("SELECT value FROM settings WHERE key = ?").get("preparation_item_groups");
  if (!row) return null;
  try {
    const arr = JSON.parse(row.value);
    return Array.isArray(arr) ? new Set(arr) : null;
  } catch {
    return null;
  }
}

// True if at least one of the given item codes belongs to a preparation group.
function basketNeedsPreparation(itemCodes) {
  const prepSet = preparationGroupSet();
  // No synced list yet -> can't discriminate, treat as needing a number.
  if (!prepSet || prepSet.size === 0) return true;
  const codes = (itemCodes || []).filter(Boolean);
  if (codes.length === 0) return true;
  const db = getDb();
  const stmt = db.prepare("SELECT item_group FROM items WHERE item_code = ?");
  for (const code of codes) {
    const row = stmt.get(code);
    if (row && row.item_group && prepSet.has(row.item_group)) return true;
  }
  return false;
}

router.post("/next-order-number", (req, res) => {
  const posProfile = req.body?.pos_profile;
  const postingDate = req.body?.posting_date;
  const itemCodes = req.body?.item_codes;
  if (!posProfile || !postingDate) {
    return res.status(400).json({ error: "pos_profile dan posting_date wajib diisi" });
  }
  try {
    if (!basketNeedsPreparation(itemCodes)) {
      // Pure FMCG/retail basket — no café item to make, so no queue number.
      return res.json({ order_number: null, skipped: true });
    }
    res.json({ order_number: nextOrderNumber(posProfile, postingDate) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
