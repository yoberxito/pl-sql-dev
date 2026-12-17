import type { PlsqlTab } from './plsql';
import type { ConnectionResult } from './connections';

export const EDITOR_EXTENSIONS = ['sql', 'pck'] as const;
export const WORKSPACE_EXTENSION = 'sqlwork';

export const EDITOR_CHANNELS = {
  open: 'editor:open',
  recent: 'editor:recent',
  openRecent: 'editor:open-recent',
  save: 'editor:save',
  saveAs: 'editor:save-as',
  saveWorkspace: 'editor:save-workspace',
  openWorkspace: 'editor:open-workspace',
  recover: 'editor:recover',
  remember: 'editor:remember',
} as const;

export interface SqlFile {
  id: string;
  name: string;
  revision: string;
}

export interface RecentSqlFile {
  id: string;
  name: string;
  directory: string;
}

export interface TabDraft {
  id: number;
  text: string;
  file?: SqlFile;
  suggestedName?: string;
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
  recent(): Promise<ConnectionResult<RecentSqlFile[]>>;
  openRecent(id: string): Promise<ConnectionResult<{ file: SqlFile; text: string }>>;
  save(file: SqlFile, text: string): Promise<ConnectionResult<SqlFile>>;
  saveAs(name: string, text: string): Promise<ConnectionResult<SqlFile | null>>;
  saveWorkspace(draft: EditorDraft): Promise<ConnectionResult<string | null>>;
  openWorkspace(): Promise<ConnectionResult<EditorDraft | null>>;
  recover(): Promise<ConnectionResult<EditorDraft | null>>;
  remember(draft: EditorDraft): Promise<ConnectionResult<void>>;
}
