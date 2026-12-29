const { getDb } = require("../db/client");
const { refresh: refreshSearch } = require("../db/search-index");
const { callMethod } = require("../frappe-client");
const { pingServer } = require("./ping");
const { pushQueuedShifts, resolveShiftName, isShiftPending } = require("./shifts");
const { markInvoiceReachedServer, getLastInvoiceSyncedAt } = require("./lastInvoiceSync");

const MAX_RETRY_COUNT = 3;
const MAX_IN_PROGRESS_RETRIES = 3;
const IN_PROGRESS_WAIT_MS = 2000;

// Mirrors the patterns pos_next.api.invoices.submit_invoice already throws,
// see C:\Users\User\pos\POS\src\utils\offline\sync.js for the original logic.
const DUPLICATE_ERROR_PATTERNS = ["DUPLICATE_OFFLINE_INVOICE", "already been synced"];
const SYNC_IN_PROGRESS_PATTERNS = ["SYNC_IN_PROGRESS", "currently being processed"];
// submit_invoice rejects an invoice whose POS shift was already closed on the
// server ("Shift POS ... sudah ditutup"). The ERP speaks Indonesian here, so
// match that phrase first, with English fallbacks in case the locale changes.
const CLOSED_SHIFT_ERROR_PATTERNS = ["sudah ditutup", "has been closed", "is closed", "already closed"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function matchesAny(message, patterns) {
  return patterns.some((p) => message.includes(p));
}

async function checkOfflineIdSynced(offlineId) {
  try {
    const res = await callMethod("pos_next.api.invoices.check_offline_invoice_synced", {
      offline_id: offlineId,
    });
    return res || { synced: false };
  } catch {
    // If the check itself fails, fall through to a normal submit attempt —
    // the server-side dedup ledger (Offline Invoice Sync) still protects us.
    return { synced: false };
  }
}

function markInvoiceSynced(row, salesInvoice) {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    "UPDATE invoice_queue SET status='synced', sales_invoice=?, updated_at=? WHERE id=?"
  ).run(salesInvoice, now, row.id);
  db.prepare(
    `INSERT INTO invoice_id_map (offline_id, sales_invoice, synced_at) VALUES (?, ?, ?)
     ON CONFLICT(offline_id) DO UPDATE SET sales_invoice=excluded.sales_invoice, synced_at=excluded.synced_at`
  ).run(row.offline_id, salesInvoice, now);
  markInvoiceReachedServer();
}

function handleSyncFailure(row, errorMessage) {
  const db = getDb();
  const now = new Date().toISOString();
  const retryCount = (row.retry_count || 0) + 1;
  const status = retryCount >= MAX_RETRY_COUNT ? "failed" : "pending";
  db.prepare(
    "UPDATE invoice_queue SET retry_count=?, status=?, last_error=?, updated_at=? WHERE id=?"
  ).run(retryCount, status, errorMessage, now, row.id);

  if (status === "failed") {
    callMethod("pos_next.api.utilities.log_client_error", {
      title: "Offline Invoice Sync Failed",
      message: `Invoice failed to sync after ${MAX_RETRY_COUNT} attempts: ${errorMessage}`,
      context: JSON.stringify({
        offline_id: row.offline_id,
        retry_count: retryCount,
        error: errorMessage,
      }),
    }).catch(() => {});
  }
}

/**
 * Sync a single queued invoice. ALWAYS checks check_offline_invoice_synced
 * first (per the approved plan) so a retry after a previously-successful but
 * unacknowledged submit doesn't double-submit — this lines up with the
 * 5-minute pending-expiry window on the "Offline Invoice Sync" doctype.
 */
// The cashier collected `grand_total`, so that is what the invoice must come
// to in the ERP. Queued invoices carry no ui_grand_total (data is {}), which
// left submit_invoice to work the total out itself; any discount it didn't
// reproduce exactly (promo, coupon, item offer) then made the invoice disagree
// with the payment and get rejected on sync. With it, the ERP locks the total
// to this figure and absorbs the difference into the discount — the same
// thing the online checkout has always sent. Done here, not at queue time, so
// invoices already stuck in the queue are covered too.
function lockToPaidTotal(payload) {
  const invoice = payload.invoice || {};
  const paidTotal = Number(invoice.grand_total) || 0;
  if (invoice.is_return || paidTotal <= 0) return;
  payload.data = payload.data || {};
  if (!payload.data.ui_grand_total) payload.data.ui_grand_total = paidTotal;
}

