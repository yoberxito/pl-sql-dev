import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { safeStorage, type BrowserWindow } from 'electron';
import type { ConnectionSave } from '../shared/connections';
import { ConnectionManager } from './connections/connection-manager';
import { ThickOracle, type OracleDriver, type OracleSession } from './connections/oracle-driver';
import { ProfileStore, systemVault, type CredentialVault } from './connections/profile-store';
import { listTnsAliases, parseOracleRegistry, tnsConfigDirectory } from './connections/tns';
import { readSettings } from './connections/validation';

export async function verifyConnections(window: BrowserWindow): Promise<void> {
  verifySystemVault();
  await verifyManager();
  const directory = mkdtempSync(join(tmpdir(), 'sql-studio-tns-dropdown-'));
  const original = process.env.TNS_ADMIN;
  try {
    writeFileSync(join(directory, 'tnsnames.ora'), [
      'DEMO_QA=(DESCRIPTION=(CONNECT_DATA=(SERVICE_NAME=QA)))',
      'DEMO_REP=(DESCRIPTION=(CONNECT_DATA=(SERVICE_NAME=REP)))',
    ].join('\n'));
    process.env.TNS_ADMIN = directory;
    await window.webContents.executeJavaScript(`(${verifyConnectionUi.toString()})()`);
  } finally {
    if (original === undefined) delete process.env.TNS_ADMIN;
    else process.env.TNS_ADMIN = original;
    rmSync(directory, { recursive: true, force: true });
  }
  console.log('OK: perfiles Oracle, aislamiento, credenciales cifradas, validación IPC y asistente de Oracle Client');
}

function verifySystemVault(): void {
  const value = 'synthetic-vault-check';
  const available = safeStorage.isEncryptionAvailable();
  const backend = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : null;
  if (!available || backend === 'basic_text' || backend === 'unknown') {
    assert.throws(() => systemVault.encrypt(value), /almacén seguro/);
    console.log('OK: el almacén nativo no disponible o inseguro se rechaza');
  } else {
    const encrypted = systemVault.encrypt(value);
    assert.notEqual(encrypted, Buffer.from(value).toString('base64'));
    assert.equal(systemVault.decrypt(encrypted), value);
    console.log('OK: cifrado y descifrado con el almacén nativo');
  }
}

