import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { screen, type BrowserWindow } from 'electron';
import { restoreWindowLayout, saveWindowLayout } from './window-layout';

export async function verifyWorkspace(window: BrowserWindow): Promise<void> {
  await window.webContents.executeJavaScript(`(${prepareEditor.toString()})()`);
  await window.webContents.insertText('SELECT 1\nFROM dual;');
  await window.webContents.executeJavaScript(`(${exerciseWorkspace.toString()})()`);
  await window.loadURL(window.webContents.getURL());
  await window.webContents.executeJavaScript(`(${verifyRestoredWorkspace.toString()})()`);
  verifyWindowLayout();
  console.log('OK: menús, pestañas, edición, resultados, paneles, temas y restauración de la distribución');
}

async function prepareEditor(): Promise<void> {
  const element = <T extends HTMLElement = HTMLElement>(selector: string): T => {
    const match = document.querySelector<T>(selector);
    if (!match) throw new Error(`No se encontró ${selector}`);
    return match;
  };

  if (!document.querySelector('.brand-icon svg path, .brand-icon svg ellipse')) {
    throw new Error('No se dibujaron los iconos');
  }

  const readyDeadline = Date.now() + 3000;
  while (document.querySelector<HTMLButtonElement>('[aria-label="Añadir pestaña"]')?.disabled && Date.now() < readyDeadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  element<HTMLButtonElement>('nav button').click();
  const deadline = Date.now() + 2000;
  while (!document.querySelector('[role="menuitem"]') && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  element<HTMLButtonElement>('[role="menuitem"]').click();
  const submenuDeadline = Date.now() + 2000;
  let query: HTMLButtonElement | undefined;
  while (Date.now() < submenuDeadline) {
    query = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(item => item.textContent?.trim().startsWith('Consulta SQL'));
    if (query) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  if (!query) throw new Error('No se encontró Archivo → Nuevo → Consulta SQL');
  query.click();
  element<HTMLTextAreaElement>('.monaco-editor textarea.inputarea').focus();
}

async function exerciseWorkspace(): Promise<void> {
  const element = <T extends HTMLElement = HTMLElement>(selector: string): T => {
    const match = document.querySelector<T>(selector);
    if (!match) throw new Error(`No se encontró ${selector}`);
    return match;
  };
  element<HTMLButtonElement>('#sql-tab-1').click();
  element('#sql-tab-1').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  if (element('#sql-tab-2').getAttribute('aria-selected') !== 'true') {
    throw new Error('La navegación por pestañas perdió la selección');
  }
  const recoveryDeadline = Date.now() + 2000;
  let isolated = false;
  while (Date.now() < recoveryDeadline) {
    const result = await window.sqlStudio!.editor.recover();
    if (result.ok && result.value?.tabs.find(tab => tab.id === 2)?.text === 'SELECT 1\nFROM dual;'
      && result.value.tabs.find(tab => tab.id === 1)?.text === '') {
      isolated = true;
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  if (!isolated) throw new Error('No se recuperó el contenido independiente de las pestañas');
  element<HTMLButtonElement>('[aria-label="Cerrar consulta 1"]').click();
  if (document.querySelector('#sql-tab-1')) throw new Error('La pestaña quedó abierta');

  element<HTMLButtonElement>('.output-switch button:nth-child(2)').click();
  if (!element('.output-empty').textContent?.includes('Sin mensajes')) {
    throw new Error('La vista de mensajes no se activó');
  }

  const left = element('[aria-label="Ancho del explorador"]');
  const leftWidth = element('#explorer').getBoundingClientRect().width;
  left.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  if (element('#explorer').getBoundingClientRect().width <= leftWidth) {
    throw new Error('No se redimensionó el explorador');
  }
  const bottom = element('[aria-label="Altura de resultados"]');
  const bottomHeight = element('#results').getBoundingClientRect().height;
  bottom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  if (element('#results').getBoundingClientRect().height >= bottomHeight) {
    throw new Error(`No se redimensionó el panel de resultados (${bottomHeight} a ${element('#results').getBoundingClientRect().height})`);
  }
  element<HTMLButtonElement>('[aria-label="Ocultar explorador"]').click();
  element<HTMLButtonElement>('[aria-label="Ocultar resultados"]').click();
  if (document.querySelector('#explorer:not([hidden]), #results')) throw new Error('Los paneles siguen visibles');
  element<HTMLButtonElement>('[aria-label="Tema claro"]').click();
}

async function verifyRestoredWorkspace(): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!document.querySelector('.toolbar') && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  if (document.body.dataset.theme !== 'light' || document.querySelector('#explorer:not([hidden]), #results')) {
    throw new Error('No se restauraron el tema y la visibilidad');
  }
  document.querySelector<HTMLButtonElement>('button[aria-label="Explorador"]')?.click();
  document.querySelector<HTMLButtonElement>('button[aria-label="Panel de resultados"]')?.click();
  if (document.querySelector('[aria-label="Ancho del explorador"]')?.getAttribute('aria-valuenow') !== '262'
    || document.querySelector('[aria-label="Altura de resultados"]')?.getAttribute('aria-valuenow') !== '116') {
    throw new Error('No se restauraron los tamaños de los paneles');
  }
}

function verifyWindowLayout(): void {
  const directory = mkdtempSync(join(tmpdir(), 'sql-studio-layout-'));
  const path = join(directory, 'window.json');
  try {
    const workArea = screen.getPrimaryDisplay().workArea;
    saveWindowLayout(path, {
      bounds: { x: 1_000_000, y: 1_000_000, width: 800, height: 600 },
      maximized: true,
    });
    const restored = restoreWindowLayout(path);
    assert.ok(restored?.maximized);
    assert.ok(restored.bounds.x >= workArea.x && restored.bounds.x < workArea.x + workArea.width);
    writeFileSync(path, '{');
    assert.equal(restoreWindowLayout(path), undefined);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
