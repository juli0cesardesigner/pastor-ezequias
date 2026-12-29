/**
 * Conexão BLE com o controle remoto FEELWORLD TP2A (Web Bluetooth).
 *
 * Depois da primeira escolha do aparelho, o serviço fica tentando conectar sozinho enquanto o app
 * estiver na tela: basta ligar o controle. Isso vale até o app ser fechado; para valer também depois de
 * reabrir, o Chrome precisa expor getDevices() (chrome://flags/#enable-web-bluetooth-new-permissions-backend).
 */

export const FEELWORLD_PRIMARY_SERVICE = '00001000-e619-419b-bc43-821e71a409b7';

export interface WebBluetoothDevice extends EventTarget {
  id: string;
  name?: string;
  gatt?: {
    connected: boolean;
    connect: () => Promise<WebBluetoothRemoteGATTServer>;
    disconnect: () => void;
  };
  watchAdvertisements?: (options?: { signal?: AbortSignal }) => Promise<void>;
  watchingAdvertisements?: boolean;
}

export interface WebBluetoothRemoteGATTServer {
  connected: boolean;
  disconnect: () => void;
  getPrimaryService: (service: string) => Promise<WebBluetoothRemoteGATTService>;
}

export interface WebBluetoothRemoteGATTService {
  uuid: string;
  getCharacteristics: () => Promise<WebBluetoothRemoteGATTCharacteristic[]>;
}

export interface WebBluetoothRemoteGATTCharacteristic extends EventTarget {
  uuid: string;
  properties: {
    read: boolean;
    write: boolean;
    writeWithoutResponse: boolean;
    notify: boolean;
    indicate: boolean;
  };
  startNotifications: () => Promise<WebBluetoothRemoteGATTCharacteristic>;
  stopNotifications?: () => Promise<WebBluetoothRemoteGATTCharacteristic>;
}

export interface NavigatorWithBluetooth extends Navigator {
  bluetooth?: {
    requestDevice: (options: {
      filters?: Array<{ name?: string; namePrefix?: string }>;
      optionalServices?: string[];
      acceptAllDevices?: boolean;
    }) => Promise<WebBluetoothDevice>;
    getDevices?: () => Promise<WebBluetoothDevice[]>;
  };
}

export type RemoteActionType =
  | 'PLAY_PAUSE'
  | 'SPEED_UP'
  | 'SPEED_DOWN'
  | 'FONT_UP'
  | 'FONT_DOWN'
  | 'RESTART'
  | 'BACK_TO_EDITOR'
  | 'PREV_LINE'
  | 'NEXT_LINE';

export type BleConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

type RemoteActionCallback = (action: RemoteActionType, details?: string) => void;
type RawPacketCallback = (bytes: number[], hex: string, actionLabel: string) => void;
type ConnectionStateCallback = (connected: boolean, deviceName: string | null, status?: BleConnectionStatus) => void;

// O Android desiste sozinho em ~30s. Cancelar antes disso pode travar as próximas conexões do Chrome até reiniciá-lo.
const ATTEMPT_TIMEOUT_MS = 35000;
const RETRY_DELAY_MS = 1000;
const MANUAL_ATTEMPTS = 3;
const RETRIES_AFTER_SIGNAL = 2;
const HISTORY_SIZE = 12;

export class FeelworldBleService {
  private device: WebBluetoothDevice | null = null;
  private server: WebBluetoothRemoteGATTServer | null = null;
  private attempt: Promise<void> | null = null; // tentativa em andamento (nunca há duas ao mesmo tempo)
  private cancelAttempt: ((reason: Error) => void) | null = null;
  private isChoosing: boolean = false; // seletor de aparelhos do navegador aberto
  private autoReconnectActive: boolean = true;
  private reconnectTimer: number | null = null;
  private status: BleConnectionStatus = 'disconnected';
  private retriesLeft: number = 0; // novas tentativas diretas depois de o controle dar sinal
  private history: string[] = [];
  private historyListeners: Set<(history: string[]) => void> = new Set();

