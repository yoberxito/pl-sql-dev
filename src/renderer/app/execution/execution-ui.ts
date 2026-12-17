import { Injectable, computed, inject, signal } from '@angular/core';
import type { ExecutionLogEntry, ExecutionPlan, ExecutionProgress, ExecutionResult, SqlBind, SqlSource, StatementResult } from '../../../shared/execution';
import { ExecutionActivity, type ExecutionOutcome } from './execution-activity';

const historyPreference = 'sql-studio.record-history.v1';

function historyEnabled(): boolean {
  try { return localStorage.getItem(historyPreference) !== 'false'; }
  catch { return true; }
}

interface BindField {
  name: string;
  type: SqlBind['type'];
  direction: SqlBind['direction'];
  value: string;
}

interface Prepared {
  profile: string;
  label: string;
  source: SqlSource;
  plan: ExecutionPlan;
  fields: BindField[];
}

@Injectable()
export class ExecutionUi {
  private readonly activity = inject(ExecutionActivity);
  private runningActivity?: ReturnType<ExecutionActivity['start']>;
  readonly busy = signal(false);
  readonly captureOutput = signal(false);
  readonly recordHistory = signal(historyEnabled());
  readonly job = signal<string | undefined>(undefined);
  readonly cancelling = signal(false);
  readonly prepared = signal<Prepared | null>(null);
  readonly result = signal<ExecutionResult | null>(null);
  readonly progress = signal<ExecutionProgress | undefined>(undefined);
  readonly log = signal<ExecutionLogEntry[]>([]);
  readonly message = signal('');
  readonly formError = signal('');
  readonly profileId = signal<string | undefined>(undefined);
  readonly profileLabel = signal('');
  readonly selected = signal(0);
  readonly statement = computed(() => this.result()?.statements[this.selected()]);
  readonly currentLog = computed(() => this.result()?.statements ?? this.log());

  toggleHistory(): void {
    this.recordHistory.update(enabled => !enabled);
    try { localStorage.setItem(historyPreference, String(this.recordHistory())); }
    catch { /* The preference still applies to this window. */ }
  }

  async prepare(profile: string, label: string, source: SqlSource): Promise<boolean> {
    const api = window.sqlStudio?.execution;
    if (!api || this.busy() || this.prepared()) return false;
    this.begin(profile, label);
    const activity = this.activity.start('Preparar SQL');
    activity.stage('Analizando el script…');
    let outcome: ExecutionOutcome = 'error';
    try {
      const result = await api.preview(source, profile);
      if (!result.ok) {
        this.message.set(result.message);
        return false;
      }
      outcome = 'ok';
      const pending: Prepared = {
        profile, label, source, plan: result.value,
        fields: result.value.bindNames.map(name => ({ name, direction: 'in', type: 'text', value: '' })),
      };
      if (pending.plan.bindNames.length || pending.plan.implicitCommitLines.length || pending.plan.destructiveLines.length) {
        this.formError.set('');
        this.prepared.set(pending);
        return true;
      }
      void this.execute(pending, [], false);
      return false;
    } catch {
      this.message.set('No se pudo preparar la ejecución SQL.');
      return false;
    } finally {
      activity.finish(outcome);
      if (!this.job()) this.busy.set(false);
    }
  }

