const express = require("express");
const path = require("path");
const { initDb, getDb } = require("./db/client");
const { invalidate: invalidateSearch } = require("./db/search-index");
const {
  login,
  logout,
  isLoggedIn,
  getActiveUser,
  isDeviceConfigured,
  loadDeviceConfig,
} = require("./auth/device-setup");
const { listUserSummaries, removeUserCredentials } = require("../main/secure-store");
const { pingServer, getLastPingResult } = require("./sync/ping");
const { pushQueuedInvoices, getQueueStatus } = require("./sync/push");
const { pushQueuedShifts, listOfflineShifts, useActiveShift } = require("./sync/shifts");
const {
  pullAll,
  localDate,
  getActivePosProfile,
  pullItems,
  pullCustomers,
  pullTaxes,
  pullPaymentMethods,
  pullOffers,
} = require("./sync/pull");
const { startScheduler } = require("./sync/scheduler");

const DAILY_SYNC_KEY = "daily_full_sync_date";
function dailyFullSyncDate(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(DAILY_SYNC_KEY);
  return row ? JSON.parse(row.value) : null;
}
const invoicesRouter = require("./routes/invoices");
const rpcRouter = require("./routes/rpc");
const cacheRouter = require("./routes/cache");
const stockRouter = require("./routes/stock");
const customersRouter = require("./routes/customers");
const dbGenericRouter = require("./routes/db-generic");
const printRouter = require("./routes/print");
const poleDisplayRouter = require("./routes/pole-display");

