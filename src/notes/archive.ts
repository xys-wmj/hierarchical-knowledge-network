import { App, Notice, TFile, TFolder, normalizePath } from "obsidian";
import { HKNSettings, Layer, STORE_DIRS } from "../core/types";

export interface CopyResult {
  file: TFile;
  path: string;
  updated: boolean;
  created: boolean;
}

const STORE_PATHS = [STORE_DIRS[2], STORE_DIRS[3]];

export class ArchiveManager {
  constructor(
    private app: App,
    private settings: HKNSettings,
    private saveSettings: () => Promise<void> | void,
    private shouldSuppressPath: (path: string) => void,
    /** Separate from write suppression: user moves must never be swallowed. */
    private suppressMove: (path: string) => void,
  ) {}

  isStorePath(path: string): boolean {
    return STORE_PATHS.some((store) => path === store || path.startsWith(`${store}/`));
  }

  /** The layer implied by a path inside remember/ or subconscious/. */
  storeLayerForPath(path: string): Layer | null {
    const normalized = normalizePath(path);
    if (normalized.startsWith(`${STORE_DIRS[2]}/`)) return 2;
    if (normalized.startsWith(`${STORE_DIRS[3]}/`)) return 3;
    return null;
  }

  isManagedCopyPath(path: string): boolean {
    return Object.values(this.settings.generatedCopies).includes(normalizePath(path));
  }

  originalForCopyPath(path: string): string | null {
    const normalized = normalizePath(path);
    for (const [source, copy] of Object.entries(this.settings.generatedCopies)) {
      if (normalizePath(copy) === normalized) return source;
    }
    return null;
  }

  copyPathFor(originalPath: string, layer: Layer): string | null {
    const store = layer === 2 ? STORE_DIRS[2] : layer === 3 ? STORE_DIRS[3] : null;
    if (!store) return null;
    return normalizePath(`${store}/${originalPath}`);
  }

  getOriginalFile(path: string): TFile | null {
    const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
    return file instanceof TFile ? file : null;
  }

  getCopyFile(sourcePath: string): TFile | null {
    const copyPath = this.settings.generatedCopies[normalizePath(sourcePath)];
    if (!copyPath) return null;
    const file = this.app.vault.getAbstractFileByPath(normalizePath(copyPath));
    return file instanceof TFile ? file : null;
  }

  async ensureFolders(): Promise<void> {
    for (const store of STORE_PATHS) {
      if (!this.app.vault.getAbstractFileByPath(store)) {
        try {
          await this.app.vault.createFolder(store);
        } catch (error) {
          // Another instance of the plugin (or a sync client) may have created
          // the folder between the check and the call.
          if (!(this.app.vault.getAbstractFileByPath(store) instanceof TFolder)) {
            console.warn("HKN: unable to create folder", store, error);
          }
        }
      }
    }
  }

