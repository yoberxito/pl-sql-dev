import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { BrowserWindow } from 'electron';
import { verifyCatalog } from './catalog-check';
import { verifyConnections } from './connection-check';
import { verifyTransfer } from './transfer-check';
import { verifyGrid, verifyLockedGrid } from './grid-check';
import { verifyPlsql } from './plsql-check';
import { verifyExecution } from './execution-check';
import { verifyEditor } from './editor-check';
import { verifyTools } from './tools-check';
import { verifySecurity } from './security-check';
import { verifyWorkspace } from './workspace-check';

export async function verifyStartup(window: BrowserWindow, version: string, directory: string): Promise<void> {
  await window.webContents.executeJavaScript(`
    (async () => {
      if (typeof window.require !== 'undefined' || typeof window.process !== 'undefined') {
        throw new Error('El renderer tiene acceso a Node.js');
      }
      const info = await window.sqlStudio.getAppInfo();
      if (info.version !== ${JSON.stringify(version)}) {
        throw new Error('El proceso principal devolvió una versión inesperada');
      }
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const heading = document.querySelector('h1');
        const status = document.querySelector('[role="status"]');
        if (heading?.textContent.trim() === 'SQL Studio'
          && status?.textContent.includes(info.version)) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error('La pantalla Angular o el estado IPC no se mostraron');
    })()
  `);

  const oracle: unknown = require('oracledb').initOracleClient;
  assert.equal(typeof oracle, 'function', 'El driver debe ofrecer inicialización Thick');

  const database = new DatabaseSync(':memory:');
  try {
    database.exec('CREATE TABLE startup_check (value TEXT NOT NULL)');
    database.prepare('INSERT INTO startup_check VALUES (?)').run('ready');
    assert.equal(database.prepare('SELECT value FROM startup_check').get()?.value, 'ready');
  } finally {
    database.close();
  }

  console.log('Integración y extremo a extremo con un driver Oracle simulado. La prueba de Oracle real se ejecuta por separado.');
  await verifyConnections(window);
  await verifyWorkspace(window);
  await verifyCatalog(window);
  await verifyEditor(window);
  await verifyExecution(window);
  await verifyGrid(window);
  await verifyTransfer(window, directory);
  await verifyLockedGrid(window);
  await verifyPlsql(window);
  await verifyTools(window, directory);
  await verifySecurity(window);
  console.log('OK: ventana Electron, pantalla Angular, IPC aislado, carga del driver Oracle y escritura/lectura SQLite');
}
