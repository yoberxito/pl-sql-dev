import { readPlsqlTab } from '../plsql/ipc';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { EDITOR_EXTENSIONS, WORKSPACE_EXTENSION, type EditorDraft, type RecentSqlFile, type SqlFile, type TabDraft } from '../../shared/editor';
import { ConnectionError } from '../connections/validation';

const maxFileBytes = 2 * 1024 * 1024;
const maxRecoveryBytes = 24 * 1024 * 1024;

export class SqlFiles {
  private readonly permissions = new Map<string, string>();
  private readonly approvalsPath: string;
  private readonly recoveryPath: string;

  constructor(directory: string) {
    this.approvalsPath = join(directory, 'sql-file-approvals.json');
    this.recoveryPath = join(directory, 'sql-editor-recovery.json');
    try {
      const saved: unknown = JSON.parse(readFileSync(this.approvalsPath, 'utf8'));
      if (Array.isArray(saved)) {
        for (const item of saved) {
          if (Array.isArray(item) && validId(item[0]) && typeof item[1] === 'string' && sqlPath(item[1])) {
            this.permissions.set(item[0], item[1]);
          }
        }
      }
    } catch {
      // Missing permissions require a new native file selection.
    }
  }

  open(selected: string): { file: SqlFile; text: string } {
    if (!sqlPath(selected)) throw new ConnectionError('Selecciona un archivo .sql o .pck.');
    const path = realpathSync(selected);
    if (!sqlPath(path)) throw new ConnectionError('El archivo seleccionado debe apuntar a un archivo .sql o .pck.');
    const bytes = readSql(path);
    const { text } = decodeSource(bytes, extname(path).toLowerCase() === '.pck');
    return { file: this.approve(path, bytes), text };
  }

  recent(): RecentSqlFile[] {
    return [...this.permissions].slice(-12).reverse().map(([id, path]) => ({ id, name: basename(path), directory: dirname(path) }));
  }

  openRecent(id: unknown): { file: SqlFile; text: string } {
    const path = validId(id) ? this.permissions.get(id) : undefined;
    if (!path) throw new ConnectionError('El archivo requiere una nueva autorización. Usa Abrir.');
    if (!readableAtApprovedPath(path)) throw new ConnectionError('El archivo ya no está en su ubicación autorizada. Usa Abrir.');
    const bytes = readSql(path);
    const { text } = decodeSource(bytes, extname(path).toLowerCase() === '.pck');
    return { file: this.approve(path, bytes), text };
  }

  save(reference: unknown, value: unknown): SqlFile {
    const { id, revision } = this.readFileRef(reference);
    const path = this.permissions.get(id)!;
    if (realpathSync(path) !== path) throw new ConnectionError('La ubicación cambió. Usa Guardar como.');
    const previous = readSql(path);
    if (digest(previous) !== revision) {
      throw new ConnectionError('El archivo cambió en disco. Cierra la pestaña y vuelve a abrirlo, o usa Guardar como.');
    }

    const contents = extname(path).toLowerCase() === '.pck'
      ? encodePackage(value, previous) : withBom(toSqlBytes(value), previous);
    writeAtomic(path, contents, statSync(path).mode & 0o777);
    return { id, name: basename(path), revision: digest(contents) };
  }

  saveAs(selected: string, value: unknown): SqlFile {
    let path = selected;
    if (!sqlPath(path)) throw new ConnectionError('El archivo debe tener la extensión .sql o .pck.');
    try {
      path = realpathSync(path);
    } catch (error) {
      if (!notFound(error)) throw error;
      path = join(realpathSync(dirname(path)), basename(path));
    }
    if (!sqlPath(path)) throw new ConnectionError('El destino debe ser un archivo .sql o .pck.');
    const bytes = toSqlBytes(value);
    let mode = 0o600;
    try {
      const stats = statSync(path);
      if (!stats.isFile()) throw new ConnectionError('El destino no es un archivo.');
      mode = stats.mode & 0o777;
    } catch (error) {
      if (!notFound(error)) throw error;
    }
    writeAtomic(path, bytes, mode);
    return this.approve(path, bytes);
  }

  recover(): EditorDraft | null {
    try {
      return this.readDraft(JSON.parse(readFileSync(this.recoveryPath, 'utf8')));
    } catch (error) {
      if (notFound(error)) return null;
      throw new ConnectionError('No se pudo recuperar la sesión anterior del editor.');
    }
  }

