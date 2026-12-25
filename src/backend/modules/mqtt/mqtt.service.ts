import tls from 'node:tls';
import { Mqtt } from '../../core/constants.js';
import { ServerError, UpstreamApiError } from '../../core/errors/app-error.js';
import { LogSource } from '../../core/logging/log-sources.js';
import type { Logger, ScopedLogger } from '../../core/logging/logger.js';
import { Configuration } from '../../core/utils/configuration.js';

export class MqttService {
  private readonly host = Configuration.TryGetSetting('MQTT_HOST');
  private readonly port = Number(Configuration.TryGetSetting('MQTT_PORT') ?? Mqtt.DefaultPort);
  private readonly user = Configuration.TryGetSetting('MQTT_USER_NAME');
  private readonly pass = Configuration.TryGetSetting('MQTT_PASSWORD');
  private readonly logger: ScopedLogger;

  private socket: tls.TLSSocket | null = null;
  private connected = false;
  private deviceOnline = false;
  private connectPromise: Promise<void> | null = null;
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private rxBuffer = Buffer.alloc(0);

  constructor({ logger }: { logger: Logger }) {
    this.logger = logger.for(LogSource.Mqtt);
    if (this.hasConfig()) void this.ensureConnected().catch(() => undefined);
  }

  isDeviceOnline = (): boolean => this.connected && this.deviceOnline;

  publish = async (topic: string, message: string): Promise<void> => {
    await this.ensureConnected();
    const activeSocket = this.socket;
    if (!activeSocket || !this.connected) throw new UpstreamApiError('MQTT connection is not active', 502);

    const frame = this.encodePacket(0x30, Buffer.concat([this.encodeString(topic), Buffer.from(message, 'utf8')]));
    await new Promise<void>((resolve, reject) => {
      activeSocket.write(frame, (error) => (error ? reject(new UpstreamApiError(error.message, 502)) : resolve()));
    });
  };

  private hasConfig = (): boolean => Boolean(this.host && this.user && this.pass);

  private ensureConnected = async (): Promise<void> => {
    if (this.connected && this.socket) return;
    if (this.connectPromise) return this.connectPromise;
    if (!this.host || !this.user || !this.pass) throw new ServerError('Missing MQTT configuration');

    this.connectPromise = this.openConnection(this.host, Number.isFinite(this.port) && this.port > 0 ? this.port : Mqtt.DefaultPort, this.user, this.pass).finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  };