async function verifyManager(): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'sql-studio-oracle-test-'));
  const path = join(directory, 'profiles.json');
  const store = new ProfileStore(path);
  const init: Array<{ libDir?: string }> = [];
  const requests: Parameters<OracleDriver['getConnection']>[0][] = [];
  const opened: Array<OracleSession & { closed: boolean; failClose?: boolean }> = [];
  const driver: OracleDriver = {
    get thin() { return init.length === 0; },
    initOracleClient: options => { init.push(options); },
    async getConnection(request) {
      requests.push(request);
      const session = {
        closed: false,
        failClose: false,
        async execute() { return { rows: [] }; },
        async executeMany() { return { rowsAffected: 0 }; },
        async commit() {}, async rollback() {}, async break() {},
        async close() {
          if (this.failClose) throw { code: 'NJS-500', message: request.password };
          this.closed = true;
        },
      };
      opened.push(session);
      return session;
    },
  };
  const vault = testVault();
  const manager = new ConnectionManager(store, vault, new ThickOracle(driver));
  const password = 'synthetic-test-password';
  const draft: ConnectionSave = {
    name: 'Oracle A', host: 'ora-a.example.invalid', port: 1521, target: 'sid',
    sid: 'ORCL', serviceName: '', username: 'demo', clientDirectory: '',
    password, rememberPassword: true,
  };

  try {
    assert.throws(() => readSettings({ ...draft, host: 'host)(PORT=1522' }), /host/i);
    assert.throws(() => readSettings({ ...draft, sid: 'ORCL)(SID=OTHER' }), /SID/);
    assert.throws(() => manager.save({ ...draft, clientDirectory: directory }), /diálogo del sistema/);
    assert.throws(() => new ConnectionManager(store, {
      ...vault, encrypt() { throw new Error('Almacén bloqueado'); },
    }, new ThickOracle(driver)).save(draft), /Almacén bloqueado/);
    assert.deepEqual(store.read(), []);

    const configDirectory = join(directory, 'network', 'admin');
    mkdirSync(configDirectory, { recursive: true });
    writeFileSync(join(configDirectory, 'tnsnames.ora'), [
      '# OMITIR=(DESCRIPTION=())',
      'IFILE=local.ora',
      'DEV,',
      '"DEV.WORLD" =',
      '  (DESCRIPTION=(ADDRESS=(HOST="or(a)#cle"))(CONNECT_DATA=(SERVICE_NAME=DEV)))',
      'dev=(DESCRIPTION=(ADDRESS=(HOST=other)))',
      'INCOMPLETO=(DESCRIPTION=',
    ].join('\n'));
    assert.equal(tnsConfigDirectory(directory, {}), configDirectory);
    assert.equal(tnsConfigDirectory(directory, { TNS_ADMIN: directory }), directory);
    assert.deepEqual(listTnsAliases(configDirectory), ['DEV', 'DEV.WORLD']);
    const registry = [
      String.raw`HKEY_LOCAL_MACHINE\SOFTWARE\ORACLE\KEY_OraDB21Home2`,
      String.raw`    ORACLE_HOME    REG_SZ    C:\Oracle\client21`,
      String.raw`HKEY_LOCAL_MACHINE\SOFTWARE\ORACLE\KEY_Custom`,
      String.raw`    TNS_ADMIN    REG_EXPAND_SZ    %SystemDrive%\Config Oracle`,
    ].join('\n');
    assert.deepEqual(parseOracleRegistry(registry, { SystemDrive: 'D:' }), [
      String.raw`C:\Oracle\client21\network\admin`,
      String.raw`D:\Config Oracle`,
    ]);

    const clientDirectory = manager.approveClientDirectory(directory);
    const [first] = manager.save({ ...draft, clientDirectory });
    assert.ok(first.hasPassword && !first.connected);
    const persisted = readFileSync(path, 'utf8');
    assert.ok(!persisted.includes(password));
    assert.ok(!JSON.stringify(first).includes('encryptedPassword'));
    const reopened = new ConnectionManager(new ProfileStore(path), vault, new ThickOracle(driver));
    assert.deepEqual(reopened.list(), [first]);
    await assert.rejects(manager.test({ ...first, host: 'other.example.invalid' }), /Introduce la contraseña/);

    await manager.test(first);
    assert.equal(opened[0].closed, true);
    assert.equal(requests[0].password, password);
    assert.ok(requests[0].connectString.includes('(CONNECT_DATA=(SID=ORCL))'));

    const [, second] = manager.save({
      ...draft, name: 'Oracle B', clientDirectory, target: 'service', serviceName: 'pdb.example.invalid',
      sid: '', password: undefined, rememberPassword: false,
    });
    const connecting = manager.connect(first.id);
    await assert.rejects(manager.disconnect(first.id), /operación en curso/);
    await Promise.all([connecting, manager.connect(second.id, 'temporary-password')]);
    assert.equal(init.length, 1);
    assert.equal(init[0].libDir, clientDirectory);
    assert.ok(requests[2].connectString.includes('(CONNECT_DATA=(SERVICE_NAME=pdb.example.invalid))'));
    assert.equal(manager.list().filter(profile => profile.connected).length, 2);
    assert.throws(() => manager.save({ ...first, rememberPassword: true }), /Desconecta/);
    await assert.rejects(manager.test({ ...draft, clientDirectory: '' }), /Reinicia SQL Studio/);

    opened[1].failClose = true;
    await assert.rejects(manager.remove(first.id), error =>
      error instanceof Error && error.message.includes('NJS-500') && !error.message.includes(password));
    assert.equal(manager.list()[0].connected, true);
    opened[1].failClose = false;
    await manager.disconnect(first.id);
    assert.ok(opened[1].closed && !opened[2].closed);

    assert.throws(() => manager.save({ ...first, host: 'other.example.invalid', rememberPassword: true }), /Introduce/);
    manager.save({ ...first, name: 'Renombrada', rememberPassword: true });
    assert.ok(manager.list()[0].hasPassword);
    manager.save({ ...first, rememberPassword: false });
    assert.ok(!manager.list()[0].hasPassword);
    await manager.remove(second.id);
    assert.ok(opened[2].closed);
    await manager.connect(first.id, 'one-use-password');
    const tns = manager.save({ ...draft, name: 'Oracle TNS', clientDirectory, target: 'tns',
      tnsAlias: 'DEV.WORLD', host: '', rememberPassword: true }).find(profile => profile.target === 'tns')!;
    assert.equal(store.read().find(profile => profile.id === tns.id)?.tnsAlias, 'DEV.WORLD');
    assert.throws(() => readSettings({ ...tns, tnsAlias: '(DESCRIPTION=...)' }), /alias TNS/i);
    assert.throws(() => manager.save({ ...tns, tnsAlias: 'OTRO', rememberPassword: true }), /Introduce/);
    await manager.test(tns);
    assert.equal(requests.at(-1)?.connectString, 'DEV.WORLD');
    await manager.shutdown();
    assert.ok(opened[3].closed);
    await assert.rejects(manager.connect(first.id, password), /cerrando/);
    assert.ok(!readFileSync(path, 'utf8').includes('one-use-password'));
  } finally {
    await manager.shutdown();
    rmSync(directory, { recursive: true, force: true });
  }
}

