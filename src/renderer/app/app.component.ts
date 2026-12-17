import { JsonPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Component, computed, effect, inject, OnInit, signal, viewChild } from '@angular/core';
import { MatMenuModule } from '@angular/material/menu';
import { LucideAngularModule } from 'lucide-angular';
import type { ConnectionProfile } from '../../shared/connections';
import { CatalogComponent } from './catalog/catalog.component';
import type { TableRef } from '../../shared/grid';
import { ImportWizardComponent } from './transfer/import-wizard.component';
import { ProcedureRunnerComponent } from './plsql/procedure-runner.component';
import { ToolsComponent } from './tools/tools.component';
import { DbmsOutputComponent } from './tools/dbms-output.component';
import { ResultGridComponent } from './grid/result-grid.component';
import { ExecutionUi } from './execution/execution-ui';
import { ExecutionActivity } from './execution/execution-activity';
import { SqlWorkbenchComponent } from './editor/sql-workbench.component';
import { adminTemplates, commandTemplate, objectTemplates, programTemplates, testTemplate } from './editor/oracle-templates';
import { ConnectionsComponent } from './connections/connections.component';
import {
  clampPanelSize, defaultLayout, panelLimits, readLayout, saveLayout,
  type PanelSize, type WorkspaceLayout,
} from './workspace-layout';

interface PanelDrag {
  panel: PanelSize;
  pointerId: number;
  origin: number;
  size: number;
  events: AbortController;
}

