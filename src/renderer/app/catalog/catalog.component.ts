import { isPlsqlKind, type PlsqlRef, type RoutineDetails } from '../../../shared/plsql';
import type { TableRef } from '../../../shared/grid';
import { NgTemplateOutlet } from '@angular/common';
import { Component, ElementRef, Input, output, signal, viewChild, type WritableSignal } from '@angular/core';
import { MatMenuModule, type MatMenuTrigger } from '@angular/material/menu';
import { LucideAngularModule } from 'lucide-angular';
import type {
  CatalogColumn, CatalogConstraint, CatalogObject, CatalogPage, ObjectDescription, ObjectKind,
} from '../../../shared/catalog';
import type { ConnectionProfile, ConnectionResult } from '../../../shared/connections';
import { packageRoutines, type PackageRoutine } from '../editor/package-file';
import type { OpenPlsqlRequest } from '../editor/sql-workbench.component';

interface PageState<T> {
  items: T[];
  nextOffset: number | null;
  loading: boolean;
  error: string;
}

interface Inspection {
  object: CatalogObject;
  mode: 'description' | 'ddl' | 'relations';
  description?: ObjectDescription;
  ddl?: string;
  error?: string;
}

interface ForeignKeyRelation {
  name: string;
  target: string;
  columns: CatalogConstraint[];
}

interface PackageSection {
  kind: 'PACKAGE' | 'PACKAGE BODY';
  label: string;
  routines: PackageRoutine[];
  error?: string;
}

interface ObjectOutline {
  loading: boolean;
  sections?: PackageSection[];
  routine?: RoutineDetails;
  error?: string;
}

const initialPage = <T>(): PageState<T> => ({ items: [], nextOffset: 0, loading: false, error: '' });

@Component({
  selector: 'sql-studio-catalog',
  standalone: true,
  imports: [NgTemplateOutlet, MatMenuModule, LucideAngularModule],
  templateUrl: './catalog.component.html',
  styleUrl: './catalog.component.css',
})
export class CatalogComponent {
  readonly connections = signal<ConnectionProfile[]>([]);
  readonly selectedId = signal('');
  readonly schemas = signal(initialPage<string>());
  readonly searchPage = signal(initialPage<CatalogObject>());
  readonly searchTerm = signal('');
  readonly expandedSchemas = signal(new Set<string>());
  readonly expandedCategories = signal(new Set<string>());
  readonly expandedObjects = signal(new Set<string>());
  readonly objectOutlines = signal(new Map<string, ObjectOutline>());
  readonly inspection = signal<Inspection | null>(null);
  readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('inspectionDialog');
  readonly openSql = output<string>();
  readonly openPlsql = output<OpenPlsqlRequest>();
  readonly isPlsqlKind = isPlsqlKind;
  readonly runProcedure = output<{ profile: string; object: PlsqlRef }>();
  readonly importTable = output<{ profile: string; table: TableRef }>();
  readonly openTable = output<{ profile: string; table: TableRef }>();
  readonly selectedConnection = output<string | undefined>();

  readonly categories: ReadonlyArray<{ kind: ObjectKind; label: string; icon: string }> = [
    { kind: 'TABLE', label: 'Tablas', icon: 'table-2' },
    { kind: 'VIEW', label: 'Vistas', icon: 'eye' },
    { kind: 'MATERIALIZED VIEW', label: 'Vistas materializadas', icon: 'eye' },
    { kind: 'PACKAGE', label: 'Paquetes', icon: 'package' },
    { kind: 'PROCEDURE', label: 'Procedimientos', icon: 'square-terminal' },
    { kind: 'FUNCTION', label: 'Funciones', icon: 'braces' },
    { kind: 'SEQUENCE', label: 'Secuencias', icon: 'list-ordered' },
    { kind: 'TRIGGER', label: 'Triggers', icon: 'zap' },
    { kind: 'INDEX', label: 'Índices', icon: 'hash' },
    { kind: 'SYNONYM', label: 'Sinónimos', icon: 'link' },
    { kind: 'TYPE', label: 'Tipos', icon: 'braces' },
    { kind: 'TYPE BODY', label: 'Cuerpos de tipos', icon: 'braces' },
    { kind: 'JAVA SOURCE', label: 'Fuentes Java', icon: 'code-2' },
    { kind: 'LIBRARY', label: 'Librerías', icon: 'package' },
    { kind: 'DIRECTORY', label: 'Directorios', icon: 'folder' },
    { kind: 'CLUSTER', label: 'Clústeres', icon: 'database' },
    { kind: 'JOB', label: 'Trabajos del Scheduler', icon: 'list-ordered' },
    { kind: 'PROGRAM', label: 'Programas del Scheduler', icon: 'square-terminal' },
    { kind: 'SCHEDULE', label: 'Horarios del Scheduler', icon: 'list-ordered' },
  ];

