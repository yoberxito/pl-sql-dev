import { BrowserWindow, type Session } from 'electron';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WORKSPACE_LAYOUT_KEY } from '../shared/desktop-api';

export async function readLegacyRendererLayout(session: Session, userData: string): Promise<string | undefined> {
  const marker = join(userData, 'renderer-origin-v1');
  if (existsSync(marker)) return undefined;
  let temporary: string | undefined;
  let legacy: BrowserWindow | undefined;
  try {
    temporary = mkdtempSync(join(tmpdir(), 'sql-studio-legacy-'));
    const path = join(temporary, 'layout.html');
    writeFileSync(path, '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><title>SQL Studio</title>');
    legacy = new BrowserWindow({
      show: false,
      webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false },
    });
    await legacy.loadFile(path);
    const value: unknown = await legacy.webContents.executeJavaScript(
      `localStorage.getItem(${JSON.stringify(WORKSPACE_LAYOUT_KEY)})`,
    );
    writeFileSync(marker, '');
    return typeof value === 'string' && value.length <= 1024 ? value : undefined;
  } catch {
    return undefined;
  } finally {
    legacy?.destroy();
    if (temporary) rmSync(temporary, { recursive: true, force: true });
  }
}
