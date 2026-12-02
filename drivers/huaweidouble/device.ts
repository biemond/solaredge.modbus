import writeHuaweiRegister from '../../lib/huawei-write';
// eslint-disable-next-line node/no-missing-import
import withErrorContext from '../../lib/error-context';
// eslint-disable-next-line node/no-missing-import
import readScaledNumber from '../../lib/modbus-values';
import * as Modbus from 'jsmodbus';
import net from 'net';
import Homey, { Device } from 'homey';
import { checkHoldingRegisterHuawei } from '../response';
import { Huawei } from '../huawei';

const RETRY_INTERVAL = 180 * 1000;

class MyHuaweiDoubleDeviceBattery extends Huawei {
  timer!: NodeJS.Timer;
  /**
   * onInit is called when the device is initialized.
   */
  async onInit() {
    this.log('MyHuaweiDoubleDeviceBattery has been initialized');

    const name = this.getData().id;
    this.log(`s-dongle device name id ${name}`);
    this.log(`s-dongle device name ${this.getName()}`);

    this.pollInvertor();

    this.timer = this.homey.setInterval(() => {
      // poll device state from inverter
      this.pollInvertor();
    }, RETRY_INTERVAL);

    const controlActionStorageWorkingModeSettings = this.homey.flow.getActionCard('storage_working_mode_settings');
    controlActionStorageWorkingModeSettings.registerRunListener(async (args, state) => {
      await this.updateControl('storage_working_mode_settings', args.deviceid, Number(args.mode), args.device);
    });

    const controlActionRemoteChargeDischargeControlMode = this.homey.flow.getActionCard('remote_charge_discharge_control_mode');
    controlActionRemoteChargeDischargeControlMode.registerRunListener(async (args, state) => {
      await this.updateControl('remote_charge_discharge_control_mode', args.deviceid, Number(args.mode), args.device);
    });

    const controlActionStorageForceChargeDischarge = this.homey.flow.getActionCard('storage_force_charge_discharge2');
    controlActionStorageForceChargeDischarge.registerRunListener(async (args, state) => {
      await this.updateControl('storage_force_charge_discharge', args.deviceid, Number(args.mode), args.device);
    });

    const controlActionActivepowerControlmode = this.homey.flow.getActionCard('activepower_controlmode');
    controlActionActivepowerControlmode.registerRunListener(async (args, state) => {
      await this.updateControl('activepower_controlmode', args.deviceid, Number(args.mode), args.device);
    });

    const controlActionStorageExcessPvEnergyUseInTou = this.homey.flow.getActionCard('storage_excess_pv_energy_use_in_tou');
    controlActionStorageExcessPvEnergyUseInTou.registerRunListener(async (args, state) => {
      await this.updateControl('storage_excess_pv_energy_use_in_tou', args.deviceid, Number(args.mode), args.device);
    });
  }

  async updateControl(type: string, deviceid: number, value: number, device: Homey.Device) {
    await writeHuaweiRegister(device, type, deviceid, value, 5000);
  }

  /**
   * onAdded is called when the user adds the device, called just after pairing.
   */
  async onAdded() {
    this.log('MyHuaweiDeviceBattery has been added');
  }

  /**
   * onSettings is called when the user updates the device's settings.
   * @param {object} event the onSettings event data
   * @param {object} event.oldSettings The old settings object
   * @param {object} event.newSettings The new settings object
   * @param {string[]} event.changedKeys An array of keys changed since the previous version
   * @returns {Promise<string|void>} return a custom message that will be displayed
   */
  async onSettings({ oldSettings: {}, newSettings: {}, changedKeys: {} }): Promise<string | void> {
    this.log('MyHuaweiDoubleDeviceBattery settings where changed');
  }

  /**
   * onRenamed is called when the user updates the device's name.
   * This method can be used this to synchronise the name to the device.
   * @param {string} name The new name
   */
  async onRenamed(name: string) {
    this.log('MyHuaweiDoubleDeviceBattery was renamed');
  }

  /**
   * onDeleted is called when the user deleted the device.
   */
  async onDeleted() {
    this.log('MyHuaweiDoubleDeviceBattery has been deleted');
    this.homey.clearInterval(this.timer);
  }