@Component({
  selector: 'sql-studio-root',
  standalone: true,
  imports: [MatMenuModule, LucideAngularModule, ConnectionsComponent, CatalogComponent, SqlWorkbenchComponent, FormsModule, JsonPipe, ResultGridComponent, ImportWizardComponent, ProcedureRunnerComponent, ToolsComponent, DbmsOutputComponent],
  providers: [ExecutionUi],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent implements OnInit {
  readonly layout = signal(readLayout());
  readonly limits = panelLimits;
  readonly version = signal('');
  readonly connectionProfiles = signal<ConnectionProfile[]>([]);
  readonly connectedProfiles = computed(() => this.connectionProfiles().filter(profile => profile.connected));
  readonly activeConnections = computed(() => this.connectionProfiles().filter(profile => profile.connected).length);
  readonly desktopStatus = signal('Iniciando…');
  readonly output = signal<'results' | 'messages' | 'dbms'>('results');
  readonly cursor = signal({ line: 1, column: 1, active: false });
  readonly execution = inject(ExecutionUi);
  readonly executionActivity = inject(ExecutionActivity);
  readonly toggleToolOption = (value: boolean) => !value;
  readonly tableBrowse = signal<{ profile: string; table: TableRef } | undefined>(undefined);
  private readonly resultGrid = viewChild(ResultGridComponent);
  readonly editorConnection = signal<string | undefined>(undefined);
  readonly executionLocation = signal<ReturnType<SqlWorkbenchComponent['executionLocation']>>(undefined);
  readonly programTemplates = programTemplates;
  readonly objectTemplates = objectTemplates;
  readonly adminTemplates = adminTemplates;
  readonly testTemplate = testTemplate;
  readonly commandTemplate = commandTemplate;
  productionTarget(workbench: SqlWorkbenchComponent): ConnectionProfile | undefined {
    const id = workbench.activeTab()?.plsql?.profile ?? this.editorConnection();
    return this.connectedProfiles().find(profile => profile.id === id && profile.production);
  }

  private drag?: PanelDrag;

  constructor() {
    effect(() => {
      document.body.dataset['theme'] = this.layout().theme;
    });
  }

  async ngOnInit(): Promise<void> {
    if (!window.sqlStudio) {
      this.desktopStatus.set('Modo navegador');
      return;
    }

    try {
      const { version, legacyLayout } = await window.sqlStudio.getAppInfo();
      if (legacyLayout !== undefined) {
        const migrated = readLayout(legacyLayout);
        this.layout.set(migrated);
        saveLayout(migrated);
      }
      this.version.set(version);
      this.desktopStatus.set('Sin conexión');
    } catch (error) {
      console.error('No se pudo obtener la versión de escritorio:', error);
      this.desktopStatus.set('Error de comunicación');
    }
  }

  play(workbench: SqlWorkbenchComponent, dialog: HTMLDialogElement): void {
    if (workbench.plsqlActive()) workbench.askCompile();
    else void this.runSql(workbench, workbench.localPackageActive(), dialog);
  }

  async runSql(workbench: SqlWorkbenchComponent, script: boolean, dialog: HTMLDialogElement): Promise<void> {
    const profile = this.connectionProfiles().find(item => item.id === this.editorConnection() && item.connected);
    const source = workbench.executionSource(script);
    if (!profile || !source || !this.leaveGrid()) return;
    this.executionLocation.set(workbench.executionLocation());
    this.tableBrowse.set(undefined);
    this.showResults();
    if (await this.execution.prepare(profile.id, this.profileName(profile.id) ?? profile.name, source)) dialog.showModal();
  }

  confirmExecution(dialog: HTMLDialogElement): void {
    const ddl = this.execution.prepared()?.plan.implicitCommitLines.length;
    if (!this.execution.confirm()) return;
    if (ddl) this.output.set('messages');
    dialog.close();
  }

  profileName(id: string): string | undefined {
    const profile = this.connectionProfiles().find(item => item.id === id);
    return profile?.production ? `${profile.name} · PRODUCCIÓN` : profile?.name;
  }

  isProduction(id: string | undefined): boolean {
    return this.connectionProfiles().some(profile => profile.id === id && profile.production);
  }

  openTable(request: { profile: string; table: TableRef }): void {
    if (!this.leaveGrid()) return;
    this.tableBrowse.set(request);
    this.showResults();
  }

  showMessages(): void {
    if (this.leaveGrid()) this.output.set('messages');
  }

  selectStatement(index: number): void {
    if (index === this.execution.selected() || !this.leaveGrid()) return;
    this.execution.selected.set(index);
  }

  transactionProfile(workbench: SqlWorkbenchComponent): ConnectionProfile | undefined {
    const grid = this.resultGrid();
    const profileId = workbench.activeTab()?.plsql?.profile ?? (grid?.grid() ? grid.profileId : this.editorConnection());
    return this.connectedProfiles().find(item => item.id === profileId);
  }

  runTransaction(action: 'commit' | 'rollback', workbench: SqlWorkbenchComponent): void {
    const profile = this.transactionProfile(workbench);
    if (!profile) return;
    const grid = this.resultGrid();
    if (grid?.grid() && grid.profileId === profile.id) {
      void grid.transaction(action);
      return;
    }
    const confirmed = action === 'commit' && profile.production === true;
    if (confirmed && !window.confirm(`¿Confirmar los cambios pendientes en PRODUCCIÓN · ${profile.name}?`)) return;
    if (!this.leaveGrid()) return;
    this.tableBrowse.set(undefined);
    this.showResults();
    void this.execution.transaction(profile.id, this.profileName(profile.id) ?? profile.name, action, confirmed);
  }

  private leaveGrid(): boolean {
    const grid = this.resultGrid();
    if (grid?.busy()) return false;
    return !grid?.draft().size || window.confirm('¿Descartar los cambios de la grilla sin aplicar?');
  }

  private showResults(): void {
    if (!this.layout().resultsVisible) this.updateLayout({ resultsVisible: true });
    this.output.set('results');
  }

  togglePanel(panel: 'explorerVisible' | 'resultsVisible'): void {
    if (panel === 'resultsVisible' && this.layout().resultsVisible && !this.leaveGrid()) return;
    this.updateLayout({ [panel]: !this.layout()[panel] });
  }

  toggleTheme(): void {
    this.updateLayout({ theme: this.layout().theme === 'dark' ? 'light' : 'dark' });
  }

  resetLayout(): void {
    this.updateLayout({
      explorerVisible: defaultLayout.explorerVisible,
      resultsVisible: defaultLayout.resultsVisible,
      explorerWidth: defaultLayout.explorerWidth,
      resultsHeight: defaultLayout.resultsHeight,
    });
  }

  startDrag(event: PointerEvent, panel: PanelSize, element: HTMLElement): void {
    if (event.button !== 0 || this.drag) return;
    const position = element.getBoundingClientRect();
    const events = new AbortController();
    this.drag = {
      events,
      panel,
      pointerId: event.pointerId,
      origin: this.pointerPosition(event, panel),
      size: panel === 'explorerWidth' ? position.width : position.height,
    };
    window.addEventListener('pointermove', next => this.moveDrag(next), { signal: events.signal });
    window.addEventListener('pointerup', next => this.finishDrag(next), { signal: events.signal });
    window.addEventListener('pointercancel', next => this.finishDrag(next), { signal: events.signal });
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  private moveDrag(event: PointerEvent): void {
    const drag = this.drag;
    if (drag?.pointerId !== event.pointerId) return;
    if (event.buttons === 0) {
      this.finishDrag(event);
      return;
    }
    const direction = drag.panel === 'explorerWidth' ? 1 : -1;
    const delta = this.pointerPosition(event, drag.panel) - drag.origin;
    const size = clampPanelSize(drag.panel, drag.size + direction * delta);
    this.layout.update(layout => ({ ...layout, [drag.panel]: size }));
  }

  finishDrag(event: PointerEvent): void {
    if (this.drag?.pointerId !== event.pointerId) return;
    this.drag.events.abort();
    this.drag = undefined;
    saveLayout(this.layout());
  }

  resizeWithKeyboard(event: KeyboardEvent, panel: PanelSize): void {
    const horizontal = panel === 'explorerWidth';
    const step = event.shiftKey ? 32 : 12;
    const separator = event.currentTarget as HTMLElement;
    const controlled = document.getElementById(separator.getAttribute('aria-controls') ?? '');
    const bounds = controlled?.getBoundingClientRect();
    const current = (horizontal ? bounds?.width : bounds?.height) ?? this.layout()[panel];
    const sizes: Record<string, number> = {
      [horizontal ? 'ArrowLeft' : 'ArrowDown']: current - step,
      [horizontal ? 'ArrowRight' : 'ArrowUp']: current + step,
      Home: panelLimits[panel].min,
      End: panelLimits[panel].max,
    };
    if (!Object.hasOwn(sizes, event.key)) return;
    event.preventDefault();
    this.updateLayout({ [panel]: clampPanelSize(panel, sizes[event.key]) });
  }

  private pointerPosition(event: PointerEvent, panel: PanelSize): number {
    return panel === 'explorerWidth' ? event.clientX : event.clientY;
  }

  private updateLayout(change: Partial<WorkspaceLayout>): void {
    this.layout.update(layout => ({ ...layout, ...change }));
    saveLayout(this.layout());
  }

}
