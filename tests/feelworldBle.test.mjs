import test from 'node:test';
import assert from 'node:assert/strict';

const documentStub = Object.assign(new EventTarget(), { readyState: 'complete', visibilityState: 'visible' });
const store = new Map();
globalThis.document = documentStub;
globalThis.window = globalThis;
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
const setBluetooth = (bluetooth) =>
  Object.defineProperty(globalThis, 'navigator', { value: { bluetooth }, configurable: true });
setBluetooth(undefined);

const { FeelworldBleService, feelworldBle } = await import('../src/services/feelworldBleService.ts');
feelworldBle.disconnect(); // a instância global não pode disputar o controle simulado

/** Controle simulado: desligado, connect() fica pendente até ligar ou até disconnect(), como no Chrome */
class FakeRemote extends EventTarget {
  id = 'abc';
  name = 'FEELWORLD-TP2A';
  on = false;
  failServices = 0;
  connects = 0;
  char = Object.assign(new EventTarget(), {
    properties: { notify: true },
    startNotifications: async () => {},
  });
  pending = null;
  gatt = {
    connected: false,
    connect: () => {
      this.connects++;
      return new Promise((resolve, reject) => {
        this.pending = { resolve, reject };
        if (this.on) this.accept();
      });
    },
    disconnect: () => {
      this.pending?.reject(new Error('abortado'));
      this.pending = null;
      this.gatt.connected = false;
    },
    getPrimaryService: async () => {
      if (this.failServices-- > 0) throw new Error('GATT Error 133');
      return { getCharacteristics: async () => [this.char] };
    },
  };
  accept() {
    this.gatt.connected = true;
    this.pending?.resolve(this.gatt);
    this.pending = null;
  }
  turnOn() {
    this.on = true;
    if (this.watching) this.dispatchEvent(new Event('advertisementreceived'));
    if (this.pending) this.accept();
  }
  turnOff() {
    this.on = false;
    this.gatt.connected = false;
    this.dispatchEvent(new Event('gattserverdisconnected'));
  }
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (t, ms) => {
  for (let i = 0; i < ms; i += 500) {
    t.mock.timers.tick(500);
    await flush();
  }
};

function setup(t, { remembered = false, choose, watch = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const remote = new FakeRemote();
  if (watch) {
    remote.watchAdvertisements = async ({ signal }) => {
      remote.watching = true;
      remote.watches = (remote.watches ?? 0) + 1;
      signal.addEventListener('abort', () => (remote.watching = false));
    };
  }
  setBluetooth({
    requestDevice: choose ?? (async () => remote),
    ...(remembered ? { getDevices: async () => [remote] } : {}),
  });
  const ble = new FeelworldBleService();
  t.after(() => ble.disconnect());
  return { ble, remote };
}

test('controle desligado e religado reconecta sozinho, mesmo depois de muito tempo', async (t) => {
  const { ble, remote } = setup(t);
  remote.on = true;
  await ble.connect();
  assert.equal(ble.isConnected(), true);

  remote.turnOff();
  assert.equal(ble.getStatus(), 'reconnecting');
  await advance(t, 120_000);
  assert.equal(ble.isConnected(), false);

  remote.turnOn();
  await advance(t, 1500);
  assert.equal(ble.isConnected(), true);
});

test('com permissão guardada, conecta ao ligar o controle sem nenhum toque', async (t) => {
  const { ble, remote } = setup(t, { remembered: true });
  await flush();
  assert.equal(ble.getStatus(), 'reconnecting');
  remote.turnOn();
  await advance(t, 1500);
  assert.equal(ble.isConnected(), true);
});

test('falha no meio da conexão tenta de novo sozinha e não fica como conectado', async (t) => {
  const { ble, remote } = setup(t);
  remote.on = true;
  remote.failServices = 2;
  const done = ble.connect();
  await flush();
  assert.equal(ble.isConnected(), false);
  await advance(t, 3000);
  assert.equal(await done, true);
  assert.equal(remote.connects, 3);
});

test('tocar em conectar durante a espera abre o seletor na hora; cancelar mantém a espera', async (t) => {
  let asked = 0;
  const { ble, remote } = setup(t, {
    remembered: true,
    choose: async () => {
      asked++;
      throw new Error('User cancelled');
    },
  });
  await flush();
  const attempt = ble.connect();
  assert.equal(asked, 1);
  await assert.rejects(attempt, /cancelled/);
  remote.turnOn();
  await advance(t, 1500);
  assert.equal(ble.isConnected(), true);
});

test('desconectar manualmente não reconecta sozinho', async (t) => {
  const { ble, remote } = setup(t, { remembered: true });
  remote.on = true;
  await advance(t, 1500);
  assert.equal(ble.isConnected(), true);
  ble.disconnect();
  await ble.tryAutoConnectSilently();
  await advance(t, 5000);
  assert.equal(ble.isConnected(), false);
});

test('fora da tela não fica tentando; ao voltar conecta', async (t) => {
  const { ble, remote } = setup(t);
  remote.on = true;
  await ble.connect();
  documentStub.visibilityState = 'hidden';
  remote.turnOff();
  const before = remote.connects;
  await advance(t, 60_000);
  assert.equal(remote.connects, before);
  remote.on = true;
  documentStub.visibilityState = 'visible';
  documentStub.dispatchEvent(new Event('visibilitychange'));
  await flush();
  assert.equal(ble.isConnected(), true);
});

test('com escuta, não conecta às cegas; o sinal do controle dispara a conexão, com novas tentativas', async (t) => {
  const { ble, remote } = setup(t, { watch: true });
  remote.on = true;
  await ble.connect();
  remote.turnOff();
  await advance(t, 120_000);
  assert.equal(remote.connects, 1);
  assert.equal(remote.watches, 1);

  remote.failServices = 2;
  remote.turnOn();
  await advance(t, 3000);
  assert.equal(ble.isConnected(), true);
  assert.equal(remote.connects, 4);
  assert.equal(remote.watching, false);
});

test('com escuta, sair e voltar ao app recomeça a escutar', async (t) => {
  const { ble, remote } = setup(t, { remembered: true, watch: true });
  await flush();
  assert.equal(remote.watching, true);
  documentStub.visibilityState = 'hidden';
  documentStub.dispatchEvent(new Event('visibilitychange'));
  assert.equal(remote.watching, false);
  documentStub.visibilityState = 'visible';
  documentStub.dispatchEvent(new Event('visibilitychange'));
  await flush();
  assert.equal(remote.watches, 2);
  remote.turnOn();
  await flush();
  assert.equal(ble.isConnected(), true);
});