  private actionListeners: Set<RemoteActionCallback> = new Set();
  private rawPacketListeners: Set<RawPacketCallback> = new Set();
  private connectionListeners: Set<ConnectionStateCallback> = new Set();

  // Controladores de ciclo de vida para evitar vazamento de event listeners
  private connectionAbortController: AbortController | null = null;
  private adsAbortController: AbortController | null = null;

  // Estados anteriores para detecção de borda de subida (keyup -> keydown)
  private prevButtonMask: number = 0; // (b6 << 8) | b7
  private lastJoyDirection: 'UP' | 'DOWN' | 'NEUTRAL' = 'NEUTRAL';
  private lastJoyTriggerTime: number = 0;

  constructor() {
    if (typeof window !== 'undefined') {
      // Disparo inicial seguro assim que o DOM ou a janela carregar
      if (document.readyState === 'complete') {
        this.tryAutoConnectSilently();
      } else {
        window.addEventListener('load', () => this.tryAutoConnectSilently(), { once: true });
      }

      // O Chrome encerra a escuta quando o app sai da tela; ao voltar é preciso começar outra
      document.addEventListener('visibilitychange', () => {
        this.clearRetry();
        this.stopAdvertisementWatch();
        if (document.visibilityState === 'visible') this.tryAutoConnectSilently();
      });
    }
  }

  public isConnected(): boolean {
    return !!(this.server && this.server.connected);
  }

  public getStatus(): BleConnectionStatus {
    return this.status;
  }

  public getDeviceName(): string | null {
    return this.device?.name || null;
  }

  public onAction(cb: RemoteActionCallback): () => void {
    this.actionListeners.add(cb);
    return () => this.actionListeners.delete(cb);
  }

  public onRawPacket(cb: RawPacketCallback): () => void {
    this.rawPacketListeners.add(cb);
    return () => this.rawPacketListeners.delete(cb);
  }

  public onConnectionChange(cb: ConnectionStateCallback): () => void {
    this.connectionListeners.add(cb);
    cb(this.isConnected(), this.getDeviceName(), this.status);
    return () => this.connectionListeners.delete(cb);
  }

  /** Últimos acontecimentos da conexão, para descobrir no aparelho real em que etapa ela falha */
  public onHistory(cb: (history: string[]) => void): () => void {
    this.historyListeners.add(cb);
    cb(this.history);
    return () => this.historyListeners.delete(cb);
  }

  private log(message: string) {
    this.history = [`${new Date().toLocaleTimeString('pt-BR')} ${message}`, ...this.history].slice(0, HISTORY_SIZE);
    this.historyListeners.forEach((cb) => cb(this.history));
  }

  private notifyConnection(connected: boolean, statusOverride?: BleConnectionStatus) {
    this.status = statusOverride || (connected ? 'connected' : 'disconnected');
    const name = connected ? this.device?.name || 'FEELWORLD' : null;
    this.connectionListeners.forEach((cb) => cb(connected, name, this.status));
  }

  /** false = o navegador esquece o controle quando o app é fechado */
  public canRememberDevice(): boolean {
    return typeof (navigator as unknown as NavigatorWithBluetooth).bluetooth?.getDevices === 'function';
  }

  /** Começa a esperar pelo controle já autorizado, sem interação. Não faz nada se já estiver esperando. */
  public async tryAutoConnectSilently(): Promise<void> {
    if (!this.autoReconnectActive || this.isConnected() || this.attempt || this.isChoosing || this.reconnectTimer) return;

    if (!this.device && this.canRememberDevice()) {
      const known = await (navigator as unknown as NavigatorWithBluetooth).bluetooth!.getDevices!().catch(() => []);
      const lastId = localStorage.getItem('feelworld_device_id');
      this.device ??= known.find((d) => d.id === lastId) ?? known.find((d) => d.name?.toUpperCase().includes('FEELWORLD')) ?? null;
      if (!this.device) this.log('Nenhum controle guardado neste aparelho');
    }
    if (this.canWatch()) this.scheduleReconnect();
    else this.retryNow();
  }

