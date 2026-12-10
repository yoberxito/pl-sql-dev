import { Component, ElementRef, Input, computed, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { ConnectionProfile, ConnectionResult } from '../../../shared/connections';
import type { TableRef } from '../../../shared/grid';
import type {
  CsvDelimiter, ImportError, ImportFile, ImportMapping, ImportPlan, ImportPolicy, ImportReport,
  ImportRequest, ImportTarget, SourceSheet, TransferApi,
} from '../../../shared/transfer';

@Component({
  selector: 'sql-studio-import-wizard',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './import-wizard.component.html',
  styleUrl: './import-wizard.component.css',
})
export class ImportWizardComponent {
  @Input() profiles: ConnectionProfile[] = [];
  readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('wizard');
  readonly file = signal<ImportFile | null>(null);
  readonly sheet = signal<SourceSheet | null>(null);
  readonly target = signal<ImportTarget | null>(null);
  readonly plan = signal<ImportPlan | null>(null);
  readonly report = signal<ImportReport | null>(null);
  readonly message = signal('');
  readonly busy = signal(false);
  readonly schemas = signal<string[]>([]);
  readonly tables = signal<string[]>([]);
  readonly errors = computed(() => this.report()?.errors ?? this.plan()?.errors ?? []);

  profileId = '';
  sheetName = '';
  owner = '';
  tableName = '';
  delimiter: CsvDelimiter = ',';
  header = true;
  policy: ImportPolicy = 'atomic';
  mapping: Record<string, number | undefined> = Object.create(null);
  appliedProfile = '';

  show(preferredProfile?: string, target?: TableRef): void {
    if (this.busy()) return;
    this.profileId = this.profiles.some(profile => profile.id === preferredProfile)
      ? preferredProfile! : this.profiles[0]?.id ?? '';
    this.owner = target?.owner ?? '';
    this.tableName = target?.name ?? '';
    this.policy = 'atomic';
    this.file.set(null);
    this.sheet.set(null);
    this.target.set(null);
    this.invalidate();
    this.dialog().nativeElement.showModal();
    void this.suggestSchemas();
    if (target) void this.loadTarget();
  }

  close(): void {
    if (!this.busy()) this.dialog().nativeElement.close();
  }

  changeDelimiter(): void {
    this.file.set(null);
    this.sheet.set(null);
    this.invalidate();
  }

  async openFile(): Promise<void> {
    await this.perform(api => api.open(this.delimiter), file => {
      if (!file) return;
      this.file.set(file);
      this.sheetName = file.sheets[0];
      this.sheet.set(null);
      this.invalidate();
    });
    if (this.file() && !this.sheet()) await this.loadSheet();
  }

  async loadSheet(): Promise<void> {
    const file = this.file();
    if (!file) return;
    this.sheet.set(null);
    this.invalidate();
    await this.perform(api => api.sheet(file.id, this.sheetName, this.header), sheet => {
      this.sheet.set(sheet);
      this.autoMap();
    });
  }

  changeProfile(): void {
    this.target.set(null);
    this.tables.set([]);
    this.invalidate();
    void this.suggestSchemas();
  }

  changeTarget(): void {
    this.target.set(null);
    this.invalidate();
  }

  async suggestTables(): Promise<void> {
    const api = window.sqlStudio?.catalog;
    const id = this.profileId;
    const owner = this.owner.trim();
    if (!api || !id || !owner) return;
    try {
      const result = await api.objects(id, owner, 'TABLE', 0);
      if (result.ok && id === this.profileId && owner === this.owner.trim()) {
        this.tables.set(result.value.items.map(item => item.name));
      }
    } catch {
      this.tables.set([]);
    }
  }

  async loadTarget(): Promise<void> {
    const ref = this.tableRef();
    if (!ref || !this.profileId) return;
    this.invalidate();
    await this.perform(api => api.target(this.profileId, ref), target => {
      this.target.set(target);
      this.autoMap();
    });
  }

  mapColumn(column: string, value: number): void {
    this.mapping[column] = value;
    this.invalidate();
  }

  check(): void {
    const file = this.file();
    const target = this.target();
    if (!file || !target || !this.sheet()) return;
    const mapping: ImportMapping[] = target.columns.flatMap(column => {
      const source = this.mapping[column.name];
      return source !== undefined && source >= 0 ? [{ column: column.name, source }] : [];
    });
    if (!mapping.length) { this.message.set('Mapea al menos una columna de origen.'); return; }
    const request: ImportRequest = {
      file: file.id, profile: this.profileId, sheet: this.sheetName, header: this.header,
      table: { owner: target.owner, name: target.name }, mapping,
    };
    this.invalidate();
    void this.perform(api => api.preview(request), plan => this.plan.set(plan));
  }

  confirm(): void {
    const plan = this.plan();
    if (!plan || !plan.valid || (this.policy === 'atomic' && plan.invalid)) return;
    const profile = this.profileId;
    void this.perform(api => api.apply(plan.id, this.policy, true), report => {
      this.report.set(report);
      if (report.applied) this.appliedProfile = profile;
    });
  }

  saveErrors(errors: ImportError[]): void {
    void this.perform(api => api.save({
      format: 'csv', columns: [{ name: 'Fila' }, { name: 'Columna' }, { name: 'Error' }],
      rows: errors.map(error => [error.row, error.column ?? null, error.message]),
    }), saved => { if (saved) this.message.set('Reporte guardado.'); });
  }

  async transaction(action: 'commit' | 'rollback'): Promise<void> {
    const api = window.sqlStudio?.execution;
    if (!api || !this.appliedProfile || this.busy()) return;
    const profile = this.profiles.find(item => item.id === this.appliedProfile);
    const confirmed = action === 'commit' && profile?.production === true;
    if (confirmed && !window.confirm(`¿Confirmar los cambios pendientes en PRODUCCIÓN · ${profile.name}?`)) return;
    this.busy.set(true);
    this.message.set('');
    try {
      const result = await api.transaction(this.appliedProfile, action, confirmed);
      if (!result.ok) this.message.set(result.message);
      else if (result.value.status !== 'ok') this.message.set(result.value.message ?? 'Falló la transacción.');
      else {
        this.appliedProfile = '';
        this.message.set(`${action.toUpperCase()} ejecutado en la sesión de importación.`);
      }
    } catch {
      this.message.set('No se pudo confirmar el estado de la transacción.');
    } finally {
      this.busy.set(false);
    }
  }

  private async suggestSchemas(): Promise<void> {
    const api = window.sqlStudio?.catalog;
    const profile = this.profileId;
    this.schemas.set([]);
    if (!api || !profile) return;
    try {
      const result = await api.schemas(profile, 0);
      if (result.ok && profile === this.profileId) this.schemas.set(result.value.items);
    } catch {
      // Exact schema and table names can still be entered directly.
    }
  }

  private autoMap(): void {
    const sheet = this.sheet();
    this.mapping = Object.create(null);
    if (!sheet || !this.header) return;
    for (const column of this.target()?.columns ?? []) {
      const matching = sheet.columns.map((source, index) => ({ source, index }))
        .filter(item => item.source.toUpperCase() === column.name.toUpperCase());
      if (matching.length === 1) this.mapping[column.name] = matching[0].index;
    }
  }

  private tableRef(): TableRef | undefined {
    return this.tableName.trim() ? { owner: this.owner.trim() || undefined, name: this.tableName.trim() } : undefined;
  }

  private invalidate(): void {
    this.plan.set(null);
    this.report.set(null);
    this.message.set('');
    this.appliedProfile = '';
  }

  private async perform<T>(operation: (api: TransferApi) => Promise<ConnectionResult<T>>, success: (value: T) => void): Promise<void> {
    const api = window.sqlStudio?.transfer;
    if (!api || this.busy()) return;
    this.busy.set(true);
    this.message.set('');
    try {
      const result = await operation(api);
      if (result.ok) success(result.value);
      else this.message.set(result.message);
    } catch {
      this.message.set('No se pudo completar la transferencia.');
    } finally {
      this.busy.set(false);
    }
  }
}
