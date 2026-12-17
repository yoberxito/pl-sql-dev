import { TOOL_CHANNELS } from '../shared/tools';
import { contextBridge, ipcRenderer } from 'electron';
import { CATALOG_CHANNELS } from '../shared/catalog';
import { CONNECTION_CHANNELS } from '../shared/connections';
import { EDITOR_CHANNELS } from '../shared/editor';
import { EXECUTION_CHANNELS, type ExecutionProgress } from '../shared/execution';
import { GRID_CHANNELS } from '../shared/grid';
import { TRANSFER_CHANNELS } from '../shared/transfer';
import { PLSQL_CHANNELS, type CompileProgress } from '../shared/plsql';
import { GET_APP_INFO, type DesktopApi } from '../shared/desktop-api';

const desktop: DesktopApi = {
  tools: {
    explain: (profile, source) => ipcRenderer.invoke(TOOL_CHANNELS.explain, profile, source),
    source: (profile, text, owner, offset) => ipcRenderer.invoke(TOOL_CHANNELS.source, profile, text, owner, offset),
    sessions: (profile, active, offset) => ipcRenderer.invoke(TOOL_CHANNELS.sessions, profile, active, offset),
    compare: (left, right) => ipcRenderer.invoke(TOOL_CHANNELS.compare, left, right),
    history: (text, offset) => ipcRenderer.invoke(TOOL_CHANNELS.history, text, offset),
    clearHistory: (confirmed = false) => ipcRenderer.invoke(TOOL_CHANNELS.clearHistory, confirmed),
    favorites: (text, offset) => ipcRenderer.invoke(TOOL_CHANNELS.favorites, text, offset),
    saveFavorite: (id, name, sql) => ipcRenderer.invoke(TOOL_CHANNELS.saveFavorite, id, name, sql),
    removeFavorite: (id, confirmed = false) => ipcRenderer.invoke(TOOL_CHANNELS.removeFavorite, id, confirmed),
  },
  getAppInfo: () => ipcRenderer.invoke(GET_APP_INFO),
  grid: {
    open: (profile, table) => ipcRenderer.invoke(GRID_CHANNELS.open, profile, table),
    refresh: id => ipcRenderer.invoke(GRID_CHANNELS.refresh, id),
    expand: (id, confirmed = false) => ipcRenderer.invoke(GRID_CHANNELS.expand, id, confirmed),
    more: id => ipcRenderer.invoke(GRID_CHANNELS.more, id),
    closeResults: id => ipcRenderer.invoke(GRID_CHANNELS.closeResults, id),
    apply: (id, changes, confirmed) => ipcRenderer.invoke(GRID_CHANNELS.apply, id, changes, confirmed),
    applyAndCommit: (id, changes, confirmed) => ipcRenderer.invoke(GRID_CHANNELS.applyAndCommit, id, changes, confirmed),
    readClipboard: () => ipcRenderer.invoke(GRID_CHANNELS.readClipboard),
    writeClipboard: text => ipcRenderer.invoke(GRID_CHANNELS.writeClipboard, text),
  },
  plsql: {
    load: (profile, ref) => ipcRenderer.invoke(PLSQL_CHANNELS.load, profile, ref),
    compile: (profile, ref, revision, source, confirmed, job) =>
      ipcRenderer.invoke(PLSQL_CHANNELS.compile, profile, ref, revision, source, confirmed, job),
    onCompileProgress: listener => {
      const receive = (_event: Electron.IpcRendererEvent, progress: CompileProgress) => listener(progress);
      ipcRenderer.on(PLSQL_CHANNELS.compileProgress, receive);
      return () => ipcRenderer.removeListener(PLSQL_CHANNELS.compileProgress, receive);
    },
    routines: (profile, ref) => ipcRenderer.invoke(PLSQL_CHANNELS.routines, profile, ref),
    routineDetails: (profile, ref) => ipcRenderer.invoke(PLSQL_CHANNELS.routineDetails, profile, ref),
    invoke: (profile, ref, id, signature, values, capture = false, confirmed = false) => ipcRenderer.invoke(PLSQL_CHANNELS.invoke, profile, ref, id, signature, values, capture, confirmed),
  },
  transfer: {
    open: delimiter => ipcRenderer.invoke(TRANSFER_CHANNELS.open, delimiter),
    sheet: (file, sheet, header) => ipcRenderer.invoke(TRANSFER_CHANNELS.sheet, file, sheet, header),
    target: (profile, table) => ipcRenderer.invoke(TRANSFER_CHANNELS.target, profile, table),
    preview: request => ipcRenderer.invoke(TRANSFER_CHANNELS.preview, request),
    apply: (plan, policy, confirmed) => ipcRenderer.invoke(TRANSFER_CHANNELS.apply, plan, policy, confirmed),
    save: data => ipcRenderer.invoke(TRANSFER_CHANNELS.save, data),
  },
  execution: {
    preview: (source, profile) => ipcRenderer.invoke(EXECUTION_CHANNELS.preview, source, profile),
    run: (profile, job, source, binds, confirmed, options = { captureOutput: false, recordHistory: true }) =>
      ipcRenderer.invoke(EXECUTION_CHANNELS.run, profile, job, source, binds, confirmed, options),
    onProgress: listener => {
      const receive = (_event: Electron.IpcRendererEvent, progress: ExecutionProgress) => listener(progress);
      ipcRenderer.on(EXECUTION_CHANNELS.progress, receive);
      return () => ipcRenderer.removeListener(EXECUTION_CHANNELS.progress, receive);
    },
    cancel: job => ipcRenderer.invoke(EXECUTION_CHANNELS.cancel, job),
    more: cursor => ipcRenderer.invoke(EXECUTION_CHANNELS.more, cursor),
    closeResults: cursor => ipcRenderer.invoke(EXECUTION_CHANNELS.closeResults, cursor),
    transaction: (profile, action, confirmed = false) => ipcRenderer.invoke(EXECUTION_CHANNELS.transaction, profile, action, confirmed),
  },
  editor: {
    open: () => ipcRenderer.invoke(EDITOR_CHANNELS.open),
    recent: () => ipcRenderer.invoke(EDITOR_CHANNELS.recent),
    openRecent: id => ipcRenderer.invoke(EDITOR_CHANNELS.openRecent, id),
    save: (file, text) => ipcRenderer.invoke(EDITOR_CHANNELS.save, file, text),
    saveAs: (name, text) => ipcRenderer.invoke(EDITOR_CHANNELS.saveAs, name, text),
    saveWorkspace: draft => ipcRenderer.invoke(EDITOR_CHANNELS.saveWorkspace, draft),
    openWorkspace: () => ipcRenderer.invoke(EDITOR_CHANNELS.openWorkspace),
    recover: () => ipcRenderer.invoke(EDITOR_CHANNELS.recover),
    remember: draft => ipcRenderer.invoke(EDITOR_CHANNELS.remember, draft),
  },
  catalog: {
    complete: (id, request) => ipcRenderer.invoke(CATALOG_CHANNELS.complete, id, request),
    schemas: (id, offset) => ipcRenderer.invoke(CATALOG_CHANNELS.schemas, id, offset),
    objects: (id, owner, kind, offset) => ipcRenderer.invoke(CATALOG_CHANNELS.objects, id, owner, kind, offset),
    search: (id, text, offset) => ipcRenderer.invoke(CATALOG_CHANNELS.search, id, text, offset),
    describe: (id, ref) => ipcRenderer.invoke(CATALOG_CHANNELS.describe, id, ref),
    ddl: (id, ref) => ipcRenderer.invoke(CATALOG_CHANNELS.ddl, id, ref),
  },
  connections: {
    onLost: listener => {
      if (typeof listener !== 'function') throw new TypeError('Se requiere un listener de conexión.');
      const notify: Parameters<typeof ipcRenderer.on>[1] = (_event, id) => {
        if (typeof id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) listener(id);
      };
      ipcRenderer.on(CONNECTION_CHANNELS.lost, notify);
      return () => { ipcRenderer.removeListener(CONNECTION_CHANNELS.lost, notify); };
    },
    list: () => ipcRenderer.invoke(CONNECTION_CHANNELS.list),
    save: draft => ipcRenderer.invoke(CONNECTION_CHANNELS.save, draft),
    remove: (id, confirmed = false) => ipcRenderer.invoke(CONNECTION_CHANNELS.remove, id, confirmed),
    test: draft => ipcRenderer.invoke(CONNECTION_CHANNELS.test, draft),
    connect: (id, password) => ipcRenderer.invoke(CONNECTION_CHANNELS.connect, id, password),
    disconnect: id => ipcRenderer.invoke(CONNECTION_CHANNELS.disconnect, id),
    tnsAliases: directory => ipcRenderer.invoke(CONNECTION_CHANNELS.tnsAliases, directory),
    checkClient: directory => ipcRenderer.invoke(CONNECTION_CHANNELS.checkClient, directory),
    chooseClientDirectory: () => ipcRenderer.invoke(CONNECTION_CHANNELS.chooseClientDirectory),
  },
};

contextBridge.exposeInMainWorld('sqlStudio', desktop);