  /** Conectar pelo seletor do navegador (exige toque do usuário) */
  public async connect(): Promise<boolean> {
    if (this.isConnected()) return true;

    const nav = navigator as unknown as NavigatorWithBluetooth;
    if (!nav.bluetooth) {
      throw new Error('Este navegador não tem suporte a controle Bluetooth. Use o Chrome no Android ou no computador.');
    }

    // A espera em segundo plano não pode disputar o rádio com a escolha do usuário
    this.isChoosing = true;
    this.clearRetry();
    this.stopAdvertisementWatch();
    this.dropGatt();
    this.notifyConnection(false, 'connecting');

    try {
      const selected = await nav.bluetooth.requestDevice({
        filters: [{ namePrefix: 'FEELWORLD' }],
        optionalServices: [FEELWORLD_PRIMARY_SERVICE],
      });
      await this.attempt?.catch(() => {});
      this.device = selected;
      this.autoReconnectActive = true;
      localStorage.setItem('feelworld_device_id', selected.id);

      for (let i = 1; ; i++) {
        try {
          await this.runAttempt(selected);
          return true;
        } catch (err) {
          if (i >= MANUAL_ATTEMPTS) throw err;
          await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        }
      }
    } finally {
      this.isChoosing = false;
      // Cancelou ou falhou: volta a esperar pelo controle conhecido, se houver
      if (!this.isConnected()) this.scheduleReconnect();
    }
  }

