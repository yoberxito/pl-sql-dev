import {
  AfterViewInit, Component, ElementRef, Input, NgZone, OnDestroy, computed, inject, output, signal, viewChild,
} from '@angular/core';
import { LucideAngularModule } from 'lucide-angular';
import { NgTemplateOutlet } from '@angular/common';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
import type { ConnectionProfile } from '../../../shared/connections';
import type { CompilePhase, PlsqlDiagnostic, PlsqlRef, PlsqlSource, PlsqlTab } from '../../../shared/plsql';
import type { SqlSource } from '../../../shared/execution';
import type { EditorApi, EditorDraft, RecentSqlFile, SqlFile, TabDraft } from '../../../shared/editor';
import { formatOracleSql, oracleLanguageId, registerOracleLanguage } from './oracle-language';
import { ExecutionActivity } from '../execution/execution-activity';
import { findPackageRoutine, packageDeclarations, packageExecutionText, packageRoutines, type PackageDeclaration, type PackagePart,
  type PackageRoutine, type PackageRoutineTarget } from './package-file';

const packageKinds = { spec: 'PACKAGE', body: 'PACKAGE BODY' } as const;
const compileStages: Record<CompilePhase, { label: string; completed: number }> = {
  checking: { label: 'Verificando el fuente', completed: 0 },
  compiling: { label: 'Esperando la compilación en Oracle', completed: 1 },
  reading: { label: 'Leyendo diagnósticos de Oracle', completed: 2 },
};

export interface OpenPlsqlRequest { profile: string; object: PlsqlRef; line?: number; routine?: PackageRoutineTarget }
import {
  defaultShortcuts, pressedShortcut, readShortcuts, saveShortcuts, shortcutActions, shortcutLabel,
  type EditorAction, type Shortcuts,
} from './shortcuts';

interface WorkbenchTab {
  id: number;
  file?: SqlFile;
  suggestedName?: string;
  plsql?: PlsqlTab;
  diagnostics: PlsqlDiagnostic[];
  oracleStatus?: string;
  model: monaco.editor.ITextModel;
  savedVersion?: number;
  dirty: boolean;
  position: { line: number; column: number };
  view?: monaco.editor.ICodeEditorViewState | null;
  subscription: monaco.IDisposable;
  packageOutline?: { parts: PackageDeclaration[]; routines: PackageRoutine[] };
  outlineTimer?: ReturnType<typeof setTimeout>;
}

@Component({
  selector: 'sql-studio-workbench',
  standalone: true,
  imports: [LucideAngularModule, NgTemplateOutlet],
  templateUrl: './sql-workbench.component.html',
  styleUrl: './sql-workbench.component.css',
})
export class SqlWorkbenchComponent implements AfterViewInit, OnDestroy {
  @Input() connectionId?: string;
  @Input() profiles: ConnectionProfile[] = [];
  @Input() set theme(value: 'dark' | 'light') {
    this.themeName = value;
    if (this.editor) this.applyTheme();
  }

  readonly cursorChanged = output<{ line: number; column: number; active: boolean }>();
  readonly tabs = signal<WorkbenchTab[]>([]);
  readonly visibleTabs = computed(() => {
    const visible = new Map<number | string, WorkbenchTab>();
    for (const tab of this.tabs()) {
      const key = this.tabKey(tab);
      if (!visible.has(key) || tab.id === this.activeId()) visible.set(key, tab);
    }
    return [...visible.values()];
  });
  readonly activeId = signal(0);
  readonly ready = signal(false);
  readonly busy = signal(false);
  readonly compilePhase = signal('');
  readonly procedureRequested = output<{ profile: string; object: PlsqlRef }>();
  readonly activeTab = computed(() => this.current());
  readonly packageActive = computed(() => {
    const tab = this.current();
    return !!tab && (this.isPackageFile(tab) || this.packageKey(tab) !== undefined);
  });
  readonly routineGroups = computed(() => {
    const tab = this.current();
    if (!tab || !this.packageActive()) return [];
    return (['spec', 'body'] as const).map(kind => {
      const target = this.isPackageFile(tab) ? tab : this.packageTab(tab, kind);
      const outline = target?.packageOutline;
      const part = outline?.parts.find(item => item.kind === kind);
      const next = part && outline?.parts.find(item => item.offset > part.offset);
      const routines = this.isPackageFile(tab)
        ? outline?.routines.filter(item => part && item.offset > part.offset && (!next || item.offset < next.offset))
        : outline?.routines;
      return { kind, label: this.packagePartLabel(kind), routines: target && routines ? routines.map(item => {
        const line = target.model.getPositionAt(item.offset).lineNumber;
        return { key: `${kind}-${item.offset}`, tabId: target.id, line, label: `${item.name} · línea ${line}` };
      }) : [] };
    }).filter(group => group.routines.length);
  });
  readonly plsqlActive = computed(() => !!this.activeTab()?.plsql);
  readonly localPackageActive = computed(() => this.isPackageFile(this.activeTab()));
  readonly hasUnsavedFiles = computed(() => this.tabs().some(tab => tab.dirty && !tab.plsql));
  readonly recentFiles = signal<RecentSqlFile[]>([]);
  readonly status = signal('');
  readonly preferences = signal(readShortcuts());
  readonly shortcutDraft = signal(defaultShortcuts());
  readonly shortcutError = signal('');
  readonly shortcutActions = shortcutActions;
  readonly shortcutLabel = shortcutLabel;

