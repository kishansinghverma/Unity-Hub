import { Mqtt } from '../../core/constants.js';
import { ServerError } from '../../core/errors/app-error.js';
import type { OperationResponse } from '../../core/http/action-response.js';
import type { MqttService } from '../mqtt/mqtt.service.js';
import type { OakterRemoteService } from './oakterRemote.service.js';
import type { OakterCatalogRemote, OakterCommandRequest, OakterResponse } from './oakterRemote.types.js';

export class OakterRemoteOperation {
  private readonly oakterRemoteService: OakterRemoteService;
  private readonly mqttService: MqttService;

  constructor({ oakterRemoteService, mqttService }: { oakterRemoteService: OakterRemoteService; mqttService: MqttService }) {
    this.oakterRemoteService = oakterRemoteService;
    this.mqttService = mqttService;
  }

  status = async (): Promise<OperationResponse<{ isConnected: boolean }>> =>
    ({ content: { isConnected: await this.oakterRemoteService.isConnected() } });

  devices = async (): Promise<OperationResponse<OakterResponse>> =>
    ({ content: await this.oakterRemoteService.getCatalog() });

  sync = async (): Promise<OperationResponse<OakterResponse>> =>
    ({ content: await this.oakterRemoteService.syncCatalog() });

  command = async (request: OakterCommandRequest): Promise<OperationResponse<string>> => {
    // return { content: await this.oakterRemoteService.issueCommand(request) };
    const irCommand = await this.findIrCommand(request.remoteId, request.commandId);
    const payload = JSON.stringify({ ir_command: irCommand, freq: Mqtt.DefaultIrFreqKhz });
    await this.mqttService.publish(Mqtt.CommandTopic, payload);
    return { content: 'OK' };
  };

  private findIrCommand = async (remoteId: string | number, commandId: string): Promise<string> => {
    const catalog = await this.oakterRemoteService.getCatalog();
    if (!Array.isArray(catalog)) throw new ServerError('Invalid Oakter device catalog');

    const remote = (catalog as OakterCatalogRemote[]).find((entry) => String(entry.Id) === String(remoteId));
    const command = remote?.CommandList?.find((entry) => String(entry.Id) === String(commandId));
    if (!command?.IRCommand) throw new ServerError('Oakter command not found in catalog');
    return command.IRCommand;
  };
}
