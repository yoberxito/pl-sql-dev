import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { TOOL_CHANNELS, type TableLocation } from '../../shared/tools';
import { ConnectionError, readFlag, readId } from '../connections/validation';
import { readSource } from '../execution/ipc';
import { createIpcHandler } from '../ipc';
import { storedSqlLimit, type QueryLibrary } from './library';
import type { OracleTools } from './oracle-tools';

export function registerToolsIpc(
  oracle: OracleTools, library: QueryLibrary, authorize: (event: IpcMainInvokeEvent) => BrowserWindow,
): void {
  const handle = createIpcHandler(authorize);
  handle(TOOL_CHANNELS.explain, 2, (_window, [profile, source]) => oracle.explain(readId(profile), readSource(source)));
  handle(TOOL_CHANNELS.source, 4, (_window, [profile, term, owner, offset]) =>
    oracle.source(readId(profile), required(term, 200).trim(), owner === '' ? '' : identifier(owner), pageOffset(offset)));
  handle(TOOL_CHANNELS.sessions, 3, (_window, [profile, activeOnly, offset]) => {
    if (typeof activeOnly !== 'boolean') throw new ConnectionError('Filtro de sesiones inválido.');
    return oracle.sessions(readId(profile), activeOnly, pageOffset(offset));
  });
  handle(TOOL_CHANNELS.compare, 2, (_window, [left, right]) => oracle.compare(table(left), table(right)));
  handle(TOOL_CHANNELS.history, 2, (_window, [text, offset]) => library.history(string(text, 200), pageOffset(offset)));
  handle(TOOL_CHANNELS.clearHistory, 1, (_window, [confirmed]) => {
    if (!readFlag(confirmed)) throw new ConnectionError('Confirma el borrado del historial.');
    return library.clearHistory();
  });
  handle(TOOL_CHANNELS.favorites, 2, (_window, [text, offset]) => library.favorites(string(text, 200), pageOffset(offset)));
  handle(TOOL_CHANNELS.saveFavorite, 3, (_window, [id, name, sql]) =>
    library.saveFavorite(id === null ? null : integer(id, 1, Number.MAX_SAFE_INTEGER), required(name, 120).trim(), required(sql, storedSqlLimit)));
  handle(TOOL_CHANNELS.removeFavorite, 2, (_window, [id, confirmed]) => {
    if (!readFlag(confirmed)) throw new ConnectionError('Confirma la eliminación del favorito.');
    return library.removeFavorite(integer(id, 1, Number.MAX_SAFE_INTEGER));
  });
}

function table(value: unknown): TableLocation {
  if (!value || typeof value !== 'object') throw new ConnectionError('Tabla inválida.');
  const { profile, owner, name } = value as Partial<TableLocation>;
  return { profile: readId(profile), owner: identifier(owner), name: identifier(name) };
}

function identifier(value: unknown): string {
  const name = required(value, 512);
  if (name.length > 128 || /[\x00-\x1f\x7f]/.test(name)) throw new ConnectionError('Identificador Oracle inválido.');
  return name;
}

function pageOffset(value: unknown): number {
  return integer(value, 0, 200_000);
}

function integer(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new ConnectionError('Número de registro o página inválido.');
  }
  return value;
}

function required(value: unknown, size: number): string {
  const text = string(value, size);
  if (!text.trim()) throw new ConnectionError('Completa el texto requerido.');
  return text;
}

function string(value: unknown, size: number): string {
  if (typeof value !== 'string' || value.includes('\0') || Buffer.byteLength(value) > size) {
    throw new ConnectionError('El texto es inválido o supera el tamaño permitido.');
  }
  return value;
}
