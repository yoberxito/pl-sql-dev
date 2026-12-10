import { Component, ElementRef, OnDestroy, OnInit, computed, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ClientSetupComponent } from './client-setup.component';
import { MatMenuModule } from '@angular/material/menu';
import { LucideAngularModule } from 'lucide-angular';
import type {
  ConnectionProfile, ConnectionResult, ConnectionSave, ConnectionsApi,
} from '../../../shared/connections';

const newProfile = (): ConnectionSave => ({
  production: false, name: '', host: '', port: 1521, target: 'service', sid: '', serviceName: '',
  username: '', tnsAlias: '', password: '', clientDirectory: '', rememberPassword: false,
});

@Component({
  selector: 'sql-studio-connections',
  standalone: true,
  imports: [FormsModule, MatMenuModule, LucideAngularModule, ClientSetupComponent],
  templateUrl: './connections.component.html',
  styleUrl: './connections.component.css',
})
export class ConnectionsComponent implements OnInit, OnDestroy {
  readonly profilesChanged = output<ConnectionProfile[]>();
  readonly tnsAliases = signal<string[]>([]);
  readonly manualTnsAlias = signal(false);
  readonly tnsHint = signal('');
  readonly profiles = signal<ConnectionProfile[]>([]);
  readonly working = signal(false);
  readonly message = signal('');
  readonly failed = signal(false);
  readonly available = !!window.sqlStudio;
  readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('profileDialog');
  readonly mode = signal<'edit' | 'connect' | 'delete'>('edit');
  readonly selected = signal<ConnectionProfile | undefined>(undefined);
  readonly title = computed(() => {
    if (this.mode() === 'connect') return 'Conectar a Oracle';
    if (this.mode() === 'delete') return 'Eliminar conexión';
    return this.selected() ? 'Editar conexión' : 'Nueva conexión Oracle';
  });

  draft = newProfile();
  loginPassword = '';
  private unsubscribe?: () => void;

  ngOnInit(): void {
    const api = window.sqlStudio?.connections;
    if (!api) return;
    this.unsubscribe = api.onLost(id => {
      this.updateProfiles(this.profiles().map(item => item.id === id ? { ...item, connected: false, lost: true } : item));
    });
    void this.perform(current => current.list(), profiles => this.updateProfiles(profiles));
  }

  ngOnDestroy(): void { this.unsubscribe?.(); }

  openEdit(profile?: ConnectionProfile): void {
    if (profile) {
      const { connected: _connected, hasPassword, ...settings } = profile;
      this.draft = { ...settings, password: '', rememberPassword: hasPassword };
    } else {
      this.draft = newProfile();
    }
    this.tnsAliases.set([]);
    this.manualTnsAlias.set(false);
    this.tnsHint.set('');
    this.open('edit', profile);
    if (this.draft.target === 'tns') void this.refreshTnsAliases();
  }

  open(mode: 'edit' | 'connect' | 'delete', profile?: ConnectionProfile): void {
    this.loginPassword = '';
    this.selected.set(profile);
    this.mode.set(mode);
    this.clearMessage();
    this.dialog().nativeElement.showModal();
  }

  close(): void {
    this.dialog().nativeElement.close();
    this.draft = newProfile();
    this.loginPassword = '';
    this.clearMessage();
  }

  onCancel(event: Event): void {
    event.preventDefault();
    if (!this.working()) this.close();
  }

  changeTarget(target: ConnectionSave['target']): void {
    this.draft.target = target;
    if (target === 'tns') void this.refreshTnsAliases();
  }

  applyClientDirectory(directory: string): void {
    this.draft.clientDirectory = directory;
    if (this.draft.target === 'tns') void this.refreshTnsAliases();
  }

  async refreshTnsAliases(): Promise<void> {
    this.tnsAliases.set([]);
    this.tnsHint.set('');
    await this.perform(api => api.tnsAliases(this.draft.clientDirectory), aliases => {
      this.tnsAliases.set(aliases);
      this.tnsHint.set(aliases.length ? '' : 'No se encontraron alias en tnsnames.ora. Revisa TNS_ADMIN.');
      const current = this.draft.tnsAlias;
      const match = aliases.find(alias => alias.toUpperCase() === current?.toUpperCase());
      if (match) this.draft.tnsAlias = match;
      else if (current) this.manualTnsAlias.set(true);
    });
  }

  toggleTnsEntry(): void {
    this.manualTnsAlias.update(manual => !manual);
    if (!this.manualTnsAlias() && !this.tnsAliases().includes(this.draft.tnsAlias ?? '')) this.draft.tnsAlias = '';
  }

  async test(): Promise<void> {
    const { rememberPassword: _remember, ...draft } = this.draft;
    await this.perform(api => api.test(draft), () => this.message.set('Oracle aceptó la conexión de prueba.'));
  }

  submit(): void {
    const profile = this.selected();
    const mode = this.mode();
    if (mode === 'edit') {
      const { password, ...draft } = this.draft;
      this.draft.password = '';
      void this.commit(api => api.save(draft.rememberPassword ? { ...draft, password } : draft));
    } else if (profile && mode === 'connect') {
      const password = this.loginPassword || undefined;
      this.loginPassword = '';
      void this.commit(api => api.connect(profile.id, password));
    } else if (profile && mode === 'delete') {
      void this.commit(api => api.remove(profile.id, true));
    }
  }

  disconnect(profile: ConnectionProfile): void {
    void this.perform(api => api.disconnect(profile.id), profiles => this.updateProfiles(profiles));
  }

  private commit(operation: (api: ConnectionsApi) => Promise<ConnectionResult<ConnectionProfile[]>>): Promise<void> {
    return this.perform(operation, profiles => {
      this.updateProfiles(profiles);
      this.close();
    });
  }

  private updateProfiles(profiles: ConnectionProfile[]): void {
    this.profiles.set(profiles);
    this.profilesChanged.emit(profiles);
  }

  private async perform<T>(
    operation: (api: ConnectionsApi) => Promise<ConnectionResult<T>>,
    onSuccess: (value: T) => void,
  ): Promise<void> {
    const api = window.sqlStudio?.connections;
    if (!api || this.working()) return;
    this.clearMessage();
    this.working.set(true);
    try {
      const result = await operation(api);
      if (result.ok) onSuccess(result.value);
      else {
        this.failed.set(true);
        this.message.set(result.message);
      }
    } catch {
      this.failed.set(true);
      this.message.set('No se pudo comunicar con el administrador de conexiones.');
    } finally {
      this.working.set(false);
    }
  }

  private clearMessage(): void {
    this.message.set('');
    this.failed.set(false);
  }
}
