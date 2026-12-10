import { Component, ElementRef, Input, OnChanges, type SimpleChanges, computed, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgGridAngular } from 'ag-grid-angular';
import {
  AllCommunityModule, ModuleRegistry, colorSchemeDarkBlue, themeQuartz, type CellClickedEvent, type CellEditRequestEvent,
  type ColDef, type GridApi as AgApi, type GridReadyEvent, type RowSelectionOptions,
  type SuppressKeyboardEventParams,
} from 'ag-grid-community';
import type { ExportFormat } from '../../../shared/transfer';
import type { SqlCell, StatementResult } from '../../../shared/execution';
import type { CellChange, RowChange, TableGrid, TableRef, TableValue } from '../../../shared/grid';
import { decodeTsv, encodeTsv } from './tsv';

ModuleRegistry.registerModules([AllCommunityModule]);

interface DisplayRow {
  id: string;
  values: SqlCell[];
  unavailable: number[];
  deletable: boolean;
  fresh?: boolean;
}
interface Point { row: string; column: string }
const darkTheme = themeQuartz.withPart(colorSchemeDarkBlue);
const emptySelection: RowSelectionOptions = { mode: 'multiRow', checkboxes: true, headerCheckbox: true, selectAll: 'currentPage' };

@Component({
  selector: 'sql-studio-result-grid',
  standalone: true,
  imports: [AgGridAngular, FormsModule],
  templateUrl: './result-grid.component.html',
  styleUrl: './result-grid.component.css',
})
export class ResultGridComponent implements OnChanges {
  @Input() statement?: StatementResult;
  @Input() profileId?: string;
  @Input() profileLabel?: string;
  @Input() table?: TableRef;
  @Input() theme: 'dark' | 'light' = 'dark';
  @Input() executionBusy = false;

  readonly data = signal<DisplayRow[]>([]);
  readonly grid = signal<TableGrid | undefined>(undefined);
  readonly draft = signal(new Map<string, RowChange>());
  readonly status = signal('');
  readonly busy = signal(false);
  readonly chosen = signal<DisplayRow[]>([]);
  readonly changeList = computed(() => [...this.draft().entries()]);
  readonly selection = emptySelection;
  readonly exportDialog = viewChild.required<ElementRef<HTMLDialogElement>>('exportOptions');
  exportFormat: ExportFormat = 'xlsx';
  exportScope = 'visible';
  exportOwner = '';
  exportTable = '';
  readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('preview');
  readonly themeQuartz = themeQuartz;
  readonly darkTheme = darkTheme;
  private api?: AgApi<DisplayRow>;
  private anchor?: Point;
  private end?: Point;
  private baseline = new Map<string, DisplayRow>();

  readonly definitions = computed<ColDef<DisplayRow>[]>(() => {
    const table = this.grid();
    const headers = table?.columns.map(column => column.name) ?? this.statementHeaders();
    return headers.map((header, index) => ({
      colId: `field-${index}`, headerName: header, headerTooltip: table?.columns[index].oracleType,
      minWidth: 95, width: 150, sortable: true, resizable: true, filter: 'agTextColumnFilter',
      cellDataType: false, valueGetter: params => params.data?.values[index],
      valueFormatter: params => params.value === null ? 'NULL' : String(params.value ?? ''),
      comparator: table?.columns[index].type === 'number' ? compareOracleNumbers : compareCells,
      editable: params => !!params.data && this.canEdit(params.data, index),
      ...(table?.columns[index].type === 'clob'
        ? { cellEditor: 'agLargeTextCellEditor', cellEditorPopup: true, cellEditorParams: { maxLength: 8192, rows: 6, cols: 43 } }
        : {}),
      suppressKeyboardEvent: params => this.keyboard(params),
      cellClassRules: {
        'staged-cell': ({ data }) => {
          const change = data && this.draft().get(data.id);
          return !!change && change.action !== 'delete' && change.values.some(item => item.column === index);
        },
        'deleted-row': ({ data }) => !!data && this.draft().get(data.id)?.action === 'delete',
        'selected-cell': ({ data, column }) => !!data && this.inRange(data.id, column.getColId()),
      },
    }));
  });