  remember(input: unknown): void {
    const json = JSON.stringify(this.readDraft(input));
    if (Buffer.byteLength(json) > maxRecoveryBytes) {
      throw new ConnectionError('La sesión supera el límite de recuperación. Guarda los archivos grandes.');
    }
    writeAtomic(this.recoveryPath, json);
  }

  saveWorkspace(path: string, input: unknown): string {
    checkWorkspacePath(path);
    const json = JSON.stringify({ version: 1, draft: this.portableDraft(input) });
    if (Buffer.byteLength(json) > maxRecoveryBytes) throw new ConnectionError('El plan de trabajo supera los 24 MiB.');
    writeAtomic(path, json);
    return basename(path);
  }

  openWorkspace(path: string): EditorDraft {
    checkWorkspacePath(path);
    const data = readFileBytes(path, maxRecoveryBytes, 'El plan de trabajo supera los 24 MiB o no es un archivo.');
    try {
      const record = asRecord(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)));
      if (record.version !== 1) throw new ConnectionError('Versión de plan no compatible.');
      return this.portableDraft(record.draft);
    } catch {
      throw new ConnectionError('El plan de trabajo es inválido o tiene una versión incompatible.');
    }
  }

  private portableDraft(input: unknown): EditorDraft {
    const draft = this.readDraft(input);
    return {
      activeId: draft.activeId,
      tabs: draft.tabs.map(({ id, text, file, suggestedName, line, column }) => ({
        id, text, line, column, suggestedName: file?.name ?? suggestedName, dirty: !!text,
      })),
    };
  }

  private approve(path: string, bytes: Buffer): SqlFile {
    const id = [...this.permissions].find(([, value]) => value === path)?.[0] ?? randomUUID();
    if ([...this.permissions.keys()].at(-1) !== id) {
      const next = new Map(this.permissions);
      next.delete(id);
      next.set(id, path);
      writeAtomic(this.approvalsPath, JSON.stringify([...next]));
      this.permissions.delete(id);
      this.permissions.set(id, path);
    }
    return { id, name: basename(path), revision: digest(bytes) };
  }

  private readFileRef(input: unknown): SqlFile {
    const file = asRecord(input);
    if (!validId(file.id) || !this.permissions.has(file.id) || typeof file.revision !== 'string'
      || !/^[a-f0-9]{64}$/.test(file.revision)) {
      throw new ConnectionError('El archivo requiere una nueva autorización. Usa Abrir o Guardar como.');
    }
    return { id: file.id, name: basename(this.permissions.get(file.id)!), revision: file.revision };
  }

  private readDraft(input: unknown): EditorDraft {
    const draft = asRecord(input);
    if (!Array.isArray(draft.tabs) || draft.tabs.length > 100) {
      throw new ConnectionError('La recuperación admite hasta 100 pestañas.');
    }
    const ids = new Set<number>();
    let bytes = 0;
    const tabs: TabDraft[] = draft.tabs.map(inputTab => {
      const value = asRecord(inputTab);
      const id = positiveInteger(value.id);
      if (ids.has(id) || typeof value.text !== 'string' || typeof value.dirty !== 'boolean') {
        throw new ConnectionError('Borrador de pestaña inválido.');
      }
      ids.add(id);
      bytes += Buffer.byteLength(value.text);
      if (bytes > maxRecoveryBytes) throw new ConnectionError('La sesión supera el límite de recuperación.');
      let file: SqlFile | undefined;
      if (value.file !== undefined) {
        try {
          file = this.readFileRef(value.file);
        } catch {
          // Preserve the SQL as a draft even if its original file permission was lost.
        }
      }
      let plsql: TabDraft['plsql'];
      if (value.plsql !== undefined) {
        try { plsql = readPlsqlTab(value.plsql); }
        catch { /* Keep the source as a plain draft if its Oracle identity is invalid. */ }
      }
      const suggestedName = safeSqlName(value.suggestedName) ? value.suggestedName : undefined;
      return { id, text: value.text, file, plsql, suggestedName, dirty: value.dirty || (value.file !== undefined && !file),
        line: positiveInteger(value.line), column: positiveInteger(value.column) };
    });
    const activeId = typeof draft.activeId === 'number' && ids.has(draft.activeId) ? draft.activeId : tabs[0]?.id ?? 0;
    return { tabs, activeId };
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object') throw new ConnectionError('Solicitud del editor inválida.');
  return value as Record<string, unknown>;
}

function positiveInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ConnectionError('Posición o identificador de pestaña inválido.');
  }
  return value;
}

function sqlPath(path: string): boolean {
  return isAbsolute(path) && sqlExtension(path);
}

function checkWorkspacePath(path: string): void {
  if (!isAbsolute(path) || extname(path).toLowerCase() !== `.${WORKSPACE_EXTENSION}`) {
    throw new ConnectionError(`Selecciona un archivo .${WORKSPACE_EXTENSION}.`);
  }
}

export function safeSqlName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 255 && !/[<>:"/\\|?*\x00-\x1f]/.test(value) && sqlExtension(value);
}

function sqlExtension(path: string): boolean {
  return EDITOR_EXTENSIONS.some(extension => `.${extension}` === extname(path).toLowerCase());
}

function readableAtApprovedPath(path: string): boolean {
  try { return realpathSync(path) === path; }
  catch (error) { if (notFound(error)) return false; throw error; }
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
}

function notFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function readSql(path: string): Buffer {
  return readFileBytes(path, maxFileBytes + 3, 'Selecciona un archivo SQL de hasta 2 MiB.');
}

function readFileBytes(path: string, maximum: number, message: string): Buffer {
  const handle = openSync(path, 'r');
  try {
    const stats = fstatSync(handle);
    if (!stats.isFile() || stats.size > maximum) throw new ConnectionError(message);
    const buffer = Buffer.allocUnsafe(stats.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(handle, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length === buffer.length) throw new ConnectionError('El archivo cambió durante la lectura. Vuelve a abrirlo.');
    return buffer.subarray(0, length);
  } finally {
    closeSync(handle);
  }
}

function toSqlBytes(input: unknown): Buffer {
  if (typeof input !== 'string' || Buffer.byteLength(input, 'utf8') > maxFileBytes) {
    throw new ConnectionError('El archivo SQL supera los 2 MiB.');
  }
  return Buffer.from(input, 'utf8');
}

function withBom(content: Buffer, previous: Buffer): Buffer {
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  return previous.subarray(0, 3).equals(bom) ? Buffer.concat([bom, content]) : content;
}

function decodeSource(bytes: Buffer, packageFile: boolean): { text: string; encoding: string } {
  const bom = bytes.subarray(0, 2).toString('hex');
  let encoding = packageFile && bom === 'fffe' ? 'utf-16le' : packageFile && bom === 'feff' ? 'utf-16be' : 'utf-8';
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    if (!packageFile || encoding !== 'utf-8' || bytes.subarray(0, 3).toString('hex') === 'efbbbf') {
      throw new ConnectionError('El archivo contiene texto con una codificación inválida.');
    }
    encoding = 'windows-1252';
    text = new TextDecoder(encoding).decode(bytes);
  }
  if (text.includes('\0')) throw new ConnectionError('Selecciona un archivo de texto SQL o PL/SQL.');
  return { text, encoding };
}

function encodePackage(value: unknown, previous: Buffer): Buffer {
  if (typeof value !== 'string' || value.includes('\0') || value.length > maxFileBytes) {
    throw new ConnectionError('El paquete debe ser texto y pesar hasta 2 MiB.');
  }
  const { encoding } = decodeSource(previous, true);
  if (encoding === 'utf-8') return withBom(toSqlBytes(value), previous);
  let bytes: Buffer;
  if (encoding === 'windows-1252') {
    const alphabet = new TextDecoder(encoding).decode(Uint8Array.from({ length: 256 }, (_, index) => index));
    const codes = new Map([...alphabet].map((character, index) => [character, index]));
    bytes = Buffer.alloc(value.length);
    for (let index = 0; index < value.length; index++) {
      const byte = codes.get(value[index]);
      if (byte === undefined) throw new ConnectionError('El texto contiene caracteres fuera de Windows-1252. Guarda una copia en UTF-8 con Guardar como.');
      bytes[index] = byte;
    }
  } else {
    bytes = Buffer.from(value, 'utf16le');
    if (encoding === 'utf-16be') bytes.swap16();
  }
  if (bytes.length > maxFileBytes) throw new ConnectionError('El paquete supera los 2 MiB.');
  return encoding === 'windows-1252' ? bytes : Buffer.concat([previous.subarray(0, 2), bytes]);
}

function writeAtomic(path: string, data: string | Buffer, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, data, { flag: 'wx', mode });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
