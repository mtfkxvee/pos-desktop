const { getDb } = require("../db/client");
const { invalidate: invalidateSearch, refresh: refreshSearch } = require("../db/search-index");
const { callMethod } = require("../frappe-client");
const { loadDeviceConfig } = require("../auth/device-setup");

function getSyncState(table) {
  const db = getDb();
  return db.prepare("SELECT * FROM sync_state WHERE table_name = ?").get(table);
}

// What POS Profile is this cashier ACTUALLY operating under right now —
// not just whatever was typed into "POS Profile Default" once during this
// device's first-time setup (config.json's posProfile), which has no
// relationship to who's logged in or what shift they opened. A wrong/stale
// value there (seen live: "xsc-x", not a real profile) silently broke every
// sync call for that device's whole lifetime with no connection to the
// actual cashier's real, validated profile selection from ShiftOpeningDialog
// (sourced from get_pos_profiles, cached here as shift_state — see
// server/sync/shifts.js and server/routes/rpc.js's create_opening_shift).
// Falls back to the device config only when no shift is currently open
// (e.g. the very first sync right after setup, before any shift exists).
function getActivePosProfile(device) {
  const row = getDb().prepare("SELECT value FROM settings WHERE key = ?").get("shift_state");
  const shiftState = row ? JSON.parse(row.value) : null;
  return shiftState?.pos_opening_shift?.pos_profile || device?.posProfile || null;
}

function setSyncState(table, { lastModified, lastSyncedAt }) {
  const db = getDb();
  db.prepare(
    `INSERT INTO sync_state (table_name, last_modified, last_synced_at) VALUES (?, ?, ?)
     ON CONFLICT(table_name) DO UPDATE SET
       last_modified = excluded.last_modified,
       last_synced_at = excluded.last_synced_at`
  ).run(table, lastModified || null, lastSyncedAt || null);
}

// A first/full pull is tens of thousands of rows; upserting them in one
// synchronous loop froze Electron's main process (and every search/cart
// request behind it) for seconds. Commit in chunks and yield to the event
// loop in between so foreground requests get served mid-sync.
const UPSERT_CHUNK = 1000;
async function upsertInChunks(db, rows, upsertRow) {
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
    db.exec("BEGIN");
    try {
      for (const row of rows.slice(i, i + UPSERT_CHUNK)) upsertRow(row);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    if (i + UPSERT_CHUNK < rows.length) await new Promise((resolve) => setImmediate(resolve));
  }
}

// --- Delta pulls (items, customers) -----------------------------------------
//
// The catalog and customer list are tens of thousands of rows each; pulling
// both in full every sync cycle from every device kept the ERP database
// permanently busy. pos_next.api.sync returns only what changed since the
// server_time of the previous pull (item price/stock changes included), with
// a full re-pull now and then to catch anything a delta can't see (e.g. the
// profile's item groups changing).
const FULL_PULL_INTERVAL_MS = 12 * 60 * 60 * 1000;
// Servers that don't have pos_next.api.sync deployed yet only offer the full
// pull, so at least don't run it every cycle.
const LEGACY_PULL_INTERVAL_MS = 10 * 60 * 1000;
const DELTA_RECHECK_MS = 60 * 60 * 1000;
let deltaMissingAt = 0;

function isMissingMethod(err) {
  return /Failed to get method|No module named|has no attribute|not whitelisted|HTTP 404/i.test(
    err?.message || ""
  );
}

function syncedAgo(state) {
  return state?.last_synced_at ? Date.now() - Date.parse(state.last_synced_at) : Infinity;
}

// Returns { rows, serverTime, isFull }, or null when the legacy full pull was
// skipped for being too recent. `<table>:full` remembers when and for which
// profile the last full pull ran — switching profile needs a full one too.
// `forceFull` is the manual Sync button: always pull everything, right now.
// A full catalog pull is tens of thousands of rows — on a slow ERP that can
// genuinely take minutes, and it runs in the background, so it gets far more
// room than frappe-client's default before being abandoned.
const FULL_PULL_TIMEOUT_MS = 10 * 60 * 1000;

