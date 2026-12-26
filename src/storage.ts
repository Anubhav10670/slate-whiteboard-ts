import type { FrameRecord } from './types';

const DB_NAME = 'slate_ts_db';
const STORE_NAME = 'frames';
const LS_FRAMES_KEY = 'slate_ts_frames_v1';
const LS_FOLDERS_KEY = 'slate_ts_folders_v1';

export class FrameStorage {
  private db: IDBDatabase | null = null;

  async init(): Promise<void> {
    if (!('indexedDB' in window)) return;
    this.db = await new Promise<IDBDatabase | null>(resolve => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(STORE_NAME)) {
            req.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async getAll(): Promise<FrameRecord[]> {
    if (!this.db) {
      try {
        return JSON.parse(localStorage.getItem(LS_FRAMES_KEY) || '[]');
      } catch {
        return [];
      }
    }
    return new Promise(resolve => {
      const tx = this.db!.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as FrameRecord[]) || []);
      req.onerror = () => resolve([]);
    });
  }

  async put(frame: FrameRecord, allFallback?: FrameRecord[]): Promise<void> {
    if (!this.db) {
      try {
        if (allFallback) localStorage.setItem(LS_FRAMES_KEY, JSON.stringify(allFallback));
      } catch { /* ignore quota */ }
      return;
    }
    return new Promise(resolve => {
      const tx = this.db!.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(frame);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  async delete(id: string, allFallback?: FrameRecord[]): Promise<void> {
    if (!this.db) {
      try {
        if (allFallback) localStorage.setItem(LS_FRAMES_KEY, JSON.stringify(allFallback));
      } catch { /* ignore */ }
      return;
    }
    return new Promise(resolve => {
      const tx = this.db!.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  loadFolders(): string[] {
    try {
      const parsed = JSON.parse(localStorage.getItem(LS_FOLDERS_KEY) || 'null');
      if (Array.isArray(parsed) && parsed.length) return parsed;
    } catch { /* ignore */ }
    return ['General', 'Notes', 'Math', 'Diagrams'];
  }

  saveFolders(folders: string[]): void {
    try {
      localStorage.setItem(LS_FOLDERS_KEY, JSON.stringify(folders));
    } catch { /* ignore */ }
  }
}
