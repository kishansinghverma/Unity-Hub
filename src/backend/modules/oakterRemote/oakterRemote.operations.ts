import { Mqtt } from '../../core/constants.js';
import { ServerError } from '../../core/errors/app-error.js';
import type { OperationResponse } from '../../core/http/action-response.js';
import type { MqttService } from '../mqtt/mqtt.service.js';
import type { OakterRemoteService } from './oakterRemote.service.js';
import type { OakterCatalogRemote, OakterCommandRequest, OakterResponse, OakterStatusResponse } from './oakterRemote.types.js';

export class OakterRemoteOperation {
  private readonly oakterRemoteService: OakterRemoteService;
  private readonly mqttService: MqttService;
  private irCommandCache: Map<string, string> | null = null;

  constructor({ oakterRemoteService, mqttService }: { oakterRemoteService: OakterRemoteService; mqttService: MqttService }) {
    this.oakterRemoteService = oakterRemoteService;
    this.mqttService = mqttService;
  }

  status = async (): Promise<OperationResponse<OakterStatusResponse>> => {
    const mqttConnected = this.mqttService.isDeviceOnline();
    const oakterConnected = await this.oakterRemoteService.isConnected().catch(() => false);
    return { content: { isConnected: mqttConnected || oakterConnected, mqttConnected, oakterConnected } };
  };

  devices = async (): Promise<OperationResponse<OakterResponse>> =>
    ({ content: await this.oakterRemoteService.getCatalog() });

  sync = async (): Promise<OperationResponse<OakterResponse>> => {
    const content = await this.oakterRemoteService.syncCatalog();
    this.irCommandCache = null;
    return { content };
  };

  command = async (request: OakterCommandRequest): Promise<OperationResponse<string>> => {
    const route = request.route ?? 'hivemq';
    if (route === 'oakter') return { content: await this.oakterRemoteService.issueCommand(request) };
    return { content: await this.publishToMqtt(request) };
  };

  private publishToMqtt = async (request: OakterCommandRequest): Promise<string> => {
    const irCommand = await this.findIrCommand(request.remoteId, request.commandId);
    const payload = JSON.stringify({ ir_command: irCommand, freq: Mqtt.DefaultIrFreqKhz });
    await this.mqttService.publish(Mqtt.CommandTopic, payload);
    return 'OK';
  };

  private findIrCommand = async (remoteId: string | number, commandId: string): Promise<string> => {
    if (!this.irCommandCache) {
      const catalog = await this.oakterRemoteService.getCatalog();
      if (!Array.isArray(catalog)) throw new ServerError('Invalid Oakter device catalog');

      const cache = new Map<string, string>();
      for (const remote of catalog as OakterCatalogRemote[]) {
        for (const cmd of remote.CommandList ?? []) {
          if (cmd.IRCommand) cache.set(`${remote.Id}:${cmd.Id}`, cmd.IRCommand);
        }
      }
      this.irCommandCache = cache;
    }

    const irCommand = this.irCommandCache.get(`${remoteId}:${commandId}`);
    if (!irCommand) throw new ServerError('Oakter command not found in catalog');
    return irCommand;
  };
}
