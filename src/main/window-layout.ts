import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { screen, type Rectangle } from 'electron';

interface WindowLayout {
  bounds: Rectangle;
  maximized: boolean;
}

export const defaultWindow = { width: 1120, height: 740, minWidth: 640, minHeight: 480 };

export function restoreWindowLayout(path: string): WindowLayout | undefined {
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8')) as Partial<WindowLayout> | null;
    const bounds = saved?.bounds;
    if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger)
      || bounds.width < defaultWindow.minWidth || bounds.height < defaultWindow.minHeight) return;

    const areas = screen.getAllDisplays().map(display => display.workArea);
    const overlapping = areas.find(area =>
      Math.min(area.x + area.width, bounds.x + bounds.width) - Math.max(area.x, bounds.x) >= 64
      && Math.min(area.y + area.height, bounds.y + bounds.height) - Math.max(area.y, bounds.y) >= 32);
    const area = overlapping ? screen.getDisplayMatching(bounds).workArea : screen.getPrimaryDisplay().workArea;
    const width = Math.min(bounds.width, Math.max(defaultWindow.minWidth, area.width));
    const height = Math.min(bounds.height, Math.max(defaultWindow.minHeight, area.height));

    return {
      bounds: {
        width,
        height,
        x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
        y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
      },
      maximized: saved.maximized === true,
    };
  } catch {
    return undefined;
  }
}

export function saveWindowLayout(path: string, layout: WindowLayout): void {
  const staging = `${path}.${randomUUID()}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(staging, JSON.stringify(layout), { flag: 'wx' });
    renameSync(staging, path);
  } catch (error) {
    console.warn('No se pudo guardar la distribución de la ventana:', error);
  } finally {
    try {
      rmSync(staging, { force: true });
    } catch {
      // A failed cleanup must not prevent closing the window.
    }
  }
}
