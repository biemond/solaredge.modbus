const assert = require('node:assert/strict');
const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function (name, ...args) {
  if (name === 'homey') return { Device: class {} };
  return originalLoad.call(this, name, ...args);
};
const { Solaredge } = require('../drivers/solaredge');
const { checkBattery } = require('../drivers/response');
Module._load = originalLoad;
const measurement = (value, scale = '0') => ({ value: String(value), scale, label: 'Test' });

function createDevice() {
  const device = new Solaredge();
  const values = {};
  const triggers = [];
  device.homey = { clock: { getTimezone: () => 'UTC' }, i18n: { getLanguage: () => 'en' }, flow: { getDeviceTriggerCard: (id) => ({
    trigger: async (_device, tokens) => { triggers.push({ id, tokens }); },
  }) } };
  device.driver = { id: 'invertorwithbatt' };
  device.getData = () => ({ id: 'partial-poll-test' });
  device.getSetting = () => 30;
  device.hasCapability = () => true;
  device.setCapabilityValue = async (capability, value) => {
    values[capability] = value;
  };
  device.getCapabilityValue = (capability) => values[capability];
  return { device, values, triggers };
}

async function run(result) {
  const { device, values, triggers } = createDevice();
  await device.processResult(result, 10000);
  return { values, triggers };
}

async function testSecondBattery() {
  const { device, values } = createDevice();
  const charge = 'measure_power.batt_charge2';
  const discharge = 'measure_power.batt_discharge2';
  const temperature = 'measure_temperature.battery2';
  const slotCapabilities = [charge, discharge, temperature, 'battery2', 'batterysoh2', 'battstatus2', 'batterycap2', 'batterymaxcap2'];
  const capabilities = new Set(slotCapabilities);
  device.hasCapability = (capability) => capabilities.has(capability);
  device.addCapability = async (capability) => capabilities.add(capability);
  device.removeCapability = async (capability) => {
    capabilities.delete(capability);
    delete values[capability];
  };
  device.setCapabilityValue = async (capability, value) => {
    assert.ok(capabilities.has(capability), `Invalid Capability: ${capability}`);
    values[capability] = value;
  };
  const battery1 = { 'batt1-soe': measurement(50, 'xxx') };
  const partial = {
    ...battery1,
    'batt2-instantaneous_power': measurement(-500, 'xxx'),
    'batt2-average_temperature': measurement(21.5, 'xxx'),
  };
  await device.processResult(partial, 10000);
  assert.equal(values[charge], 0);
  assert.equal(values[discharge], 500);
  assert.equal(values[temperature], 22);
  assert.ok(slotCapabilities.every((capability) => capabilities.has(capability)));

  const probe = { batt2: device.battery_dids.batt2 };
  const failedProbe = await checkBattery(probe, {}, {
    readHoldingRegisters: async () => { throw new Error('Read timed out'); },
  });
  await device.processResult({ ...battery1, ...failedProbe }, 10000);
  assert.equal(values[discharge], 500);
  assert.ok(slotCapabilities.every((capability) => capabilities.has(capability)));

  const absent = await checkBattery(probe, {}, {
    readHoldingRegisters: async () => ({ response: { body: { valuesAsBuffer: Buffer.from([0, 255]) } } }),
  });
  const setValue = device.setCapabilityValue;
  let startWrite;
  let finishWrite;
  const writing = new Promise((resolve) => { startWrite = resolve; });
  const writeDone = new Promise((resolve) => { finishWrite = resolve; });
  device.setCapabilityValue = async (capability, value) => {
    if (capability === charge) {
      startWrite();
      await writeDone;
    }
    await setValue(capability, value);
  };
  const pending = device.processResult(partial, 10000);
  assert.equal(await Promise.race([writing.then(() => 'writing'), pending.then(() => 'finished')]), 'writing');
  const cleanup = device.processResult(absent, 10000);
  await new Promise(setImmediate);
  assert.ok(capabilities.has(charge), 'absence waits for in-flight battery 2 writes');
  finishWrite();
  await Promise.all([pending, cleanup]);
  assert.ok(slotCapabilities.every((capability) => !capabilities.has(capability)));

  device.setCapabilityValue = setValue;
  await device.processResult({ ...partial, 'batt2-soe': measurement(0, 'xxx') }, 10000);
  assert.equal(values[discharge], 500, 'reported battery 2 values restore the capabilities');
  assert.equal(values.battery2, 0, 'zero is a valid battery 2 charge level');
  assert.equal(values.measure_battery, 25);
}

async function main() {
  const partial = {
    'meter1-power': measurement(300),
    'batt1-instantaneous_power': measurement(0, 'xxx'),
  };
  for (const ac of [undefined, measurement('xxx'), measurement(1000, 'xxx'), { value: '1000', label: 'Missing scale' }, measurement('NaN')]) {
    const result = { ...partial };
    if (ac !== undefined) result.power_ac = ac;
    const { values, triggers } = await run(result);
    assert.equal(values.ownconsumption, undefined, 'skip calculation when AC power is missing or invalid');
    assert.equal(values['measure_power.batt_charge'], 0, 'continue processing battery registers');
    assert.equal(values['measure_power.batt_discharge'], 0);
    assert.equal(triggers.some(({ id }) => id === 'changedConsumption'), false);
  }
  const valid = await run({ ...partial, power_ac: measurement(1000) });
  assert.equal(valid.values.ownconsumption, 700);
  assert.equal(valid.values['measure_power.export'], 300);
  assert.equal(valid.values['measure_power.import'], 0);
  assert.ok(valid.triggers.some(({ id }) => id === 'changedConsumption'));
  const zero = await run({ 'meter1-power': measurement(-100), power_ac: measurement(0) });
  assert.equal(zero.values.ownconsumption, 100);
  assert.equal(zero.values['measure_power.import'], 100);
  const noMeter = await run({ power_ac: measurement(1000) });
  assert.equal(noMeter.values.measure_power, 1000);
  assert.equal(noMeter.values.ownconsumption, undefined);
  await testSecondBattery();
  console.log('SolarEdge partial polls: power calculations, battery 2 detection and overlapping capability updates passed');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