// A queued invoice can end up pointing at a POS shift that was already closed
// on the server before the invoice reached it: the shift was closed (and
// reconciled) while the sale sat in the offline queue — typically across a
// shift handover, where the cashier closes up, a new shift is opened, and only
// then does the stuck sale try to sync. submit_invoice rejects it forever with
// "Shift POS ... sudah ditutup", and no retry ever helps because a closed shift
// never reopens. The sale still has to land somewhere, so — exactly like
// useActiveShift does for OFFLINE shifts — we move it onto whichever shift is
// currently open on the server and let it sync there. Returns the new shift
// name on success, or null when there's nothing open to move it to (or it is
// already on the open shift), in which case the caller leaves it to fail.
async function repointToOpenShift(row, payload) {
  const current = payload.invoice?.posa_pos_opening_shift;
  if (!current) return null;

  let active;
  try {
    active = await callMethod("pos_next.api.shifts.check_opening_shift", {});
  } catch {
    return null;
  }
  const activeName = active?.pos_opening_shift?.name;
  // Nothing open (e.g. end of day, everything closed), or already on it — in
  // either case moving it can't help, so don't, and don't loop.
  if (!activeName || activeName === current) return null;

  payload.invoice.posa_pos_opening_shift = activeName;
  // Persist so the move sticks even if the follow-up submit fails for some
  // other reason, and so the retry (which re-parses row.payload) sees it.
  row.payload = JSON.stringify(payload);
  getDb()
    .prepare("UPDATE invoice_queue SET payload=?, updated_at=? WHERE id=?")
    .run(row.payload, new Date().toISOString(), row.id);

  // Leave an audit trail: the sale's cash now reconciles under `activeName`,
  // not the closed shift it was originally rung up on.
  callMethod("pos_next.api.utilities.log_client_error", {
    title: "Offline Invoice Shift Repointed",
    message: `Invoice ${row.offline_id} moved from closed shift ${current} to open shift ${activeName} so it could sync.`,
    context: JSON.stringify({ offline_id: row.offline_id, from_shift: current, to_shift: activeName }),
  }).catch(() => {});

  return activeName;
}

async function syncInvoiceToServer(row, { inProgressRetries = 0, shiftRepointed = false } = {}) {
  const syncStatus = await checkOfflineIdSynced(row.offline_id);
  if (syncStatus.synced) {
    markInvoiceSynced(row, syncStatus.sales_invoice);
    return { status: "skipped" };
  }

  const payload = JSON.parse(row.payload);
  if (payload.invoice?.posa_pos_opening_shift) {
    payload.invoice.posa_pos_opening_shift = resolveShiftName(payload.invoice.posa_pos_opening_shift);
  }
  lockToPaidTotal(payload);

  try {
    const response = await callMethod("pos_next.api.invoices.submit_invoice", {
      data: JSON.stringify(payload),
    });
    const serverName = response?.name || response?.message;
    if (!serverName) throw new Error("Invalid server response");
    markInvoiceSynced(row, serverName);
    return { status: "success" };
  } catch (err) {
    const message = err.message || String(err);

    if (matchesAny(message, DUPLICATE_ERROR_PATTERNS)) {
      const match = message.match(/Sales Invoice: (\S+)/);
      markInvoiceSynced(row, match?.[1] || null);
      return { status: "skipped" };
    }

    if (matchesAny(message, SYNC_IN_PROGRESS_PATTERNS) && inProgressRetries < MAX_IN_PROGRESS_RETRIES) {
      await sleep(IN_PROGRESS_WAIT_MS);
      return syncInvoiceToServer(row, { inProgressRetries: inProgressRetries + 1, shiftRepointed });
    }

    // Invoice stuck on a shift that was closed before it synced: move it onto
    // the currently-open shift and try once more. Guarded by shiftRepointed so
    // a second closed-shift rejection (nothing open, or still rejected) falls
    // through to the normal failure path instead of looping.
    if (!shiftRepointed && matchesAny(message, CLOSED_SHIFT_ERROR_PATTERNS)) {
      const moved = await repointToOpenShift(row, payload);
      if (moved) {
        return syncInvoiceToServer(row, { inProgressRetries, shiftRepointed: true });
      }
    }

    throw err;
  }
}

let currentRun = null;

function isPushRunning() {
  return !!currentRun;
}

// Manual "Sync" re-reviews everything not yet on the server, including rows
// that exhausted their automatic retries ('failed'). The cause is often fixed
// on the server afterwards (e.g. a closing shift cancelled so the invoice's
// shift is open again), and before this a failed row was skipped by every
// sync forever unless retried one by one from the Offline Invoices dialog.
function requeueFailed() {
  const db = getDb();
  const now = new Date().toISOString();
  const invoices = db
    .prepare("UPDATE invoice_queue SET status='pending', retry_count=0, updated_at=? WHERE status='failed'")
    .run(now).changes;
  db.prepare("UPDATE customer_queue SET status='pending', retry_count=0, updated_at=? WHERE status='failed'").run(now);
  return invoices;
}

