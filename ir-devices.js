"use strict";

// Pure device-definition helpers for the Broadlink RM typed IR devices.
// Keeping them separate from the UDP/plugin lifecycle makes the IR layout
// table and command resolution testable without a blaster.

const DEVICE_TYPES = ["switch", "light", "fan", "air_conditioner"];
const AC_MODES = ["cool", "heat", "fan", "dry", "auto"];
const FAN_SPEEDS = ["auto", "low", "medium", "high"];
const ANY = "any";

function cleanHex(value) {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/[^0-9a-fA-F]/g, "");
  return cleaned.length % 2 === 0 ? cleaned : "";
}

function cleanOption(value, allowed) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (!normalized || normalized === ANY) return "";
  return allowed.includes(normalized) ? normalized : "";
}

function normalizeCodes(raw) {
  if (!Array.isArray(raw)) return [];
  const rows = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const code = cleanHex(item.code);
    if (!code) continue;
    const tempRaw = item.temperature;
    const temperature =
      tempRaw === "" || tempRaw === null || tempRaw === undefined || Number.isNaN(Number(tempRaw))
        ? null
        : Number(tempRaw);
    rows.push({
      mode: cleanOption(item.mode, AC_MODES),
      temperature,
      fanSpeed: cleanOption(item.fan_speed, FAN_SPEEDS),
      code,
    });
  }
  return rows;
}

function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function deviceIdFor(name) {
  return "ir-" + String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function normalizeDevice(dev) {
  const name = String(dev?.name || "").trim();
  if (!name) return null;
  const rawType = String(dev.type || "switch").trim().toLowerCase();
  const type = DEVICE_TYPES.includes(rawType) ? rawType : "switch";
  const id = deviceIdFor(name);
  const onCode = cleanHex(dev.onCode);
  const offCode = cleanHex(dev.offCode);
  const codes = normalizeCodes(dev.codes);
  const minTemp = clampNumber(dev.min_temp ?? dev.minTemp, 16, 5, 35);
  const maxTemp = clampNumber(dev.max_temp ?? dev.maxTemp, 30, minTemp + 1, 45);

  if (type === "air_conditioner") {
    const state = {
      on: false,
      mode: "cool",
      target_temp: clampNumber(dev.default_temp ?? dev.defaultTemp, 24, minTemp, maxTemp),
      fan_speed: "auto",
    };
    return {
      id,
      name,
      type,
      onCode,
      offCode,
      codes,
      minTemp,
      maxTemp,
      capabilities: ["on", "mode", "target_temp", "fan_speed"],
      state,
      metadata: {
        icon: "thermostat",
        ui: {
          sections: [
            {
              title: "Air conditioner",
              rows: [
                { type: "toggle", key: "on", label: "Power" },
                {
                  type: "segment",
                  key: "mode",
                  label: "Mode",
                  options: [
                    { value: "cool", label: "Cool" },
                    { value: "heat", label: "Heat" },
                    { value: "fan", label: "Fan" },
                    { value: "dry", label: "Dry" },
                    { value: "auto", label: "Auto" },
                  ],
                },
                {
                  type: "stepper",
                  key: "target_temp",
                  label: "Target temperature",
                  min: minTemp,
                  max: maxTemp,
                  step: 1,
                  unit: "celsius",
                },
                {
                  type: "segment",
                  key: "fan_speed",
                  label: "Fan speed",
                  options: [
                    { value: "auto", label: "Auto" },
                    { value: "low", label: "Low" },
                    { value: "medium", label: "Medium" },
                    { value: "high", label: "High" },
                  ],
                },
              ],
            },
          ],
        },
      },
    };
  }

  const icons = { switch: "switch", light: "light", fan: "fan" };
  return {
    id,
    name,
    type,
    onCode,
    offCode,
    codes: [],
    minTemp,
    maxTemp,
    capabilities: ["on"],
    state: { on: false },
    metadata: { icon: icons[type] || "switch" },
  };
}

function resolveACCode(device, state) {
  const mode = state.mode;
  const target = Number(state.target_temp);
  const fan = state.fan_speed;
  let best = null;
  let bestScore = -1;
  for (const row of device.codes) {
    if (row.mode && row.mode !== mode) continue;
    if (row.temperature !== null && row.temperature !== target) continue;
    if (row.fanSpeed && row.fanSpeed !== fan) continue;
    const score = (row.mode ? 1 : 0) + (row.temperature !== null ? 1 : 0) + (row.fanSpeed ? 1 : 0);
    if (score > bestScore) {
      best = row.code;
      bestScore = score;
    }
  }
  return best;
}

// applyCommand returns the next state and the IR code to send (or null when
// the command only updates stored state while the AC is off, or no code fits).
function applyCommand(device, currentState, key, value) {
  const state = { ...currentState };

  if (device.type !== "air_conditioner") {
    if (key !== "on") return null;
    const on = Boolean(value);
    state.on = on;
    return { state, code: on ? device.onCode : device.offCode, send: true };
  }

  let code = null;
  if (key === "on") {
    state.on = Boolean(value);
    if (state.on) {
      code = device.onCode || resolveACCode(device, state);
    } else {
      code = device.offCode || null;
    }
    return { state, code, send: true };
  }

  if (key === "mode") {
    const mode = cleanOption(value, AC_MODES);
    if (!mode) return null;
    state.mode = mode;
  } else if (key === "target_temp") {
    const temp = Number(value);
    if (!Number.isFinite(temp)) return null;
    state.target_temp = clampNumber(temp, state.target_temp, device.minTemp, device.maxTemp);
  } else if (key === "fan_speed") {
    const fan = cleanOption(value, FAN_SPEEDS);
    if (!fan) return null;
    state.fan_speed = fan;
  } else {
    return null;
  }

  if (state.on) {
    code = resolveACCode(device, state);
    return { state, code, send: true };
  }
  return { state, code: null, send: false };
}

module.exports = {
  DEVICE_TYPES,
  AC_MODES,
  FAN_SPEEDS,
  normalizeDevice,
  normalizeCodes,
  resolveACCode,
  applyCommand,
  cleanHex,
};
