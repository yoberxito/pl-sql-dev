export const shortcutActions = [
  { id: 'new', label: 'Nueva consulta', key: 'Mod+N' },
  { id: 'open', label: 'Abrir archivo', key: 'Mod+O' },
  { id: 'save', label: 'Guardar', key: 'Mod+S' },
  { id: 'saveAs', label: 'Guardar como', key: 'Mod+Shift+S' },
  { id: 'find', label: 'Buscar', key: 'Mod+F' },
  { id: 'replace', label: 'Reemplazar', key: 'Mod+H' },
  { id: 'format', label: 'Formatear SQL', key: 'Mod+Shift+F' },
  { id: 'suggest', label: 'Autocompletar', key: 'Mod+Space' },
  { id: 'reopen', label: 'Reabrir pestaña cerrada', key: 'Mod+Shift+T' },
] as const;

export type EditorAction = typeof shortcutActions[number]['id'];
export type Shortcuts = Record<EditorAction, string>;
const storageKey = 'sql-studio.editor-shortcuts.v1';
const allowed = /^(?:(?:Mod\+(?:Alt\+)?(?:Shift\+)?)(?:[A-Z0-9]|Space|F(?:[1-9]|1[0-2]))|F(?:[1-9]|1[0-2]))$/;

export function defaultShortcuts(): Shortcuts {
  return Object.fromEntries(shortcutActions.map(action => [action.id, action.key])) as Shortcuts;
}

export function readShortcuts(): Shortcuts {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (stored && typeof stored === 'object') {
      const proposed = stored as Partial<Shortcuts>;
      const keys = shortcutActions.map(({ id }) => proposed[id]);
      if (keys.every(key => typeof key === 'string' && allowed.test(key)) && new Set(keys).size === keys.length) {
        return Object.fromEntries(shortcutActions.map(({ id }) => [id, proposed[id]])) as Shortcuts;
      }
    }
  } catch {
    // The editor can use its default keyboard shortcuts without local storage.
  }
  return defaultShortcuts();
}

export function saveShortcuts(shortcuts: Shortcuts): void {
  localStorage.setItem(storageKey, JSON.stringify(shortcuts));
}

export function pressedShortcut(event: KeyboardEvent): string | undefined {
  const key = event.key === ' ' ? 'Space' : event.key.toUpperCase();
  const combination = [
    event.ctrlKey || event.metaKey ? 'Mod' : '',
    event.altKey ? 'Alt' : '',
    event.shiftKey ? 'Shift' : '',
    key,
  ].filter(Boolean).join('+');
  return allowed.test(combination) ? combination : undefined;
}

export function shortcutLabel(shortcut: string): string {
  return shortcut.replace('Mod', /Mac/i.test(navigator.platform) ? 'Cmd' : 'Ctrl').replace('Space', 'Espacio');
}