  private async ensureParentFolder(path: string): Promise<void> {
    const parts = path.split("/");
    parts.pop();
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!this.app.vault.getAbstractFileByPath(current)) {
        try {
          await this.app.vault.createFolder(current);
        } catch (error) {
          if (!this.app.vault.getAbstractFileByPath(current)) throw error;
        }
      }
    }
  }

  private availableCopyPath(preferredPath: string, registeredPath?: string): string {
    const normalized = normalizePath(preferredPath);
    if (!this.app.vault.getAbstractFileByPath(normalized)) return normalized;
    if (registeredPath && normalizePath(registeredPath) === normalized) return normalized;

    // Never clobber a note the user happened to put in an archive folder.
    const stem = normalized.replace(/\.md$/i, "");
    for (let i = 2; i < 100; i++) {
      const candidate = `${stem}.hkn-copy-${i}.md`;
      if (!this.app.vault.getAbstractFileByPath(candidate)) return candidate;
    }
    return `${stem}.hkn-copy.md`;
  }

  /**
   * Creates the archive copy for a layer-2/3 note. Existing copies are only
   * overwritten when `overwrite` is true (sync or an explicit layer change).
   */
  async ensureCopy(source: TFile, layer: Layer, overwrite: boolean): Promise<CopyResult | null> {
    if (layer !== 2 && layer !== 3) return null;
    if (this.isStorePath(source.path) || this.isManagedCopyPath(source.path)) return null;
    await this.ensureFolders();

    const preferred = this.copyPathFor(source.path, layer);
    if (!preferred) return null;
    const existingRegistered = this.settings.generatedCopies[normalizePath(source.path)];
    const registered = existingRegistered ? normalizePath(existingRegistered) : undefined;
    let destPath = registered;
    if (registered && layer === 2 && !registered.startsWith(`${STORE_DIRS[2]}/`)) destPath = undefined;
    if (registered && layer === 3 && !registered.startsWith(`${STORE_DIRS[3]}/`)) destPath = undefined;
    destPath = destPath ?? this.availableCopyPath(preferred, registered);

    await this.ensureParentFolder(destPath);
    const content = await this.app.vault.read(source);
    const existing = this.app.vault.getAbstractFileByPath(destPath);
    let copyFile: TFile;
    let updated = false;
    let created = false;

    if (existing instanceof TFile) {
      copyFile = existing;
      if (overwrite) {
        const old = await this.app.vault.read(existing);
        if (old !== content) {
          this.shouldSuppressPath(destPath);
          await this.app.vault.modify(existing, content);
          updated = true;
        }
      }
    } else {
      this.shouldSuppressPath(destPath);
      copyFile = await this.app.vault.create(destPath, content);
      created = true;
      updated = true;
    }

    if (this.settings.generatedCopies[normalizePath(source.path)] !== copyFile.path) {
      this.settings.generatedCopies[normalizePath(source.path)] = copyFile.path;
      await this.saveSettings();
    }
    return { file: copyFile, path: copyFile.path, created, updated };
  }

  async syncCopy(source: TFile, layer: Layer, force = false): Promise<CopyResult | null> {
    if (layer !== 2 && layer !== 3) return null;
    const result = await this.ensureCopy(source, layer, force);
    return result;
  }

  /**
   * When an archived note is renamed or moved, keep its copy in the matching
   * store with the same relative path instead of leaving a stale copy behind.
   */
  async relocateCopyForSource(
    oldSourcePath: string,
    newSourcePath: string,
    layer: Layer,
  ): Promise<void> {
    const oldKey = normalizePath(oldSourcePath);
    const currentRaw = this.settings.generatedCopies[oldKey];
    if (!currentRaw) return;
    const desired = this.copyPathFor(newSourcePath, layer);
    if (!desired) return;
    const current = normalizePath(currentRaw);
    const target = normalizePath(desired);
    const copyFile = this.app.vault.getAbstractFileByPath(current);
    if (!(copyFile instanceof TFile)) return;
    if (current === target) return;

    await this.ensureFolders();
    const dest = this.availableCopyPath(target, current);
    await this.ensureParentFolder(dest);
    try {
      this.suppressMove(current);
      await this.app.fileManager.renameFile(copyFile, dest);
      this.settings.generatedCopies[oldKey] = dest;
      await this.saveSettings();
    } catch (error) {
      console.warn("HKN: could not relocate archive copy", current, "->", dest, error);
    }
  }

  private relativeStorePath(copyPath: string): string | null {
    const normalized = normalizePath(copyPath);
    for (const store of STORE_PATHS) {
      if (normalized.startsWith(`${store}/`)) {
        return normalized.slice(store.length + 1);
      }
    }
    return null;
  }

  /**
   * A copy whose original was deleted becomes a regular note while still
   * living in the archive. Moving it between layers must therefore move the
   * file itself, otherwise the layer and the storage location disagree.
   */
  async relocateCanonicalCopy(currentCopyPath: string, layer: Layer): Promise<string | null> {
    const current = normalizePath(currentCopyPath);
    const relative = this.relativeStorePath(current);
    if (!relative) return null;
    const desired =
      layer === 1 ? normalizePath(relative) : this.copyPathFor(relative, layer);
    if (!desired || desired === current) return desired ?? null;

    const file = this.app.vault.getAbstractFileByPath(current);
    if (!(file instanceof TFile)) return null;

    await this.ensureFolders();
    await this.ensureParentFolder(desired);
    const dest = this.availableCopyPath(desired, current);
    if (dest === current) return current;

    const sourceKeys = Object.keys(this.settings.generatedCopies).filter(
      (source) => normalizePath(this.settings.generatedCopies[source]) === current,
    );
    this.suppressMove(current);
    try {
      await this.app.fileManager.renameFile(file, dest);
    } catch (error) {
      console.warn("HKN: could not relocate canonical copy", current, "->", dest, error);
      return null;
    }

    let changed = false;
    for (const key of sourceKeys) {
      if (this.settings.generatedCopies[key] === undefined) continue;
      if (layer === 1) {
        delete this.settings.generatedCopies[key];
      } else {
        this.settings.generatedCopies[key] = dest;
      }
      changed = true;
    }
    if (changed) await this.saveSettings();
    return dest;
  }

  async removeCopyFor(sourcePath: string): Promise<void> {
    const key = normalizePath(sourcePath);
    const copyPath = this.settings.generatedCopies[key];
    if (!copyPath) return;
    const copy = this.app.vault.getAbstractFileByPath(normalizePath(copyPath));
    delete this.settings.generatedCopies[key];
    await this.saveSettings();
    if (copy instanceof TFile) {
      this.suppressMove(copy.path);
      try {
        await this.app.fileManager.trashFile(copy);
      } catch {
        try {
          await this.app.vault.delete(copy);
        } catch (error) {
          console.warn("HKN: could not remove archive copy", copy.path, error);
        }
      }
    }
  }

  /**
   * Removes a generated copy from whichever archive it currently occupies and
   * recreates it in the archive for its new layer.
   */
  async moveCopy(source: TFile, newLayer: Layer): Promise<CopyResult | null> {
    const key = normalizePath(source.path);
    const currentPath = this.settings.generatedCopies[key];
    const desired = this.copyPathFor(source.path, newLayer);
    if (newLayer === 1) {
      await this.removeCopyFor(source.path);
      return null;
    }
    if (currentPath && desired && normalizePath(currentPath) !== normalizePath(desired)) {
      const oldFile = this.app.vault.getAbstractFileByPath(normalizePath(currentPath));
      delete this.settings.generatedCopies[key];
      await this.saveSettings();
      if (oldFile instanceof TFile) {
        this.suppressMove(oldFile.path);
        try {
          await this.app.fileManager.trashFile(oldFile);
        } catch (error) {
          console.warn("HKN: could not move old archive copy", currentPath, error);
        }
      }
    }
    return this.ensureCopy(source, newLayer, true);
  }

  async deleteOriginal(source: TFile): Promise<boolean> {
    try {
      if (this.settings.useTrashForDelete) {
        await this.app.fileManager.trashFile(source);
      } else {
        this.suppressMove(source.path);
        await this.app.vault.delete(source);
      }
      return true;
    } catch (error) {
      console.error("HKN: failed to delete original", source.path, error);
      new Notice(`HKN：无法删除原笔记 ${source.basename}`);
      return false;
    }
  }

  async syncAll(sources: Array<{ file: TFile; layer: Layer }>): Promise<number> {
    let count = 0;
    for (const { file, layer } of sources) {
      try {
        const result = await this.syncCopy(file, layer, true);
        if (result?.updated) count++;
      } catch (error) {
        console.warn("HKN: sync failed for", file.path, error);
      }
    }
    return count;
  }
}
