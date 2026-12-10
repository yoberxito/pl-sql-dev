import { DatePipe } from '@angular/common';
import { Component, ElementRef, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { CatalogObject, CatalogPage, ObjectDescription } from '../../../shared/catalog';
import type { ConnectionProfile, ConnectionResult } from '../../../shared/connections';
import type { SqlSource } from '../../../shared/execution';
import { isPlsqlKind, type PlsqlRef } from '../../../shared/plsql';
import type { Favorite, HistoryEntry, SessionRow, SourceHit, StructureDifference, TableLocation } from '../../../shared/tools';

type Tool = 'explain' | 'search' | 'compare' | 'sessions' | 'history' | 'favorites';
const titles: Record<Tool, string> = {
  explain: 'Explain Plan', search: 'Búsqueda global', compare: 'Comparar estructuras',
  sessions: 'Monitor de sesiones', history: 'Historial SQL', favorites: 'Consultas favoritas',
};

@Component({
  selector: 'sql-studio-tools',
  standalone: true,
  imports: [FormsModule, DatePipe],
  templateUrl: './tools.component.html',
  styleUrl: './tools.component.css',
})
export class ToolsComponent {
  readonly profiles = input<ConnectionProfile[]>([]);
  readonly openSql = output<string>();
  readonly openSource = output<{ profile: string; object: PlsqlRef; line?: number }>();
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  readonly tool = signal<Tool>('search');
  readonly titles = titles;
  readonly busy = signal(false);
  readonly notice = signal('');
  readonly plan = signal<string[] | null>(null);
  readonly objects = signal<CatalogObject[] | null>(null);
  readonly sources = signal<SourceHit[] | null>(null);
  readonly details = signal<ObjectDescription | null>(null);
  readonly differences = signal<StructureDifference[] | null>(null);
  readonly sessions = signal<SessionRow[] | null>(null);
  readonly history = signal<HistoryEntry[] | null>(null);
  readonly favorites = signal<Favorite[] | null>(null);
  readonly draft = signal<{ id: number | null; name: string; sql: string } | null>(null);
  readonly next = signal<number | null>(null);
  readonly previous = signal<number[]>([]);
  profile = '';
  term = '';
  owner = '';
  mode: 'object' | 'source' = 'object';
  activeOnly = false;
  left: TableLocation = { profile: '', owner: '', name: '' };
  right: TableLocation = { profile: '', owner: '', name: '' };
  private offset = 0;

  show(tool: Tool, profile = '', source?: SqlSource): void {
    if (this.busy()) return;
    this.tool.set(tool);
    this.profile = this.profiles().some(item => item.id === profile) ? profile : this.profiles()[0]?.id ?? '';
    this.left = { profile: this.profile, owner: '', name: '' };
    this.right = { ...this.left };
    this.term = '';
    this.owner = '';
    this.mode = 'object';
    this.activeOnly = false;
    this.draft.set(tool === 'favorites' && source?.text.trim() ? { id: null, name: '', sql: source.text } : null);
    this.reset();
    this.dialog().nativeElement.showModal();
    const api = window.sqlStudio?.tools;
    if (!api) return;
    if (tool === 'explain' && source) void this.request(() => api.explain(profile, source), rows => this.plan.set(rows));
    if (tool === 'history' || tool === 'favorites' || tool === 'sessions') this.submit();
  }

  close(): void {
    if (!this.busy()) this.dialog().nativeElement.close();
  }

  reset(): void {
    this.notice.set('');
    this.objects.set(null);
    this.sources.set(null);
    this.details.set(null);
    this.plan.set(null);
    this.differences.set(null);
    this.sessions.set(null);
    this.history.set(null);
    this.favorites.set(null);
    this.previous.set([]);
    this.next.set(null);
    this.offset = 0;
  }

  submit(): void {
    if (this.busy()) return;
    this.reset();
    this.load(0, []);
  }

  goNext(): void {
    const offset = this.next();
    if (offset !== null) this.load(offset, [...this.previous(), this.offset]);
  }

  goBack(): void {
    const previous = this.previous();
    const offset = previous.at(-1);
    if (offset !== undefined) this.load(offset, previous.slice(0, -1));
  }

  editFavorite(favorite?: Favorite): void {
    this.draft.set(favorite ? { ...favorite } : { id: null, name: '', sql: '' });
  }

  saveFavorite(): void {
    const api = window.sqlStudio?.tools;
    const entry = this.draft();
    if (!api || !entry) return;
    void this.request(() => api.saveFavorite(entry.id, entry.name, entry.sql), () => this.draft.set(null))
      .then(saved => { if (saved) this.submit(); });
  }

  removeFavorite(favorite: Favorite): void {
    const api = window.sqlStudio?.tools;
    if (!api || !window.confirm(`¿Eliminar «${favorite.name}» de favoritos?`)) return;
    void this.request(() => api.removeFavorite(favorite.id, true), () => this.draft.set(null))
      .then(removed => { if (removed) this.submit(); });
  }

  clearHistory(): void {
    const api = window.sqlStudio?.tools;
    if (!api || !window.confirm('¿Borrar todo el historial SQL local?')) return;
    void this.request(() => api.clearHistory(true), () => undefined).then(cleared => { if (cleared) this.submit(); });
  }

  openQuery(sql: string): void {
    this.close();
    this.openSql.emit(sql);
  }

  openMatch(hit: SourceHit): void {
    this.close();
    const { owner, name, kind, line } = hit;
    this.openSource.emit({ profile: this.profile, object: { owner, name, kind }, line });
  }

  inspect(item: CatalogObject): void {
    const { owner, name, kind } = item;
    if (isPlsqlKind(kind)) {
      this.close();
      this.openSource.emit({ profile: this.profile, object: { owner, name, kind } });
      return;
    }
    const api = window.sqlStudio?.catalog;
    if (api) void this.request(() => api.describe(this.profile, { owner, name, kind }), description => this.details.set(description));
  }

  profileName(id: string): string {
    return this.profiles().find(profile => profile.id === id)?.name ?? 'Sesión guardada';
  }

  historyStatus(status: HistoryEntry['status']): string {
    return status === 'ok' ? 'Correcta' : status === 'error' ? 'Error' : 'Cancelada';
  }

  private load(offset: number, previous: number[]): void {
    const api = window.sqlStudio;
    if (!api || this.busy()) return;
    this.details.set(null);
    const accept = <T>(target: { set(items: T[]): void }) => (page: CatalogPage<T>) => {
      target.set(page.items);
      this.offset = offset;
      this.previous.set(previous);
      this.next.set(page.nextOffset);
    };
    switch (this.tool()) {
      case 'search':
        if (this.mode === 'source') void this.request(
          () => api.tools.source(this.profile, this.term, this.owner.trim(), offset), accept(this.sources));
        else void this.request(() => api.catalog.search(this.profile, this.term, offset), accept(this.objects));
        break;
      case 'compare':
        void this.request(() => api.tools.compare(this.left, this.right), rows => this.differences.set(rows));
        break;
      case 'sessions':
        if (this.profile) void this.request(() => api.tools.sessions(this.profile, this.activeOnly, offset), accept(this.sessions));
        break;
      case 'history':
        void this.request(() => api.tools.history(this.term, offset), accept(this.history));
        break;
      case 'favorites':
        void this.request(() => api.tools.favorites(this.term, offset), accept(this.favorites));
        break;
    }
  }

  private async request<T>(work: () => Promise<ConnectionResult<T>>, accept: (value: T) => void): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(true);
    this.notice.set('');
    try {
      const result = await work();
      if (result.ok) {
        accept(result.value);
        return true;
      }
      this.notice.set(result.message);
    } catch {
      this.notice.set('No se pudo completar la operación.');
    } finally {
      this.busy.set(false);
    }
    return false;
  }
}
