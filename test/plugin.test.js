"use strict";

const { test, describe, beforeEach } = require("node:test");
const assert = require("node:assert");

// Replace the UDP blaster with a recording fake before loading the plugin.
const blasterPath = require.resolve("../broadlink");
const sentIR = [];
class FakeBroadlinkRM {
  constructor(opts) { this.opts = opts; }
  async authenticate() {}
  async sendIR(code) { sentIR.push(code); }
}
require.cache[blasterPath] = {
  id: blasterPath,
  filename: blasterPath,
  loaded: true,
  exports: { BroadlinkRM: FakeBroadlinkRM },
};

const { normalizeDevice, resolveACCode, applyCommand } = require("../ir-devices.js");
const plugin = require("../index.js");

function fakeApi() {
  const api = {
    registered: [],
    updates: [],
    logs: [],
    commandHandler: null,
    registerDevice: (d) => api.registered.push(d),
    updateDeviceState: (id, state) => api.updates.push({ id, state: { ...state } }),
    onAction: () => {},
    onCommand: (fn) => { api.commandHandler = fn; },
    log: (level, message) => api.logs.push({ level, message }),
  };
  return api;
}

async function startPlugin(api, devices) {
  await plugin.start({ host: "127.0.0.1", devices }, api);
  await new Promise((resolve) => setImmediate(resolve));
}

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

describe("ir-devices", () => {
  test("normalizes typed devices and legacy switches", () => {
    const tv = normalizeDevice({ name: "Living TV", onCode: "aa bb", offCode: "ccdd" });
    assert.strictEqual(tv.id, "ir-living-tv");
    assert.strictEqual(tv.type, "switch");
    assert.deepStrictEqual(tv.capabilities, ["on"]);
    assert.deepStrictEqual(tv.state, { on: false });
    assert.strictEqual(tv.metadata.icon, "switch");
    assert.strictEqual(tv.onCode, "aabb");

    const lamp = normalizeDevice({ name: "Lamp", type: "light", onCode: "11", offCode: "22" });
    assert.strictEqual(lamp.type, "light");
    assert.strictEqual(lamp.metadata.icon, "light");

    const fan = normalizeDevice({ name: "Fan", type: "fan", onCode: "33", offCode: "44" });
    assert.strictEqual(fan.type, "fan");
    assert.strictEqual(fan.metadata.icon, "fan");

    assert.strictEqual(normalizeDevice({ name: "" }), null);
    assert.strictEqual(normalizeDevice({ name: "Odd", type: "unknown" }).type, "switch");
  });

  test("builds the air conditioner UI descriptor and capabilities", () => {
    const ac = normalizeDevice({
      name: "Living AC",
      type: "air_conditioner",
      min_temp: 17,
      max_temp: 28,
      codes: [{ mode: "cool", temperature: 24, fan_speed: "auto", code: "aabb" }],
    });
    assert.strictEqual(ac.type, "air_conditioner");
    assert.deepStrictEqual(ac.capabilities, ["on", "mode", "target_temp", "fan_speed"]);
    assert.strictEqual(ac.metadata.icon, "thermostat");
    const rows = ac.metadata.ui.sections[0].rows;
    assert.deepStrictEqual(rows.map((r) => r.key), ["on", "mode", "target_temp", "fan_speed"]);
    const stepper = rows.find((r) => r.type === "stepper");
    assert.strictEqual(stepper.min, 17);
    assert.strictEqual(stepper.max, 28);
    assert.deepStrictEqual(ac.state, { on: false, mode: "cool", target_temp: 24, fan_speed: "auto" });
  });

  test("resolves the most specific AC code with wildcards", () => {
    const ac = normalizeDevice({
      name: "AC",
      type: "air_conditioner",
      offCode: "ffff",
      codes: [
        { mode: "cool", temperature: 24, fan_speed: "auto", code: "1111" },
        { mode: "cool", temperature: 24, fan_speed: "any", code: "2222" },
        { mode: "heat", fan_speed: "any", code: "3333" },
        { mode: "dry", code: "4444" },
      ],
    });
    assert.strictEqual(resolveACCode(ac, { on: true, mode: "cool", target_temp: 24, fan_speed: "auto" }), "1111");
    assert.strictEqual(resolveACCode(ac, { on: true, mode: "cool", target_temp: 24, fan_speed: "high" }), "2222");
    assert.strictEqual(resolveACCode(ac, { on: true, mode: "heat", target_temp: 18, fan_speed: "low" }), "3333");
    assert.strictEqual(resolveACCode(ac, { on: true, mode: "dry", target_temp: 20, fan_speed: "auto" }), "4444");
    assert.strictEqual(resolveACCode(ac, { on: true, mode: "auto", target_temp: 20, fan_speed: "auto" }), null);

    const on = applyCommand(ac, ac.state, "on", true);
    assert.strictEqual(on.code, "1111");
    assert.strictEqual(on.state.on, true);

    const fan = applyCommand(ac, on.state, "fan_speed", "low");
    assert.strictEqual(fan.code, "2222");
    assert.strictEqual(fan.state.fan_speed, "low");

    const mode = applyCommand(ac, fan.state, "mode", "heat");
    assert.strictEqual(mode.code, "3333");
    assert.strictEqual(mode.state.mode, "heat");

    const temp = applyCommand(ac, mode.state, "target_temp", 25);
    assert.strictEqual(temp.state.target_temp, 25);
    assert.strictEqual(temp.code, "3333");

    const off = applyCommand(ac, temp.state, "on", false);
    assert.strictEqual(off.code, "ffff");
    assert.strictEqual(off.state.on, false);

    const offlineChange = applyCommand(ac, off.state, "mode", "cool");
    assert.strictEqual(offlineChange.send, false);
    assert.strictEqual(offlineChange.code, null);
    assert.strictEqual(offlineChange.state.mode, "cool");
  });
});

