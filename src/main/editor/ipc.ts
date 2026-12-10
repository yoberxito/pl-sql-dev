import { dialog, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { EDITOR_CHANNELS } from '../../shared/editor';
import { ConnectionError } from '../connections/validation';
import { createIpcHandler } from '../ipc';
import type { SqlFiles } from './files';

const filters = [{ name: 'Consultas SQL', extensions: ['sql'] }];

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
      || !/\.sql$/i.test(name) || typeof text !== 'string') {
      throw new ConnectionError('Nombre de archivo SQL inválido.');
    }
    const choice = await picker.showSaveDialog(window, { defaultPath: name, filters });
    return choice.canceled || !choice.filePath ? null : files.saveAs(choice.filePath, text);
  });
  handle(EDITOR_CHANNELS.recover, 0, () => files.recover());
  handle(EDITOR_CHANNELS.remember, 1, (_window, [draft]) => files.remember(draft));
}