  private readonly statementHeaders = signal<string[]>([]);
  readonly getRowId = ({ data }: { data: DisplayRow }) => data.id;

  ngOnChanges(changes: SimpleChanges): void {
    if (this.table && this.profileId) {
      if (!this.grid() && !this.busy() && (changes['table'] || changes['profileId'] || changes['executionBusy'])) void this.open(this.table);
    } else if (changes['statement'] && this.statement) {
      this.statementHeaders.set(this.statement.columns ?? []);
      this.grid.set(this.statement.grid);
      this.resetRows(this.statement.grid?.rows ?? (this.statement.rows ?? []).map((values, index) =>
        ({ id: `query-${index}`, values, unavailable: [], deletable: false })));
    }
  }

  onReady(event: GridReadyEvent<DisplayRow>): void {
    this.api = event.api;
  }

  selectionChanged(): void {
    this.chosen.set(this.api?.getSelectedRows() ?? []);
  }

  clickCell(event: CellClickedEvent<DisplayRow>): void {
    if (!event.data || columnIndex(event.column.getColId()) < 0) return;
    const point = { row: event.data.id, column: event.column.getColId() };
    if ((event.event as MouseEvent | undefined)?.shiftKey && this.anchor) this.end = point;
    else {
      this.anchor = point;
      this.end = undefined;
    }
    this.api?.refreshCells({ force: true });
  }

  edit(event: CellEditRequestEvent<DisplayRow>): void {
    if (!event.data) return;
    const index = columnIndex(event.column.getColId());
    this.stage([{ row: event.data, column: index, value: event.newValue === '\\N' || event.newValue === null
      ? null : String(event.newValue ?? '') }]);
  }

  async open(ref = this.statement?.table ?? this.table, snapshotId?: string): Promise<void> {
    const api = window.sqlStudio?.grid;
    if (!api || !this.profileId || !ref || this.busy() || this.executionBusy) return;
    this.busy.set(true);
    this.status.set('');
    try {
      const result = snapshotId ? await api.refresh(snapshotId) : await api.open(this.profileId, ref);
      if (!result.ok) { this.status.set(result.message); return; }
      this.grid.set(result.value);
      this.resetRows(result.value.rows);
    } catch {
      this.status.set('No se pudo abrir la tabla para edición.');
    } finally {
      this.busy.set(false);
    }
  }

  refresh(): void {
    const grid = this.grid();
    if (!grid) return;
    if (this.draft().size && !window.confirm('¿Descartar los cambios sin aplicar y recargar la tabla?')) return;
    void this.open({ owner: grid.owner, name: grid.name }, this.statement?.grid ? grid.id : undefined);
  }

  add(): void {
    const grid = this.grid();
    if (!grid || this.busy() || this.executionBusy) return;
    if (this.data().filter(row => row.fresh).length >= 100) {
      this.status.set('Agrega hasta 100 filas por lote.');
      return;
    }
    const row: DisplayRow = {
      id: crypto.randomUUID(), values: grid.columns.map(() => null), unavailable: [], deletable: true, fresh: true,
    };
    this.data.update(rows => [row, ...rows]);
    this.status.set('Completa al menos una columna para agregar la fila.');
  }

  deleteSelection(): void {
    if (!this.grid() || this.busy() || this.executionBusy) return;
    const selection = this.chosen();
    if (!selection.length || selection.some(row => !row.deletable)) {
      this.status.set('Selecciona filas cuyos valores se puedan verificar para eliminarlas.');
      return;
    }
    const pending = new Map(this.draft());
    for (const row of selection) {
      if (row.fresh) pending.delete(row.id);
      else pending.set(row.id, { action: 'delete', row: row.id });
    }
    if (pending.size > 100) { this.status.set('El lote admite hasta 100 filas.'); return; }
    this.data.update(rows => rows.filter(row => !row.fresh || !selection.some(selected => selected.id === row.id)));
    this.draft.set(pending);
    this.api?.deselectAll();
    this.api?.refreshCells({ force: true });
  }