  private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('editorHost');
  readonly compileDialog = viewChild.required<ElementRef<HTMLDialogElement>>('compileDialog');
  private readonly shortcutsDialog = viewChild.required<ElementRef<HTMLDialogElement>>('shortcutsDialog');
  private readonly zone = inject(NgZone);
  private readonly activity = inject(ExecutionActivity);
  private readonly listeners = new AbortController();
  private readonly closed: TabDraft[][] = [];
  private editor?: monaco.editor.IStandaloneCodeEditor;
  private language?: monaco.IDisposable;
  private themeName: 'dark' | 'light' = 'dark';
  private nextId = 1;
  private recoveryTimer?: ReturnType<typeof setTimeout>;
  private destroyed = false;

  async ngAfterViewInit(): Promise<void> {
    this.language = registerOracleLanguage(() => {
      const plsql = this.current()?.plsql;
      return plsql ? (this.connected(plsql.profile) ? plsql.profile : undefined) : this.connectionId;
    });
    this.editor = this.zone.runOutsideAngular(() => monaco.editor.create(this.host().nativeElement, {
      model: null, automaticLayout: true, ariaLabel: 'Editor SQL', lineNumbers: 'on', lineNumbersMinChars: 3,
      minimap: { enabled: false }, scrollBeyondLastLine: false, tabSize: 2, folding: true,
      fontFamily: '"Cascadia Code", Consolas, ui-monospace, monospace', fontSize: 13,
      padding: { top: 10 }, fixedOverflowWidgets: false,
      quickSuggestions: { other: true, comments: false, strings: false },
    }));
    this.applyTheme();
    this.editor.onDidChangeCursorPosition(event => {
      const tab = this.current();
      if (!tab || this.editor?.getModel() !== tab.model) return;
      tab.position = { line: event.position.lineNumber, column: event.position.column };
      this.emitCursor();
      this.queueRecovery();
    });
    window.addEventListener('keydown', event => this.handleShortcut(event), { capture: true, signal: this.listeners.signal });
    window.addEventListener('pagehide', () => this.flushRecovery(), { signal: this.listeners.signal });
    window.addEventListener('beforeunload', () => this.flushRecovery(), { signal: this.listeners.signal });
    await this.restore();
  }

  ngOnDestroy(): void {
    this.flushRecovery();
    this.destroyed = true;
    this.listeners.abort();
    this.editor?.dispose();
    this.language?.dispose();
    for (const tab of this.tabs()) this.disposeTab(tab);
  }

  executionSource(script: boolean): SqlSource | undefined {
    if (this.plsqlActive()) return undefined;
    const model = this.editor?.getModel();
    if (!model) return undefined;
    const packageFile = this.isPackageFile(this.current());
    const source = (text: string, cursor: number) => packageFile ? packageExecutionText(text, cursor) : { text, cursor };
    const selection = this.editor?.getSelection();
    if (!script && selection && !selection.isEmpty()) {
      return { ...source(model.getValueInRange(selection), 0), mode: 'selection', firstLine: selection.startLineNumber };
    }
    const position = this.editor?.getPosition() ?? { lineNumber: 1, column: 1 };
    return { ...source(model.getValue(), model.getOffsetAt(position)), mode: script ? 'script' : 'current', firstLine: 1 };
  }

  executionLocation(): { tabId: number; version: number } | undefined {
    const tab = this.activeTab();
    return tab && { tabId: tab.id, version: tab.model.getVersionId() };
  }

  canRevealExecutionLine(location: { tabId: number; version: number } | undefined): boolean {
    return !!location && this.tabs().some(tab => tab.id === location.tabId && tab.model.getVersionId() === location.version);
  }

