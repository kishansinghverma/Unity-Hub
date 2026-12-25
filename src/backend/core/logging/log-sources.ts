export const LogSource = {
  HTTP: 'HTTP',
  File: 'File',
  WhatsApp: 'WhatsApp',
  OakterRemote: 'OakterRemote',
  Mqtt: 'Mqtt',
  Cron: 'Cron'
} as const;

export type LogSource = (typeof LogSource)[keyof typeof LogSource];
