import { DatabaseSync } from 'node:sqlite';
import { closeSync, openSync } from 'node:fs';
import { ConnectionError } from '../connections/validation';
import type { CatalogPage } from '../../shared/catalog';
import type { Favorite, HistoryEntry } from '../../shared/tools';

const pageSize = 30;
export const storedSqlLimit = 64 * 1024;

export class QueryLibrary {
  private database?: DatabaseSync;
  constructor(private readonly path: string) {}

  record(entry: Omit<HistoryEntry, 'id' | 'date'>): void {
    if (Buffer.byteLength(entry.sql) > storedSqlLimit) throw new ConnectionError('La consulta supera los 64 KiB del historial.');
    const database = this.open();
    database.exec('BEGIN');
    try {
      database.prepare('INSERT INTO history (profile, sql, date, elapsedMs, status) VALUES (?, ?, ?, ?, ?)')
        .run(entry.profile, entry.sql, Date.now(), entry.elapsedMs, entry.status);
      database.exec('DELETE FROM history WHERE id IN (SELECT id FROM history ORDER BY id DESC LIMIT -1 OFFSET 500)');
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  history(text: string, offset: number): CatalogPage<HistoryEntry> {
    const rows = this.open().prepare(`SELECT * FROM history WHERE instr(lower(sql), lower(?)) > 0 OR ? = ''
      ORDER BY id DESC LIMIT ? OFFSET ?`).all(text, text, pageSize + 1, offset);
    return page(rows as unknown as HistoryEntry[], offset);
  }

  clearHistory(): void {
    this.open().exec('DELETE FROM history');
  }

  favorites(text: string, offset: number): CatalogPage<Favorite> {
    const rows = this.open().prepare(`SELECT * FROM favorite WHERE instr(lower(name), lower(?)) > 0
      OR instr(lower(sql), lower(?)) > 0 OR ? = '' ORDER BY name COLLATE NOCASE, id LIMIT ? OFFSET ?`)
      .all(text, text, text, pageSize + 1, offset);
    return page(rows as unknown as Favorite[], offset);
  }

  saveFavorite(id: number | null, name: string, sql: string): Favorite {
    const database = this.open();
    const row = id === null
      ? database.prepare(`INSERT INTO favorite (name, sql) SELECT ?, ? WHERE (SELECT COUNT(*) FROM favorite) < 200
          RETURNING id, name, sql`).get(name, sql)
      : database.prepare('UPDATE favorite SET name=?, sql=? WHERE id=? RETURNING id, name, sql').get(name, sql, id);
    if (!row) throw new ConnectionError(id === null ? 'Se alcanzó el límite de 200 favoritos.' : 'El favorito ya no existe.');
    return row as unknown as Favorite;
  }

  removeFavorite(id: number): void {
    this.open().prepare('DELETE FROM favorite WHERE id=?').run(id);
  }

  close(): void {
    this.database?.close();
    this.database = undefined;
  }

  private open(): DatabaseSync {
    if (this.database) return this.database;
    closeSync(openSync(this.path, 'a', 0o600));
    const database = new DatabaseSync(this.path);
    try {
      database.exec(`
        PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS history (
          id INTEGER PRIMARY KEY, profile TEXT NOT NULL, sql TEXT NOT NULL,
          date INTEGER NOT NULL, elapsedMs INTEGER NOT NULL, status TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS favorite (id INTEGER PRIMARY KEY, name TEXT NOT NULL, sql TEXT NOT NULL);
      `);
      this.database = database;
      return database;
    } catch (error) {
      database.close();
      throw error;
    }
  }
}

function page<T>(rows: T[], offset: number): CatalogPage<T> {
  return { items: rows.slice(0, pageSize), nextOffset: rows.length > pageSize ? offset + pageSize : null };
}