  revealExecutionLine(location: { tabId: number; version: number } | undefined, line: number, column: number): void {
    if (!location || !this.canRevealExecutionLine(location)) return;
    this.select(location.tabId);
    this.reveal(line, column);
  }

  packagePartLabel(kind: PackagePart): string {
    return kind === 'spec' ? 'Especificación' : 'Cuerpo';
  }

  hasPackagePart(kind: PackagePart): boolean {
    const tab = this.current();
    return !!tab && (tab.plsql ? !!this.packageTab(tab, kind) || this.connected(tab.plsql.profile)
      : !!tab.packageOutline?.parts.some(part => part.kind === kind));
  }

  packagePartActive(kind: PackagePart): boolean {
    return this.current()?.plsql?.object.kind === packageKinds[kind];
  }

  jumpToPackagePart(kind: PackagePart): void {
    const tab = this.current();
    if (!tab) return;
    if (tab.plsql) {
      const existing = this.packageTab(tab, kind);
      if (existing) this.select(existing.id, true);
      else void this.openPlsql({ profile: tab.plsql.profile, object: { ...tab.plsql.object, kind: packageKinds[kind] } });
      return;
    }
    const part = packageDeclarations(tab.model.getValue()).find(item => item.kind === kind);
    if (!part) return;
    const position = tab.model.getPositionAt(part.offset);
    this.reveal(position.lineNumber, position.column);
  }

  jumpToPackageRoutine(key: string): void {
    const routine = this.routineGroups().flatMap(group => group.routines).find(item => item.key === key);
    if (!routine) return;
    this.select(routine.tabId);
    this.reveal(routine.line, 1);
  }

  private isPackageFile(tab?: WorkbenchTab): boolean {
    return !!(tab?.file?.name ?? tab?.suggestedName)?.toLowerCase().endsWith('.pck');
  }

  private packageKey(tab: WorkbenchTab): string | undefined {
    const source = tab.plsql;
    if (!source || (source.object.kind !== 'PACKAGE' && source.object.kind !== 'PACKAGE BODY')) return undefined;
    return JSON.stringify([source.profile, source.object.owner, source.object.name]);
  }

  tabKey(tab: WorkbenchTab): string | number {
    return this.packageKey(tab) ?? tab.id;
  }

  private packageTab(tab: WorkbenchTab, kind: PackagePart): WorkbenchTab | undefined {
    const key = this.packageKey(tab);
    return key === undefined ? undefined : this.tabs().find(item => item.plsql?.object.kind === packageKinds[kind] && this.packageKey(item) === key);
  }

  async openPlsql(request: OpenPlsqlRequest): Promise<void> {
    const api = window.sqlStudio?.plsql;
    if (!api || this.busy() || !this.ready()) return;
    const same = this.tabs().find(tab => {
      const bound = tab.plsql;
      return bound?.profile === request.profile && bound.object.kind === request.object.kind
        && bound.object.owner === request.object.owner && bound.object.name === request.object.name;
    });
    if (same) {
      this.select(same.id, true);
      this.revealPlsqlRequest(same, request);
      return;
    }
    if (!this.checkTabLimit()) return;
    this.status.set('');
    this.busy.set(true);
    try {
      const result = await api.load(request.profile, request.object);
      if (!result.ok) { this.status.set(result.message); return; }
      if (this.destroyed) return;
      const tab = this.addPlsqlSource(request.profile, request.object, result.value);
      this.select(tab.id, true);
      this.revealPlsqlRequest(tab, request);
      if (this.packageKey(tab) !== undefined && this.tabs().length < 100) {
        const kind = request.object.kind === 'PACKAGE' ? 'body' : 'spec';
        if (!this.packageTab(tab, kind)) {
          const object = { ...request.object, kind: packageKinds[kind] };
          const companion = await api.load(request.profile, object).catch(() => undefined);
          if (!this.destroyed && companion?.ok && this.tabs().length < 100) {
            this.addPlsqlSource(request.profile, object, companion.value);
          }
        }
      }
      this.flushRecovery();
    } catch {
      this.status.set('No se pudo abrir el fuente PL/SQL.');
    } finally {
      this.busy.set(false);
      this.applyReadOnly();
    }
  }