  private pendingRecovery = '';
  private readonly branches = new Map<string, WritableSignal<PageState<CatalogObject>>>();

  @Input({ required: true })
  set profiles(profiles: ConnectionProfile[]) {
    const active = profiles.filter(profile => profile.connected);
    this.connections.set(active);
    const selected = profiles.find(profile => profile.id === this.selectedId());
    if (selected?.lost) {
      this.selectConnection('');
      this.pendingRecovery = selected.id;
    } else if (this.pendingRecovery) {
      if (active.some(profile => profile.id === this.pendingRecovery)) this.selectConnection(this.pendingRecovery);
    } else if (!active.some(profile => profile.id === this.selectedId())) {
      this.selectConnection(active[0]?.id ?? '');
    }
  }

  selectConnection(id: string): void {
    this.pendingRecovery = '';
    if (id === this.selectedId()) return;
    this.selectedId.set(id);
    this.selectedConnection.emit(id || undefined);
    this.searchTerm.set('');
    this.closeInspection();
    this.refresh();
  }

  refresh(): void {
    this.branches.clear();
    this.expandedSchemas.set(new Set());
    this.expandedCategories.set(new Set());
    this.expandedObjects.set(new Set());
    this.objectOutlines.set(new Map());
    this.schemas.set(initialPage());
    this.searchPage.set(initialPage());
    if (this.searchTerm()) this.moreSearch();
    else this.moreSchemas();
  }

  toggleSchema(owner: string): void {
    this.toggle(this.expandedSchemas, owner);
  }

  toggleCategory(owner: string, kind: ObjectKind): void {
    const key = this.categoryKey(owner, kind);
    this.toggle(this.expandedCategories, key);
    if (this.expandedCategories().has(key)) {
      const branch = this.branch(owner, kind);
      if (branch().nextOffset === 0 && !branch().error) this.moreObjects(owner, kind);
    }
  }

  refreshCategory(owner: string, kind: ObjectKind): void {
    const key = this.categoryKey(owner, kind);
    if (!this.expandedCategories().has(key)) this.toggle(this.expandedCategories, key);
    this.branch(owner, kind).set(initialPage());
    const prefix = this.categoryKey(owner, kind).slice(0, -1) + ',';
    this.expandedObjects.update(current => new Set([...current].filter(key => !key.startsWith(prefix))));
    this.objectOutlines.update(current => new Map([...current].filter(([key]) => !key.startsWith(prefix))));
    this.moreObjects(owner, kind);
  }

  branch(owner: string, kind: ObjectKind): WritableSignal<PageState<CatalogObject>> {
    const key = this.categoryKey(owner, kind);
    let page = this.branches.get(key);
    if (!page) {
      page = signal(initialPage<CatalogObject>());
      this.branches.set(key, page);
    }
    return page;
  }

  categoryKey(owner: string, kind: ObjectKind): string {
    return JSON.stringify([owner, kind]);
  }

  objectKey(object: CatalogObject): string {
    return JSON.stringify([object.owner, object.kind, object.name]);
  }

