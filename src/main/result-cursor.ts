import type { OracleResultSet } from './connections/oracle-driver';
import type { ResultPage } from '../shared/execution';

export class ResultCursor<Row> {
  private pending: Row[] = [];
  private finished = false;
  private closed = false;
  private remainingRows = 50_000;
  private remainingBytes = 64 * 1024 * 1024;

  constructor(private readonly cursor: OracleResultSet<unknown[]>,
    private readonly convert: (batch: unknown[][]) => Promise<Row[]>) {}

  async read(limit: number, bytes: number, cancelled = () => false): Promise<ResultPage<Row>> {
    const rows: Row[] = [];
    while (!cancelled() && rows.length <= limit) {
      if (!this.pending.length && !this.finished) {
        const batch = await this.cursor.getRows(25);
        this.finished = batch.length < 25;
        this.pending = await this.convert(batch);
      }
      const next = this.pending[0];
      if (next === undefined || rows.length === limit) break;
      const size = Buffer.byteLength(JSON.stringify(next));
      if (!this.remainingRows || size > this.remainingBytes) return { rows, more: false, limited: true };
      if (rows.length && size > bytes) break;
      bytes -= size;
      this.remainingRows--;
      this.remainingBytes -= size;
      rows.push(this.pending.shift()!);
    }
    return { rows, more: !cancelled() && (this.pending.length > 0 || !this.finished) };
  }

  async close(): Promise<void> {
    this.pending = [];
    this.finished = true;
    if (this.closed) return;
    this.closed = true;
    await this.cursor.close().catch(() => undefined);
  }
}
