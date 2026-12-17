import { dialog, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { extname } from 'node:path';
import { EDITOR_CHANNELS, EDITOR_EXTENSIONS, WORKSPACE_EXTENSION } from '../../shared/editor';
import { ConnectionError } from '../connections/validation';
import { createIpcHandler } from '../ipc';
import { safeSqlName, type SqlFiles } from './files';

const filters = [{ name: 'SQL y paquetes PL/SQL', extensions: [...EDITOR_EXTENSIONS] }];
const workspaceFilters = [{ name: 'Plan de trabajo de SQL Studio', extensions: [WORKSPACE_EXTENSION] }];

export function registerEditorIpc(
  files: SqlFiles,
  authorize: (event: IpcMainInvokeEvent) => BrowserWindow,
  picker: Pick<typeof dialog, 'showOpenDialog' | 'showSaveDialog'> = dialog,
): void {
  const handle = createIpcHandler(authorize);
  handle(EDITOR_CHANNELS.open, 0, async window => {
    const choice = await picker.showOpenDialog(window, { properties: ['openFile'], filters });
    return choice.canceled || !choice.filePaths[0] ? null : files.open(choice.filePaths[0]);
  });
  handle(EDITOR_CHANNELS.saveWorkspace, 1, async (window, [draft]) => {
    const choice = await picker.showSaveDialog(window, { defaultPath: `plan.${WORKSPACE_EXTENSION}`, filters: workspaceFilters });
    return choice.canceled || !choice.filePath ? null : files.saveWorkspace(choice.filePath, draft);
  });
  handle(EDITOR_CHANNELS.openWorkspace, 0, async window => {
    const choice = await picker.showOpenDialog(window, { properties: ['openFile'], filters: workspaceFilters });
    return choice.canceled || !choice.filePaths[0] ? null : files.openWorkspace(choice.filePaths[0]);
  });
  handle(EDITOR_CHANNELS.recent, 0, () => files.recent());
  handle(EDITOR_CHANNELS.openRecent, 1, (_window, [id]) => files.openRecent(id));
  handle(EDITOR_CHANNELS.save, 2, (_window, [file, text]) => files.save(file, text));
  handle(EDITOR_CHANNELS.saveAs, 2, async (window, [name, text]) => {
    if (!safeSqlName(name) || typeof text !== 'string') {
      throw new ConnectionError('El archivo debe tener un nombre válido con extensión .sql o .pck.');
    }
    const extension = extname(name).slice(1).toLowerCase();
    const preferred = extension === 'pck' ? 'Paquete PL/SQL' : 'Consultas SQL';
    const choice = await picker.showSaveDialog(window, { defaultPath: name, filters: [{ name: preferred, extensions: [extension] }, ...filters] });
    return choice.canceled || !choice.filePath ? null : files.saveAs(choice.filePath, text);
  });
  handle(EDITOR_CHANNELS.recover, 0, () => files.recover());
  handle(EDITOR_CHANNELS.remember, 1, (_window, [draft]) => files.remember(draft));
}
