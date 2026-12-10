import assert from 'node:assert/strict';
import { BrowserWindow } from 'electron';
import { join } from 'node:path';

export async function verifySecurity(window: BrowserWindow): Promise<void> {
  const foreign = new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false,
    session: window.webContents.session, preload: join(__dirname, 'preload.cjs'),
  } });
  try {
    await foreign.loadURL(window.webContents.getURL());
    const allowed = await foreign.webContents.executeJavaScript(
      'window.sqlStudio.getAppInfo().then(() => true, () => false)',
    );
    assert.equal(allowed, false, 'Una ventana ajena no debe tener acceso a IPC');
  } finally {
    foreign.destroy();
  }

  await window.webContents.executeJavaScript(`(${verifySecurityIpc.toString()})()`);
  await window.loadURL(window.webContents.getURL());
  await window.webContents.executeJavaScript(`(${verifyRecoveryUi.toString()})()`);
  console.log('OK [IPC y end-to-end, Oracle simulado]: origen, datos inválidos, producción, pérdida y reconexión sin repetir SQL');
}

async function verifySecurityIpc(): Promise<void> {
  const api = window.sqlStudio!;
  const source = (text: string) => ({ text, mode: 'script' as const, cursor: 0, firstLine: 1 });
  const listed = await api.connections.list();
  if (!listed.ok) throw new Error(listed.message);
  const sales = listed.value.find(profile => profile.username === 'SALES');
  if (!sales) throw new Error('Falta el perfil SALES');
  if (sales.connected) await api.connections.disconnect(sales.id);
  const updated = await api.connections.save({ ...sales, production: true, rememberPassword: false });
  if (!updated.ok || !updated.value.find(item => item.id === sales.id)?.production) throw new Error('No se guardó el indicador');
  const connected = await api.connections.connect(sales.id, 'synthetic');
  if (!connected.ok) throw new Error(connected.message);
  const profile = connected.value.find(item => item.id === sales.id)!;
  const ref = { owner: 'SALES', name: 'DEMO_PROCEDURE', kind: 'PROCEDURE' } as const;
  const failures = await Promise.all([
    api.connections.remove(profile.id),
    api.connections.save({ ...profile, production: '1' as never, rememberPassword: false }),
    api.execution.run(profile.id, crypto.randomUUID(), source('SELECT 1 FROM dual'), [], 1 as never),
    api.catalog.search(profile.id, 11 as never, 0),
    api.editor.remember({ tabs: [], activeId: Number.NaN }),
    api.grid.open(profile.id, { name: [] as never }),
    api.transfer.open('invalid' as never),
    api.plsql.load(profile.id, { ...ref, kind: 'TABLE' as never }),
    api.tools.sessions(profile.id, 'true' as never, 0),
    api.tools.clearHistory(),
  ]);
  if (failures.some(value => value.ok)) throw new Error('Un canal IPC aceptó datos o confirmación inválidos');

  const preview = await api.execution.preview(source('DELETE FROM X'), profile.id);
  if (!preview.ok || !preview.value.production || preview.value.destructiveLines[0] !== 1) throw new Error('Vista previa de producción incorrecta');
  const run = (text: string, confirmed = false) => api.execution.run(profile.id, crypto.randomUUID(), source(text), [], confirmed);
  if ((await run('DELETE FROM X')).ok || (await api.execution.transaction(profile.id, 'commit')).ok) {
    throw new Error('Una operación destructiva se ejecutó sin confirmar');
  }
  const routines = await api.plsql.routines(profile.id, ref);
  if (!routines.ok || !routines.value.length) throw new Error('Falta una firma en el driver de prueba');
  const routine = routines.value[0];
  if ((await api.plsql.invoke(profile.id, ref, routine.id, routine.signature, [])).ok) throw new Error('El procedimiento omitió la confirmación');
  const removed = await run('DELETE FROM X', true);
  if (!removed.ok || removed.value.statements[0]?.rowsAffected !== 3) throw new Error('La confirmación legítima se rechazó');

}

async function verifyRecoveryUi(): Promise<void> {
  const api = window.sqlStudio!;
  const profiles = await api.connections.list();
  if (!profiles.ok) throw new Error(profiles.message);
  const profile = profiles.value.find(item => item.username === 'SALES' && item.connected && item.production);
  if (!profile) throw new Error('Falta el perfil de producción');
  const run = (text: string, confirmed = false) => api.execution.run(profile.id, crypto.randomUUID(),
    { text, mode: 'script', cursor: 0, firstLine: 1 }, [], confirmed);
  const waitFor = async (check: () => boolean | undefined, why: string) => {
    for (let index = 0; index < 120; index++) {
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(why);
  };
  await waitFor(() => [...document.querySelectorAll('sql-studio-catalog select option')].some(item =>
    (item as HTMLOptionElement).value === profile.id), 'Falta el selector de sesión');
  const session = document.querySelector<HTMLSelectElement>('sql-studio-catalog select')!;
  session.value = profile.id;
  session.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => document.querySelector('.production-target')?.textContent?.includes(profile.name), 'No se mostró la marca del destino');
  const lost = await run('SELECT LOST_SESSION FROM dual; INSERT INTO X VALUES (1);', true);
  if (!lost.ok || lost.value.statements.length !== 1 || !lost.value.statements[0].message?.startsWith('ORA-03113')
    || lost.value.statements[0].message.includes('raw-detail')) throw new Error('Falla de recuperación o de filtrado de errores');
  await waitFor(() => document.body.innerText.includes('Sesión perdida') && !document.querySelector('.production-target'),
    'La vista siguió mostrando la sesión perdida como activa');
  const inactive = await run('SELECT 1 FROM dual');
  if (inactive.ok) throw new Error('Se reintentó en una sesión perdida');
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('button')];
  buttons().find(item => item.getAttribute('aria-label') === 'Acciones de ' + profile.name)?.click();
  await waitFor(() => buttons().some(item => item.textContent?.trim() === 'Reconectar'), 'Falta la acción Reconectar');
  buttons().find(item => item.textContent?.trim() === 'Reconectar')?.click();
  const password = document.querySelector<HTMLInputElement>('input[name="loginPassword"]');
  if (!password) throw new Error('Falta el formulario de reconexión');
  password.value = 'synthetic';
  password.dispatchEvent(new Event('input', { bubbles: true }));
  const submit = () => document.querySelector<HTMLButtonElement>('sql-studio-connections dialog[open] button[type=submit]');
  await waitFor(() => submit()?.disabled === false, 'No se habilitó la reconexión');
  submit()?.click();
  await waitFor(() => document.querySelector('.production-target')?.textContent?.includes(profile.name), 'Falló la reconexión explícita');
  const clean = await run('SELECT pending FROM dual');
  if (!clean.ok || clean.value.statements[0].rows?.[0]?.[0] !== 0) throw new Error('Se reutilizó el contexto transaccional perdido');

  const app = await fetch(location.href);
  if (app.headers.get('x-content-type-options') !== 'nosniff'
    || !app.headers.get('content-security-policy')?.includes("frame-ancestors 'none'")) throw new Error('Faltan las cabeceras de Electron');
}
