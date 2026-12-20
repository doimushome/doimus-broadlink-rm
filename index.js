"use strict";
const os = require("os");
const { BroadlinkRM } = require("./broadlink");
const { normalizeDevice, applyCommand } = require("./ir-devices");

let rm = null;
const irDevices = new Map();
let savedApi = null;

// The subnets to try, most likely first. The host's own interfaces name
// the real LAN on a host that shares its network namespace (production runs
// network_mode: host); the well-known home ranges are the fallback for a
// container that only sees a docker bridge.
function scanNetwork() {
  const set = new Set();
  let own = null;
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    const list = ifaces[name] || [];
    if (!/^(lo|docker\d*|br-|veth|virbr)/.test(name)) {
      for (const address of list) {
        if (address.family !== "IPv4" && address.family !== 4) continue;
        if (address.internal) continue;
        if (!isPrivateIPv4(address.address)) continue;
        set.add(address.address.replace(/\.\d+$/, ""));
      }
    }
    if (own === null) {
      for (const iface of list) {
        if (iface.family === "IPv4" && !iface.internal) {
          own = iface.address.replace(/\.\d+$/, "");
          break;
        }
      }
    }
  }
  for (const p of ["192.168.1", "192.168.0", "192.168.2", "10.0.0", "10.0.1"]) {
    set.add(p);
  }
  return { subnets: Array.from(set), own };
}

// RFC 1918 private ranges only — a public address is never the LAN.
function isPrivateIPv4(address) {
  const octets = String(address).split(".").map(Number);
  const in10 = octets[0] === 10;
  const in172 = octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31;
  const in192 = octets[0] === 192 && octets[1] === 168;
  return in10 || in172 || in192;
}

async function probeBroadlink(ip) {
  const rm = new BroadlinkRM({ host: ip });
  try {
    await Promise.race([
      rm.authenticate(),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 2000)),
    ]);
    return { name: `Broadlink RM ${ip}`, ip };
  } catch (err) {
    if (err && /timeout/i.test(err.message)) return null;
    // A non-timeout response (e.g. auth error) still means a Broadlink device is there
    return { name: `Broadlink RM ${ip}`, ip };
  }
}

// The hub gives a plugin action 20s to answer, so the sweep is given a
// budget inside it. The startup path passes a longer one, since it is not
// bound by the action timeout.
const DEFAULT_BUDGET_MS = 14000;

// "192.168.1.50" and "192.168.1.0/24" both name the 192.168.1 range, and a
// bare "192.168.1" is already one — stripping the last octet unconditionally
// would sweep 192.168.0 by mistake.
async function discoverBroadlinkCandidates(budgetMs = DEFAULT_BUDGET_MS) {
  const { subnets, own } = scanNetwork();
  const prefixes = subnets.filter((p) => p !== own);

  const BATCH = 16;
  const deadline = Date.now() + budgetMs;

  for (const prefix of prefixes) {
    if (Date.now() >= deadline) break;
    const ips = [];
    for (let i = 1; i <= 254; i++) ips.push(prefix + "." + i);

    const found = [];
    for (let i = 0; i < ips.length; i += BATCH) {
      if (Date.now() >= deadline) break;
      const batch = ips.slice(i, i + BATCH);
      const results = await Promise.all(batch.map(probeBroadlink));
      for (const r of results) {
        if (r) found.push(r);
      }
    }

    // Devices found on this subnet end the search; the remaining subnets
    // are only worth sweeping when this one had nothing.
    if (found.length > 0) return found;
  }
  return [];
}
module.exports = {
  async start(config, api) {
    savedApi = api;
    const log = (level, msg) => api.log(level, `[BroadlinkRM] ${msg}`);

    api.onAction(async (action, params) => {
      if (action === "discover") return { candidates: await discoverBroadlinkCandidates() };
      throw new Error(`unknown action: ${action}`);
    });

    let host = config.host;
    if (!host) {
      log("info", "No Broadlink host configured; scanning the LAN...");
      try {
        // Startup is not bound by the action timeout, so the sweep may take
        // longer than the button-driven one.
        const candidates = await discoverBroadlinkCandidates(60000);
        if (candidates.length > 0) {
          host = candidates[0].ip;
          log("info", `Auto-discovered Broadlink RM at ${host}`);
        } else {
          log("error", "Broadlink RM host is required and no device was found on the LAN.");
          return;
        }
      } catch (err) {
        log("error", `Discovery failed: ${err.message}`);
        return;
      }
    }

    log("info", "Initializing Broadlink RM plugin for " + host);

    // Register the bridge up front so its online state can be reported even
    // if authentication fails.
    api.registerDevice({
      id: "broadlink-rm",
      name: "Broadlink RM",
      type: "bridge",
      capabilities: ["online"],
      state: { online: false },
    });

    rm = new BroadlinkRM({
      host,
      mac: config.mac,
      log: api.log.bind(api),
    });

    rm.authenticate()
      .then(() => {
        log("info", "Broadlink RM connected at " + host);
        api.updateDeviceState("broadlink-rm", { online: true });

        const devices = config.devices || [];
        for (const rawDev of devices) {
          const dev = normalizeDevice(rawDev);
          if (!dev) continue;

          irDevices.set(dev.id, dev);
          api.registerDevice({
            id: dev.id,
            name: dev.name,
            type: dev.type,
            capabilities: dev.capabilities,
            state: { ...dev.state },
            metadata: dev.metadata,
          });
          log("info", `Registered IR ${dev.type}: ${dev.name}`);
        }

        log("info", 
          "Broadlink RM ready with " + irDevices.size + " IR device(s)",
        );
      })
      .catch((err) => {
        log("error", "Failed to connect to Broadlink RM: " + err.message);
        api.updateDeviceState("broadlink-rm", { online: false });
      });

    api.onCommand(async (deviceId, key, value) => {
      const dev = irDevices.get(deviceId);
      if (!dev) return;

      try {
        const result = applyCommand(dev, dev.state, key, value);
        if (!result) {
          log("warn", `Unsupported command for ${dev.name}: ${key}`);
          return;
        }
        if (result.send !== false) {
          if (!result.code) {
            log("warn", `No IR code for ${dev.name}: ${key}=${value}`);
            return;
          }
          await rm.sendIR(result.code);
        }
        dev.state = result.state;
        api.updateDeviceState(deviceId, { ...result.state });
        if (result.code) {
          log("info", `Sent IR to ${dev.name}: ${key}=${value}`);
        }
      } catch (err) {
        log("error", "Command failed for " + deviceId + ": " + err.message);
      }
    });
  },

  setConfig(cfg) {
    const api = savedApi;
    if (!api) return;
    this.stop();
    this.start(cfg, api);
  },

  stop() {
    // BroadlinkRM keeps no long-lived handle (each request opens and closes
    // its own UDP socket), so dropping the reference is the whole teardown.
    rm = null;
    irDevices.clear();
  },
};