  confirm(): boolean {
    const pending = this.prepared();
    if (!pending) return false;
    const binds: SqlBind[] = [];
    for (const field of pending.fields) {
      const direction = field.type === 'null' ? 'in' : field.direction;
      let value: string | number | undefined;
      if (direction !== 'out' && field.type !== 'null') {
        value = field.value;
        if (field.type === 'number') {
          if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(field.value.trim())
            || !Number.isFinite(Number(field.value))) {
            this.formError.set(`Introduce un número válido para :${field.name}.`);
            return false;
          }
          value = Number(field.value);
          if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
            this.formError.set(`:${field.name} supera la precisión entera admitida.`);
            return false;
          }
        }
      }
      binds.push({ name: field.name, type: field.type, direction, value });
    }
    this.prepared.set(null);
    void this.execute(pending, binds, pending.plan.implicitCommitLines.length > 0 || pending.plan.destructiveLines.length > 0);
    return true;
  }

  async cancel(): Promise<void> {
    const job = this.job();
    const api = window.sqlStudio?.execution;
    if (!job || !api || this.cancelling()) return;
    this.cancelling.set(true);
    this.runningActivity?.cancelling(true);
    try {
      const result = await api.cancel(job);
      if ((!result.ok || !result.value) && this.job() === job) {
        if (!result.ok) this.message.set(result.message);
        this.cancelling.set(false);
        this.runningActivity?.cancelling(false);
      }
    } catch {
      if (this.job() === job) {
        this.message.set('No se pudo enviar la solicitud de cancelación.');
        this.cancelling.set(false);
        this.runningActivity?.cancelling(false);
      }
    }
  }

  async transaction(profile: string, label: string, action: 'commit' | 'rollback', confirmed = false): Promise<void> {
    const api = window.sqlStudio?.execution;
    if (!api || this.busy() || this.prepared()) return;
    this.begin(profile, label);
    const activity = this.activity.start(action.toUpperCase());
    let outcome: ExecutionOutcome = 'error';
    try {
      const result = await api.transaction(profile, action, confirmed);
      if (result.ok) {
        this.show({ statements: [result.value], elapsedMs: result.value.elapsedMs, cancelled: false });
        outcome = result.value.status;
      }
      else this.message.set(result.message);
    } catch {
      this.message.set('No se pudo completar la transacción.');
    } finally {
      activity.finish(outcome);
      this.busy.set(false);
    }
  }

  summary(statement: ExecutionLogEntry & Partial<Pick<StatementResult, 'rowsAffected' | 'grid' | 'rows'>>): string {
    const parts = [statement.status === 'ok' ? 'Correcta' : statement.status === 'cancelled' ? 'Cancelada' : 'Error'];
    parts.push(`${statement.elapsedMs} ms`);
    if (statement.rowsAffected !== undefined) parts.push(`${statement.rowsAffected} filas afectadas`);
    const rows = statement.grid?.rows ?? statement.rows;
    if (rows) parts.push(`${rows.length} filas mostradas`);
    return parts.join(' · ');
  }

  private async execute(pending: Prepared, binds: SqlBind[], confirmed: boolean): Promise<void> {
    const api = window.sqlStudio?.execution;
    if (!api) return;
    const job = crypto.randomUUID();
    this.job.set(job);
    this.busy.set(true);
    const activity = this.activity.start(pending.plan.count > 1 ? 'Script SQL' : 'Sentencia SQL');
    this.runningActivity = activity;
    let outcome: ExecutionOutcome = 'error';
    let stopProgress: (() => void) | undefined;
    try {
      stopProgress = api.onProgress(progress => {
        if (progress.job !== job) return;
        this.progress.set(progress);
        activity.progress(progress);
        if (progress.finished) {
          const entry = progress.finished;
          this.log.update(items => [...items, entry]);
        }
      });
      const result = await api.run(pending.profile, job, pending.source, binds, confirmed, {
        captureOutput: this.captureOutput(), recordHistory: this.recordHistory(),
      });
      if (result.ok) {
        this.show(result.value);
        outcome = result.value.cancelled ? 'cancelled' : result.value.statements.some(item => item.status === 'error') ? 'error' : 'ok';
      }
      else this.message.set(result.message);
    } catch {
      this.message.set('No se pudo ejecutar en la sesión Oracle.');
    } finally {
      stopProgress?.();
      activity.finish(outcome);
      this.runningActivity = undefined;
      this.job.set(undefined);
      this.busy.set(false);
      this.cancelling.set(false);
    }
  }

  private begin(profile: string, label: string): void {
    this.profileId.set(profile);
    this.profileLabel.set(label);
    this.result.set(null);
    this.log.set([]);
    this.progress.set(undefined);
    this.selected.set(0);
    this.message.set('');
    this.busy.set(true);
  }

  private show(result: ExecutionResult): void {
    this.result.set(result);
    this.message.set('');
    const last = result.statements.at(-1);
    const firstRows = result.statements.findIndex(statement => !!statement.columns);
    this.selected.set(last?.status !== 'ok' ? Math.max(0, result.statements.length - 1) : Math.max(0, firstRows));
  }
}
