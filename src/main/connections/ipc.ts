import { dialog, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { CONNECTION_CHANNELS } from '../../shared/connections';
import type { ConnectionManager } from './connection-manager';
import { ConnectionError, readDraft, readFlag, readId, readPassword, readSave } from './validation';

import { checkOracleClient } from './client-probe';
import { createIpcHandler } from '../ipc';

export function registerConnectionIpc(
  manager: ConnectionManager,
  authorize: (event: IpcMainInvokeEvent) => BrowserWindow,
): void {
  const handle = createIpcHandler(authorize);

  handle(CONNECTION_CHANNELS.list, 0, () => manager.currentProfiles());
  handle(CONNECTION_CHANNELS.save, 1, (_window, [draft]) => manager.save(readSave(draft)));
  handle(CONNECTION_CHANNELS.test, 1, (_window, [draft]) => manager.test(readDraft(draft)));
  handle(CONNECTION_CHANNELS.remove, 2, (_window, [id, confirmed]) => {
    if (!readFlag(confirmed)) throw new ConnectionError('Confirma la eliminación de la conexión.');
    return manager.remove(readId(id));
  });
  handle(CONNECTION_CHANNELS.connect, 2, (_window, [id, password]) => manager.connect(readId(id), readPassword(password)));
  handle(CONNECTION_CHANNELS.disconnect, 1, (_window, [id]) => manager.disconnect(readId(id)));
  handle(CONNECTION_CHANNELS.tnsAliases, 1, (_window, [directory]) => {
    if (typeof directory !== 'string' || directory.length > 4096 || !manager.clientDirectoryIsAuthorized(directory)) {
      throw new ConnectionError('Selecciona la carpeta de Oracle Instant Client desde el diálogo del sistema.');
    }
    return manager.tnsAliases(directory);
  });
  let checking = false;
  handle(CONNECTION_CHANNELS.checkClient, 1, async (_window, [directory]) => {
    if (typeof directory !== 'string' || directory.length > 4096 || /[\x00-\x1f\x7f]/.test(directory)
      || !manager.clientDirectoryIsAuthorized(directory)) {
      throw new ConnectionError('Selecciona la carpeta de Oracle Instant Client desde el diálogo del sistema.');
    }
    if (checking) throw new ConnectionError('Ya hay una comprobación de Oracle Client en curso.');
    checking = true;
    try {
      return await checkOracleClient(directory);
    } finally {
      checking = false;
    }
  });
  handle(CONNECTION_CHANNELS.chooseClientDirectory, 0, async window => {
    const selection = await dialog.showOpenDialog(window, {
      title: 'Selecciona la carpeta de Oracle Instant Client',
      properties: ['openDirectory'],
    });
    return selection.canceled || !selection.filePaths[0] ? null : manager.approveClientDirectory(selection.filePaths[0]);
  });
}
