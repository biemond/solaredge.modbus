const assert = require('node:assert/strict');
const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function (name, ...args) {
  if (name === 'homey') return { Device: class {} };
  return originalLoad.call(this, name, ...args);
};
const SigenergyDevice = require('../drivers/sigenergywithbatt/device');
const { Wattsonic } = require('../drivers/wattsonic');
Module._load = originalLoad;
const manifest = require('../app.json');
const reading = (value, scale = '0') => ({ value: String(value), scale, label: 'Test' });

const energyReadings = {
  sigendev_pv_daily_generation: 'meter_power.pv_daily',
  sigendev_pv_total_generation: 'meter_power.pv_total',
  sigen_plant_pv_total_generation: 'meter_power',
  sigen_total_load_daily_consumption: 'meter_power.daily_load_consumption',
  sigen_total_load_consumption: 'meter_power.total_load_consumption',
  sigen_total_imported_energy: 'meter_power.import',
  sigen_total_exported_energy: 'meter_power.export',
};

async function checkSigenergy() {
  const device = new SigenergyDevice();
  const capabilities = new Set();
  const values = new Map();
  const result = Object.fromEntries(Object.keys(energyReadings).map((id, i) => [id, reading(i * 10, '-1')]));
  const pendingAdds = new Set();
  device.hasCapability = (id) => capabilities.has(id);
  device.addCapability = async (id) => {
    assert.ok(!pendingAdds.has(id), `duplicate add for ${id}`);
    pendingAdds.add(id);
    await new Promise((resolve) => setImmediate(resolve));
    pendingAdds.delete(id);
    capabilities.add(id);
  };
  device.setCapabilityValue = async (id, value) => {
    assert.ok(capabilities.has(id), `Invalid Capability: ${id}`);
    values.set(id, value);
  };
  device.log = () => {};
  device.getData = () => ({ id: 'existing-sigenergy' });
  device.getName = () => 'Existing Sigenergy';
  device.registerCapabilityListener = () => {};
  let firstPoll;
  device.pollInvertor = () => {
    for (const id of Object.values(energyReadings)) assert.ok(capabilities.has(id), `missing at first poll: ${id}`);
    firstPoll = device.processResult(result);
  };
  device.homey = {
    flow: { getActionCard: () => ({ registerRunListener() {} }) },
    setInterval() { assert.ok(firstPoll, 'start interval after initial setup'); },
  };
  await device.onInit();
  await firstPoll;
  assert.deepEqual([...values.values()], [0, 1, 2, 3, 4, 5, 6]);

  // A device with missing capabilities can also recover while processing a poll.
  capabilities.clear();
  values.clear();
  await device.processResult({ ...result, sigen_grid_sensor_active_power: reading(100) });
  assert.deepEqual([...values.values()], [0, 1, 2, 3, 4, 5, 6, 100]);
  assert.equal(values.has('measure_power.consumed'), false, 'skip consumption until all three readings are present');
}

async function checkWattsonic() {
  const device = new Wattsonic();
  const values = [];
  device.homey = { manifest };
  device.hasCapability = (id) => id === 'hybridinvertermode';
  device.setCapabilityValue = async (id, value) => {
    assert.equal(id, 'hybridinvertermode');
    assert.ok(manifest.capabilities[id].values.some((option) => option.id === value));
    values.push(value);
  };
  const poll = (value) => device.processResult({ HybridInverterWorkingMode: reading(value) });
  await poll(0x0102);
  await poll(0x0400);
  assert.equal(manifest.capabilities.hybridinvertermode.values.find((option) => option.id === '40').title.en, 'Time of Use (ToU)');
  await poll(0x0401);
  await poll(0x000b);
  assert.deepEqual(values, ['12', '40'], 'exact ToU value is accepted and unknown modes are skipped');
  await poll(0x02ff);
  await poll(0x0304);
  assert.deepEqual(values, ['12', '40', '2', '34']);
}

async function main() {
  await checkSigenergy();
  await checkWattsonic();
  console.log('Sigenergy capability setup and recovery, Wattsonic ToU, unknown and off-grid modes passed');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