function startServer({ port = 8871, dbPath } = {}) {
  const resolvedDbPath = dbPath || path.join(__dirname, "..", ".data", "pos-desktop.sqlite3");
  initDb(resolvedDbPath);
  // Build the in-memory search indexes shortly after startup (staggered,
  // each ~0.2-0.3s) so the cashier's first search doesn't pay for it.
  setTimeout(() => invalidateSearch("items"), 500);
  setTimeout(() => invalidateSearch("customers"), 1500);

  const app = express();
  // The 100kb default rejected big receipt/closing-shift payloads with a 413
  // ("Print gagal (HTTP 413)"): a shift-closing body carries every invoice of
  // the shift. Safe to raise since the server only listens on 127.0.0.1.
  app.use(express.json({ limit: "20mb" }));
  // Server only binds to 127.0.0.1 (never exposed externally), so a
  // permissive CORS policy here just lets the Vite dev server (5173) and the
  // built renderer (file://) talk to it without friction.
  app.use((req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type,Authorization");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });

  app.get("/health", (req, res) => {
    res.json({ status: "ok", ts: new Date().toISOString() });
  });

  // Sanity endpoint for the SQLite layer: lists tables created from schema.sql.
  app.get("/db/health", (req, res) => {
    try {
      const rows = getDb()
        .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        .all();
      res.json({ status: "ok", tables: rows.map((r) => r.name) });
    } catch (err) {
      res.status(500).json({ status: "error", message: err.message });
    }
  });

  app.get("/settings/:key", (req, res) => {
    const row = getDb()
      .prepare("SELECT value FROM settings WHERE key = ?")
      .get(req.params.key);
    if (!row) return res.status(404).json({ error: "not_found" });
    res.json({ key: req.params.key, value: JSON.parse(row.value) });
  });

  app.put("/settings/:key", (req, res) => {
    getDb()
      .prepare(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
      )
      .run(req.params.key, JSON.stringify(req.body.value));
    res.json({ ok: true });
  });

  app.get("/auth/status", (req, res) => {
    const configured = isDeviceConfigured();
    const loggedIn = isLoggedIn();
    res.json({
      configured,
      loggedIn,
      device: configured ? loadDeviceConfig() : null,
      username: loggedIn ? getActiveUser().username : null,
    });
  });

  // Per-cashier login. First-time-ever on this device, the request body also
  // needs outletCode/posProfile; every login after that
  // (any cashier) just needs baseUrl(optional)/usr/pwd.
  app.post("/auth/login", async (req, res) => {
    try {
      const result = await login(req.body || {});
      startScheduler();
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post("/auth/logout", (req, res) => {
    logout();
    res.json({ ok: true });
  });

  // Account picker on the login screen — who has logged in on this device
  // before, so a returning cashier only has to type their password.
  app.get("/auth/users", (req, res) => {
    res.json({ users: isDeviceConfigured() ? listUserSummaries() : [] });
  });

  app.delete("/auth/users/:username", (req, res) => {
    removeUserCredentials(req.params.username);
    res.json({ ok: true });
  });

  app.use("/invoices", invoicesRouter);
  app.use("/rpc", rpcRouter);
  app.use("/cache", cacheRouter);
  app.use("/stock", stockRouter);
  app.use("/customers", customersRouter);
  app.use("/db", dbGenericRouter);
  app.use("/print", printRouter);
  app.use("/pole-display", poleDisplayRouter);

  // Online/offline indicator + pending-sync count, for the UI status badge.
  app.get("/sync/status", async (req, res) => {
    const online = await pingServer();
    res.json({ online, queue: getQueueStatus() });
  });

  // Full breakdown of what's cached and when — powers the Sync Status
  // dialog so the cashier/support can see exactly how stale each type of
  // local data is, not just a single vague "last synced" number.
  app.get("/sync/overview", async (req, res) => {
    const db = getDb();
    const online = await pingServer();

    const count = (table) => db.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c;
    const syncState = Object.fromEntries(
      db.prepare("SELECT table_name, last_synced_at FROM sync_state").all()
        .map((r) => [r.table_name, r.last_synced_at])
    );
    const latestFetchedAt = (table) => {
      const row = db.prepare(`SELECT MAX(fetched_at) t FROM ${table}`).get();
      return row?.t || null;
    };

    res.json({
      online,
      onlineCheck: getLastPingResult(),
      items: { count: count("items"), lastSyncedAt: syncState.items || null },
      customers: { count: count("customers"), lastSyncedAt: syncState.customers || null },
      taxes: { count: count("pos_taxes"), lastSyncedAt: latestFetchedAt("pos_taxes") },
      paymentMethods: { count: count("payment_methods"), lastSyncedAt: latestFetchedAt("payment_methods") },
      offers: { count: count("offers"), lastSyncedAt: syncState.offers || null },
      posProfiles: { count: count("pos_profiles") },
      // Daily start-of-day gate (POST /sync/daily): the renderer blocks
      // selling until dailyFullSyncDate equals today.
      today: localDate(),
      dailyFullSyncDate: dailyFullSyncDate(db),
      invoiceQueue: getQueueStatus(),
      offlineShifts: listOfflineShifts(),
      customerQueue: {
        pending: db.prepare("SELECT COUNT(*) c FROM customer_queue WHERE status='pending'").get().c,
        failed: db.prepare("SELECT COUNT(*) c FROM customer_queue WHERE status='failed'").get().c,
      },
    });
  });

  app.post("/sync/offline-shifts/retry", async (req, res) => {
    const shifts = await pushQueuedShifts().catch((err) => ({ error: err.message }));
    const invoices = await pushQueuedInvoices().catch((err) => ({ error: err.message }));
    res.json({ shifts, invoices });
  });

  app.post("/sync/offline-shifts/:name/use-active", async (req, res) => {
    const result = await useActiveShift(req.params.name);
    if (result.error) return res.status(409).json(result);
    const invoices = await pushQueuedInvoices().catch((err) => ({ error: err.message }));
    res.json({ ...result, invoices });
  });

  // Manual sync trigger (e.g. a "sync now" button), in addition to the
  // automatic app-start + interval cycle from scheduler.js.
  app.post("/sync/run", async (req, res) => {
    const online = await pingServer();
    if (!online) return res.json({ online: false });

    // Pull and push are independent — a hiccup in one (e.g. a flaky
    // connection dropping mid-request) shouldn't 500 the whole cycle and
    // spam the renderer's error toast; report per-step errors instead.
    // Push first: it's what the cashier is waiting on when they click Sync,
    // and it re-reviews already-failed rows too (retryFailed), since the
    // cause may have been fixed on the server since.
    const push = await pushQueuedInvoices({ retryFailed: true }).catch((err) => ({ error: err.message }));
    const pull = await pullAll().catch((err) => ({ error: err.message }));
    // push's counts at the top level too — the renderer's syncAllPending
    // reads result.success/failed/errors directly.
    res.json({ online: true, ...push, pull, push });
  });

  // First open of the day: push what's queued, then pull EVERYTHING in full
  // (items/customers included, which also drops items renamed or deleted in
  // ERP — see pruneMissingItems) before the cashier may sell. A device whose
  // catalog lagged behind ERP sent item codes that no longer existed, and
  // those invoices could never sync. Only a pull without errors marks the
  // day as done, so a failed attempt is retried on the next open.
  app.post("/sync/daily", async (req, res) => {
    const online = await pingServer();
    if (!online) return res.json({ online: false });

    const push = await pushQueuedInvoices({ retryFailed: true }).catch((err) => ({ error: err.message }));
    let pull;
    try {
      pull = await pullAll({ full: true });
    } catch (err) {
      return res.json({ online: true, push, pull: { error: err.message } });
    }
    const today = localDate();
    getDb()
      .prepare(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
      )
      .run(DAILY_SYNC_KEY, JSON.stringify(today));
    res.json({ online: true, push, pull, dailyFullSyncDate: today });
  });

  // Per-category manual sync (SyncStatusDialog's individual "Sync" buttons)
  // — lets the outlet refresh just, say, promos right after a new one was
  // configured in ERP, instead of waiting for the next ~2 min background
  // cycle or running a full pullAll() for one changed table.
  const SYNCABLE = {
    items: pullItems,
    customers: pullCustomers,
    taxes: pullTaxes,
    paymentMethods: pullPaymentMethods,
    offers: pullOffers,
  };
  app.post("/sync/run/:type", async (req, res) => {
    const puller = SYNCABLE[req.params.type];
    if (!puller) {
      return res.status(400).json({ error: `Tipe sync tidak dikenal: "${req.params.type}"` });
    }
    const online = await pingServer();
    if (!online) return res.json({ online: false });

    const device = loadDeviceConfig();
    if (!device?.posProfile) {
      return res.status(400).json({ error: "Device belum ter-setup (POS Profile tidak ditemukan)" });
    }
    try {
      // Manual sync pulls items/customers in full (other pullers ignore it) —
      // the way to repair a catalog that's missing something
      const result = await puller(getActivePosProfile(device), { full: true });
      res.json({ online: true, result });
    } catch (err) {
      res.status(502).json({ online: true, error: err.message });
    }
  });

  // No auto-start here — activeUser is in-memory and always starts empty on
  // process boot, so the scheduler only makes sense once /auth/login
  // succeeds (see above).

  const listen = (p) =>
    new Promise((resolve, reject) => {
      const s = app.listen(p, "127.0.0.1", () => resolve(s));
      s.on("error", reject);
    });

  return listen(port).then(async (server) => {
    // Start the printer process now, so the first receipt of the session
    // doesn't wait for PowerShell to load.
    printRouter.warmUp();
    // Open the pole display's COM port now too, so the first item added to
    // the cart updates it without waiting for PowerShell + the port to open.
    poleDisplayRouter.warmUp();
    // Second "live" port, same app. Chromium allows only 6 connections per
    // host:port, and /rpc calls that pass through to the ERP hold theirs for
    // as long as the ERP takes. On a slow server a handful of those (order
    // monitor, customer balance, offers…) filled all 6, and the cashier's
    // purely local item search / checkout queued behind them — "No results"
    // while the server was merely slow. The renderer routes pass-through
    // calls here (see GET /rpc/_lanes) so they only ever compete with each
    // other. Optional: if the port is taken, everything stays on `port`.
    const livePort = port + 1;
    try {
      const liveServer = await listen(livePort);
      app.locals.livePort = livePort;
      server.on("close", () => liveServer.close());
    } catch (err) {
      console.warn(`[server] live port ${livePort} unavailable (${err.code || err.message}), using ${port} only`);
    }
    return { app, server, port };
  });
}

module.exports = { startServer };
