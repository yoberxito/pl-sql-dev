import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { EXECUTION_CHANNELS, type ExecutionOptions, type SqlBind, type SqlSource } from '../../shared/execution';
import { ConnectionError, readFlag, readId } from '../connections/validation';
import { createIpcHandler, ipcNotifier } from '../ipc';
import type { SqlEngine } from './engine';

export function registerExecutionIpc(engine: SqlEngine, authorize: (event: IpcMainInvokeEvent) => BrowserWindow): void {
  const handle = createIpcHandler(authorize);
  handle(EXECUTION_CHANNELS.preview, 2, (_window, [source, profile]) => engine.preview(readSource(source), profile === undefined ? undefined : readId(profile)));
  handle(EXECUTION_CHANNELS.run, 6, (window, [profile, job, source, binds, confirmed, options]) =>
    engine.run(readId(profile), readId(job), readSource(source), readBinds(binds), readFlag(confirmed), readOptions(options),
      ipcNotifier(window, EXECUTION_CHANNELS.progress)));
  handle(EXECUTION_CHANNELS.cancel, 1, (_window, [job]) => engine.cancel(readId(job)));
  handle(EXECUTION_CHANNELS.more, 1, (_window, [cursor]) => engine.more(readId(cursor)));
  handle(EXECUTION_CHANNELS.closeResults, 1, (_window, [cursor]) => engine.closeResults(readId(cursor)));
  handle(EXECUTION_CHANNELS.transaction, 3, (_window, [profile, action, confirmed]) => {
    if (action !== 'commit' && action !== 'rollback') throw new ConnectionError('Acción de transacción inválida.');
    return engine.transaction(readId(profile), action, readFlag(confirmed));
  });
}

export function readSource(value: unknown): SqlSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConnectionError('Fuente SQL inválida.');
  const { text, mode, cursor, firstLine } = value as Partial<SqlSource>;
  if (typeof text !== 'string' || text.includes('\0') || Buffer.byteLength(text) > 2 * 1024 * 1024
    || (mode !== 'current' && mode !== 'selection' && mode !== 'script')
    || typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor < 0 || cursor > text.length
    || typeof firstLine !== 'number' || !Number.isSafeInteger(firstLine) || firstLine < 1 || firstLine > 2_100_000) {
    throw new ConnectionError('Fuente SQL inválida o superior a 2 MiB.');
  }
  return { text, mode, cursor, firstLine };
}

function readBinds(value: unknown): SqlBind[] {
  if (!Array.isArray(value) || value.length > 256) throw new ConnectionError('Parámetros bind inválidos.');
  return value.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new ConnectionError('Parámetro bind inválido.');
    const { name, type, direction, value } = item as Partial<SqlBind>;
    if (typeof name !== 'string' || !/^[A-Z0-9_$#]{1,128}$/.test(name)
      || (type !== 'text' && type !== 'number' && type !== 'null')
      || (direction !== 'in' && direction !== 'out' && direction !== 'inout')
      || (type === 'null' && direction !== 'in')) {
      throw new ConnectionError('Nombre, tipo o dirección de bind inválidos.');
    }
    if (direction !== 'out' && type === 'text' && (typeof value !== 'string' || Buffer.byteLength(value) > 32767)) {
      throw new ConnectionError(`El texto del bind :${name} supera 32767 bytes o es inválido.`);
    }
    if (direction !== 'out' && type === 'number' && (typeof value !== 'number' || !Number.isFinite(value)
      || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
      throw new ConnectionError(`Introduce un número válido para :${name}.`);
    }
    return { name, type, direction, value: type === 'null' || direction === 'out' ? undefined : value };
  });
}

function readOptions(value: unknown): ExecutionOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConnectionError('Opciones de ejecución inválidas.');
  const { captureOutput, recordHistory } = value as Partial<ExecutionOptions>;
  if (typeof captureOutput !== 'boolean' || typeof recordHistory !== 'boolean') {
    throw new ConnectionError('Opciones de ejecución inválidas.');
  }
  return { captureOutput, recordHistory };
}
