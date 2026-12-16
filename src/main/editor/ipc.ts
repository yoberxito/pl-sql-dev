import { dialog, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { extname } from 'node:path';
import { EDITOR_CHANNELS, EDITOR_EXTENSIONS } from '../../shared/editor';
import { ConnectionError } from '../connections/validation';
import { createIpcHandler } from '../ipc';
import type { SqlFiles } from './files';

const filters = [{ name: 'SQL y paquetes PL/SQL', extensions: [...EDITOR_EXTENSIONS] }];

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
  handle(EDITOR_CHANNELS.save, 2, (_window, [file, text]) => files.save(file, text));
  handle(EDITOR_CHANNELS.saveAs, 2, async (window, [name, text]) => {
    if (typeof name !== 'string' || name.length > 255 || /[<>:"/\\|?*\x00-\x1f]/.test(name)
      || !EDITOR_EXTENSIONS.some(extension => `.${extension}` === extname(name).toLowerCase()) || typeof text !== 'string') {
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
