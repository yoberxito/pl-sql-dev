import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { safeStorage } from 'electron';
import type { ConnectionSettings } from '../../shared/connections';
import { ConnectionError, readId, readSettings } from './validation';

export interface StoredProfile extends ConnectionSettings {
  id: string;
  encryptedPassword?: string;
}

export interface CredentialVault {
  encrypt(password: string): string;
  decrypt(ciphertext: string): string;
}

export const systemVault: CredentialVault = {
  encrypt(password) {
    requireSystemVault();
    try {
      return safeStorage.encryptString(password).toString('base64');
    } catch {
      throw new ConnectionError('El almacén del sistema no pudo proteger la contraseña.');
    }
  },
  decrypt(ciphertext) {
    requireSystemVault();
    try {
      return safeStorage.decryptString(Buffer.from(ciphertext, 'base64'));
    } catch {
      throw new ConnectionError('No se pudo recuperar la contraseña guardada. Introduce la contraseña de nuevo.');
    }
  },
};

function requireSystemVault(): void {
  if (process.platform === 'linux') safeStorage.setUsePlainTextEncryption(false);
  const available = safeStorage.isEncryptionAvailable();
  const backend = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : null;
  if (!available || backend === 'basic_text' || backend === 'unknown') {
    throw new ConnectionError('El almacén seguro del sistema no está disponible. Puedes usar la contraseña sin guardarla.');
  }
}

export class ProfileStore {
  constructor(private readonly path: string) {}

  read(): StoredProfile[] {
    try {
      if (statSync(this.path).size > 2 * 1024 * 1024) throw new Error('Invalid profile size');
      const input: unknown = JSON.parse(readFileSync(this.path, 'utf8'));
      if (!Array.isArray(input) || input.length > 200) throw new Error('Invalid profile file');
      const profiles = input.map(item => ({
        ...readSettings(item),
        id: readId(item.id),
        encryptedPassword: readCiphertext(item.encryptedPassword),
      }));
      if (new Set(profiles.map(profile => profile.id)).size !== profiles.length) throw new Error('Duplicate ID');
      return profiles;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new ConnectionError('No se pudo leer el archivo local de perfiles Oracle.');
    }
  }

  write(profiles: StoredProfile[]): void {
    const staging = `${this.path}.${randomUUID()}.tmp`;
    try {
      if (profiles.length > 200) throw new ConnectionError('Se alcanzó el límite de 200 perfiles Oracle.');
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      writeFileSync(staging, JSON.stringify(profiles), { flag: 'wx', mode: 0o600 });
      renameSync(staging, this.path);
    } catch (error) {
      if (error instanceof ConnectionError) throw error;
      throw new ConnectionError('No se pudieron guardar los perfiles Oracle.');
    } finally {
      try {
        rmSync(staging, { force: true });
      } catch {
        // A stale staging file contains the same encrypted format as the profile file.
      }
    }
  }
}

function readCiphertext(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > 8192 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error('Invalid credential data');
  }
  return value;
}
