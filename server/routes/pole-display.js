const express = require("express");
const {
  showPoleDisplay,
  clearPoleDisplay,
  warmUpPoleDisplay,
  isPoleDisplayConfigured,
  DEFAULT_COLUMNS,
} = require("../../main/pole-display");
const { loadDeviceConfig, saveDeviceConfig } = require("../../main/secure-store");

const router = express.Router();

// Customer-facing pole/VFD display config, stored alongside the printer config
// in the device config (main/secure-store). Opt-in: disabled until an outlet
// that actually has a display turns it on and picks its COM port. COM ports
// are discovered via the existing GET /print/com-ports (same Windows list),
// so the settings UI doesn't need a second port-listing endpoint here.
function poleDisplayConfig() {
  const device = loadDeviceConfig() || {};
  return {
    enabled: device.poleDisplayEnabled === true,
    port: device.poleDisplayPort || "",
    baudRate: device.poleDisplayBaud || 9600,
    columns: device.poleDisplayColumns || DEFAULT_COLUMNS,
    idleLine1: device.poleDisplayIdleLine1 || "",
    idleLine2: device.poleDisplayIdleLine2 || "",
  };
}

router.warmUp = () => {
  try {
    warmUpPoleDisplay(poleDisplayConfig());
  } catch (err) {
    console.warn(`[pole-display] warm-up skipped: ${err.message}`);
  }
};

router.get("/config", (req, res) => {
  res.json({ ...poleDisplayConfig(), configured: isPoleDisplayConfigured(poleDisplayConfig()) });
});

router.post("/config", (req, res) => {
  const device = loadDeviceConfig();
  if (!device) return res.status(400).json({ error: "Device belum ter-setup" });
  const pick = (next, prev) => (next === undefined ? prev : next);
  saveDeviceConfig({
    ...device,
    poleDisplayEnabled:
      typeof req.body.enabled === "boolean" ? req.body.enabled : device.poleDisplayEnabled,
    poleDisplayPort: pick(req.body.port, device.poleDisplayPort),
    poleDisplayBaud: req.body.baudRate || device.poleDisplayBaud,
    poleDisplayColumns: req.body.columns || device.poleDisplayColumns,
    poleDisplayIdleLine1: pick(req.body.idleLine1, device.poleDisplayIdleLine1),
    poleDisplayIdleLine2: pick(req.body.idleLine2, device.poleDisplayIdleLine2),
  });
  const config = poleDisplayConfig();
  warmUpPoleDisplay(config);
  res.json({ success: true, config: { ...config, configured: isPoleDisplayConfigured(config) } });
});

router.post("/show", async (req, res) => {
  try {
    const result = await showPoleDisplay(req.body?.line1, req.body?.line2, poleDisplayConfig());
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Shows the configured idle text (e.g. the store name / greeting). Used when
// the cart goes empty and after a sale finishes.
router.post("/idle", async (req, res) => {
  try {
    const config = poleDisplayConfig();
    const result = await showPoleDisplay(config.idleLine1, config.idleLine2, config);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/clear", async (req, res) => {
  try {
    res.json(await clearPoleDisplay(poleDisplayConfig()));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Settings "Test" — writes using whatever port/baud the body carries (so the
// admin can try a port BEFORE saving it), falling back to the saved config.
router.post("/test", async (req, res) => {
  const saved = poleDisplayConfig();
  const config = {
    enabled: true,
    port: req.body?.port || saved.port,
    baudRate: req.body?.baudRate || saved.baudRate,
    columns: req.body?.columns || saved.columns,
  };
  if (!isPoleDisplayConfigured(config)) {
    return res.status(400).json({ error: "Port pole display belum dipilih (contoh: COM3)" });
  }
  try {
    await showPoleDisplay("  POS TEST OK", "  TERHUBUNG " + config.port, config);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
