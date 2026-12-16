import type { PlsqlTab } from './plsql';
import type { ConnectionResult } from './connections';

export const EDITOR_EXTENSIONS = ['sql', 'pck'] as const;

export const EDITOR_CHANNELS = {
  open: 'editor:open',
  save: 'editor:save',
  saveAs: 'editor:save-as',
  recover: 'editor:recover',
  remember: 'editor:remember',
} as const;

export interface SqlFile {
  id: string;
  name: string;
  revision: string;
}

export interface TabDraft {
  id: number;
  text: string;
  file?: SqlFile;
  plsql?: PlsqlTab;
  dirty: boolean;
  line: number;
  column: number;
}

export interface EditorDraft {
  tabs: TabDraft[];
  activeId: number;
}

export interface EditorApi {
  open(): Promise<ConnectionResult<{ file: SqlFile; text: string } | null>>;
  save(file: SqlFile, text: string): Promise<ConnectionResult<SqlFile>>;
  saveAs(name: string, text: string): Promise<ConnectionResult<SqlFile | null>>;
  recover(): Promise<ConnectionResult<EditorDraft | null>>;
  remember(draft: EditorDraft): Promise<ConnectionResult<void>>;
}