async function fetchChangedRows(table, deltaMethod, key, posProfile, legacyFetch, forceFull) {
  const state = getSyncState(table);
  if (Date.now() - deltaMissingAt > DELTA_RECHECK_MS) {
    const full = getSyncState(`${table}:full`);
    const isFull =
      forceFull ||
      !state?.last_modified ||
      full?.last_modified !== posProfile ||
      syncedAgo(full) > FULL_PULL_INTERVAL_MS;
    try {
      const res = await callMethod(
        deltaMethod,
        { pos_profile: posProfile, since: isFull ? null : state.last_modified },
        { timeoutMs: FULL_PULL_TIMEOUT_MS }
      );
      return { rows: res?.[key] || [], serverTime: res?.server_time || null, isFull };
    } catch (err) {
      if (!isMissingMethod(err)) throw err;
      deltaMissingAt = Date.now();
    }
  }
  if (!forceFull && syncedAgo(state) < LEGACY_PULL_INTERVAL_MS) return null;
  return { rows: (await legacyFetch()) || [], serverTime: null, isFull: true };
}

// Only after the rows are stored — a failed upsert must not advance `since`.
// A legacy pull leaves last_modified empty, so the next delta pull is full.
function saveSyncState(table, posProfile, { serverTime, isFull }) {
  const now = new Date().toISOString();
  setSyncState(table, { lastModified: serverTime, lastSyncedAt: now });
  if (serverTime && isFull) {
    setSyncState(`${table}:full`, { lastModified: posProfile, lastSyncedAt: now });
  }
}

async function pullItems(posProfile, { full = false } = {}) {
  const fetched = await fetchChangedRows(
    "items",
    "pos_next.api.sync.get_items_delta",
    "items",
    posProfile,
    () =>
      callMethod("pos_next.api.items.get_items_bulk", {
        pos_profile: posProfile,
        start: 0,
        limit: 100000,
        // Real get_items/get_items_bulk exclude variant SKUs by default (they're
        // meant to stay hidden from the main catalog, surfaced only via the
        // template's variant-picker dialog) — but that dialog's OWN offline
        // fallback (ItemSelectionDialog.vue's getCachedVariants) reads from this
        // SAME local items cache. Without include_variants here, variants were
        // never cached at all: the variant picker would silently show zero
        // options offline, leaving the cashier unable to add that item to the
        // cart. rpc.js's get_items/get_items_bulk cache-first handlers filter
        // variants back out for normal catalog browsing, matching real backend
        // default behavior — this flag only controls what gets STORED locally.
        // (get_items_delta always includes variants for the same reason.)
        include_variants: 1,
      }, { timeoutMs: FULL_PULL_TIMEOUT_MS }),
    full
  );
  if (!fetched) return { skipped: true };
  const rows = fetched.rows;

  const db = getDb();
  const upsert = db.prepare(`
    INSERT INTO items (item_code, item_name, item_group, variant_of, barcode, modified, data)
    VALUES (@item_code, @item_name, @item_group, @variant_of, @barcode, @modified, @data)
    ON CONFLICT(item_code) DO UPDATE SET
      item_name = excluded.item_name,
      item_group = excluded.item_group,
      variant_of = excluded.variant_of,
      barcode = excluded.barcode,
      modified = excluded.modified,
      data = excluded.data
  `);
  await upsertInChunks(db, rows, (item) =>
    upsert.run({
      item_code: item.item_code,
      item_name: item.item_name || null,
      item_group: item.item_group || null,
      variant_of: item.variant_of || null,
      barcode: item.barcode || null,
      modified: item.modified || null,
      data: JSON.stringify(item),
    })
  );
  const pruned = fetched.isFull ? pruneMissing(db, "items", "item_code", rows) : 0;
  if (pruned) invalidateSearch("items");
  else if (rows.length) refreshSearch("items", rows.map((r) => r.item_code));

  saveSyncState("items", posProfile, fetched);
  return { count: rows.length, full: fetched.isFull, pruned };
}