  discard(): void {
    const table = this.grid();
    if (table) this.resetRows(table.rows);
    this.status.set('');
  }

  showPreview(): void {
    this.api?.stopEditing();
    if (this.draft().size && !this.busy() && !this.executionBusy) this.dialog().nativeElement.showModal();
  }

  async apply(): Promise<void> {
    const api = window.sqlStudio?.grid;
    const grid = this.grid();
    if (!api || !grid || this.busy() || this.executionBusy || !this.draft().size) return;
    this.dialog().nativeElement.close();
    this.busy.set(true);
    this.status.set('');
    let applied = 0;
    try {
      const result = await api.apply(grid.id, [...this.draft().values()], true);
      if (!result.ok) { this.status.set(result.message); return; }
      applied = result.value;
      this.resetRows([]);
    } catch {
      this.status.set('No se pudo comprobar el resultado del lote. Revisa la transacción.');
    } finally {
      this.busy.set(false);
    }
    if (applied) {
      await this.open({ owner: grid.owner, name: grid.name }, this.statement?.grid ? grid.id : undefined);
      const refreshError = this.status();
      this.status.set(`${applied === 1 ? '1 cambio aplicado' : `${applied} cambios aplicados`}. Usa COMMIT o ROLLBACK en la sesión de esta tabla.${refreshError ? ' ' + refreshError : ''}`);
    }
  }

  showExport(): void {
    this.api?.stopEditing();
    if (this.draft().size) {
      this.status.set('Aplica o descarta los cambios antes de exportar.');
      return;
    }
    const ref = this.grid() ?? this.statement?.table;
    this.exportOwner = ref?.owner ?? '';
    this.exportTable = ref?.name ?? 'RESULTADOS';
    this.exportScope = this.chosen().length ? 'selected' : 'visible';
    this.exportDialog().nativeElement.showModal();
  }

  async saveExport(): Promise<void> {
    const api = window.sqlStudio?.transfer;
    if (!api || this.busy()) return;
    const sql = this.exportFormat === 'insert' || this.exportFormat === 'create';
    const columns = this.displayedColumns();
    const grid = this.grid();
    const selection = this.chosen().filter(row => !row.fresh);
    const displayed = this.displayedRows().filter(row => !row.fresh);
    const rows = this.exportScope === 'selected'
      ? [...displayed.filter(row => selection.some(item => item.id === row.id)),
        ...selection.filter(row => !displayed.some(item => item.id === row.id))]
      : displayed;
    if (this.exportFormat === 'insert' && rows.some(row => columns.some(index => row.unavailable.includes(index)))) {
      this.status.set('El INSERT requiere valores completos. Quita las filas con valores truncados o no verificables.');
      return;
    }
    this.busy.set(true);
    this.status.set('');
    try {
      const result = await api.save({
        format: this.exportFormat,
        table: sql ? { owner: this.exportOwner.trim() || undefined, name: this.exportTable.trim() } : undefined,
        columns: columns.map(index => ({
          name: grid?.columns[index]?.name ?? this.statementHeaders()[index],
          type: grid?.columns[index]?.type,
        })),
        rows: rows.map(row => columns.map(index => row.values[index] ?? null)),
      });
      if (!result.ok) this.status.set(result.message);
      else if (result.value) {
        this.exportDialog().nativeElement.close();
        this.status.set('Exportación guardada.');
      }
    } catch {
      this.status.set('No se pudo generar el archivo de exportación.');
    } finally {
      this.busy.set(false);
    }
  }

