import { QueryLibrary } from './tools/library';
import { OracleTools } from './tools/oracle-tools';
import { registerToolsIpc } from './tools/ipc';
import { app, BrowserWindow, ipcMain, session, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { CONNECTION_CHANNELS } from '../shared/connections';
import { GET_APP_INFO, type AppInfo } from '../shared/desktop-api';
import { createCatalogTestDriver } from './catalog-check';
import { registerCatalogIpc } from './catalog/ipc';
import { OracleCatalog } from './catalog/oracle-catalog';
import { ConnectionManager } from './connections/connection-manager';
import { registerConnectionIpc } from './connections/ipc';
import { ThickOracle, type OracleDriver } from './connections/oracle-driver';
import { ProfileStore, systemVault } from './connections/profile-store';
import { readLegacyRendererLayout } from './legacy-renderer-layout';
import { declareRendererProtocol, rendererLocation, serveRenderer } from './renderer-protocol';
import { createEditorTestDialogs } from './editor-check';
import { registerGridIpc } from './grid/ipc';
import { TableEditor } from './grid/table-editor';
import type { GridConstants } from './grid/values';
import { createTransferTestPicker } from './transfer-check';
import { registerTransferIpc } from './transfer/ipc';
import { TableImporter } from './transfer/importer';
import { ImportFiles } from './transfer/source';
import { registerPlsqlIpc } from './plsql/ipc';
import { PlsqlService } from './plsql/service';
import { SqlEngine, type ExecutionConstants } from './execution/engine';
import { registerExecutionIpc } from './execution/ipc';
import { SqlFiles } from './editor/files';
import { registerEditorIpc } from './editor/ipc';
import { verifyStartup } from './startup-check';
import { defaultWindow, restoreWindowLayout, saveWindowLayout } from './window-layout';

const smokeTest = !app.isPackaged && process.argv.includes('--smoke-test');
const development = !app.isPackaged && process.argv.includes('--dev');
const rendererUrl = development
  ? 'http://127.0.0.1:4200/'
  : rendererLocation;

declareRendererProtocol();

let mainWindow: BrowserWindow | null = null;
let legacyLayout: string | undefined;

function authorize(event: IpcMainInvokeEvent): BrowserWindow {
  const frame = event.senderFrame;
  if (!mainWindow || !frame || event.sender !== mainWindow.webContents
    || frame !== event.sender.mainFrame || frame.url !== rendererUrl) {
    throw new Error('Solicitud IPC no autorizada');
  }
  return mainWindow;
}

async function openWindow(profilesDirectory: string): Promise<void> {
  const layoutPath = join(app.getPath('userData'), 'window-layout.json');
  const saved = smokeTest ? undefined : restoreWindowLayout(layoutPath);
  const window = new BrowserWindow({
    title: 'SQL Studio',
    ...defaultWindow,
    ...saved?.bounds,
    show: false,
    backgroundColor: '#111922',
    webPreferences: {
      partition: smokeTest ? 'sql-studio-smoke' : undefined,
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      devTools: development || smokeTest,
    },
  });
  mainWindow = window;
  window.removeMenu();
  if (smokeTest) {
    window.webContents.on('console-message', (event) => {
      if (event.level === 'error') console.error('[Renderer]', event.message);
    });
  }
  if (development) {
    window.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && (input.control || input.meta) && input.key.toLowerCase() === 'r') {
        event.preventDefault();
        window.webContents.reload();
      }
    });
  }
  if (!smokeTest) {
    window.on('close', () => saveWindowLayout(layoutPath, {
      bounds: window.getNormalBounds(),
      maximized: window.isMaximized(),
    }));
  }

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-frame-navigate', (event) => event.preventDefault());
  window.webContents.on('will-redirect', (event) => event.preventDefault());
  window.once('ready-to-show', () => {
    if (saved?.maximized) window.maximize();
    window.show();
  });
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });

  if (!development && !smokeTest) {
    legacyLayout = await readLegacyRendererLayout(window.webContents.session, app.getPath('userData'));
  }
  await window.loadURL(rendererUrl);
  if (smokeTest) {
    if (await window.webContents.executeJavaScript('innerWidth < 500')) {
      window.webContents.debugger.attach('1.3');
      await window.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 1120, height: 740, deviceScaleFactor: 1, mobile: false,
      });
    }
    await verifyStartup(window, app.getVersion(), profilesDirectory);
    app.exit(0);
  }
}