describe("Broadlink RM plugin typed IR", () => {
  beforeEach(() => {
    plugin.stop();
    sentIR.length = 0;
  });

  test("registers typed devices and sends the resolved IR codes", async () => {
    const api = fakeApi();
    await startPlugin(api, [
      { name: "TV", onCode: "aa", offCode: "bb" },
      { name: "Lamp", type: "light", onCode: "cc", offCode: "dd" },
      { name: "Fan", type: "fan", onCode: "ee", offCode: "ff" },
      {
        name: "Living AC",
        type: "air_conditioner",
        offCode: "9999",
        codes: [
          { mode: "cool", temperature: 24, fan_speed: "auto", code: "1111" },
          { mode: "cool", temperature: 24, fan_speed: "any", code: "2222" },
          { mode: "heat", fan_speed: "any", code: "3333" },
        ],
      },
    ]);

    const byId = Object.fromEntries(api.registered.map((d) => [d.id, d]));
    assert.strictEqual(byId["ir-tv"].type, "switch");
    assert.strictEqual(byId["ir-lamp"].type, "light");
    assert.strictEqual(byId["ir-fan"].type, "fan");
    assert.strictEqual(byId["ir-living-ac"].type, "air_conditioner");
    assert.strictEqual(byId["ir-living-ac"].metadata.icon, "thermostat");
    assert.ok(byId["ir-living-ac"].metadata.ui.sections[0].rows.length === 4);
    assert.strictEqual(api.updates.find((u) => u.id === "broadlink-rm").state.online, true);

    await api.commandHandler("ir-tv", "on", true);
    await api.commandHandler("ir-tv", "on", false);
    assert.deepStrictEqual(sentIR, ["aa", "bb"]);

    await api.commandHandler("ir-living-ac", "on", true);
    assert.strictEqual(sentIR.at(-1), "1111");
    await api.commandHandler("ir-living-ac", "fan_speed", "medium");
    assert.strictEqual(sentIR.at(-1), "2222");
    await api.commandHandler("ir-living-ac", "mode", "heat");
    assert.strictEqual(sentIR.at(-1), "3333");
    await api.commandHandler("ir-living-ac", "target_temp", 34);
    assert.strictEqual(sentIR.at(-1), "3333");

    const state = api.updates.filter((u) => u.id === "ir-living-ac").at(-1).state;
    assert.strictEqual(state.target_temp, 30); // clamped to maxTemp
    assert.strictEqual(state.mode, "heat");
    assert.strictEqual(state.on, true);

    await api.commandHandler("ir-living-ac", "on", false);
    assert.strictEqual(sentIR.at(-1), "9999");
    const offState = api.updates.filter((u) => u.id === "ir-living-ac").at(-1).state;
    assert.strictEqual(offState.on, false);

    const before = sentIR.length;
    await api.commandHandler("ir-living-ac", "mode", "cool");
    await tick();
    assert.strictEqual(sentIR.length, before, "mode change while off should not send IR");
    const coolState = api.updates.filter((u) => u.id === "ir-living-ac").at(-1).state;
    assert.strictEqual(coolState.mode, "cool");
  });

  test("ignores unknown commands and warns when a code is missing", async () => {
    const api = fakeApi();
    await startPlugin(api, [{ name: "TV", onCode: "aa" }]);
    await api.commandHandler("ir-tv", "channel", 3);
    await api.commandHandler("ir-tv", "on", false); // no offCode
    assert.strictEqual(sentIR.length, 0);
    assert.ok(api.logs.some((l) => l.level === "warn" && /Unsupported command/.test(l.message)));
    assert.ok(api.logs.some((l) => l.level === "warn" && /No IR code/.test(l.message)));
  });
});
