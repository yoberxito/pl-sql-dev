import { Component, ElementRef, computed, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DbmsOutputComponent } from '../tools/dbms-output.component';
import { ExecutionActivity } from '../execution/execution-activity';
import type { ConnectionProfile } from '../../../shared/connections';
import type { PlsqlRef, Routine, RoutineResult } from '../../../shared/plsql';

interface Field { value: string; isNull: boolean; useDefault: boolean }

@Component({
  selector: 'sql-studio-procedure-runner',
  standalone: true,
  imports: [FormsModule, DbmsOutputComponent],
  templateUrl: './procedure-runner.component.html',
  styleUrl: './procedure-runner.component.css',
})
export class ProcedureRunnerComponent {
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('runner');
  private readonly activity = inject(ExecutionActivity);
  readonly profiles = input<ConnectionProfile[]>([]);
  readonly production = computed(() => this.profiles().find(item => item.id === this.location()?.profile && item.production));
  readonly captureOutput = input(false);
  readonly location = signal<{ profile: string; object: PlsqlRef } | null>(null);
  readonly routines = signal<Routine[]>([]);
  readonly selected = signal<number | undefined>(undefined);
  readonly routine = computed(() => this.routines().find(item => item.id === this.selected()));
  readonly result = signal<RoutineResult | null>(null);
  readonly message = signal('');
  readonly busy = signal(false);
  fields: Record<number, Field> = {};

  async show(request: { profile: string; object: PlsqlRef }): Promise<void> {
    const api = window.sqlStudio?.plsql;
    if (!api || this.busy()) return;
    this.location.set(request);
    this.routines.set([]);
    this.select(undefined);
    this.dialog().nativeElement.showModal();
    this.busy.set(true);
    try {
      const result = await api.routines(request.profile, request.object);
      if (result.ok) {
        this.routines.set(result.value);
        this.select((result.value.find(item => item.executable) ?? result.value[0])?.id);
        if (!result.value.length) this.message.set('No se encontraron procedimientos visibles.');
      } else this.message.set(result.message);
    } catch {
      this.message.set('No se pudieron obtener las firmas de Oracle.');
    } finally {
      this.busy.set(false);
    }
  }

  select(id: number | undefined): void {
    this.selected.set(id);
    this.result.set(null);
    this.message.set('');
    this.fields = Object.fromEntries(this.routine()?.arguments.map(argument =>
      [argument.position, { value: '', isNull: false, useDefault: argument.direction === 'IN' && argument.defaulted }]) ?? []);
  }

  close(): void {
    if (this.busy()) return;
    this.dialog().nativeElement.close();
    this.select(undefined);
  }

  async invoke(): Promise<void> {
    const api = window.sqlStudio?.plsql;
    const location = this.location();
    const routine = this.routine();
    if (!api || !location || !routine?.executable || this.busy()) return;
    const production = this.production();
    if (production && !window.confirm(`¿Ejecutar el procedimiento en PRODUCCIÓN · ${production.name}?`)) return;
    const activity = this.activity.start(`Ejecutar ${routine.name}`);
    let succeeded = false;
    this.busy.set(true);
    this.result.set(null);
    this.message.set('');
    try {
      const values = routine.arguments.filter(argument => argument.direction !== 'OUT').map(argument => {
        const field = this.fields[argument.position];
        return { position: argument.position, value: field.isNull || field.useDefault ? null : field.value, useDefault: field.useDefault };
      });
      const result = await api.invoke(location.profile, location.object, routine.id, routine.signature, values, this.captureOutput(), !!production);
      if (result.ok) {
        this.result.set(result.value);
        succeeded = true;
      }
      else this.message.set(result.message);
    } catch {
      this.message.set('No se pudo ejecutar el procedimiento.');
    } finally {
      activity.finish(succeeded ? 'ok' : 'error');
      this.busy.set(false);
    }
  }
}