  private revealPlsqlRequest(tab: WorkbenchTab, request: OpenPlsqlRequest): void {
    if (request.routine) {
      const routine = findPackageRoutine(tab.model.getValue(), request.routine);
      if (routine) {
        const position = tab.model.getPositionAt(routine.offset);
        this.reveal(position.lineNumber, position.column);
      } else this.status.set('La rutina ya no aparece en este fuente. Actualiza el explorador para renovar la lista.');
    } else if (request.line && !tab.dirty) this.reveal(request.line, 1);
    else if (request.line) this.status.set('La coincidencia corresponde al fuente en Oracle. Esta pestaña tiene cambios locales.');
  }

  private addPlsqlSource(profile: string, object: PlsqlRef, result: PlsqlSource): WorkbenchTab {
    const { source, revision, editable, diagnostics, status } = result;
    const tab = this.createTab({
      id: this.nextId++, text: source, dirty: false, line: 1, column: 1,
      plsql: { profile, object, revision, editable },
    });
    tab.oracleStatus = status;
    this.setDiagnostics(tab, diagnostics);
    this.tabs.update(tabs => [...tabs, tab]);
    return tab;
  }

  connected(profile: string): boolean {
    return this.profiles.some(item => item.id === profile && item.connected);
  }

  profileName(profile: string): string {
    const current = this.profiles.find(item => item.id === profile);
    return current?.production ? `PRODUCCIÓN · ${current.name}` : current?.name ?? 'Sesión original';
  }

  askCompile(): void {
    if (!this.canCompile()) return;
    this.compileDialog().nativeElement.showModal();
  }

  canCompile(): boolean {
    const tab = this.current()?.plsql;
    return !!tab?.editable && !this.busy() && this.connected(tab.profile);
  }

  async compile(): Promise<void> {
    this.compileDialog().nativeElement.close();
    const api = window.sqlStudio?.plsql;
    const tab = this.current();
    if (!api || !tab?.plsql?.editable || this.busy()) return;
    const plsql = tab.plsql;
    const text = tab.model.getValue();
    const activity = this.activity.start(`Compilar ${plsql.object.name}`);
    const job = crypto.randomUUID();
    this.compilePhase.set('En cola para compilar…');
    activity.stage(this.compilePhase());
    let succeeded = false;
    let stopProgress: (() => void) | undefined;
    this.busy.set(true);
    this.applyReadOnly();
    this.status.set('');
    try {
      stopProgress = api.onCompileProgress(event => {
        if (event.job !== job) return;
        const stage = compileStages[event.phase];
        this.compilePhase.set(stage.label);
        activity.stage(stage.label, stage.completed, 3);
      });
      const result = await api.compile(plsql.profile, plsql.object, plsql.revision, text, true, job);
      if (!result.ok) { this.status.set(result.message); return; }
      if (!result.value.object) { this.status.set(result.value.error ?? 'No se pudo comprobar la compilación.'); return; }
      this.acceptSource(tab, result.value.object);
      const errors = result.value.object.diagnostics.filter(item => item.severity === 'ERROR').length;
      succeeded = !errors && result.value.object.status !== 'INVALID';
      this.status.set(`${result.value.object.status} · ${errors} errores · ${result.value.elapsedMs} ms`);
    } catch {
      this.status.set('No se pudo completar la compilación PL/SQL.');
    } finally {
      stopProgress?.();
      activity.finish(succeeded ? 'ok' : 'error');
      this.compilePhase.set('');
      this.busy.set(false);
      this.applyReadOnly();
    }
  }

  async reloadPlsql(): Promise<void> {
    const api = window.sqlStudio?.plsql;
    const tab = this.current();
    if (!api || !tab?.plsql || this.busy()) return;
    if (tab.dirty && !window.confirm('¿Descartar las ediciones locales y volver a leer ALL_SOURCE?')) return;
    const { profile, object } = tab.plsql;
    this.busy.set(true);
    this.applyReadOnly();
    this.status.set('');
    try {
      const result = await api.load(profile, object);
      if (result.ok) this.acceptSource(tab, result.value);
      else this.status.set(result.message);
    } catch {
      this.status.set('No se pudo recargar el fuente PL/SQL.');
    } finally {
      this.busy.set(false);
      this.applyReadOnly();
    }
  }

  jumpToDiagnostic(diagnostic: PlsqlDiagnostic): void {
    this.reveal(diagnostic.line, diagnostic.column);
  }

  private reveal(line: number, column: number): void {
    const tab = this.current();
    if (!tab || !this.editor || line < 1) return;
    const position = tab.model.validatePosition({
      lineNumber: line,
      column: Math.max(1, column),
    });
    this.editor.setPosition(position);
    this.editor.revealPositionInCenter(position);
    this.editor.focus();
  }