  async copy(): Promise<void> {
    const api = window.sqlStudio?.grid;
    if (!api || !this.api) return;
    const displayed = this.displayedRows();
    const columns = this.displayedColumns();
    const range = this.range();
    const selection = this.chosen();
    let rows: SqlCell[][];
    if (range) rows = range.rows.map(row => range.columns.map(index => row.values[index] ?? null));
    else if (selection.length) rows = displayed.filter(row => selection.some(item => item.id === row.id))
      .map(row => columns.map(index => row.values[index] ?? null));
    else {
      const focused = this.api.getFocusedCell();
      const row = focused ? this.api.getDisplayedRowAtIndex(focused.rowIndex)?.data
        : displayed.find(item => item.id === this.anchor?.row);
      const column = columnIndex(focused?.column.getColId() ?? this.anchor?.column ?? '');
      rows = row && column >= 0 ? [[row.values[column] ?? null]] : [];
    }
    if (!rows.length) { this.status.set('Selecciona filas o celdas para copiar.'); return; }
    try {
      const result = await api.writeClipboard(encodeTsv(rows));
      this.status.set(result.ok ? 'Datos copiados como texto tabulado.' : result.message);
    } catch {
      this.status.set('No se pudo escribir en el portapapeles.');
    }
  }

  async paste(): Promise<void> {
    const api = window.sqlStudio?.grid;
    const ag = this.api;
    const focused = ag?.getFocusedCell();
    if (!api || !ag || !this.grid() || (!focused && !this.anchor) || this.busy() || this.executionBusy) {
      this.status.set('Enfoca una celda editable antes de pegar.');
      return;
    }
    const rows = this.displayedRows();
    const columns = this.displayedColumns();
    const firstRow = focused?.rowIndex ?? rows.findIndex(row => row.id === this.anchor?.row);
    const offset = columns.indexOf(columnIndex(focused?.column.getColId() ?? this.anchor?.column ?? ''));
    try {
      const result = await api.readClipboard();
      if (!result.ok) throw new Error(result.message);
      if (!result.value) return;
      const values = decodeTsv(result.value);
      const targets = values.flatMap((row, y) => row.map((value, x) => {
        const target = rows[firstRow + y];
        const column = columns[offset + x];
        if (firstRow < 0 || offset < 0 || !target || column === undefined || !this.canEdit(target, column)) {
          throw new Error('El bloque supera la grilla o contiene celdas de solo lectura. Agrega filas si hace falta.');
        }
        return { row: target, column, value };
      }));
      this.stage(targets);
    } catch (error) {
      this.status.set(error instanceof Error ? error.message : 'No se pudo pegar el bloque.');
    }
  }

  previous(row: string, column: number): string {
    const value = this.baseline.get(row)?.values[column];
    return value === undefined ? '—' : value === null ? 'NULL' : String(value);
  }

  shown(value: TableValue): string {
    return value === null ? 'NULL' : value;
  }

  private keyboard(params: SuppressKeyboardEventParams<DisplayRow>): boolean {
    if (params.editing || !(params.event.ctrlKey || params.event.metaKey)) return false;
    const key = params.event.key.toLowerCase();
    if (key !== 'c' && key !== 'v') return false;
    params.event.preventDefault();
    if (key === 'c') void this.copy();
    else void this.paste();
    return true;
  }

  private canEdit(row: DisplayRow, index: number): boolean {
    const column = this.grid()?.columns[index];
    return !!column?.writable && (row.fresh || !column.key) && !row.unavailable.includes(index)
      && this.draft().get(row.id)?.action !== 'delete' && !this.busy() && !this.executionBusy;
  }

