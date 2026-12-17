import { Component, ElementRef, Input, type OnChanges, type OnDestroy, type SimpleChanges, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgGridAngular } from 'ag-grid-angular';
import { LucideAngularModule } from 'lucide-angular';
import {
  AllCommunityModule, ModuleRegistry, colorSchemeDarkBlue, themeQuartz, type CellClickedEvent, type CellEditRequestEvent,
  type ColDef, type GridApi as AgApi, type GridReadyEvent, type RowSelectionOptions,
  type SuppressKeyboardEventParams,
} from 'ag-grid-community';
import type { ExportFormat } from '../../../shared/transfer';
import type { SqlCell, StatementResult } from '../../../shared/execution';
import { MAX_GRID_CHANGES, type CellChange, type RowChange, type TableGrid, type TableRef, type TableValue } from '../../../shared/grid';
import { decodeTsv, encodeTsv, pastedValue } from './tsv';
import { ExecutionActivity } from '../execution/execution-activity';

ModuleRegistry.registerModules([AllCommunityModule]);

interface DisplayRow {
  id: string;
  values: SqlCell[];
  unavailable: number[];
  deletable: boolean;
  fresh?: boolean;
}
interface Point { row: string; column: string }
interface GridEdit { row: DisplayRow; column: number; value: TableValue }
const darkTheme = themeQuartz.withPart(colorSchemeDarkBlue);
const emptySelection: RowSelectionOptions = { mode: 'multiRow', checkboxes: true, headerCheckbox: true, selectAll: 'currentPage' };

@Component({
  selector: 'sql-studio-result-grid',
  standalone: true,
  imports: [AgGridAngular, FormsModule, LucideAngularModule],
  templateUrl: './result-grid.component.html',
  styleUrl: './result-grid.component.css',
})
export class ResultGridComponent implements OnChanges, OnDestroy {
  @Input() statement?: StatementResult;
  @Input() profileId?: string;
  @Input() profileLabel?: string;
  @Input() production = false;
  @Input() table?: TableRef;
  @Input() theme: 'dark' | 'light' = 'dark';
  @Input() executionBusy = false;