  private acceptSource(tab: WorkbenchTab, source: PlsqlSource): void {
    if (!tab.plsql) return;
    if (source.source !== tab.model.getValue()) {
      const selection = this.current() === tab ? this.editor?.getSelections() ?? null : null;
      tab.model.pushStackElement();
      tab.model.pushEditOperations(selection, [{ range: tab.model.getFullModelRange(), text: source.source }], () => selection);
      tab.model.pushStackElement();
    }
    tab.plsql = { ...tab.plsql, revision: source.revision, editable: source.editable };
    tab.savedVersion = tab.model.getAlternativeVersionId();
    tab.dirty = false;
    tab.oracleStatus = source.status;
    this.setDiagnostics(tab, source.diagnostics);
    this.tabs.update(tabs => [...tabs]);
    this.flushRecovery();
  }

  private setDiagnostics(tab: WorkbenchTab, diagnostics: PlsqlDiagnostic[]): void {
    tab.diagnostics = diagnostics;
    monaco.editor.setModelMarkers(tab.model, 'oracle-plsql', diagnostics.filter(item => item.line > 0).map(item => {
      const position = tab.model.validatePosition({ lineNumber: item.line, column: Math.max(1, item.column) });
      return {
        startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
        startColumn: position.column, endColumn: position.column + 1,
        severity: item.severity === 'WARNING' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Error,
        source: 'Oracle', message: item.message.trim(),
      };
    }));
  }

  private applyReadOnly(): void {
    const tab = this.current()?.plsql;
    this.editor?.updateOptions({ readOnly: !!tab && (!tab.editable || this.busy()) });
  }

  action(id: EditorAction): void {
    switch (id) {
      case 'new': this.newTab(); break;
      case 'open': void this.openFile(); break;
      case 'save': void this.saveFile(false); break;
      case 'saveAs': void this.saveFile(true); break;
      case 'find': this.runEditorAction('actions.find'); break;
      case 'replace': this.runEditorAction('editor.action.startFindReplaceAction'); break;
      case 'format': this.formatDocument(); break;
      case 'suggest': this.runEditorAction('editor.action.triggerSuggest'); break;
      case 'reopen': this.reopenTab(); break;
    }
  }

  newTab(text = '', suggestedName?: string): void {
    if (!this.ready() || !this.checkTabLimit()) return;
    const tab = this.createTab({ id: this.nextId++, text, suggestedName, dirty: !!text, line: 1, column: 1 });
    this.tabs.update(tabs => [...tabs, tab]);
    this.select(tab.id, true);
  }

  name(tab: WorkbenchTab): string {
    if (tab.plsql) {
      const name = `${tab.plsql.object.owner}.${tab.plsql.object.name}`;
      return this.packageKey(tab) === undefined ? `${name} · ${tab.plsql.object.kind}` : name;
    }
    return tab.file?.name ?? tab.suggestedName ?? `consulta_${tab.id}.sql`;
  }

  tabDirty(tab: WorkbenchTab): boolean {
    const key = this.tabKey(tab);
    return this.tabs().some(item => this.tabKey(item) === key && item.dirty);
  }

  select(id: number, focus = false): void {
    const previous = this.current();
    if (id !== this.activeId()) {
      if (previous) previous.view = this.editor?.saveViewState();
      this.activeId.set(id);
      const tab = this.current();
      this.zone.runOutsideAngular(() => {
        this.editor?.setModel(tab?.model ?? null);
        if (tab?.view) this.editor?.restoreViewState(tab.view);
        else if (tab) this.editor?.setPosition({ lineNumber: tab.position.line, column: tab.position.column });
      });
      this.applyReadOnly();
      this.emitCursor();
      this.queueRecovery();
    }
    if (focus) {
      requestAnimationFrame(() => {
        if (this.activeId() !== id) return;
        this.editor?.layout();
        this.editor?.focus();
        document.getElementById(`sql-tab-${id}`)?.scrollIntoView({ block: 'nearest' });
      });
    }
  }

  navigate(event: KeyboardEvent, id: number): void {
    const tabs = this.visibleTabs();
    const current = tabs.findIndex(tab => tab.id === id);
    const navigation: Record<string, number> = {
      ArrowLeft: (current - 1 + tabs.length) % tabs.length,
      ArrowRight: (current + 1) % tabs.length,
      Home: 0, End: tabs.length - 1,
    };
    if (!Object.hasOwn(navigation, event.key)) return;
    event.preventDefault();
    const next = tabs[navigation[event.key]].id;
    this.select(next);
    document.getElementById(`sql-tab-${next}`)?.focus();
  }

