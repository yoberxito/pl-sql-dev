import { Component, ElementRef, output, signal, viewChild } from '@angular/core';
import type { ConnectionResult, ConnectionsApi } from '../../../shared/connections';

@Component({
  selector: 'sql-studio-client-setup',
  standalone: true,
  templateUrl: './client-setup.component.html',
  styleUrl: './connections.component.css',
})
export class ClientSetupComponent {
  readonly apply = output<string>();
  readonly directory = signal('');
  readonly pending = signal(false);
  readonly status = signal('');
  readonly failed = signal(false);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('wizard');

  show(directory: string): void {
    this.directory.set(directory);
    this.clearStatus();
    this.dialog().nativeElement.showModal();
  }

  cancel(event?: Event): void {
    event?.preventDefault();
    if (!this.pending()) this.dialog().nativeElement.close();
  }

  useSystem(): void {
    this.directory.set('');
    this.clearStatus();
  }

  choose(): void {
    void this.run(api => api.chooseClientDirectory(), directory => {
      if (directory !== null) this.directory.set(directory);
    });
  }

  check(): void {
    void this.run(api => api.checkClient(this.directory()), result =>
      this.status.set(`Oracle Client ${result.version} cargado en modo Thick.`));
  }

  accept(): void {
    if (this.pending()) return;
    this.dialog().nativeElement.close();
    this.apply.emit(this.directory());
  }

  private async run<T>(request: (api: ConnectionsApi) => Promise<ConnectionResult<T>>, accept: (value: T) => void): Promise<void> {
    const api = window.sqlStudio?.connections;
    if (!api || this.pending()) return;
    this.clearStatus();
    this.pending.set(true);
    try {
      const result = await request(api);
      if (result.ok) accept(result.value);
      else this.problem(result.message);
    } catch {
      this.problem('No se pudo completar la comprobación de Oracle Client.');
    } finally {
      this.pending.set(false);
    }
  }

  private clearStatus(): void {
    this.status.set('');
    this.failed.set(false);
  }

  private problem(message: string): void {
    this.status.set(message);
    this.failed.set(true);
  }
}