// A full pull is the complete list, so any local row it no longer contains
// was renamed, deleted or moved out of the profile in ERP. Upserting alone
// left those rows behind forever: an item renamed 37584 → 8991004150759 kept
// its old row, barcode 37584 included, so a scan still found the old code
// and every invoice with it was rejected with "Item 37584 not found" (a
// renamed customer fails the same way). `keepLocal` lists rows that exist
// only on this device or are newer than the reply. Skipped when the reply
// looks truncated rather than complete.
function pruneMissing(db, table, keyCol, rows, keepLocal = []) {
  if (!rows.length) return 0;
  const keep = new Set([...rows.map((r) => r[keyCol]), ...keepLocal]);
  const all = db.prepare(`SELECT ${keyCol} k FROM ${table}`).all().map((r) => r.k);
  const stale = all.filter((key) => !keep.has(key));
  if (!stale.length) return 0;
  if (stale.length > all.length / 2) {
    console.warn(`[sync] ${table}: full pull would remove ${stale.length}/${all.length} rows, skipping prune`);
    return 0;
  }
  const del = db.prepare(`DELETE FROM ${table} WHERE ${keyCol} = ?`);
  db.exec("BEGIN");
  try {
    for (const key of stale) del.run(key);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  console.log(`[sync] ${table}: removed ${stale.length} no longer in ERP (e.g. ${stale.slice(0, 5).join(", ")})`);
  return stale.length;
}

async function pullCustomers(posProfile, { full = false } = {}) {
  const fetched = await fetchChangedRows(
    "customers",
    "pos_next.api.sync.get_customers_delta",
    "customers",
    posProfile,
    () =>
      callMethod("pos_next.api.customers.get_customers", {
        pos_profile: posProfile,
        start: 0,
        limit: 100000,
      }, { timeoutMs: FULL_PULL_TIMEOUT_MS }),
    full
  );
  if (!fetched) return { skipped: true };
  const rows = fetched.rows;

  const db = getDb();
  const upsert = db.prepare(`
    INSERT INTO customers (name, customer_name, mobile_no, email_id, modified, data)
    VALUES (@name, @customer_name, @mobile_no, @email_id, @modified, @data)
    ON CONFLICT(name) DO UPDATE SET
      customer_name = excluded.customer_name,
      mobile_no = excluded.mobile_no,
      email_id = excluded.email_id,
      modified = excluded.modified,
      data = excluded.data
  `);
  await upsertInChunks(db, rows, (c) =>
    upsert.run({
      name: c.name,
      customer_name: c.customer_name || null,
      mobile_no: c.mobile_no || null,
      email_id: c.email_id || null,
      modified: c.modified || null,
      data: JSON.stringify(c),
    })
  );

  // Belt-and-suspenders cleanup for devices that already had a stale
  // OFL-CUST-* row stranded in the local cache from before pushQueuedCustomers
  // started replacing it at sync time (see server/sync/push.js) — a real
  // full customer pull is a safe point to purge any temp row whose
  // customer_queue entry isn't still 'pending' (still-pending ones are
  // genuinely offline and must stay searchable; anything else is either
  // already synced — push.js's own cleanup should have caught it, this is
  // the fallback — or a dead/failed entry with no reason to keep shadowing
  // the real record).
  const purged = db.prepare(
    `DELETE FROM customers
     WHERE name LIKE 'OFL-CUST-%'
       AND name NOT IN (
         SELECT (
           -- the temp name stored in customer_queue's payload, not a real column
           json_extract(payload, '$.name')
         ) FROM customer_queue WHERE status = 'pending'
       )`
  ).run();
  // Offline-created customers (OFL-CUST-*, handled just above) and ones
  // pushed while this pull was in flight aren't in the reply yet.
  const pruned = fetched.isFull
    ? pruneMissing(db, "customers", "name", rows, [
        ...db.prepare("SELECT name FROM customers WHERE name LIKE 'OFL-CUST-%'").all().map((r) => r.name),
        ...db
          .prepare("SELECT customer_name FROM customer_queue WHERE status = 'synced' AND customer_name IS NOT NULL")
          .all()
          .map((r) => r.customer_name),
      ])
    : 0;
  if (purged.changes || pruned) invalidateSearch("customers");
  else if (rows.length) refreshSearch("customers", rows.map((r) => r.name));

  saveSyncState("customers", posProfile, fetched);
  return { count: rows.length, full: fetched.isFull, pruned };
}

// --- Full-refetch pulls (endpoints with no modified_after support) --------

async function pullTaxes(posProfile) {
  const taxes = await callMethod("pos_next.api.pos_profile.get_taxes", {
    pos_profile: posProfile,
  });
  const db = getDb();
  db.prepare(
    `INSERT INTO pos_taxes (pos_profile, fetched_at, data) VALUES (?, ?, ?)
     ON CONFLICT(pos_profile) DO UPDATE SET fetched_at = excluded.fetched_at, data = excluded.data`
  ).run(posProfile, new Date().toISOString(), JSON.stringify(taxes || []));
  return { count: (taxes || []).length };
}

async function pullPaymentMethods(posProfile) {
  const methods = await callMethod("pos_next.api.pos_profile.get_payment_methods", {
    pos_profile: posProfile,
  });
  const db = getDb();
  db.prepare(
    `INSERT INTO payment_methods (pos_profile, fetched_at, data) VALUES (?, ?, ?)
     ON CONFLICT(pos_profile) DO UPDATE SET fetched_at = excluded.fetched_at, data = excluded.data`
  ).run(posProfile, new Date().toISOString(), JSON.stringify(methods || []));
  return { count: (methods || []).length };
}

/**
 * Promotional offers (pos_next.api.offers.get_offers) — was never actually
 * pulled/cached despite the `offers` table existing in schema.sql and
 * GET /cache/offers already reading from it: renderer/src/stores/posOffers.js
 * calls offlineWorker.cacheOffers() after every successful online fetch, but
 * that was wired as a permanent no-op (the comment next to it assumed offers
 * were covered by "the server's own pull cycle" like items/customers — they
 * weren't). Net effect: the `offers` table was permanently empty, so any
 * offline shift saw zero promos even when some were configured, silently.
 *
 * Full-refetch per profile (delete + reinsert), same as taxes/payment
 * methods — the offer list is small and this is simplest way to also drop
 * offers the server no longer returns (expired/deactivated), which a
 * pure upsert would otherwise leave behind forever.
 */
// get_offers answers [] (HTTP 200) when anything inside it fails — it catches
// every exception, e.g. while the ERP database is struggling — so an empty list
// can't be taken at face value: wiping the cache on it left the cashier with no
// promos, online or offline. An empty answer is kept out of the cache until it
// has held for EMPTY_OFFERS_GRACE_MS (promos really all gone); non-empty
// answers always replace the cache.
const EMPTY_OFFERS_GRACE_MS = 60 * 60 * 1000;

function localDate(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function cachedOffers(posProfile) {
  return getDb()
    .prepare("SELECT data FROM offers WHERE pos_profile = ?")
    .all(posProfile)
    .map((r) => JSON.parse(r.data));
}

// Stores what the ERP answered for `posProfile` and returns the list that
// should be in effect (the answer itself, or the cache it was kept out of).
function storeOffers(posProfile, rows) {
  if (!Array.isArray(rows)) throw new Error("Respon promo dari server tidak valid");

  const db = getDb();
  const now = new Date();
  const emptyKey = `offers_empty_since:${posProfile}`;
  const insert = db.prepare(
    `INSERT INTO offers (name, pos_profile, valid_upto, modified, data) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(name, pos_profile) DO UPDATE SET valid_upto = excluded.valid_upto,
       modified = excluded.modified, data = excluded.data`
  );
  const setSetting = db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  );

  // node:sqlite's DatabaseSync has no .transaction() helper (that's a
  // better-sqlite3-only API) — raw BEGIN/COMMIT/ROLLBACK, same as
  // pullItems() above, is the actual API this project's db/client.js uses.
  db.exec("BEGIN");
  try {
    // Promos past their end date go either way
    db.prepare(
      "DELETE FROM offers WHERE pos_profile = ? AND valid_upto IS NOT NULL AND valid_upto <> '' AND valid_upto < ?"
    ).run(posProfile, localDate(now));

    let replace = rows.length > 0;
    if (rows.length > 0) {
      db.prepare("DELETE FROM settings WHERE key = ?").run(emptyKey);
    } else {
      const hasCache = db.prepare("SELECT 1 FROM offers WHERE pos_profile = ? LIMIT 1").get(posProfile);
      const sinceRow = db.prepare("SELECT value FROM settings WHERE key = ?").get(emptyKey);
      const since = sinceRow ? Number(JSON.parse(sinceRow.value)) : null;
      if (!hasCache) {
        replace = true;
      } else if (since === null) {
        setSetting.run(emptyKey, JSON.stringify(now.getTime()));
      } else if (now.getTime() - since >= EMPTY_OFFERS_GRACE_MS) {
        replace = true;
      }
    }

    if (replace) {
      db.prepare("DELETE FROM offers WHERE pos_profile = ?").run(posProfile);
      const stamp = now.toISOString();
      for (const o of rows) insert.run(o.name, posProfile, o.valid_upto || null, stamp, JSON.stringify(o));
    }
    db.exec("COMMIT");
    return replace ? rows : cachedOffers(posProfile);
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

async function pullOffers(posProfile) {
  const offers = await callMethod("pos_next.api.offers.get_offers", {
    pos_profile: posProfile,
  });
  const effective = storeOffers(posProfile, offers);
  setSyncState("offers", { lastModified: null, lastSyncedAt: new Date().toISOString() });
  return { count: effective.length };
}

async function pullPosProfile(posProfile) {
  const data = await callMethod("pos_next.api.pos_profile.get_pos_profile_data", {
    pos_profile: posProfile,
  });
  const db = getDb();
  db.prepare(
    `INSERT INTO pos_profiles (name, modified, data) VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET modified = excluded.modified, data = excluded.data`
  ).run(posProfile, new Date().toISOString(), JSON.stringify(data || {}));
  return { fetched: !!data };
}

function setSettingValue(key, value) {
  getDb()
    .prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    )
    .run(key, JSON.stringify(value));
}

/**
 * Company address for the receipt header. This outlet chain has MANY
 * Address records all flagged is_your_company_address=1 (one per branch),
 * none flagged is_primary_address=1 — so that generic flag combo (what the
 * real "58 TEST" Print Format falls back to when doc.company_address is
 * unset) can't disambiguate branches at all, it just grabs an arbitrary one.
 * POS Profile itself carries the correct field directly: `company_address`
 * (a Link to Address, e.g. profile "OCW" -> "X-SHA CIAWI-Shop") — this is
 * the SAME field Sales Invoice inherits from its POS Profile when created
 * online, so using it here matches real per-outlet behavior exactly. Cached
 * per POS Profile (settings key `company_address:<profile>`) since
 * different profiles/outlets have different addresses.
 */
async function pullCompanyAddress(posProfile) {
  const row = getDb().prepare("SELECT data FROM pos_profiles WHERE name = ?").get(posProfile);
  const profileAddress = row ? JSON.parse(row.data)?.pos_profile?.company_address : null;

  const fields = ["name", "address_title", "address_line1", "address_line2", "city", "phone"];
  let addr = null;

  if (profileAddress) {
    const doc = await callMethod("frappe.client.get", {
      doctype: "Address",
      name: profileAddress,
    });
    if (doc) {
      addr = {
        name: doc.name,
        address_title: doc.address_title,
        address_line1: doc.address_line1,
        address_line2: doc.address_line2,
        city: doc.city,
        phone: doc.phone,
      };
    }
  }

  if (!addr) {
    // Last-resort fallback only if the profile has no company_address set —
    // arbitrary among branches, but better than nothing offline.
    let rows = await callMethod("frappe.client.get_list", {
      doctype: "Address",
      filters: { is_your_company_address: 1, is_primary_address: 1 },
      fields,
      limit_page_length: 1,
    });
    if (!rows?.length) {
      rows = await callMethod("frappe.client.get_list", {
        doctype: "Address",
        filters: { is_your_company_address: 1 },
        fields,
        limit_page_length: 1,
      });
    }
    addr = rows?.[0] || null;
  }

  setSettingValue(`company_address:${posProfile}`, addr);
  return { found: !!addr };
}

/**
 * Fetches (and caches) the actual Print Format doc configured for this POS
 * Profile (print_settings.print_format from get_pos_profile_data, already
 * cached by pullPosProfile — must run after it). The receipt printer
 * (main/printer.js) doesn't interpret this Jinja/HTML at runtime — ESC/POS
 * has no concept of HTML/CSS — but its content/field-order was hand-ported
 * to match this exact format. Cached raw so it's inspectable and so a
 * future re-port has a concrete diff to work from if the outlet edits their
 * format in ERP.
 */
async function pullPrintFormat(posProfile) {
  const row = getDb().prepare("SELECT data FROM pos_profiles WHERE name = ?").get(posProfile);
  const formatName = row ? JSON.parse(row.data)?.print_settings?.print_format : null;
  if (!formatName) return { skipped: true };

  const doc = await callMethod("frappe.client.get", {
    doctype: "Print Format",
    name: formatName,
  });
  setSettingValue(`print_format:${posProfile}`, {
    name: formatName,
    html: doc?.html || null,
    fetched_at: new Date().toISOString(),
  });
  return { name: formatName, fetched: !!doc };
}

/**
 * Pinned items/categories were the one thing on the item grid that wasn't
 * cache-first — every load went through the generic online-first /rpc path
 * (a real ping + round-trip), so the pinned row visibly popped in after the
 * rest of the (already cache-first) item grid had already rendered. Caching
 * the code lists here, read back instantly by rpc.js's OFFLINE_FALLBACK,
 * fixes that — pinned items now render in the same pass as everything else.
 */
async function pullPinnedItems(posProfile) {
  const codes = await callMethod("pos_next.api.pinned_items.get_pinned_items", {
    pos_profile: posProfile,
  });
  setSettingValue(`pinned_items:${posProfile}`, codes || []);
  return { count: (codes || []).length };
}

async function pullPinnedCategories(posProfile) {
  const groups = await callMethod("pos_next.api.pinned_categories.get_pinned_categories", {
    pos_profile: posProfile,
  });
  setSettingValue(`pinned_categories:${posProfile}`, groups || []);
  return { count: (groups || []).length };
}

// Item Groups whose items are "made to order" (café drinks/meals) — the group
// or an ancestor has custom_needs_preparation checked. GLOBAL (the Item Group
// tree isn't per-profile), cached under one key. The local /invoices/
// next-order-number route reads it to decide whether a sale needs a queue
// number (only made-to-order sales do; pure-FMCG baskets get none).
async function pullPreparationGroups() {
  const groups = await callMethod("pos_next.api.order_tracking.get_preparation_item_groups", {});
  setSettingValue("preparation_item_groups", groups || []);
  return { count: (groups || []).length };
}

/**
 * Run one full pull cycle for the device's configured POS Profile. Called at
 * app start and on the scheduler interval (see scheduler.js) — never
 * real-time/push, stock and master data are always "as of last sync".
 */
async function pullAll({ full = false } = {}) {
  const device = loadDeviceConfig();
  if (!device?.posProfile) {
    throw new Error("Device belum ter-setup (POS Profile tidak ditemukan)");
  }
  const posProfile = getActivePosProfile(device);

  const [items, customers, taxes, paymentMethods, posProfileData, offers, pinnedItems, pinnedCategories, preparationGroups] = await Promise.all([
    pullItems(posProfile, { full }),
    pullCustomers(posProfile, { full }),
    pullTaxes(posProfile),
    pullPaymentMethods(posProfile),
    pullPosProfile(posProfile),
    pullOffers(posProfile).catch((err) => ({ error: err.message })),
    pullPinnedItems(posProfile).catch((err) => ({ error: err.message })),
    pullPinnedCategories(posProfile).catch((err) => ({ error: err.message })),
    pullPreparationGroups().catch((err) => ({ error: err.message })),
  ]);

  // Depends on pos_profiles already being cached above (reads the
  // print_settings.print_format name back out of it).
  const [printFormat, companyAddress] = await Promise.all([
    pullPrintFormat(posProfile).catch((err) => ({ error: err.message })),
    pullCompanyAddress(posProfile).catch((err) => ({ error: err.message })),
  ]);

  return {
    items,
    customers,
    taxes,
    paymentMethods,
    posProfileData,
    offers,
    pinnedItems,
    pinnedCategories,
    preparationGroups,
    printFormat,
    companyAddress,
  };
}

module.exports = {
  pullAll,
  localDate,
  getActivePosProfile,
  pullItems,
  pullCustomers,
  pullTaxes,
  pullPaymentMethods,
  pullPosProfile,
  pullOffers,
  storeOffers,
  pullPrintFormat,
  pullCompanyAddress,
  pullPinnedItems,
  pullPinnedCategories,
  pullPreparationGroups,
};