  canExpandObject(object: CatalogObject): object is CatalogObject & { kind: 'PACKAGE' | 'PROCEDURE' | 'FUNCTION' } {
    return object.kind === 'PACKAGE' || object.kind === 'PROCEDURE' || object.kind === 'FUNCTION';
  }

  activateObject(object: CatalogObject): void {
    if (!this.canExpandObject(object)) {
      void this.inspect(object, 'description');
      return;
    }
    const key = this.objectKey(object);
    this.toggle(this.expandedObjects, key);
    if (this.expandedObjects().has(key) && !this.objectOutlines().has(key)) void this.loadOutline(object);
  }

  async loadOutline(object: CatalogObject): Promise<void> {
    const api = window.sqlStudio?.plsql;
    const profile = this.selectedId();
    if (!api || !profile || !this.canExpandObject(object)) return;
    const key = this.objectKey(object);
    if (this.objectOutlines().get(key)?.loading) return;
    const pending = { loading: true };
    this.setOutline(key, pending);
    let outline: ObjectOutline;
    try {
      const { owner, name, kind } = object;
      if (kind === 'PACKAGE') {
        const sections = await Promise.all((['PACKAGE', 'PACKAGE BODY'] as const).map(async kind => {
          const result = await api.load(profile, { owner, name, kind });
          const label = kind === 'PACKAGE' ? 'Especificación' : 'Cuerpo';
          return result.ok ? { kind, label, routines: packageRoutines(result.value.source) }
            : { kind, label, routines: [], error: result.message };
        }));
        const error = sections.every(section => section.error) ? sections[0].error : undefined;
        outline = { sections, error, loading: false };
      } else {
        const result = await api.routineDetails(profile, { owner, name, kind });
        outline = result.ok ? { loading: false, routine: result.value } : { loading: false, error: result.message };
      }
    } catch {
      outline = { loading: false, error: 'No se pudo consultar el desglose del objeto.' };
    }
    if (this.objectOutlines().get(key) === pending) this.setOutline(key, outline);
  }

  private setOutline(key: string, outline: ObjectOutline): void {
    this.objectOutlines.update(current => new Map(current).set(key, outline));
  }

  openPackageRoutine(object: CatalogObject, section: PackageSection, routine: PackageRoutine): void {
    this.openPlsql.emit({ profile: this.selectedId(), object: { owner: object.owner, name: object.name, kind: section.kind }, routine });
  }

  kindLabel(kind: ObjectKind): string {
    return this.categories.find(category => category.kind === kind)?.label ?? kind;
  }

  find(text: string): void {
    this.searchTerm.set(text.trim());
    this.searchPage.set(initialPage());
    if (this.searchTerm()) this.moreSearch();
    else if (this.schemas().nextOffset === 0) this.moreSchemas();
  }

  moreSchemas(): void {
    const api = window.sqlStudio?.catalog;
    const id = this.selectedId();
    if (api && id) void this.load(this.schemas, offset => api.schemas(id, offset));
  }

  moreObjects(owner: string, kind: ObjectKind): void {
    const api = window.sqlStudio?.catalog;
    const id = this.selectedId();
    if (api && id) void this.load(this.branch(owner, kind), offset => api.objects(id, owner, kind, offset));
  }

  moreSearch(): void {
    const api = window.sqlStudio?.catalog;
    const id = this.selectedId();
    const text = this.searchTerm();
    if (api && id && text) void this.load(this.searchPage, offset => api.search(id, text, offset));
  }

  editPlsql(object: CatalogObject, body = false): void {
    if (!isPlsqlKind(object.kind)) return;
    this.openPlsql.emit({ profile: this.selectedId(), object: {
      kind: body ? 'PACKAGE BODY' : object.kind, owner: object.owner, name: object.name,
    } });
  }

  callProcedure(object: CatalogObject): void {
    if (object.kind !== 'PROCEDURE' && object.kind !== 'PACKAGE') return;
    this.runProcedure.emit({ profile: this.selectedId(), object: {
      kind: object.kind, owner: object.owner, name: object.name,
    } });
  }