/**
 * @param {{retryFailed?: boolean}} opts retryFailed: manual sync — also
 *   re-review rows that already gave up retrying (see requeueFailed).
 */
async function pushQueuedInvoices({ retryFailed = false } = {}) {
  if (currentRun) {
    // The scheduler's run is mid-way: a background caller just skips, but a
    // manual click waits for it and then runs its own full pass, so the
    // cashier's click is never silently swallowed.
    if (!retryFailed) return { success: 0, failed: 0, skipped: 0, alreadyRunning: true };
    await currentRun.catch(() => {});
    return pushQueuedInvoices({ retryFailed });
  }
  currentRun = runPush(retryFailed);
  try {
    return await currentRun;
  } finally {
    currentRun = null;
  }
}

async function runPush(retryFailed) {
  const online = await pingServer();
  if (!online) return { success: 0, failed: 0, skipped: 0, offline: true };

  const requeued = retryFailed ? requeueFailed() : 0;

  // Customers first so any queued invoice referencing a temp customer id
  // gets repointed to the real one before we try to submit it.
  await pushQueuedCustomers().catch(() => {});
  // Shifts opened offline must exist on the server before any invoice that
  // references them is submitted.
  await pushQueuedShifts().catch(() => {});

  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM invoice_queue WHERE status = 'pending' ORDER BY id ASC")
    .all();

  const result = { success: 0, failed: 0, skipped: 0, requeued, errors: [] };
  for (const row of rows) {
    const shiftName = JSON.parse(row.payload).invoice?.posa_pos_opening_shift;
    if (isShiftPending(shiftName)) {
      result.skipped++;
      continue;
    }
    try {
      const r = await syncInvoiceToServer(row);
      if (r.status === "success") result.success++;
      else if (r.status === "skipped") result.skipped++;
    } catch (err) {
      handleSyncFailure(row, err.message || String(err));
      result.failed++;
      const invoice = JSON.parse(row.payload).invoice || {};
      result.errors.push({
        offlineId: row.offline_id,
        invoiceId: row.id,
        customer: invoice.customer_name || invoice.customer,
        error: err.message,
      });
    }
  }
  return result;
}

function getQueueStatus() {
  const db = getDb();
  const rows = db
    .prepare("SELECT status, COUNT(*) as count FROM invoice_queue GROUP BY status")
    .all();
  const counts = { pending: 0, synced: 0, failed: 0 };
  for (const r of rows) counts[r.status] = r.count;
  // Lets the renderer keep its sync indicator blinking for background
  // (scheduler) runs too, not just the manual click it started itself.
  counts.syncing = isPushRunning();
  // Shift closing waits CLOSING_WAIT_MS after this (see lastInvoiceSync.js).
  counts.lastSyncedAt = getLastInvoiceSyncedAt();
  return counts;
}

const DUPLICATE_CUSTOMER_PATTERNS = ["DuplicateEntryError", "UniqueValidationError", "already exists", "Duplicate entry"];

// Finishes a customer_queue row as synced under `serverName` — shared by the
// plain insert-succeeded path and the duplicate-resolved path below, since
// both need to do the exact same local cleanup/repoint afterward.
function adoptCustomerSyncSuccess(db, row, payload, serverName) {
  const now = new Date().toISOString();
  db.prepare(
    "UPDATE customer_queue SET status='synced', customer_name=?, updated_at=? WHERE id=?"
  ).run(serverName, now, row.id);

  // Replace the stale local cache row (inserted under the temp name by
  // POST /customers/queue, "so it's searchable immediately") with one
  // under the REAL server name. Nothing used to do this — the temp row
  // just sat there forever, so a later search for this customer (e.g.
  // the cashier re-doing a sale that failed) could still find and select
  // the dead temp id, producing the exact "Could not find Customer:
  // OFL-CUST-..." failure a second time, and feeding offer eligibility
  // checks (e.g. a member discount) whatever customer_group the temp
  // row happened to have instead of the real, possibly since-corrected,
  // ERP value.
  db.prepare("DELETE FROM customers WHERE name = ?").run(payload.name);
  db.prepare(
    `INSERT INTO customers (name, customer_name, mobile_no, email_id, modified, data)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET data = excluded.data, customer_name = excluded.customer_name,
       mobile_no = excluded.mobile_no, email_id = excluded.email_id, modified = excluded.modified`
  ).run(
    serverName,
    payload.customer_name,
    payload.mobile_no || null,
    payload.email_id || null,
    now,
    JSON.stringify({ ...payload, name: serverName })
  );
  refreshSearch("customers", [payload.name, serverName]);

  // Repoint any queued invoices that reference the temp customer id —
  // 'failed' ones too (not just 'pending'): an invoice that exhausted its
  // retries BEFORE this customer ever resolved (exactly what happened with
  // the duplicate-customer case above — 3 failed attempts, each blocked on
  // a customer that could never sync) would otherwise stay permanently
  // stuck even after the real blocker is fixed, since pushQueuedInvoices
  // only looks at 'pending' rows. Un-fail it and reset its retry count so
  // the very next sync cycle picks it up fresh, with the correct customer
  // this time — no manual "Retry" click needed.
  const invoiceRows = db
    .prepare("SELECT id, status, payload FROM invoice_queue WHERE status IN ('pending', 'failed')")
    .all();
  for (const invRow of invoiceRows) {
    const invPayload = JSON.parse(invRow.payload);
    if (invPayload.invoice?.customer === payload.name) {
      invPayload.invoice.customer = serverName;
      const wasFailed = invRow.status === "failed";
      db.prepare(
        `UPDATE invoice_queue SET payload=?${wasFailed ? ", status='pending', retry_count=0, last_error=NULL" : ""} WHERE id=?`
      ).run(
        JSON.stringify(invPayload),
        invRow.id
      );
    }
  }
}

