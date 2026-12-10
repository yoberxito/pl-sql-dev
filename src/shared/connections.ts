export const CONNECTION_CHANNELS = {
  list: 'connections:list',
  lost: 'connections:lost',
  save: 'connections:save',
  remove: 'connections:remove',
  test: 'connections:test',
  connect: 'connections:connect',
  disconnect: 'connections:disconnect',
  chooseClientDirectory: 'connections:choose-client-directory',
  tnsAliases: 'connections:tns-aliases',
  checkClient: 'connections:check-client',
} as const;

export interface ConnectionSettings {
  production?: boolean;
  name: string;
  host: string;
  port: number;
  target: 'sid' | 'service' | 'tns';
  tnsAlias?: string;
  sid: string;
  serviceName: string;
  username: string;
  clientDirectory: string;
}

export interface ConnectionDraft extends ConnectionSettings {
  id?: string;
  password?: string;
}

export interface ConnectionSave extends ConnectionDraft {
  rememberPassword: boolean;
}

export interface ConnectionProfile extends ConnectionSettings {
  id: string;
  hasPassword: boolean;
  connected: boolean;
  lost?: boolean;
}

export type ConnectionResult<T> = { ok: true; value: T } | { ok: false; message: string };

export interface OracleClientCheck { version: string }

export interface ConnectionsApi {
  onLost(listener: (id: string) => void): () => void;
  list(): Promise<ConnectionResult<ConnectionProfile[]>>;
  save(draft: ConnectionSave): Promise<ConnectionResult<ConnectionProfile[]>>;
  remove(id: string, confirmed?: boolean): Promise<ConnectionResult<ConnectionProfile[]>>;
  test(draft: ConnectionDraft): Promise<ConnectionResult<void>>;
  connect(id: string, password?: string): Promise<ConnectionResult<ConnectionProfile[]>>;
  disconnect(id: string): Promise<ConnectionResult<ConnectionProfile[]>>;
  tnsAliases(clientDirectory: string): Promise<ConnectionResult<string[]>>;
  checkClient(directory: string): Promise<ConnectionResult<OracleClientCheck>>;
  chooseClientDirectory(): Promise<ConnectionResult<string | null>>;
}