  private stage(edits: Array<{ row: DisplayRow; column: number; value: TableValue }>): void {
    const next = new Map(this.draft());
    const data = new Map(this.data().map(row => [row.id, row]));
    for (const edit of edits) {
      const row = data.get(edit.row.id);
      if (!row || !this.canEdit(row, edit.column)) return;
      const change = next.get(row.id);
      const fields = new Map<number, CellChange>(change && change.action !== 'delete'
        ? change.values.map(value => [value.column, value]) : []);
      if (!row.fresh && this.baseline.get(row.id)?.values[edit.column] === edit.value) fields.delete(edit.column);
      else fields.set(edit.column, { column: edit.column, value: edit.value });
      if (!fields.size) next.delete(row.id);
      else next.set(row.id, row.fresh ? { action: 'insert', values: [...fields.values()] }
        : { action: 'update', row: row.id, values: [...fields.values()] });
      const values = [...row.values];
      values[edit.column] = edit.value;
      data.set(row.id, { ...row, values });
    }
    if (next.size > 100) { this.status.set('El lote admite hasta 100 filas.'); return; }
    this.draft.set(next);
    this.data.set([...data.values()]);
    this.api?.refreshCells({ force: true });
    this.status.set('');
  }

  private resetRows(rows: DisplayRow[]): void {
    this.anchor = this.end = undefined;
    this.baseline = new Map(rows.map(row => [row.id, row]));
    this.draft.set(new Map());
    this.chosen.set([]);
    this.api?.deselectAll();
    this.data.set(rows);
  }

  private displayedRows(): DisplayRow[] {
    return this.api ? Array.from({ length: this.api.getDisplayedRowCount() }, (_, index) =>
      this.api?.getDisplayedRowAtIndex(index)?.data).filter((row): row is DisplayRow => !!row) : [];
  }

  private displayedColumns(): number[] {
    return this.api?.getAllDisplayedColumns().map(column => columnIndex(column.getColId())).filter(index => index >= 0) ?? [];
  }

  private range(): { rows: DisplayRow[]; columns: number[] } | undefined {
    if (!this.anchor || !this.end) return undefined;
    const rows = this.displayedRows();
    const columns = this.displayedColumns();
    const a = rows.findIndex(row => row.id === this.anchor?.row);
    const b = rows.findIndex(row => row.id === this.end?.row);
    const x = columns.indexOf(columnIndex(this.anchor.column));
    const y = columns.indexOf(columnIndex(this.end.column));
    if (Math.min(a, b, x, y) < 0) return undefined;
    return { rows: rows.slice(Math.min(a, b), Math.max(a, b) + 1), columns: columns.slice(Math.min(x, y), Math.max(x, y) + 1) };
  }

  private inRange(row: string, column: string): boolean {
    const range = this.range();
    return !!range?.rows.some(item => item.id === row) && range.columns.includes(columnIndex(column));
  }
}

function columnIndex(id: string): number {
  return id.startsWith('field-') ? Number(id.slice(6)) : -1;
}

function compareCells(left: SqlCell | undefined, right: SqlCell | undefined): number {
  if (left == null || right == null) return left == null ? (right == null ? 0 : -1) : 1;
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  return String(left).localeCompare(String(right), undefined, { numeric: true });
}

function compareOracleNumbers(left: SqlCell | undefined, right: SqlCell | undefined): number {
  const key = (value: SqlCell | undefined) => {
    if (value == null) return undefined;
    const [mantissa, power] = String(value).toUpperCase().replace(/^[+-]/, '').split('E');
    const [whole, fraction = ''] = mantissa.split('.');
    const digits = whole + fraction;
    const first = digits.search(/[1-9]/);
    if (first === -1) return { sign: 0, exponent: 0, digits: '' };
    return { sign: String(value).startsWith('-') ? -1 : 1,
      exponent: Number(power ?? 0) + whole.length - first, digits: digits.slice(first).replace(/0+$/, '') };
  };
  const a = key(left);
  const b = key(right);
  if (!a || !b) return compareCells(left, right);
  if (a.sign !== b.sign) return a.sign - b.sign;
  const width = Math.max(a.digits.length, b.digits.length);
  return a.sign * (a.exponent - b.exponent || a.digits.padEnd(width, '0').localeCompare(b.digits.padEnd(width, '0')));
}