  closeActive(): void {
    const tab = this.current();
    if (tab) this.close(tab);
  }

  closeAll(): void {
    const tabs = this.tabs();
    if (this.busy() || !tabs.length) return;
    if (tabs.some(tab => tab.dirty) && !window.confirm('¿Cerrar todas las pestañas? Hay cambios sin guardar.')) return;
    const active = this.current();
    const ordered = active ? [...tabs.filter(tab => tab !== active), active] : tabs;
    this.rememberClosed(ordered);
    this.select(0);
    this.tabs.set([]);
    for (const tab of tabs) this.disposeTab(tab);
    this.flushRecovery();
  }

  close(tab: WorkbenchTab): void {
    if (this.busy()) return;
    const key = this.tabKey(tab);
    if (this.tabDirty(tab) && !window.confirm('¿Cerrar la pestaña con cambios sin guardar?')) return;
    const previous = this.tabs();
    const position = this.visibleTabs().findIndex(item => this.tabKey(item) === key);
    const group = previous.filter(item => this.tabKey(item) === key);
    this.rememberClosed([...group.filter(item => item !== tab), tab]);
    const active = group.some(item => item.id === this.activeId());
    this.tabs.set(previous.filter(item => this.tabKey(item) !== key));
    if (active) {
      const remaining = this.visibleTabs();
      this.select(remaining[Math.min(position, remaining.length - 1)]?.id ?? 0);
    }
    for (const item of group) this.disposeTab(item);
    this.flushRecovery();
  }

  openShortcuts(): void {
    this.shortcutError.set('');
    this.shortcutDraft.set({ ...this.preferences() });
    this.shortcutsDialog().nativeElement.showModal();
  }

  recordShortcut(event: KeyboardEvent, id: EditorAction): void {
    if (event.key === 'Tab' || event.key === 'Escape') return;
    event.preventDefault();
    const shortcut = pressedShortcut(event);
    if (!shortcut) return;
    if (Object.entries(this.shortcutDraft()).some(([action, key]) => action !== id && key === shortcut)) {
      this.shortcutError.set('Esa combinación ya está asignada.');
      return;
    }
    this.shortcutDraft.update(keys => ({ ...keys, [id]: shortcut }));
    this.shortcutError.set('');
  }

  resetShortcuts(): void {
    this.shortcutDraft.set(defaultShortcuts());
    this.shortcutError.set('');
  }

  closeShortcuts(save = false): void {
    if (save) {
      try {
        saveShortcuts(this.shortcutDraft());
        this.preferences.set(this.shortcutDraft());
      } catch {
        this.shortcutError.set('No se pudieron guardar los atajos.');
        return;
      }
    }
    this.shortcutsDialog().nativeElement.close();
  }

