import { randomUUID } from 'node:crypto';
import { normalize } from 'node:path';
import { lostConnection } from '../errors';
import type { ConnectionDraft, ConnectionProfile, ConnectionSave, ConnectionSettings } from '../../shared/connections';
import { describeOracleError, ThickOracle, type OracleBinds, type OracleExecuteOptions, type OracleResultSet, type OracleSession } from './oracle-driver';
import { type CredentialVault, ProfileStore, type StoredProfile } from './profile-store';
import { ConnectionError, readSettings } from './validation';

export class ConnectionManager {
  private readonly approvedDirectories = new Set<string>();
  private readonly sessions = new Map<string, OracleSession>();
  private readonly guardedSessions = new WeakMap<OracleSession, OracleSession>();
  private readonly lost = new Set<string>();
  private readonly transientSessions = new Set<OracleSession>();
  private readonly operations = new Map<string, Promise<unknown>>();
  private readonly sessionOperations = new Map<string, Promise<unknown>>();
  private stopping = false;

  constructor(
    private readonly store: ProfileStore,
    private readonly vault: CredentialVault,
    private readonly oracle: ThickOracle,
    private readonly sessionLost: (id: string) => void = () => undefined,
  ) {}

  approveClientDirectory(path: string): string {
    const directory = normalize(path);
    this.approvedDirectories.add(directory);
    return directory;
  }

  clientDirectoryIsAuthorized(directory: string): boolean {
    return !directory || this.approvedDirectories.has(directory)
      || this.store.read().some(profile => profile.clientDirectory === directory);
  }

  tnsAliases(clientDirectory: string): string[] {
    return this.oracle.tnsAliases(clientDirectory);
  }

  list(): ConnectionProfile[] {
    return this.store.read().map(({ encryptedPassword, ...profile }) => ({
      ...profile, hasPassword: !!encryptedPassword, connected: this.sessions.has(profile.id), lost: this.lost.has(profile.id),
    }));
  }

  isProduction(id: string): boolean {
    return this.requireProfile(id).production === true;
  }

  async currentProfiles(): Promise<ConnectionProfile[]> {
    await Promise.allSettled(this.operations.values());
    return this.list();
  }

  async withSession<T>(id: string, operation: (session: OracleSession) => Promise<T>): Promise<T> {
    this.ensureAvailable(id);
    const session = this.sessions.get(id);
    if (!session && this.lost.has(id)) throw describeOracleError({ code: 'ORA-03114' });
    if (!session) throw new ConnectionError('Conecta el perfil para utilizar su sesión Oracle.');

    const previous = this.sessionOperations.get(id) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(async () => {
      if (this.sessions.get(id) !== session) throw describeOracleError({ code: 'ORA-03114' });
      const markLost = (error: unknown) => {
        if (!lostConnection(error) || this.sessions.get(id) !== session) return;
        this.sessions.delete(id);
        this.lost.add(id);
        try { this.sessionLost(id); } catch { /* The renderer can close during notification. */ }
      };
      let guarded = this.guardedSessions.get(session);
      if (!guarded) {
        const checked = <R>(request: () => Promise<R>): Promise<R> => Promise.resolve().then(request).catch(error => {
          markLost(error);
          throw error;
        });
        guarded = {
          execute: <Row>(sql: string, binds: OracleBinds, options: OracleExecuteOptions) => checked(async () => {
            const result = await session.execute<Row>(sql, binds, options);
            const wrap = <Row>(set: OracleResultSet<Row>) => ({
              getRows: (count: number) => checked(() => set.getRows(count)), close: () => checked(() => set.close()),
            });
            if (result.resultSet) result.resultSet = wrap(result.resultSet);
            if (result.implicitResults) result.implicitResults = result.implicitResults.map(wrap);
            return result;
          }),
          executeMany: (sql, binds, options) => checked(() => session.executeMany(sql, binds, options)),
          commit: () => checked(() => session.commit()),
          rollback: () => checked(() => session.rollback()),
          break: () => checked(() => session.break()),
          close: () => session.close(),
        };
        this.guardedSessions.set(session, guarded);
      }
      try {
        return await operation(guarded);
      } catch (error) {
        markLost(error);
        throw error;
      } finally {
        if (this.lost.has(id) && !this.sessions.has(id)) {
          await session.close().catch(() => undefined);
        }
      }
    });
    this.sessionOperations.set(id, pending);
    try {
      return await pending;
    } finally {
      if (this.sessionOperations.get(id) === pending) this.sessionOperations.delete(id);
    }
  }

