import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { isPlsqlKind, PLSQL_CHANNELS, type CompileProgress, type PlsqlRef, type PlsqlTab, type RoutineValue } from '../../shared/plsql';
import { ConnectionError, readFlag, readId } from '../connections/validation';
import { createIpcHandler, ipcNotifier } from '../ipc';
import type { PlsqlService } from './service';

export function registerPlsqlIpc(service: PlsqlService, authorize: (event: IpcMainInvokeEvent) => BrowserWindow): void {
  const handle = createIpcHandler(authorize);
  handle(PLSQL_CHANNELS.load, 2, (_window, [profile, ref]) => service.load(readId(profile), reference(ref)));
  handle(PLSQL_CHANNELS.compile, 6, (window, [profile, ref, saved, text, confirmed, request]) => {
    const job = request === undefined ? undefined : readId(request);
    const notify = ipcNotifier<CompileProgress>(window, PLSQL_CHANNELS.compileProgress);
    return service.compile(readId(profile), reference(ref), readRevision(saved), sourceText(text), readFlag(confirmed),
      job === undefined ? undefined : phase => notify({ job, phase }));
  });
  handle(PLSQL_CHANNELS.routines, 2, (_window, [profile, ref]) => service.routines(readId(profile), reference(ref)));
  handle(PLSQL_CHANNELS.routineDetails, 2, (_window, [profile, ref]) => service.routineDetails(readId(profile), reference(ref)));
  handle(PLSQL_CHANNELS.invoke, 7, (_window, [profile, ref, routine, signature, parameters, capture, confirmed]) =>
    service.invoke(readId(profile), reference(ref), position(routine), readRevision(signature), readValues(parameters), readFlag(capture), readFlag(confirmed)));
}

export function readPlsqlTab(input: unknown): PlsqlTab {
  const value = record(input);
  return { profile: readId(value.profile), object: reference(value.object), revision: readRevision(value.revision), editable: value.editable === true };
}

function reference(input: unknown): PlsqlRef {
  const value = record(input);
  if (!isPlsqlKind(value.kind)) throw new ConnectionError('Tipo de objeto PL/SQL inválido.');
  return { owner: name(value.owner), name: name(value.name), kind: value.kind };
}

function name(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new ConnectionError('Identificador PL/SQL inválido.');
  }
  return value;
}

function readRevision(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new ConnectionError('Revisión de código inválida.');
  return value;
}

function sourceText(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || Buffer.byteLength(value) > 2 * 1024 * 1024) {
    throw new ConnectionError('Código PL/SQL vacío, inválido o superior a 2 MiB.');
  }
  return value;
}

function position(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 1_000_000) {
    throw new ConnectionError('Identificador de firma o argumento inválido.');
  }
  return value;
}

function readValues(input: unknown): RoutineValue[] {
  if (!Array.isArray(input) || input.length > 128) throw new ConnectionError('La lista de parámetros es inválida.');
  return input.map(item => {
    const value = record(item);
    if ((value.value !== null && (typeof value.value !== 'string' || Buffer.byteLength(value.value) > 32767))
      || typeof value.useDefault !== 'boolean') throw new ConnectionError('Valor o tipo de parámetro inválido.');
    return { position: position(value.position), value: value.value, useDefault: value.useDefault };
  });
}

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ConnectionError('Solicitud PL/SQL inválida.');
  return input as Record<string, unknown>;
}