  readonly data = signal<DisplayRow[]>([]);
  readonly grid = signal<TableGrid | undefined>(undefined);
  readonly draft = signal(new Map<string, RowChange>());
  readonly status = signal('');
  readonly busy = signal(false);
  readonly unlocked = signal(false);
  readonly needsRefresh = signal(false);
  readonly commitPreview = signal(false);
  readonly chosen = signal<DisplayRow[]>([]);
  readonly changeList = computed(() => [...this.draft().entries()]);
  readonly pageSizes = [10, 20, 50, 100];
  readonly pageSize = signal<number | null>(20);
  readonly moreRows = signal(false);
  readonly loadStopped = signal(false);
  readonly selection = emptySelection;
  readonly exportDialog = viewChild.required<ElementRef<HTMLDialogElement>>('exportOptions');
  exportFormat: ExportFormat = 'xlsx';
  exportScope = 'visible';
  exportOwner = '';
  exportTable = '';
  readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('preview');
  readonly themeQuartz = themeQuartz;
  readonly darkTheme = darkTheme;
  private readonly activity = inject(ExecutionActivity);
  private api?: AgApi<DisplayRow>;
  private anchor?: Point;
  private end?: Point;
  private baseline = new Map<string, DisplayRow>();
  private destroyed = false;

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
      this.unlocked.set(false);
      this.needsRefresh.set(false);
      this.statementHeaders.set(this.statement.columns ?? []);
      this.grid.set(this.statement.grid);
      this.moreRows.set(!!(this.statement.grid?.truncated ?? this.statement.truncated));
      this.loadStopped.set(false);
      this.resetRows(this.statement.grid?.rows ?? (this.statement.rows ?? []).map((values, index) =>
        ({ id: `query-${index}`, values, unavailable: [], deletable: false })));
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    const api = window.sqlStudio;
    const grid = this.grid();
    const cursor = this.statement?.cursorId;
    if (grid?.streaming) {
      grid.streaming = false;
      void api?.grid.closeResults(grid.id).catch(() => undefined);
    }
    if (cursor && this.statement) {
      this.statement.cursorId = undefined;
      void api?.execution.closeResults(cursor).catch(() => undefined);
    }
  }

  setPageSize(size: number | null): void {
    this.pageSize.set(size);
    if (size === null && (this.grid() || this.statement?.cursorId)) void this.loadMore();
  }

  onScrollEnd(): void {
    const last = this.api?.getLastDisplayedRowIndex() ?? -1;
    const count = this.api?.getDisplayedRowCount() ?? 0;
    if (last >= 0 && last >= count - 10 && (this.statement?.cursorId || this.grid()?.streaming)) void this.loadMore();
  }

  async loadMore(): Promise<void> {
    const api = window.sqlStudio;
    const grid = this.grid();
    const statement = this.statement;
    if (!api || this.pageSize() !== null || !this.moreRows() || this.loadStopped() || this.busy() || this.executionBusy) return;
    if (grid && !grid.streaming) {
      if (this.draft().size || this.data().some(row => row.fresh)) {
        this.status.set('Aplica o descarta los cambios de la grilla antes de ampliar la consulta.');
        return;
      }
      if (statement?.grid && !window.confirm('Se volverá a ejecutar el FOR UPDATE sin el límite de vista previa. Oracle puede bloquear todas las filas que coincidan. ¿Continuar?')) {
        this.pageSize.set(20);
        return;
      }
    }
    const activity = this.activity.start('Cargar más filas');
    let succeeded = false;
    this.busy.set(true);
    this.status.set('');
    try {
      if (grid && !grid.streaming) {
        const result = await api.grid.expand(grid.id, !!statement?.grid);
        if (!result.ok) throw new Error(result.message);
        succeeded = true;
        if (this.destroyed || this.grid() !== grid) {
          if (result.value.streaming) await api.grid.closeResults(result.value.id);
          return;
        }
        this.grid.set(result.value);
        if (statement?.grid) statement.grid = result.value;
        this.moreRows.set(result.value.truncated);
        this.resetRows(result.value.rows);
      } else if (grid) {
        const result = await api.grid.more(grid.id);
        if (!result.ok) throw new Error(result.message);
        succeeded = true;
        if (this.destroyed || this.grid() !== grid) return;
        const { rows, more, limited } = result.value;
        grid.rows = [...grid.rows, ...rows];
        grid.streaming = more;
        grid.truncated = more || !!limited;
        for (const row of rows) this.baseline.set(row.id, row);
        this.data.update(current => [...current, ...rows]);
        this.showLoadProgress(more, limited);
      } else if (statement?.cursorId) {
        const result = await api.execution.more(statement.cursorId);
        if (!result.ok) throw new Error(result.message);
        succeeded = true;
        if (this.destroyed || this.statement !== statement) return;
        const { rows, more, limited } = result.value;
        const previous = statement.rows ?? [];
        statement.rows = [...previous, ...rows];
        statement.truncated = more || !!limited;
        if (!more) statement.cursorId = undefined;
        this.data.update(current => [...current, ...rows.map((values, index) =>
          ({ id: `query-${previous.length + index}`, values, unavailable: [], deletable: false }))]);
        this.showLoadProgress(more, limited);
      } else {
        throw new Error('Vuelve a ejecutar la consulta para continuar cargando filas.');
      }
    } catch (error) {
      this.loadStopped.set(true);
      this.status.set(error instanceof Error ? error.message : 'No se pudieron cargar más filas.');
    } finally {
      activity.finish(succeeded ? 'ok' : 'error');
      this.busy.set(false);
    }
  }

  private showLoadProgress(more: boolean, limited?: boolean): void {
    this.moreRows.set(more || !!limited);
    if (limited) {
      this.loadStopped.set(true);
      this.status.set('Se alcanzó el límite de 50.000 filas o 64 MiB por resultado. Acota la consulta para ver las filas restantes.');
    }
  }

  onReady(event: GridReadyEvent<DisplayRow>): void {
    this.api = event.api;
  }

  selectionChanged(): void {
    this.chosen.set(this.api?.getSelectedRows() ?? []);
  }

  pasteFromRowSelection(event: KeyboardEvent): void {
    if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'v'
      || !(event.target instanceof HTMLElement) || !event.target.closest('.ag-row input[type="checkbox"]')) return;
    event.preventDefault();
    if (this.api?.getSelectedRows().length !== 1) {
      this.status.set('Selecciona una sola fila para indicar dónde empieza el bloque.');
      return;
    }
    void this.paste();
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

  async open(ref = this.statement?.table ?? this.table, snapshotId?: string, showActivity = true): Promise<void> {
    const api = window.sqlStudio?.grid;
    if (!api || !this.profileId || !ref || this.busy() || this.executionBusy) return;
    const activity = showActivity ? this.activity.start(`Consultar ${ref.name}`) : undefined;
    let succeeded = false;
    this.busy.set(true);
    this.status.set('');
    try {
      const result = snapshotId ? await api.refresh(snapshotId) : await api.open(this.profileId, ref);
      if (!result.ok) { this.status.set(result.message); return; }
      this.grid.set(result.value);
      this.moreRows.set(result.value.truncated);
      this.loadStopped.set(false);
      this.needsRefresh.set(false);
      this.resetRows(result.value.rows);
      succeeded = true;
    } catch {
      this.status.set('No se pudo abrir la tabla para edición.');
    } finally {
      activity?.finish(succeeded ? 'ok' : 'error');
      this.busy.set(false);
    }
  }

  refresh(): void {
    const grid = this.grid();
    if (!grid) return;
    if (this.draft().size && !window.confirm('¿Descartar los cambios sin aplicar y recargar la tabla?')) return;
    void this.open({ owner: grid.owner, name: grid.name }, this.statement?.grid ? grid.id : undefined);
  }

  toggleEditing(): void {
    if (this.busy() || this.executionBusy || this.needsRefresh()) return;
    this.api?.stopEditing();
    this.unlocked.update(value => !value);
    this.api?.refreshCells({ force: true });
    this.status.set(this.unlocked() ? 'Edición habilitada.' : 'Edición bloqueada. Los cambios pendientes se conservan.');
  }

  async transaction(action: 'commit' | 'rollback'): Promise<void> {
    const api = window.sqlStudio?.execution;
    const profile = this.profileId;
    const grid = this.grid();
    if (!api || !profile || !grid || this.busy() || this.executionBusy) return;
    this.api?.stopEditing();
    if (action === 'commit' && this.draft().size) {
      if (this.unlocked()) this.showPreview(true);
      else this.status.set('Desbloquea la edición para revisar y confirmar los cambios pendientes.');
      return;
    }
    const confirmed = action === 'commit' && this.production;
    if (confirmed && !window.confirm(`¿Confirmar los cambios pendientes en ${this.profileLabel ?? 'PRODUCCIÓN'}?`)) return;
    if (action === 'rollback' && !window.confirm('¿Revertir todos los cambios pendientes de esta sesión y descartar los cambios de la grilla?')) return;
    this.busy.set(true);
    this.status.set('');
    const name = action.toUpperCase();
    const activity = this.activity.start(name);
    let succeeded = false;
    try {
      if (grid.streaming) {
        await window.sqlStudio?.grid.closeResults(grid.id);
        grid.streaming = false;
      }
      const result = await api.transaction(profile, action, confirmed);
      if (!result.ok || result.value.status !== 'ok') {
        this.status.set((result.ok ? result.value.message : result.message) ?? `No se pudo completar ${name}.`);
        return;
      }
      this.resetAfterTransaction(`${name} completado en ${this.profileLabel ?? 'la sesión actual'}. Pulsa Actualizar para volver a consultar.`);
      succeeded = true;
    } catch {
      this.status.set(`No se pudo comprobar el resultado de ${name}.`);
    } finally {
      activity.finish(succeeded ? 'ok' : 'error');
      this.busy.set(false);
    }
  }

  add(): void {
    const grid = this.grid();
    if (!grid || !this.unlocked() || this.busy() || this.executionBusy) return;
    if (this.data().filter(row => row.fresh).length >= MAX_GRID_CHANGES) {
      this.status.set(`Agrega hasta ${MAX_GRID_CHANGES} filas por lote.`);
      return;
    }
    const row = this.newRow(grid);
    this.data.update(rows => [row, ...rows]);
    this.api?.deselectAll();
    this.api?.clearFocusedCell();
    this.anchor = { row: row.id, column: `field-${this.displayedColumns()[0] ?? 0}` };
    this.end = undefined;
    this.status.set('Completa la nueva fila o pega un bloque desde Excel.');
  }

  deleteSelection(): void {
    if (!this.grid() || !this.unlocked() || this.busy() || this.executionBusy) return;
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
    if (pending.size > MAX_GRID_CHANGES) { this.status.set(`El lote admite hasta ${MAX_GRID_CHANGES} filas.`); return; }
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

  showPreview(commit = false): void {
    this.api?.stopEditing();
    if (this.draft().size && this.unlocked() && !this.busy() && !this.executionBusy) {
      this.commitPreview.set(commit);
      this.dialog().nativeElement.showModal();
    }
  }

  async apply(): Promise<void> {
    const api = window.sqlStudio?.grid;
    const grid = this.grid();
    if (!api || !grid || !this.unlocked() || this.busy() || this.executionBusy || !this.draft().size) return;
    const commit = this.commitPreview();
    const changes = [...this.draft().values()];
    const activity = this.activity.start(commit ? 'Aplicar cambios y hacer COMMIT' : 'Aplicar cambios');
    let succeeded = false;
    this.dialog().nativeElement.close();
    this.busy.set(true);
    this.status.set('');
    let applied = 0;
    try {
      if (commit) {
        const result = await api.applyAndCommit(grid.id, changes, true);
        grid.streaming = false;
        if (!result.ok) { this.status.set(result.message); return; }
        const { applied, commitError } = result.value;
        succeeded = !commitError;
        this.resetAfterTransaction(commitError
          ? `Se ejecutó el lote. No se pudo confirmar el resultado del COMMIT. ${commitError} Verifica el resultado antes de pegar de nuevo.`
          : `${applied} ${applied === 1 ? 'cambio aplicado y confirmado' : 'cambios aplicados y confirmados'}. Pulsa Actualizar para volver a consultar.`);
        return;
      }
      const result = await api.apply(grid.id, changes, true);
      grid.streaming = false;
      if (!result.ok) { this.status.set(result.message); return; }
      applied = result.value;
      this.resetRows([]);
      succeeded = true;
    } catch {
      if (commit) this.resetAfterTransaction('No se pudo comprobar el resultado del COMMIT. Verifica la transacción antes de pegar de nuevo.');
      else this.status.set('No se pudo comprobar el resultado del lote. Revisa la transacción.');
    } finally {
      if (!applied) activity.finish(succeeded ? 'ok' : 'error');
      this.busy.set(false);
    }
    if (applied) {
      try {
        await this.open({ owner: grid.owner, name: grid.name }, this.statement?.grid ? grid.id : undefined, false);
        const refreshError = this.status();
        this.status.set(`${applied === 1 ? '1 cambio aplicado' : `${applied} cambios aplicados`}. Usa COMMIT o ROLLBACK en la sesión de esta tabla.${refreshError ? ' ' + refreshError : ''}`);
      } finally {
        activity.finish('ok');
      }
    }
  }

  private resetAfterTransaction(message: string): void {
    this.unlocked.set(false);
    this.needsRefresh.set(true);
    this.moreRows.set(false);
    this.resetRows([]);
    this.status.set(message);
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

  async paste(fromKeyboard = false): Promise<void> {
    const api = window.sqlStudio?.grid;
    const ag = this.api;
    const grid = this.grid();
    if (!api || !ag || !grid || this.busy() || this.executionBusy) return;
    if (!this.unlocked()) { this.status.set('Desbloquea la edición con el candado antes de pegar.'); return; }
    const source = this.data();
    const rows = this.displayedRows();
    const columns = this.displayedColumns();
    const focused = ag.getFocusedCell();
    const focusedColumn = columnIndex(focused?.column.getColId() ?? '');
    const focusedRow = focused && columns.includes(focusedColumn) ? ag.getDisplayedRowAtIndex(focused.rowIndex)?.data : undefined;
    const focusedPoint = focusedRow && { row: focusedRow.id, column: `field-${focusedColumn}` };
    const selected = ag.getSelectedRows();
    if (!fromKeyboard && selected.length > 1) {
      this.status.set('Selecciona una sola fila para indicar dónde empieza el bloque.');
      return;
    }
    const destination = !fromKeyboard && selected.length === 1
      ? { row: selected[0].id, column: `field-${columns[0]}` }
      : focusedPoint ?? this.anchor;
    const firstRow = rows.findIndex(row => row.id === destination?.row);
    const offset = columns.indexOf(columnIndex(destination?.column ?? ''));
    if (firstRow < 0 || offset < 0) {
      this.status.set('Selecciona una fila visible o haz clic en la primera celda de destino.');
      return;
    }
    try {
      const result = await api.readClipboard();
      if (!result.ok) throw new Error(result.message);
      if (this.grid() !== grid || this.data() !== source || !this.unlocked() || this.busy() || this.executionBusy) return;
      if (!result.value) { this.status.set('El portapapeles está vacío.'); return; }
      const values = decodeTsv(result.value);
      const available = columns.length - offset;
      const width = Math.max(...values.map(row => row.length));
      if (width > available) {
        this.status.set(`Excel trae ${width} columnas y desde esa celda caben ${available}. Elige otra celda o copia menos columnas.`);
        return;
      }
      const start = rows[firstRow];
      let targets = rows.slice(firstRow);
      if (start.fresh) {
        const existing = targets.findIndex(row => !row.fresh);
        if (existing >= 0) targets.splice(existing);
      } else {
        targets = targets.filter(row => !row.fresh);
      }
      targets = targets.slice(0, values.length);
      const missing = values.length - targets.length;
      if (missing && !start.fresh && grid.truncated) {
        this.status.set('La consulta tiene filas sin mostrar. Acota la consulta para pegar todo el bloque o usa Agregar fila para insertar por separado.');
        return;
      }
      if (source.filter(row => row.fresh).length + missing > MAX_GRID_CHANGES) {
        this.status.set(`El lote admite hasta ${MAX_GRID_CHANGES} filas. Copia un bloque más pequeño.`);
        return;
      }
      const additions = Array.from({ length: missing }, () => this.newRow(grid));
      const protectedColumns = new Set<string>();
      const edits: GridEdit[] = [];
      const destinationRows = [...targets, ...additions];
      values.forEach((row, y) => row.forEach((value, x) => {
        const column = columns[offset + x];
        const target = destinationRows[y];
        if (this.canEdit(target, column)) edits.push({ row: target, column, value: pastedValue(value, grid.columns[column].type) });
        else protectedColumns.add(grid.columns[column].name);
      }));
      const omitted = [...protectedColumns];
      const protectedMessage = omitted.length
        ? ` Columnas protegidas omitidas: ${omitted.slice(0, 5).join(', ')}${omitted.length > 5 ? ` y ${omitted.length - 5} más` : ''}.` : '';
      const usedRows = new Set(edits.map(edit => edit.row.id));
      const extraRows = additions.filter(row => usedRows.has(row.id));
      if (!edits.length) {
        this.status.set(`El bloque no contiene celdas editables en el destino.${protectedMessage}`);
      } else if (this.stage(edits, extraRows, targets.at(-1)?.id)) {
        const staged = destinationRows.filter(row => usedRows.has(row.id) && this.draft().has(row.id));
        const inserts = staged.filter(row => row.fresh).length;
        const updates = staged.length - inserts;
        const summary = staged.length ? ` ${updates} para actualizar y ${inserts} para agregar. Revisa la vista previa antes de aplicar.` : ' Los valores coinciden con los de la grilla.';
        this.status.set(`Pegado en ${usedRows.size} ${usedRows.size === 1 ? 'fila' : 'filas'}.${summary}${protectedMessage}`);
      }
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
    else void this.paste(true);
    return true;
  }

  private canEdit(row: DisplayRow, index: number): boolean {
    const column = this.grid()?.columns[index];
    return this.unlocked() && !!column?.writable && (row.fresh || !column.key) && !row.unavailable.includes(index)
      && this.draft().get(row.id)?.action !== 'delete' && !this.busy() && !this.executionBusy;
  }

  private newRow(grid: TableGrid): DisplayRow {
    return { id: crypto.randomUUID(), values: grid.columns.map(() => null), unavailable: [], deletable: true, fresh: true };
  }

  private stage(edits: GridEdit[], additions: DisplayRow[] = [], after?: string): boolean {
    const next = new Map(this.draft());
    const rows = [...this.data()];
    if (additions.length) rows.splice(rows.findIndex(row => row.id === after) + 1, 0, ...additions);
    const data = new Map(rows.map(row => [row.id, row]));
    for (const edit of edits) {
      const row = data.get(edit.row.id);
      if (!row || !this.canEdit(row, edit.column)) return false;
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
    if (next.size > MAX_GRID_CHANGES) { this.status.set(`El lote admite hasta ${MAX_GRID_CHANGES} filas.`); return false; }
    this.draft.set(next);
    this.data.set([...data.values()]);
    this.api?.refreshCells({ force: true });
    this.status.set('');
    return true;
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
    if (!this.anchor || !this.end || !this.api) return false;
    const first = this.api.getRowNode(this.anchor.row)?.rowIndex ?? -1;
    const last = this.api.getRowNode(this.end.row)?.rowIndex ?? -1;
    const current = this.api.getRowNode(row)?.rowIndex ?? -1;
    if (first < 0 || last < 0 || current < Math.min(first, last) || current > Math.max(first, last)) return false;
    const columns = this.displayedColumns();
    const left = columns.indexOf(columnIndex(this.anchor.column));
    const right = columns.indexOf(columnIndex(this.end.column));
    const index = columns.indexOf(columnIndex(column));
    return left >= 0 && right >= 0 && index >= Math.min(left, right) && index <= Math.max(left, right);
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