  contextMenu(event: MouseEvent, menu: MatMenuTrigger): void {
    event.preventDefault();
    menu.openMenu();
  }

  async inspect(object: CatalogObject, mode: Inspection['mode']): Promise<void> {
    const api = window.sqlStudio?.catalog;
    const id = this.selectedId();
    if (!id || !api) return;

    const pending = { object, mode };
    this.inspection.set(pending);
    const dialog = this.dialog().nativeElement;
    if (!dialog.open) dialog.showModal();

    try {
      if (mode === 'ddl') {
        const result = await api.ddl(id, object);
        this.finishInspection(pending, result.ok ? { ddl: result.value } : { error: result.message });
      } else {
        const result = await api.describe(id, object);
        this.finishInspection(pending, result.ok ? { description: result.value } : { error: result.message });
      }
    } catch {
      this.finishInspection(pending, { error: 'No se pudo consultar el objeto.' });
    }
  }

  closeInspection(): void {
    if (!this.inspection()) return;
    this.inspection.set(null);
    this.dialog().nativeElement.close();
  }

  sendDdl(ddl: string): void {
    this.closeInspection();
    this.openSql.emit(ddl);
  }

  foreignKeys(constraints: CatalogConstraint[]): ForeignKeyRelation[] {
    const groups = new Map<string, ForeignKeyRelation>();
    for (const row of constraints) {
      if (row.type !== 'R') continue;
      const relation = groups.get(row.name) ?? {
        name: row.name,
        target: [row.referencedOwner, row.referencedTable ?? row.referencedKey].filter(Boolean).join('.'),
        columns: [],
      };
      relation.columns.push(row);
      groups.set(row.name, relation);
    }
    return [...groups.values()];
  }

  columnType(column: CatalogColumn): string {
    if (column.typeOwner) return `${column.typeOwner}.${column.dataType}`;
    if (column.dataType === 'NUMBER' && (column.precision !== null || column.scale !== null)) {
      const precision = column.precision ?? '*';
      return column.scale === null ? `NUMBER(${precision})` : `NUMBER(${precision}, ${column.scale})`;
    }
    if (column.dataType === 'FLOAT' && column.precision !== null) return `FLOAT(${column.precision})`;
    if (column.dataType === 'RAW') return `RAW(${column.length})`;
    if (['CHAR', 'VARCHAR2', 'NCHAR', 'NVARCHAR2'].includes(column.dataType)) {
      if (column.dataType.startsWith('N')) return `${column.dataType}(${column.charLength})`;
      const size = column.charSemantics === 'C' ? `${column.charLength} CHAR` : `${column.length} BYTE`;
      return `${column.dataType}(${size})`;
    }
    return column.dataType;
  }

  constraintType(type: string): string {
    const labels: Record<string, string> = { P: 'Primaria', U: 'Única', R: 'Foránea', C: 'Check / Not Null' };
    return labels[type] ?? type;
  }

  private finishInspection(pending: Inspection, value: Partial<Inspection>): void {
    if (this.inspection() === pending) this.inspection.set({ ...pending, ...value });
  }

  private toggle(state: WritableSignal<Set<string>>, key: string): void {
    const next = new Set(state());
    if (!next.delete(key)) next.add(key);
    state.set(next);
  }

  private async load<T>(
    state: WritableSignal<PageState<T>>,
    query: (offset: number) => Promise<ConnectionResult<CatalogPage<T>>>,
  ): Promise<void> {
    const previous = state();
    if (previous.loading || previous.nextOffset === null) return;
    const pending = { ...previous, loading: true, error: '' };
    state.set(pending);
    try {
      const result = await query(previous.nextOffset);
      if (state() !== pending) return;
      if (result.ok) {
        state.set({ ...result.value, items: [...previous.items, ...result.value.items], loading: false, error: '' });
      } else {
        state.set({ ...previous, error: result.message });
      }
    } catch {
      if (state() === pending) state.set({ ...previous, error: 'No se pudo consultar el diccionario de Oracle.' });
    }
  }
}