  save(draft: ConnectionSave): ConnectionProfile[] {
    const id = draft.id ?? randomUUID();
    this.ensureAvailable(id);
    if (this.sessions.has(id)) throw new ConnectionError('Desconecta la sesión antes de editar el perfil.');

    const profiles = this.store.read();
    const previous = draft.id ? this.requireProfile(draft.id, profiles) : undefined;
    const settings = readSettings(draft);
    this.checkDirectory(settings, profiles);
    const profile: StoredProfile = { id, ...settings };
    if (draft.rememberPassword) {
      if (draft.password) {
        profile.encryptedPassword = this.vault.encrypt(draft.password);
      } else if (previous?.encryptedPassword && sameAccount(previous, settings)) {
        profile.encryptedPassword = previous.encryptedPassword;
      } else {
        throw new ConnectionError('Introduce la contraseña para guardarla en este perfil.');
      }
    }
    this.store.write(previous
      ? profiles.map(entry => entry.id === id ? profile : entry)
      : [...profiles, profile]);
    return this.list();
  }

  test(draft: ConnectionDraft): Promise<void> {
    return this.run(draft.id ?? randomUUID(), async () => {
      const profiles = this.store.read();
      const previous = draft.id ? this.requireProfile(draft.id, profiles) : undefined;
      this.checkDirectory(draft, profiles);
      const password = this.getPassword(draft.password, previous && sameAccount(previous, draft) ? previous : undefined);
      const session = await this.oracle.open(draft, password);
      this.transientSessions.add(session);
      await this.closeSession(session);
      this.transientSessions.delete(session);
    });
  }

  connect(id: string, password?: string): Promise<ConnectionProfile[]> {
    return this.run(id, async () => {
      const profile = this.requireProfile(id);
      if (!this.sessions.has(id)) {
        await this.sessionOperations.get(id)?.catch(() => undefined);
        const session = await this.oracle.open(profile, this.getPassword(password, profile));
        this.sessions.set(id, session);
        this.lost.delete(id);
      }
      return this.list();
    });
  }

  disconnect(id: string): Promise<ConnectionProfile[]> {
    return this.run(id, async () => {
      this.requireProfile(id);
      await this.endSession(id);
      return this.list();
    });
  }

  remove(id: string): Promise<ConnectionProfile[]> {
    return this.run(id, async () => {
      this.requireProfile(id);
      await this.endSession(id);
      this.store.write(this.store.read().filter(profile => profile.id !== id));
      this.lost.delete(id);
      return this.list();
    });
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    await Promise.allSettled([...this.operations.values(), ...this.sessionOperations.values()]);
    await Promise.allSettled([...this.sessions.values(), ...this.transientSessions].map(session => session.close()));
    this.sessions.clear();
    this.lost.clear();
    this.transientSessions.clear();
  }

  private requireProfile(id: string, profiles = this.store.read()): StoredProfile {
    const profile = profiles.find(entry => entry.id === id);
    if (!profile) throw new ConnectionError('El perfil ya no existe.');
    return profile;
  }

  private checkDirectory(settings: ConnectionSettings, profiles: StoredProfile[]): void {
    const directory = settings.clientDirectory;
    if (directory && !this.approvedDirectories.has(directory)
      && !profiles.some(profile => profile.clientDirectory === directory)) {
      throw new ConnectionError('Selecciona la carpeta de Oracle Instant Client desde el diálogo del sistema.');
    }
  }

  private getPassword(password: string | undefined, profile?: StoredProfile): string {
    if (password !== undefined) return password;
    if (profile?.encryptedPassword) return this.vault.decrypt(profile.encryptedPassword);
    throw new ConnectionError('Introduce la contraseña de Oracle.');
  }

  private ensureAvailable(id: string): void {
    if (this.stopping) throw new ConnectionError('SQL Studio se está cerrando.');
    if (this.operations.has(id)) throw new ConnectionError('Ya hay una operación en curso para este perfil.');
  }

  private async run<T>(id: string, operation: () => Promise<T>): Promise<T> {
    this.ensureAvailable(id);
    const active = Promise.resolve().then(operation);
    this.operations.set(id, active);
    try {
      return await active;
    } finally {
      this.operations.delete(id);
    }
  }

  private async closeSession(session: OracleSession): Promise<void> {
    try {
      await session.close();
    } catch (error) {
      throw describeOracleError(error);
    }
  }

  private async endSession(id: string): Promise<void> {
    await this.sessionOperations.get(id)?.catch(() => undefined);
    const session = this.sessions.get(id);
    if (session) {
      await this.closeSession(session);
      this.sessions.delete(id);
    }
    this.lost.delete(id);
  }
}

function sameAccount(left: ConnectionSettings, right: ConnectionSettings): boolean {
  if (left.target === 'tns' || right.target === 'tns') {
    return left.target === right.target && left.username === right.username
      && left.tnsAlias?.toUpperCase() === right.tnsAlias?.toUpperCase() && left.clientDirectory === right.clientDirectory;
  }
  return left.host.toLowerCase() === right.host.toLowerCase() && left.port === right.port
    && left.username === right.username && left.target === right.target
    && (left.target === 'sid' ? left.sid === right.sid : left.serviceName === right.serviceName);
}