// If a Customer with the same custom_kode_pelanggan (the dedup key the UI
// itself checks via isKodePelangganTaken before letting a cashier submit)
// already exists on the server, this finds it. Used when insert fails with
// a duplicate error — see pushQueuedCustomers below.
async function findExistingCustomerByKode(kode) {
  if (!kode) return null;
  const matches = await callMethod("frappe.client.get_list", {
    doctype: "Customer",
    filters: { custom_kode_pelanggan: kode },
    fields: ["name"],
    limit_page_length: 1,
  });
  return matches?.[0]?.name || null;
}

// Push offline-created customers to the server via the generic Frappe
// insert RPC.
async function pushQueuedCustomers() {
  const db = getDb();
  const rows = db.prepare("SELECT * FROM customer_queue WHERE status = 'pending'").all();
  const result = { success: 0, failed: 0 };

  for (const row of rows) {
    const payload = JSON.parse(row.payload);
    const doc = { ...payload, doctype: "Customer" };
    delete doc.offline_id;
    delete doc.name;

    try {
      const created = await callMethod("frappe.client.insert", { doc });
      const serverName = created?.name;
      if (!serverName) throw new Error("Respon insert customer tidak valid");
      adoptCustomerSyncSuccess(db, row, payload, serverName);
      result.success++;
    } catch (err) {
      // A duplicate means this customer already exists on the server —
      // almost certainly because the SAME offline customer got queued
      // twice (e.g. created again after the first attempt appeared to
      // fail/not show up yet). Previously this was just marked 'failed'
      // forever, which permanently orphaned it: the local cache entry
      // under the temp id never resolved to the real one, so any invoice
      // referencing it kept retrying and failing with "Could not find
      // Customer: OFL-CUST-..." indefinitely, even after the REAL customer
      // was sitting right there on the server the whole time. Look it up
      // by custom_kode_pelanggan and, if found, treat it exactly like a
      // successful sync instead of leaving it stuck.
      if (matchesAny(err.message, DUPLICATE_CUSTOMER_PATTERNS)) {
        try {
          const existingName = await findExistingCustomerByKode(payload.custom_kode_pelanggan);
          if (existingName) {
            adoptCustomerSyncSuccess(db, row, payload, existingName);
            result.success++;
            continue;
          }
        } catch {
          // Lookup itself failed (network, etc.) — fall through to the
          // normal failed/retry bookkeeping below.
        }
      }
      // Previously this incremented retry_count and left status at
      // 'pending' forever — a genuinely-broken customer (missing required
      // field, bad territory, whatever) retried silently every sync cycle
      // with nothing ever surfacing it to the cashier, unlike invoices
      // (which flip to 'failed' after MAX_RETRY_COUNT and show up in the
      // Offline Invoices dialog). Mirrors that behavior now so a stuck
      // customer is at least visible and actionable instead of invisible.
      const now = new Date().toISOString();
      const retryCount = (row.retry_count || 0) + 1;
      const status = retryCount >= MAX_RETRY_COUNT ? "failed" : "pending";
      db.prepare(
        "UPDATE customer_queue SET retry_count=?, status=?, last_error=?, updated_at=? WHERE id=?"
      ).run(retryCount, status, err.message, now, row.id);
      if (status === "failed") {
        callMethod("pos_next.api.utilities.log_client_error", {
          title: "Offline Customer Sync Failed",
          message: `Customer failed to sync after ${MAX_RETRY_COUNT} attempts: ${err.message}`,
          context: JSON.stringify({ offline_id: row.offline_id, retry_count: retryCount, error: err.message }),
        }).catch(() => {});
      }
      result.failed++;
    }
  }
  return result;
}

module.exports = { pushQueuedInvoices, pushQueuedCustomers, getQueueStatus, checkOfflineIdSynced, isPushRunning };
