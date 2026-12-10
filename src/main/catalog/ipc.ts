import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { CATALOG_CHANNELS, OBJECT_KINDS, type CompletionRequest, type ObjectKind, type ObjectRef } from '../../shared/catalog';
import { ConnectionError, readId } from '../connections/validation';
import { createIpcHandler } from '../ipc';
import type { OracleCatalog } from './oracle-catalog';

export function registerCatalogIpc(
  catalog: OracleCatalog,
  authorize: (event: IpcMainInvokeEvent) => BrowserWindow,
): void {
  const handle = createIpcHandler(authorize);
  handle(CATALOG_CHANNELS.complete, 2, (_window, [id, request]) =>
    catalog.complete(readId(id), readCompletion(request)));
  handle(CATALOG_CHANNELS.schemas, 2, (_window, [id, offset]) =>
    catalog.schemas(readId(id), readOffset(offset)));
  handle(CATALOG_CHANNELS.objects, 4, (_window, [id, owner, kind, offset]) =>
    catalog.objects(readId(id), readText(owner), readKind(kind), readOffset(offset)));
  handle(CATALOG_CHANNELS.search, 3, (_window, [id, term, offset]) =>
    catalog.search(readId(id), readText(typeof term === 'string' ? term.trim() : term), readOffset(offset)));
  handle(CATALOG_CHANNELS.describe, 2, (_window, [id, ref]) =>
    catalog.describe(readId(id), readRef(ref)));
  handle(CATALOG_CHANNELS.ddl, 2, (_window, [id, ref]) =>
    catalog.ddl(readId(id), readRef(ref)));
}

function readRef(input: unknown): ObjectRef {
  if (!input || typeof input !== 'object' || !('owner' in input) || !('name' in input) || !('kind' in input)) {
    throw new ConnectionError('Referencia de objeto inválida.');
  }
  return { owner: readText(input.owner), name: readText(input.name), kind: readKind(input.kind) };
}

function readText(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.length > 128 || value.includes('\0')) {
    throw new ConnectionError('Nombre o término de búsqueda inválido.');
  }
  return value;
}

function readKind(value: unknown): ObjectKind {
  const kind = OBJECT_KINDS.find(candidate => candidate === value);
  if (!kind) throw new ConnectionError('Tipo de objeto inválido.');
  return kind;
}

function readOffset(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 10_000_000) {
    throw new ConnectionError('Página de objetos inválida.');
  }
  return value;
}

function readCompletion(input: unknown): CompletionRequest {
  if (!input || typeof input !== 'object' || !('prefix' in input)) {
    throw new ConnectionError('Solicitud de autocompletado inválida.');
  }
  const prefix = input.prefix === '' ? '' : readText(input.prefix);
  const owner = 'owner' in input && input.owner !== undefined ? readText(input.owner) : undefined;
  const table = 'table' in input && input.table !== undefined ? readText(input.table) : undefined;
  return { prefix, owner, table };
}