  /** Uma tentativa completa. Se falhar em qualquer etapa, derruba o que ficou pela metade. */
  private runAttempt(device: WebBluetoothDevice): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      this.cancelAttempt = reject;
      timer = setTimeout(() => reject(new Error('O controle não respondeu. Ligue-o e aguarde.')), ATTEMPT_TIMEOUT_MS);
    });
    this.log('Conectando...');
    this.attempt = Promise.race([this.setupDevice(device), timeout])
      .catch((err) => {
        this.log(`Falhou: ${err instanceof Error ? err.message : String(err)}`);
        this.dropGatt();
        throw err;
      })
      .finally(() => {
        clearTimeout(timer);
        this.cancelAttempt = null;
        this.attempt = null;
      });
    return this.attempt;
  }

  /** Cancela conexão aberta ou pendente e descarta seus listeners */
  private dropGatt() {
    this.connectionAbortController?.abort();
    this.connectionAbortController = null;
    this.cancelAttempt?.(new Error('Tentativa cancelada.'));
    this.server = null;
    try {
      this.device?.gatt?.disconnect();
    } catch {
      // Já estava desconectado
    }
  }

  private clearRetry() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private stopAdvertisementWatch() {
    this.adsAbortController?.abort();
    this.adsAbortController = null;
  }

  private canWatch(): boolean {
    return typeof this.device?.watchAdvertisements === 'function';
  }

  /** O sinal que o controle emite ao ser ligado dispara a conexão na hora */
  private startAdvertisementWatch(device: WebBluetoothDevice) {
    if (this.adsAbortController) return;
    const controller = new AbortController();
    this.adsAbortController = controller;
    device.addEventListener(
      'advertisementreceived',
      () => {
        if (this.attempt || this.isChoosing) return;
        this.log('Sinal do controle recebido');
        this.stopAdvertisementWatch();
        this.retriesLeft = RETRIES_AFTER_SIGNAL;
        this.retryNow();
      },
      { signal: controller.signal }
    );
    device.watchAdvertisements!({ signal: controller.signal }).then(
      () => this.log('Escutando: pode ligar o controle'),
      (err) => {
        if (this.adsAbortController !== controller) return;
        this.log(`Escuta falhou: ${err instanceof Error ? err.message : String(err)}`);
        this.stopAdvertisementWatch();
        this.retryLater();
      }
    );
  }

  private async setupDevice(device: WebBluetoothDevice): Promise<void> {
    this.connectionAbortController?.abort();
    const controller = new AbortController();
    this.connectionAbortController = controller;
    const { signal } = controller;
    const ensureCurrent = () => {
      if (signal.aborted) throw new Error('Tentativa cancelada.');
    };

    device.addEventListener(
      'gattserverdisconnected',
      () => {
        this.server = null;
        this.log('Controle desconectou');
        // Queda no meio da tentativa: quem trata é o catch de runAttempt
        if (!this.attempt) this.scheduleReconnect();
      },
      { signal }
    );

    const server = await device.gatt?.connect();
    ensureCurrent();
    if (!server) throw new Error('Falha ao conectar no controle.');

    const service = await server.getPrimaryService(FEELWORLD_PRIMARY_SERVICE);
    const chars = await service.getCharacteristics();
    for (const char of chars) {
      if (!char.properties.notify && !char.properties.indicate) continue;
      char.addEventListener(
        'characteristicvaluechanged',
        (ev: Event) => {
          const value = (ev.target as unknown as { value?: DataView }).value;
          if (value) this.handleIncomingData(value);
        },
        { signal }
      );
      await char.startNotifications();
    }
    ensureCurrent();
    if (!server.connected) throw new Error('O controle desconectou durante a conexão.');

    // Só conta como conectado depois que os botões já estão sendo ouvidos
    this.server = server;
    this.log('Conectado');
    this.retriesLeft = 0;
    this.prevButtonMask = 0;
    this.lastJoyDirection = 'NEUTRAL';
    this.clearRetry();
    this.stopAdvertisementWatch();
    this.notifyConnection(true);
  }

  private retryNow() {
    this.clearRetry();
    const device = this.device;
    if (!device || !this.autoReconnectActive || this.isConnected() || this.attempt || this.isChoosing) return;
    this.notifyConnection(false, 'reconnecting');
    this.runAttempt(device).catch(() => this.scheduleReconnect());
  }

  /** Espera contínua pelo controle. Com o app fora da tela, pausa; visibilitychange retoma. */
  private scheduleReconnect() {
    const waiting = !!this.device && this.autoReconnectActive;
    if (this.isChoosing) return;
    this.notifyConnection(false, waiting ? 'reconnecting' : 'disconnected');
    if (!waiting || this.reconnectTimer || document.visibilityState !== 'visible') return;
    // Conectar às cegas com o controle desligado ocupa o Bluetooth; havendo escuta, só conecta quando ele der sinal
    if (this.canWatch() && this.retriesLeft === 0) {
      this.startAdvertisementWatch(this.device!);
      return;
    }
    if (this.retriesLeft > 0) this.retriesLeft--;
    this.retryLater();
  }

  private retryLater() {
    this.clearRetry();
    this.reconnectTimer = window.setTimeout(() => this.retryNow(), RETRY_DELAY_MS);
  }

  /**
   * Desconexão manual voluntária pelo usuário
   */
  public disconnect() {
    this.autoReconnectActive = false;
    this.clearRetry();
    this.stopAdvertisementWatch();
    this.dropGatt();
    this.device = null;
    this.notifyConnection(false, 'disconnected');
  }

  /**
   * Processamento e mapeamento dos pacotes brutos do FEELWORLD TP2A
   */
  private handleIncomingData(dataView: DataView) {
    const bytes: number[] = [];
    for (let i = 0; i < dataView.byteLength; i++) {
      bytes.push(dataView.getUint8(i));
    }
    const hex = bytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');

    if (bytes.length < 8 || bytes[0] !== 0xa1) {
      return;
    }

    const b2 = bytes[2];
    const b3 = bytes[3]; // Joy Y
    const b6 = bytes[6]; // Máscara de Botões 1
    const b7 = bytes[7]; // Máscara de Botões 2

    void b2;

    const currentButtonMask = (b6 << 8) | b7;
    const prevMask = this.prevButtonMask;
    this.prevButtonMask = currentButtonMask;

    let actionLabel = '';

    // ==========================================
    // 1. MAPEAMENTO DOS BOTÕES FÍSICOS DIGITAIS
    // (Apenas no momento do clique / borda de subida)
    // ==========================================
    const isNewPress = currentButtonMask !== 0 && currentButtonMask !== prevMask;

    if (isNewPress) {
      // Play / Pause -> 10 80 (b6 = 0x10, b7 = 0x80)
      if (b6 === 0x10 && b7 === 0x80) {
        actionLabel = 'Play / Pause (OK)';
        this.emitAction('PLAY_PAUSE', actionLabel);
      }
      // Acelerar (+) -> 40 00 (X)
      else if (b6 === 0x40 && b7 === 0x00) {
        actionLabel = 'Acelerar (+) [X]';
        this.emitAction('SPEED_UP', actionLabel);
      }
      // Desacelerar (-) -> 00 02 (B)
      else if (b6 === 0x00 && b7 === 0x02) {
        actionLabel = 'Desacelerar (-) [B]';
        this.emitAction('SPEED_DOWN', actionLabel);
      }
      // Aumentar Fonte -> 80 00 (Y)
      else if (b6 === 0x80 && b7 === 0x00) {
        actionLabel = 'Aumentar Fonte [Y]';
        this.emitAction('FONT_UP', actionLabel);
      }
      // Diminuir Fonte -> 00 08 (A)
      else if (b6 === 0x00 && b7 === 0x08) {
        actionLabel = 'Diminuir Fonte [A]';
        this.emitAction('FONT_DOWN', actionLabel);
      }
      // Reiniciar -> 20 00 (Desliga / Retornar)
      else if (b6 === 0x20 && b7 === 0x00) {
        actionLabel = 'Reiniciar ao Topo';
        this.emitAction('RESTART', actionLabel);
      }
      // Fechar Leitura / Voltar para Editor -> 00 04 (3 Riscos)
      else if (b6 === 0x00 && b7 === 0x04) {
        actionLabel = 'Voltar para Editor (3 Riscos)';
        this.emitAction('BACK_TO_EDITOR', actionLabel);
      }
    }

    // ==========================================
    // 2. MAPEAMENTO DO JOYSTICK (Cima / Baixo)
    // Cima (< 0x40) = Linha Anterior
    // Baixo (> 0xC0) = Próxima Linha
    // ==========================================
    const now = Date.now();
    let joyDirection: 'UP' | 'DOWN' | 'NEUTRAL' = 'NEUTRAL';

    if (b3 < 0x40) {
      joyDirection = 'UP';
    } else if (b3 > 0xc0) {
      joyDirection = 'DOWN';
    }

    if (joyDirection !== 'NEUTRAL') {
      const isInitialPush = this.lastJoyDirection !== joyDirection;
      const timeSinceLast = now - this.lastJoyTriggerTime;

      // Primeiro toque dispara imediato; segurar continuamente dispara a cada 220ms
      if (isInitialPush || timeSinceLast > 220) {
        this.lastJoyTriggerTime = now;
        if (joyDirection === 'UP') {
          actionLabel = 'Linha Anterior (Joystick ⬆️)';
          this.emitAction('PREV_LINE', actionLabel);
        } else {
          actionLabel = 'Próxima Linha (Joystick ⬇️)';
          this.emitAction('NEXT_LINE', actionLabel);
        }
      }
    }

    this.lastJoyDirection = joyDirection;

    // Notificar listeners de depuração/raw packets
    this.rawPacketListeners.forEach((cb) => cb(bytes, hex, actionLabel));
  }

  private emitAction(action: RemoteActionType, details: string) {
    this.actionListeners.forEach((cb) => cb(action, details));
  }
}

export const feelworldBle = new FeelworldBleService();
