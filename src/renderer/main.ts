import type {} from '../shared/desktop-api';
import { importProvidersFrom } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import {
  Braces, Check, ChevronDown, ChevronRight, Code2, Database, Ellipsis, Eye, FilePlus2, Folder, Hash, Link, ListOrdered, Lock, LockOpen, LucideAngularModule,
  Moon, Package, PanelBottom, PanelLeft, Play, Plus, RefreshCw, Search, Square, SquareTerminal, Sun, Table2, Undo2, X, Zap,
} from 'lucide-angular';
import { AppComponent } from './app/app.component';

bootstrapApplication(AppComponent, {
  providers: [
    provideNoopAnimations(),
    importProvidersFrom(LucideAngularModule.pick({
      Braces, Check, ChevronDown, ChevronRight, Code2, Database, Ellipsis, Eye, FilePlus2, Folder, Hash, Link, ListOrdered, Lock, LockOpen, Moon,
      Package, PanelBottom, PanelLeft, Play, Plus, RefreshCw, Search, Square, SquareTerminal, Sun, Table2, Undo2, X, Zap,
    })),
  ],
}).catch((error: unknown) => console.error(error));