  private handleShortcut(event: KeyboardEvent): void {
    if (event.repeat || event.isComposing || document.querySelector('dialog[open]')) return;
    const key = pressedShortcut(event);
    if (!key) return;
    const command = shortcutActions.find(({ id }) => this.preferences()[id] === key);
    if (!command && !shortcutActions.some(action => action.key === key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (command) this.action(command.id);
  }

  private runEditorAction(id: string): void {
    if (!this.current()) return;
    this.editor?.focus();
    void this.editor?.getAction(id)?.run().catch(error => {
      if (error instanceof Error && error.name === 'Canceled') return;
      this.status.set('No se pudo completar la acción del editor.');
    });
  }

  private formatDocument(): void {
    const tab = this.current();
    if (!tab || (tab.plsql && (!tab.plsql.editable || this.busy())) || !this.editor) return;
    try {
      const text = formatOracleSql(tab.model.getValue());
      if (text === tab.model.getValue()) return;
      this.editor.pushUndoStop();
      this.editor.executeEdits('format-oracle-sql', [{ range: tab.model.getFullModelRange(), text }]);
      this.editor.pushUndoStop();
      this.status.set('');
    } catch {
      this.status.set('No se pudo formatear esta sentencia SQL o PL/SQL.');
    }
  }

  private current(): WorkbenchTab | undefined {
    return this.tabs().find(tab => tab.id === this.activeId());
  }

  private createTab(draft: TabDraft): WorkbenchTab {
    const model = monaco.editor.createModel(draft.text, oracleLanguageId, monaco.Uri.parse(`inmemory://sql-studio/${draft.id}.sql`));
    const tab: WorkbenchTab = {
      id: draft.id, file: draft.file, suggestedName: draft.suggestedName, plsql: draft.plsql, diagnostics: [], model, dirty: draft.dirty,
      savedVersion: draft.dirty ? undefined : model.getAlternativeVersionId(),
      position: { line: draft.line, column: draft.column },
      subscription: model.onDidChangeContent(() => {
        tab.dirty = tab.savedVersion !== model.getAlternativeVersionId();
        if (tab.plsql && tab.diagnostics.length) this.setDiagnostics(tab, []);
        if (tab.packageOutline) {
          clearTimeout(tab.outlineTimer);
          tab.outlineTimer = setTimeout(() => {
            this.refreshPackageOutline(tab);
            this.tabs.update(tabs => [...tabs]);
          }, 200);
        }
        this.tabs.update(tabs => [...tabs]);
        this.queueRecovery();
      }),
    };
    this.refreshPackageOutline(tab);
    return tab;
  }

  private refreshPackageOutline(tab: WorkbenchTab): void {
    if (this.isPackageFile(tab) || this.packageKey(tab) !== undefined) {
      const text = tab.model.getValue();
      tab.packageOutline = { parts: this.isPackageFile(tab) ? packageDeclarations(text) : [], routines: packageRoutines(text) };
    } else tab.packageOutline = undefined;
  }

  private disposeTab(tab: WorkbenchTab): void {
    clearTimeout(tab.outlineTimer);
    tab.subscription.dispose();
    tab.model.dispose();
  }

  private applyTheme(): void {
    monaco.editor.setTheme(this.themeName === 'dark' ? 'vs-dark' : 'vs');
  }

  private emitCursor(): void {
    const tab = this.current();
    this.cursorChanged.emit({ ...(tab?.position ?? { line: 1, column: 1 }), active: !!tab });
  }

  private checkTabLimit(count = 1): boolean {
    if (this.tabs().length + count <= 100) return true;
    this.status.set('El editor admite hasta 100 pestañas.');
    return false;
  }

  private reopenTab(): void {
    const drafts = this.closed.at(-1);
    if (!this.ready() || !drafts || !this.checkTabLimit(drafts.length)) return;
    this.closed.pop();
    const restored = drafts.map(draft => this.createTab({ ...draft, id: this.nextId++ }));
    this.tabs.update(tabs => [...tabs, ...restored]);
    this.select(restored.at(-1)!.id, true);
  }

  private rememberClosed(tabs: WorkbenchTab[]): void {
    this.closed.push(tabs.map(tab => this.tabDraft(tab)));
    if (this.closed.length > 6) this.closed.shift();
  }

  async refreshRecentFiles(): Promise<void> {
    const result = await window.sqlStudio?.editor.recent().catch(() => undefined);
    if (result?.ok) this.recentFiles.set(result.value);
  }

  async openFile(recentId?: string): Promise<void> {
    const api = window.sqlStudio?.editor;
    if (!api || !this.ready() || this.busy()) return;
    this.busy.set(true);
    try {
      const result = await (recentId ? api.openRecent(recentId) : api.open());
      if (!result.ok) { this.status.set(result.message); return; }
      if (!result.value) return;
      const { file, text } = result.value;
      const previous = this.tabs().find(tab => tab.file?.id === file.id);
      if (previous) {
        if (previous.file?.revision !== file.revision && !previous.dirty) {
          previous.model.setValue(text);
          previous.savedVersion = previous.model.getAlternativeVersionId();
          previous.file = file;
          previous.dirty = false;
          this.tabs.update(tabs => [...tabs]);
          this.queueRecovery();
        }
        this.select(previous.id, true);
      } else if (this.checkTabLimit()) {
        const tab = this.createTab({ id: this.nextId++, file, text, dirty: false, line: 1, column: 1 });
        this.tabs.update(tabs => [...tabs, tab]);
        this.select(tab.id, true);
      }
      this.status.set('');
    } catch {
      this.status.set('No se pudo abrir el archivo SQL o PL/SQL.');
    } finally {
      this.busy.set(false);
      this.applyReadOnly();
    }
  }

  private async saveFile(as: boolean): Promise<void> {
    const api = window.sqlStudio?.editor;
    const tab = this.current();
    if (!api || !tab || this.busy()) return;
    this.busy.set(true);
    try {
      await this.persistFile(api, tab, as);
    } catch {
      this.status.set('No se pudo guardar el archivo SQL.');
    } finally {
      this.busy.set(false);
      this.applyReadOnly();
    }
  }

  async saveAll(): Promise<void> {
    const api = window.sqlStudio?.editor;
    if (!api || this.busy()) return;
    const pending = this.tabs().filter(tab => tab.dirty && !tab.plsql);
    this.busy.set(true);
    try {
      for (const tab of pending) {
        if (!(await this.persistFile(api, tab, false))) return;
      }
      this.status.set(`${pending.length} archivos guardados`);
    } catch {
      this.status.set('No se pudieron guardar todos los archivos SQL.');
    } finally {
      this.busy.set(false);
      this.applyReadOnly();
    }
  }

  async saveWorkspace(): Promise<void> {
    const api = window.sqlStudio?.editor;
    if (!api || this.busy() || !this.tabs().length) return;
    this.busy.set(true);
    try {
      const result = await api.saveWorkspace(this.snapshot());
      if (!result.ok) this.status.set(result.message);
      else if (result.value) this.status.set(`Plan guardado: ${result.value}`);
    } catch {
      this.status.set('No se pudo guardar el plan de trabajo.');
    } finally {
      this.busy.set(false);
    }
  }

  async openWorkspace(): Promise<void> {
    const api = window.sqlStudio?.editor;
    if (!api || !this.ready() || this.busy()) return;
    this.busy.set(true);
    try {
      const result = await api.openWorkspace();
      if (!result.ok) { this.status.set(result.message); return; }
      const draft = result.value;
      if (!draft || !this.checkTabLimit(draft.tabs.length)) return;
      if (!draft.tabs.length) { this.status.set('El plan de trabajo no contiene pestañas.'); return; }
      const active = draft.tabs.findIndex(tab => tab.id === draft.activeId);
      const added = draft.tabs.map(tab => this.createTab({ ...tab, id: this.nextId++ }));
      this.tabs.update(tabs => [...tabs, ...added]);
      this.select((added[active] ?? added[0]).id, true);
      this.status.set(`${added.length} pestañas abiertas desde el plan de trabajo`);
    } catch {
      this.status.set('No se pudo abrir el plan de trabajo.');
    } finally {
      this.busy.set(false);
    }
  }

  private async persistFile(api: EditorApi, tab: WorkbenchTab, as: boolean): Promise<boolean> {
    const text = tab.model.getValue();
    const version = tab.model.getAlternativeVersionId();
    const target = tab.plsql ? `${tab.plsql.object.name.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 110)}.sql` : this.name(tab);
    const result = !as && tab.file && !tab.plsql ? await api.save(tab.file, text) : await api.saveAs(target, text);
    if (!result.ok) { this.status.set(result.message); return false; }
    if (!result.value) return false;
    if (tab.plsql) {
      this.status.set(`Copia guardada: ${result.value.name}`);
      return true;
    }
    tab.file = result.value;
    this.refreshPackageOutline(tab);
    tab.savedVersion = version;
    tab.dirty = tab.model.getAlternativeVersionId() !== version;
    this.tabs.update(tabs => [...tabs]);
    this.flushRecovery();
    this.status.set(`Guardado: ${tab.file.name}`);
    return true;
  }

  private async restore(): Promise<void> {
    const result = await window.sqlStudio?.editor.recover().catch(() => undefined);
    if (this.destroyed) return;
    if (result?.ok && result.value) {
      const tabs = result.value.tabs.map(draft => this.createTab(draft));
      this.nextId = Math.max(0, ...tabs.map(tab => tab.id)) + 1;
      this.tabs.set(tabs);
      this.select(result.value.activeId);
    } else {
      if (result && !result.ok) this.status.set(result.message);
      const first = this.createTab({ id: this.nextId++, text: '', dirty: false, line: 1, column: 1 });
      this.tabs.set([first]);
      this.select(first.id);
    }
    this.ready.set(true);
  }

  private tabDraft(tab: WorkbenchTab): TabDraft {
    return { id: tab.id, text: tab.model.getValue(), file: tab.file, suggestedName: tab.suggestedName, plsql: tab.plsql, dirty: tab.dirty, ...tab.position };
  }

  private snapshot(): EditorDraft {
    return { tabs: this.tabs().map(tab => this.tabDraft(tab)), activeId: this.activeId() };
  }

  private queueRecovery(): void {
    clearTimeout(this.recoveryTimer);
    if (this.ready()) {
      this.recoveryTimer = setTimeout(() => this.flushRecovery(), 200);
    }
  }

  private flushRecovery(): void {
    clearTimeout(this.recoveryTimer);
    const api = window.sqlStudio?.editor;
    if (!api || !this.ready() || this.destroyed) return;
    void api.remember(this.snapshot()).then(result => {
      if (!result.ok) this.status.set(result.message);
    }).catch(() => this.status.set('No se pudo guardar la sesión del editor.'));
  }
}
