import { isIP } from 'node:net';
import { isAbsolute, normalize } from 'node:path';
import type { ConnectionDraft, ConnectionSave, ConnectionSettings } from '../../shared/connections';

import { tnsAliasPattern } from './tns';
import { ConnectionError } from '../errors';
export { ConnectionError } from '../errors';

const identifier = /^[A-Za-z0-9_.#$-]+$/;
const hostname = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ConnectionError('Solicitud de conexión inválida.');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, max: number, required = true): string {
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f\x7f]/.test(value)
    || (required && !value.trim())) {
    throw new ConnectionError(`Revisa el campo ${label}.`);
  }
  return value.trim();
}

export function readId(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value)) throw new ConnectionError('Perfil inválido.');
  return value;
}

export function readPassword(value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 1024 || value.includes('\0')) {
    throw new ConnectionError('Revisa la contraseña.');
  }
  return value;
}

export function readSettings(value: unknown): ConnectionSettings {
  const input = record(value);
  const target = input.target;
  if (target !== 'sid' && target !== 'service' && target !== 'tns') {
    throw new ConnectionError('Selecciona SID, Service Name o Alias TNS.');
  }
  const host = target === 'tns' ? '' : text(input.host, 'Host', 253).replace(/^\[([^\]]+)\]$/, '$1');
  if (host && !isIP(host) && !host.replace(/\.$/, '').split('.').every(label => hostname.test(label))) {
    throw new ConnectionError('Introduce un nombre de host o una dirección IP válida.');
  }
  const port = target === 'tns' ? 1521 : input.port;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConnectionError('El puerto debe estar entre 1 y 65535.');
  }
  const sid = target === 'tns' ? '' : text(input.sid, 'SID', 128, target === 'sid');
  const serviceName = target === 'tns' ? '' : text(input.serviceName, 'Service Name', 253, target === 'service');
  if ((sid && !identifier.test(sid)) || (serviceName && !identifier.test(serviceName))) {
    throw new ConnectionError('SID y Service Name solo admiten letras, números, puntos, guiones, _, # y $.');
  }
  const tnsAlias = target === 'tns' ? text(input.tnsAlias, 'Alias TNS', 253) : undefined;
  if (tnsAlias && !tnsAliasPattern.test(tnsAlias)) throw new ConnectionError('Introduce un alias TNS válido.');
  const clientDirectory = text(input.clientDirectory, 'Oracle Instant Client', 4096, false);
  if (clientDirectory && !isAbsolute(clientDirectory)) {
    throw new ConnectionError('La carpeta de Oracle Instant Client debe tener una ruta absoluta.');
  }
  if (input.production !== undefined && typeof input.production !== 'boolean') {
    throw new ConnectionError('Indicador de producción inválido.');
  }
  return {
    production: input.production === true,
    name: text(input.name, 'Nombre', 120), host, port, target, sid, serviceName, tnsAlias,
    username: text(input.username, 'Usuario', 255),
    clientDirectory: clientDirectory ? normalize(clientDirectory) : '',
  };
}

export function readDraft(value: unknown): ConnectionDraft {
  const input = record(value);
  return {
    ...readSettings(input),
    id: input.id === undefined ? undefined : readId(input.id),
    password: readPassword(input.password),
  };
}

export function readSave(value: unknown): ConnectionSave {
  const input = record(value);
  if (typeof input.rememberPassword !== 'boolean') throw new ConnectionError('Preferencia de contraseña inválida.');
  return { ...readDraft(input), rememberPassword: input.rememberPassword };
}

export function readFlag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new ConnectionError('Opción de confirmación inválida.');
  return value;
}
