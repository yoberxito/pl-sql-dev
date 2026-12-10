import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import type { ConnectionResult } from '../shared/connections';
import { ipcMessage } from './errors';
import { validatePayload } from './ipc-payload';

export function createIpcHandler(authorize: (event: IpcMainInvokeEvent) => BrowserWindow) {
  return <T>(
    channel: string,
    argumentCount: number,
    run: (window: BrowserWindow, args: unknown[]) => T | Promise<T>,
  ): void => {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<ConnectionResult<T>> => {
      const window = authorize(event);
      if (args.length !== argumentCount) throw new Error('Solicitud IPC inválida.');

      try {
        validatePayload(args);
        return { ok: true, value: await run(window, args) };
      } catch (error) {
        return { ok: false, message: ipcMessage(error) };
      }
    });
  };
}