function testVault(): CredentialVault {
  const key = randomBytes(32);
  return {
    encrypt(password) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const payload = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), payload]).toString('base64');
    },
    decrypt(value) {
      const buffer = Buffer.from(value, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', key, buffer.subarray(0, 12));
      decipher.setAuthTag(buffer.subarray(12, 28));
      return Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

async function verifyConnectionUi(): Promise<void> {
  const button = (selector: string): HTMLButtonElement => {
    const found = document.querySelector<HTMLButtonElement>(selector);
    if (!found) throw new Error(`No se encontró ${selector}`);
    return found;
  };
  const waitFor = async (condition: () => boolean): Promise<void> => {
    const deadline = Date.now() + 3000;
    while (!condition()) {
      if (Date.now() >= deadline) throw new Error('El administrador de conexiones no cambió de estado');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const fill = (name: string, value: string): void => {
    const input = document.querySelector<HTMLInputElement>(`dialog input[name="${name}"]`);
    if (!input) throw new Error(`No se encontró el campo ${name}`);
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const api = window.sqlStudio!.connections;
  const invalid = await api.connect('invalid-id');
  if (invalid.ok) throw new Error('IPC aceptó un identificador inválido');

  const newButton = 'button[aria-label="Nueva conexión"]';
  await waitFor(() => !button(newButton).disabled);
  button(newButton).click();
  await waitFor(() => !!document.querySelector('dialog[open] input[name="name"]'));
  const byText = (root: ParentNode, text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.trim() === text);
  const unapproved = await api.checkClient('ubicación no seleccionada');
  if (unapproved.ok || !unapproved.message.includes('diálogo del sistema')) throw new Error('Se aceptó una ruta de cliente sin autorizar');
  byText(document, 'Configurar cliente…')?.click();
  const wizard = document.querySelector<HTMLDialogElement>('sql-studio-client-setup dialog[open]');
  if (!wizard) throw new Error('No se abrió el asistente de Oracle Client');
  byText(wizard, 'Comprobar cliente')?.click();
  await waitFor(() => !!wizard.querySelector('[role="status"]')?.textContent?.match(/modo Thick|DPI-1047|DPI-1072/));
  byText(wizard, 'Usar en este perfil')?.click();
  if (wizard.open || !document.querySelector('dialog[open] input[name="clientDirectory"]')) {
    throw new Error('El asistente no devolvió el control al perfil');
  }

  const target = document.querySelector<HTMLSelectElement>('select[name="target"]')!;
  target.value = 'tns';
  target.dispatchEvent(new Event('change', { bubbles: true }));
  const tnsSelect = () => document.querySelector<HTMLSelectElement>('select[name="tnsAlias"]');
  await waitFor(() => tnsSelect()?.options.length === 3 && !document.querySelector('input[name="host"]')
    && !document.querySelector('dialog fieldset:disabled'));
  const select = tnsSelect()!;
  if (Array.from(select.options).map(option => option.value).join(',') !== ',DEMO_QA,DEMO_REP') {
    throw new Error('El desplegable omite alias locales');
  }
  select.value = 'DEMO_REP';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  byText(document, 'Escribir alias')?.click();
  await waitFor(() => !!document.querySelector('input[name="tnsAlias"]'));
  const manual = document.querySelector<HTMLInputElement>('input[name="tnsAlias"]');
  if (manual?.value !== 'DEMO_REP') throw new Error('La selección no se conservó en el campo manual');
  fill('tnsAlias', 'LOCAL.TEST');
  byText(document, 'Volver a la lista')?.click();
  await waitFor(() => tnsSelect()?.value === '');
  target.value = 'service';
  target.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => !!document.querySelector('input[name="host"]'));

  fill('name', 'Perfil de prueba');
  fill('host', 'ora.example.invalid');
  fill('username', 'demo');
  fill('serviceName', 'ORCLPDB');
  await waitFor(() => !button('dialog button[type="submit"]').disabled);
  button('dialog button[type="submit"]').click();
  await waitFor(() => !!document.querySelector('button[aria-label="Acciones de Perfil de prueba"]'));

  const list = await api.list();
  if (!list.ok || list.value.length !== 1 || list.value[0].serviceName !== 'ORCLPDB'
    || list.value[0].hasPassword || 'password' in list.value[0] || 'encryptedPassword' in list.value[0]) {
    throw new Error('El IPC devolvió un perfil inesperado');
  }

  button('button[aria-label="Acciones de Perfil de prueba"]').click();
  await waitFor(() => !!document.querySelector('[role="menuitem"]'));
  const remove = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(item => item.textContent?.trim() === 'Eliminar');
  if (!remove) throw new Error('No se encontró la acción Eliminar');
  remove.click();
  await waitFor(() => !!document.querySelector('dialog[open]') && !button('dialog button[type="submit"]').disabled);
  button('dialog button[type="submit"]').click();
  await waitFor(() => !document.querySelector('button[aria-label="Acciones de Perfil de prueba"]'));
  const final = await api.list();
  if (!final.ok || final.value.length !== 0) throw new Error('El perfil quedó guardado');
}