  delay(ms: any) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async pollInvertor() {
    this.log('pollInvertor');
    this.log(this.getSetting('address'));

    const modbusOptions = {
      host: this.getSetting('address'),
      port: this.getSetting('port'),
      timeout: 175,
      autoReconnect: false,
      logLabel: 'huawei sdongle Inverter Battery',
      logLevel: 'error',
      logEnabled: true,
    };

    const socket = new net.Socket();
    this.log(this.getSettings());
    const unitID = this.getSetting('id');
    const unitID2 = this.getSetting('id2');
    const client = new Modbus.client.TCP(socket, unitID, 5500);
    const client2 = new Modbus.client.TCP(socket, unitID2, 5500);

    socket.setKeepAlive(true);
    socket.connect(modbusOptions);

    const errorContext = `Huawei driver=${this.driver.id} device=${this.getData().id} name=${this.getName()} poll unit=${unitID} secondUnit=${unitID2}`;
    const readAndPublish = withErrorContext(errorContext, async () => {
      console.log('Connected s-dongle...');
      console.log(modbusOptions);
      const startTime = new Date();
      await this.delay(5000);
      console.log(`Retrieving unit: ${unitID}`);
      const checkRegisterRes = await checkHoldingRegisterHuawei(this.holdingRegisters, client);
      let checkBatteryRes = {};
      let checkMetersRes = {};
      if (this.getSetting('has_battery') == true) {
        checkBatteryRes = await checkHoldingRegisterHuawei(this.holdingRegistersBattery, client);
        checkMetersRes = await checkHoldingRegisterHuawei(this.holdingRegistersMeters, client);
      }
      await this.delay(10000);
      console.log(`Retrieving unit: ${unitID2}`);
      const checkRegisterRes2 = await checkHoldingRegisterHuawei(this.holdingRegisters, client2);
      let checkBatteryRes2 = {};
      let checkMetersRes2 = {};
      if (this.getSetting('has_battery2') == true) {
        checkBatteryRes2 = await checkHoldingRegisterHuawei(this.holdingRegistersBattery, client2);
        checkMetersRes2 = await checkHoldingRegisterHuawei(this.holdingRegistersMeters, client2);
      }
      console.log('Disconnect s-dongle...');
      client.socket.end();
      socket.end();

      let finalRes = { ...checkRegisterRes };
      if (this.getSetting('has_battery') == true) {
        finalRes = { ...checkRegisterRes, ...checkBatteryRes, ...checkMetersRes };
      } else {
        this.removeCapability('battery');
        this.removeCapability('measure_battery');
        this.removeCapability('measure_power.grid_active_power');
        this.removeCapability('measure_power.batt_charge');
        this.removeCapability('measure_power.batt_discharge');
        this.removeCapability('measure_power.grid_phase1');
        this.removeCapability('measure_power.grid_phase2');
        this.removeCapability('measure_power.grid_phase3');

        this.removeCapability('storage_excess_pv_energy_use_in_tou');
        this.removeCapability('storage_force_charge_discharge');
        this.removeCapability('activepower_controlmode');
        this.removeCapability('remote_charge_discharge_control_mode');
        this.removeCapability('storage_working_mode_settings');
        this.removeCapability('measure_power.chargesetting');
        this.removeCapability('measure_power.dischargesetting');
      }
      await this.processResult(finalRes, true);

      let finalRes2 = { ...checkRegisterRes2 };
      if (this.getSetting('has_battery2') == true) {
        finalRes2 = { ...checkRegisterRes2, ...checkBatteryRes2, ...checkMetersRes2 };
      } else {
        this.removeCapability('battery2');
        this.removeCapability('measure_power.grid_active_power2');
        this.removeCapability('measure_power.batt_charge2');
        this.removeCapability('measure_power.batt_discharge2');
        this.removeCapability('measure_power.grid_phase1_2');
        this.removeCapability('measure_power.grid_phase2_2');
        this.removeCapability('measure_power.grid_phase3_2');

        this.removeCapability('storage_excess_pv_energy_use_in_tou2');
        this.removeCapability('storage_force_charge_discharge3');
        this.removeCapability('activepower_controlmode2');
        this.removeCapability('remote_charge_discharge_control_mode2');
        this.removeCapability('storage_working_mode_settings2');
        this.removeCapability('measure_power.chargesetting2');
        this.removeCapability('measure_power.dischargesetting2');
      }
      await this.processResult2(finalRes2);

      // Publish a combined reading only when both inverter readings are valid.
      const inputPower = readScaledNumber(checkRegisterRes['inputPower']);
      const inputPower2 = readScaledNumber(checkRegisterRes2['inputPower']);
      if (inputPower !== undefined && inputPower2 !== undefined && Number.isFinite(inputPower + inputPower2)) {
        if (!this.hasCapability('measure_power')) await this.addCapability('measure_power');
        await this.setCapabilityValue('measure_power', inputPower + inputPower2);
      }

      const endTime = new Date();
      const timeDiff = endTime.getTime() - startTime.getTime();
      const seconds = Math.floor(timeDiff / 1000);
      console.log(`total time: ${seconds} seconds`);
    });
    socket.on('connect', () => readAndPublish().catch((error) => {
      socket.destroy();
      this.error(error);
    }));

    socket.on('close', () => {
      console.log('Client s-dongle closed');
    });

    socket.on('timeout', () => {
      console.log('s-dongle socket timed out!');
      client.socket.end();
      socket.end();
    });

    socket.on('error', (err) => {
      console.log(err);
      client.socket.end();
      socket.end();
    });
  }
}

module.exports = MyHuaweiDoubleDeviceBattery;