function onStartupError(error: unknown): void {
  console.error('SQL Studio no pudo iniciar.', smokeTest ? error : '');
  app.exit(1);
}

if (smokeTest) {
  setTimeout(() => onStartupError(new Error('Tiempo de espera agotado')), 30_000).unref();
}

if (!smokeTest && !app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => {
  if (mainWindow?.isMinimized()) mainWindow.restore();
  mainWindow?.focus();
});

app.whenReady().then(async () => {
  const windowSession = smokeTest ? session.fromPartition('sql-studio-smoke') : session.defaultSession;
  if (!development) {
    serveRenderer(windowSession, join(__dirname, '../renderer/browser'));
    windowSession.webRequest.onBeforeRequest((request, complete) => {
      const fromRenderer = mainWindow?.webContents.id === request.webContentsId;
      complete({ cancel: fromRenderer && !request.url.startsWith(rendererLocation) });
    });
  }
  windowSession.on('will-download', event => event.preventDefault());
  windowSession.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  windowSession.setPermissionCheckHandler(() => false);
  windowSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });

  ipcMain.handle(GET_APP_INFO, (event, ...args: unknown[]): AppInfo => {
    authorize(event);
    if (args.length !== 0) throw new Error('Solicitud IPC inválida.');
    return { version: app.getVersion(), legacyLayout };
  });

  const profilesDirectory = smokeTest ? mkdtempSync(join(tmpdir(), 'sql-studio-profiles-')) : app.getPath('userData');
  if (smokeTest) app.on('quit', () => rmSync(profilesDirectory, { recursive: true, force: true }));
  const driver = require('oracledb') as OracleDriver & ExecutionConstants & GridConstants;
  const manager = new ConnectionManager(
    new ProfileStore(join(profilesDirectory, 'oracle-profiles.json')),
    systemVault,
    new ThickOracle(smokeTest ? createCatalogTestDriver(driver.OUT_FORMAT_OBJECT) : driver),
    id => {
      const window = mainWindow;
      if (window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
        window.webContents.send(CONNECTION_CHANNELS.lost, id);
      }
    },
  );
  const library = new QueryLibrary(join(profilesDirectory, 'queries.sqlite'));
  const catalog = new OracleCatalog(manager, driver.OUT_FORMAT_OBJECT);
  app.on('will-quit', () => library.close());
  const tableEditor = new TableEditor(manager, driver);
  const plsql = new PlsqlService(manager, driver);
  const execution = new SqlEngine(manager, driver, library, tableEditor, plsql);
  registerToolsIpc(new OracleTools(manager, catalog, driver.OUT_FORMAT_OBJECT), library, authorize);
  registerExecutionIpc(execution, authorize);
  registerGridIpc(tableEditor, authorize);
  registerPlsqlIpc(plsql, authorize);
  const importFiles = new ImportFiles();
  registerTransferIpc(importFiles, new TableImporter(manager, importFiles, driver), driver, authorize,
    smokeTest ? await createTransferTestPicker(profilesDirectory) : undefined);
  registerConnectionIpc(manager, authorize);
  registerEditorIpc(new SqlFiles(profilesDirectory), authorize, smokeTest ? createEditorTestDialogs(profilesDirectory) : undefined);
  registerCatalogIpc(catalog, authorize);

  let closing = false;
  let drained = false;
  app.on('before-quit', event => {
    if (drained) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    void execution.cancelAll().then(() => manager.shutdown()).finally(() => {
      drained = true;
      app.quit();
    });
  });

  app.on('activate', () => {
    if (!mainWindow) void openWindow(profilesDirectory).catch(onStartupError);
  });
  await openWindow(profilesDirectory);
}).catch(onStartupError);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
