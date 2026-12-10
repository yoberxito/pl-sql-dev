import { readPlsqlTab } from '../plsql/ipc';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import type { EditorDraft, SqlFile, TabDraft } from '../../shared/editor';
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
    if (!sqlPath(selected)) throw new ConnectionError('Selecciona un archivo .sql.');
    const path = realpathSync(selected);
    if (!sqlPath(path)) throw new ConnectionError('El archivo seleccionado debe apuntar a un archivo .sql.');
    const bytes = readSql(path);
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new ConnectionError('El archivo SQL debe estar codificado en UTF-8.');
    }
    return { file: this.approve(path, bytes), text };
  }

  save(reference: unknown, value: unknown): SqlFile {
    const { id, revision } = this.readFileRef(reference);
    const path = this.permissions.get(id)!;
    const bytes = toSqlBytes(value);
    if (realpathSync(path) !== path) throw new ConnectionError('La ubicación cambió. Usa Guardar como.');
    const previous = readSql(path);
    if (digest(previous) !== revision) {
      throw new ConnectionError('El archivo cambió en disco. Cierra la pestaña y vuelve a abrirlo, o usa Guardar como.');
    }

    const contents = withBom(bytes, previous);
    writeAtomic(path, contents, statSync(path).mode & 0o777);
    return { id, name: basename(path), revision: digest(contents) };
  }

  saveAs(selected: string, value: unknown): SqlFile {
    let path = selected;
    if (!sqlPath(path)) throw new ConnectionError('El archivo debe tener la extensión .sql.');
    try {
      path = realpathSync(path);
    } catch (error) {
      if (!notFound(error)) throw error;
      path = join(realpathSync(dirname(path)), basename(path));
    }
    if (!sqlPath(path)) throw new ConnectionError('El destino debe ser un archivo .sql.');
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

  private approve(path: string, bytes: Buffer): SqlFile {
    let id = [...this.permissions].find(([, value]) => value === path)?.[0];
    if (!id) {
      id = randomUUID();
      const next = new Map(this.permissions).set(id, path);
      writeAtomic(this.approvalsPath, JSON.stringify([...next]));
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
      return { id, text: value.text, file, plsql, dirty: value.dirty || (value.file !== undefined && !file),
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
  return isAbsolute(path) && extname(path).toLowerCase() === '.sql';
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
  const handle = openSync(path, 'r');
  try {
    const stats = fstatSync(handle);
    if (!stats.isFile() || stats.size > maxFileBytes + 3) {
      throw new ConnectionError('Selecciona un archivo SQL de hasta 2 MiB.');
    }
    const buffer = Buffer.allocUnsafe(maxFileBytes + 4);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(handle, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length === buffer.length) throw new ConnectionError('El archivo supera los 2 MiB.');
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