  private openConnection = (host: string, port: number, user: string, pass: string): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      let settled = false;
      this.rxBuffer = Buffer.alloc(0);
      const sock = tls.connect({ host, port, servername: host });
      sock.setNoDelay(true);
      this.socket = sock;

      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        sock.destroy();
        reject(new UpstreamApiError(message, 502));
      };

      const timeout = setTimeout(() => fail('MQTT connection timed out'), Mqtt.ConnectTimeoutMs);
      timeout.unref();

      sock.on('secureConnect', () => {
        const clientId = `unity-hub-${Date.now()}`;
        const varHeader = Buffer.concat([this.encodeString('MQTT'), Buffer.from([4, 0xc2, 0, Mqtt.KeepAliveSeconds])]);
        const payload = Buffer.concat([this.encodeString(clientId), this.encodeString(user), this.encodeString(pass)]);
        sock.write(this.encodePacket(0x10, Buffer.concat([varHeader, payload])));
      });

      sock.on('data', (chunk: Buffer) => {
        this.rxBuffer = Buffer.concat([this.rxBuffer, chunk]);
        while (this.rxBuffer.length >= 2) {
          const parsed = this.readPacket();
          if (!parsed) return;
          if (parsed.packetType === 2) {
            clearTimeout(timeout);
            const returnCode = parsed.body[1] ?? 255;
            if (returnCode !== 0) {
              fail(`MQTT broker rejected connection (code ${returnCode})`);
              return;
            }
            this.connected = true;
            this.startKeepAlive();
            this.subscribeStatus(sock);
            this.logger.info(`Connected to MQTT broker (${host})`);
            if (!settled) {
              settled = true;
              resolve();
            }
          } else if (parsed.packetType === 3) {
            this.handlePublish(parsed.body);
          }
        }
      });

      sock.on('error', (error) => {
        clearTimeout(timeout);
        this.logger.error(`MQTT socket error: ${error.message}`);
        fail(`MQTT connection failed: ${error.message}`);
      });

      sock.on('close', () => {
        clearTimeout(timeout);
        this.connected = false;
        this.deviceOnline = false;
        if (this.socket === sock) this.socket = null;
        this.stopKeepAlive();
        if (!settled) fail('MQTT socket closed before CONNACK');
        this.scheduleReconnect();
      });
    });

  private subscribeStatus = (sock: tls.TLSSocket): void => {
    const packetId = Buffer.from([0x00, 0x01]);
    const body = Buffer.concat([packetId, this.encodeString(Mqtt.StatusTopic), Buffer.from([0x00])]);
    sock.write(this.encodePacket(0x82, body));
  };

  private handlePublish = (body: Buffer): void => {
    if (body.length < 2) return;
    const topicLength = body.readUInt16BE(0);
    if (body.length < 2 + topicLength) return;
    const topic = body.subarray(2, 2 + topicLength).toString('utf8');
    if (topic !== Mqtt.StatusTopic) return;
    const message = body.subarray(2 + topicLength).toString('utf8').trim();
    this.deviceOnline = message === 'online';
  };

  private readPacket = (): { packetType: number; body: Buffer } | null => {
    const firstByte = this.rxBuffer[0];
    if (firstByte === undefined) return null;

    let multiplier = 1;
    let remaining = 0;
    let index = 1;
    let currentByte = 0;

    do {
      const nextByte = this.rxBuffer[index++];
      if (nextByte === undefined) return null;
      currentByte = nextByte;
      remaining += (currentByte & 127) * multiplier;
      multiplier *= 128;
    } while ((currentByte & 128) !== 0);

    if (this.rxBuffer.length < index + remaining) return null;
    const packetType = firstByte >> 4;
    const body = this.rxBuffer.subarray(index, index + remaining);
    this.rxBuffer = this.rxBuffer.subarray(index + remaining);
    return { packetType, body };
  };

  private startKeepAlive = (): void => {
    this.stopKeepAlive();
    const intervalMs = Math.max(5_000, (Mqtt.KeepAliveSeconds - 5) * 1000);
    this.keepAliveTimer = setInterval(() => {
      if (this.connected && this.socket) this.socket.write(Buffer.from([0xc0, 0x00]));
    }, intervalMs);
    this.keepAliveTimer.unref();
  };

  private stopKeepAlive = (): void => {
    if (!this.keepAliveTimer) return;
    clearInterval(this.keepAliveTimer);
    this.keepAliveTimer = null;
  };

  private scheduleReconnect = (): void => {
    if (this.reconnectTimer || !this.hasConfig()) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.ensureConnected().catch(() => undefined);
    }, Mqtt.ReconnectDelayMs);
    this.reconnectTimer.unref();
  };

  private encodeLength = (length: number): Buffer => {
    const bytes: number[] = [];
    let value = length;
    do {
      let encoded = value % 128;
      value = Math.floor(value / 128);
      if (value > 0) encoded |= 128;
      bytes.push(encoded);
    } while (value > 0);
    return Buffer.from(bytes);
  };

  private encodeString = (value: string): Buffer => {
    const text = Buffer.from(value, 'utf8');
    const lengthPrefix = Buffer.alloc(2);
    lengthPrefix.writeUInt16BE(text.length);
    return Buffer.concat([lengthPrefix, text]);
  };

  private encodePacket = (headerByte: number, body: Buffer): Buffer =>
    Buffer.concat([Buffer.from([headerByte]), this.encodeLength(body.length), body]);
}
