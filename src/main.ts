import {
  App,
  FuzzySuggestModal,
  MarkdownView,
  Menu,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  TFolder,
  WorkspaceLeaf,
  debounce,
  normalizePath,
} from "obsidian";
import type { SettingDefinitionItem } from "obsidian";
import {
  DEFAULT_NOTE_META,
  DEFAULT_SETTINGS,
  DisplayGroup,
  GraphLink,
  GraphSnapshot,
  HKNSettings,
  Layer,
  LayerFilter,
  NodePosition,
  NoteInfo,
  NoteMeta,
  STORE_DIRS,
} from "./core/types";
import {
  aggregateLinks,
  buildDisplayGroups,
  buildNetworks,
  filterMaxLayer,
} from "./core/graph";
import {
  ensureMetaLine,
  findMetaMarker,
  insertAtBodyStart,
  updateMetaLine,
} from "./core/meta";
import { ArchiveManager } from "./notes/archive";
import { GraphOverlay } from "./view/GraphOverlay";
import { LinkDecorator } from "./patches/LinkDecorator";
import { metaLineHideExtension } from "./patches/metaLine";

interface MetaCacheEntry {
  mtime: number;
  size: number;
  meta: NoteMeta;
  hasMarker: boolean;
}

interface PendingApply {
  allowDelete: boolean;
}

/**
 * A link created by HKN. Undo/redo restores content snapshots rather than
 * trying to re-resolve a link, so an undo can never remove a different
 * occurrence that the user typed manually.
 */
interface LinkInsertionRecord {
  sourcePath: string;
  targetPath: string;
  linkText: string;
  before: string;
  after: string;
}

class HKNQuickLinkModal extends FuzzySuggestModal<TFile> {
  constructor(
    app: App,
    private plugin: HKNPlugin,
    private sourcePath: string,
  ) {
    super(app);
    this.setPlaceholder("搜索要链接到的笔记…");
    this.setInstructions([
      { command: "↑↓", purpose: "选择" },
      { command: "↵", purpose: "在笔记开头创建链接" },
      { command: "esc", purpose: "取消" },
    ]);
    this.modalEl.addClass("hkn-quick-link-modal");
  }

  getItems(): TFile[] {
    return this.plugin.getLinkableFiles(this.sourcePath);
  }

  getItemText(file: TFile): string {
    return file.path.replace(/\.md$/i, "");
  }

  onChooseItem(file: TFile): void {
    void this.plugin.insertLinkAtTop(this.sourcePath, file);
  }
}

export default class HKNPlugin extends Plugin {
  settings: HKNSettings = { ...DEFAULT_SETTINGS };
  model: GraphSnapshot | null = null;
  archive!: ArchiveManager;
  decorator: LinkDecorator | null = null;

  private overlays = new Map<HTMLElement, GraphOverlay>();
  private modelListeners = new Set<(snapshot: GraphSnapshot) => void>();
  private metaCache = new Map<string, MetaCacheEntry>();
  private suppressedWrites = new Map<string, number>();
  private suppressedMoves = new Map<string, number>();
  /** Folder-move bursts caused by renaming remember/ or subconscious/. */
  private archiveRootMoves = new Map<string, number>();
  private openPaths = new Set<string>();
  private initialized = false;
  private rebuildInFlight = false;
  private rebuildQueued = false;
  private syncInFlight = false;
  private lastSyncAt = 0;
  private pendingApplies = new Map<string, PendingApply>();
  private linkUndoStack: LinkInsertionRecord[] = [];
  private linkRedoStack: LinkInsertionRecord[] = [];
  private linkHistoryBusy = false;
  private revision = 0;
  private scheduleModelRebuild!: () => void;
  private scheduleApplyFlush!: () => void;
  private scheduleScanGraphs!: () => void;
  private scheduleSaveSoon!: () => void;
  private scheduleReconcile!: () => void;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.archive = new ArchiveManager(
      this.app,
      this.settings,
      () => this.saveSettings(),
      (path) => this.suppressWrites(path),
      (path) => this.suppressMove(path),
    );

    this.scheduleModelRebuild = debounce(() => {
      void this.rebuildGraph();
    }, 320, true);
    this.scheduleApplyFlush = debounce(() => {
      void this.flushPendingApplies();
    }, 550, true);
    this.scheduleScanGraphs = debounce(() => {
      this.scanGraphViews();
    }, 120, true);
    this.scheduleSaveSoon = debounce(() => {
      void this.saveSettings();
    }, 250, true);
    this.scheduleReconcile = debounce(() => {
      if (this.initialized) void this.reconcileArchives();
    }, 1600, true);

    this.registerEditorExtension(metaLineHideExtension);
    this.decorator = new LinkDecorator(this.app, this);
    this.decorator.start();

    this.registerCoreEvents();
    this.registerCommands();
    this.addSettingTab(new HKNSettingsTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      void this.initialize();
    });

    this.registerInterval(
      window.setInterval(() => {
        void this.tickBackgroundSync();
      }, 5000),
    );
  }

  onunload(): void {
    for (const overlay of [...this.overlays.values()]) overlay.destroy();
    this.overlays.clear();
    this.decorator?.destroy();
    this.decorator = null;
  }

  private async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    try {
      await this.archive.ensureFolders();
      await this.injectAllMetadata(false);
      await this.rebuildGraph();
      this.updateOpenPaths(false);
      this.scanGraphViews();
      this.autoFitOverlays();
      // Create missing copies for archived notes after a short settle period.
      window.setTimeout(() => {
        void this.reconcileArchives().finally(() => {
          // Archive fixes can trigger one more debounced model rebuild. Fit
          // once it has landed unless the user already took over the viewport.
          window.setTimeout(() => this.autoFitOverlays(), 600);
        });
      }, 1200);
    } catch (error) {
      console.error("HKN: initialization failed", error);
      new Notice("Hierarchical Knowledge Network 初始化失败，请检查开发者控制台。");
    }
  }

  private registerCoreEvents(): void {
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.scheduleScanGraphs();
        window.setTimeout(() => this.updateOpenPaths(true), 50);
        this.decorator?.schedule();
      }),
    );
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.scheduleScanGraphs();
        window.setTimeout(() => this.updateOpenPaths(true), 50);
        this.decorator?.schedule();
      }),
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => {
        this.updateOpenPaths(false);
        this.decorator?.schedule();
      }),
    );
    this.registerEvent(
      this.app.workspace.on("css-change", () => {
        this.decorator?.schedule();
      }),
    );

    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        const path = normalizePath(file.path);
        this.metaCache.delete(path);
        if (this.suppressedWrites.has(path)) {
          this.scheduleModelRebuild();
          return;
        }
        this.scheduleModelRebuild();
        this.decorator?.schedule();
        if (this.initialized && !this.openPaths.has(path)) {
          this.queueApply(path, false);
        }
      }),
    );

    this.registerEvent(
      this.app.vault.on("create", (file) => {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        const path = normalizePath(file.path);
        this.scheduleModelRebuild();
        if (
          this.initialized &&
          this.settings.autoInjectMetadata &&
          !this.suppressedWrites.has(path)
        ) {
          window.setTimeout(() => void this.injectMetaForFile(path, false), 500);
        }
      }),
    );

    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (file instanceof TFile && file.extension === "md") {
          this.metaCache.delete(normalizePath(file.path));
          this.scheduleModelRebuild();
          this.scheduleReconcile();
          return;
        }
        if (file instanceof TFolder) {
          // Deleting an archive folder (or any folder) can remove many notes
          // at once. Rebuild so deleted notes leave the graph and reconcile so
          // still-valid sources regain their generated copies.
          this.scheduleModelRebuild();
          this.scheduleReconcile();
        }
      }),
    );

    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (file instanceof TFolder) {
          // Renaming a folder can move many notes into/out of an archive at
          // once. Individual file events are not guaranteed for its children,
          // so normalize every note below the new location.
          void this.handleFolderRename(
            file,
            normalizePath(oldPath),
            normalizePath(file.path),
          );
          this.scheduleModelRebuild();
          return;
        }
        if (!(file instanceof TFile) || file.extension !== "md") return;
        void this.handleRename(file, normalizePath(oldPath));
        this.scheduleModelRebuild();
      }),
    );

    this.registerEvent(
      this.app.metadataCache.on("resolved", () => {
        this.scheduleModelRebuild();
        this.decorator?.schedule();
      }),
    );
  }

  private registerCommands(): void {
    this.addCommand({
      id: "open-graph",
      name: "打开分层知识网络",
      callback: () => {
        void this.app.workspace.getLeaf(false).setViewState({ type: "graph", active: true });
      },
    });
    this.addCommand({
      id: "refresh-model",
      name: "重新扫描知识网络",
      callback: async () => {
        await this.rebuildGraph();
        new Notice("HKN：知识网络已重新扫描。");
      },
    });
    this.addCommand({
      id: "sync-archives",
      name: "立即同步 remember / subconscious 副本",
      callback: async () => {
        const count = await this.syncArchivesNow();
        new Notice(`HKN：已同步 ${count} 个副本。`);
      },
    });
    this.addCommand({
      id: "inject-metadata",
      name: "为所有笔记补充隐藏的 HKN 元数据",
      callback: async () => {
        const count = await this.injectAllMetadata(true);
        new Notice(`HKN：已为 ${count} 篇笔记补充元数据。`);
      },
    });
    this.addCommand({
      id: "reset-node-positions",
      name: "重置图谱中所有光点的拖动位置",
      callback: () => {
        this.resetNodePositions();
        new Notice("HKN：已恢复图谱的自动布局。");
      },
    });
  }

  private scanGraphViews(): void {
    for (const [host, overlay] of [...this.overlays]) {
      if (!host.isConnected) {
        overlay.destroy();
        this.overlays.delete(host);
      }
    }

    for (const leaf of this.app.workspace.getLeavesOfType("graph")) {
      const host = this.getGraphHost(leaf);
      if (!host) continue;
      if (this.overlays.has(host)) continue;
      const overlay = new GraphOverlay(this.app, this, leaf, host);
      this.overlays.set(host, overlay);
    }
  }

  private getGraphHost(leaf: WorkspaceLeaf): HTMLElement | null {
    const view = leaf.view as unknown as { contentEl?: HTMLElement; getViewType?: () => string };
    if (!view || typeof view.getViewType !== "function" || view.getViewType() !== "graph") {
      return null;
    }
    return view.contentEl ?? null;
  }

  destroyOverlay(host: HTMLElement): void {
    const overlay = this.overlays.get(host);
    if (overlay) overlay.destroy();
    this.overlays.delete(host);
  }

  subscribeModel(listener: (snapshot: GraphSnapshot) => void): () => void {
    this.modelListeners.add(listener);
    return () => this.modelListeners.delete(listener);
  }

  private notifyModel(): void {
    if (!this.model) return;
    for (const listener of [...this.modelListeners]) {
      try {
        listener(this.model);
      } catch (error) {
        console.error("HKN: model listener failed", error);
      }
    }
    this.decorator?.schedule();
  }

  private async loadSettings(): Promise<void> {
    const raw = (await this.loadData()) as Partial<HKNSettings> | null;
    const settings: HKNSettings = {
      ...DEFAULT_SETTINGS,
      ...(raw ?? {}),
    };
    if (!settings.componentNames || typeof settings.componentNames !== "object") {
      settings.componentNames = {};
    }
    if (!settings.generatedCopies || typeof settings.generatedCopies !== "object") {
      settings.generatedCopies = {};
    }
    if (!settings.nodePositions || typeof settings.nodePositions !== "object") {
      settings.nodePositions = {};
    } else {
      const cleaned: Record<string, NodePosition> = {};
      for (const [key, value] of Object.entries(settings.nodePositions)) {
        if (!value || typeof value !== "object") continue;
        const x = Number(value.x);
        const y = Number(value.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (value.v === 2) {
          // Absolute world X, normalized layer Y. No artificial bounds.
          cleaned[normalizePath(key)] = { x, y, v: 2 };
        } else {
          // Legacy lane-relative entry. It stays usable until the graph
          // upgrades it to absolute coordinates during the next layout.
          cleaned[normalizePath(key)] = {
            x: Math.max(0.015, Math.min(0.985, x)),
            y: Math.max(0.02, Math.min(0.98, y)),
          };
        }
      }
      settings.nodePositions = cleaned;
    }
    const nodeScale = Number(settings.nodeScale);
    settings.nodeScale = Number.isFinite(nodeScale)
      ? Math.max(0.7, Math.min(3, nodeScale))
      : DEFAULT_SETTINGS.nodeScale;
    const labelFontSize = Number(settings.labelFontSize);
    settings.labelFontSize = Number.isFinite(labelFontSize)
      ? Math.max(9, Math.min(28, labelFontSize))
      : DEFAULT_SETTINGS.labelFontSize;
    const ratios = Array.isArray(settings.bandRatios) ? settings.bandRatios : DEFAULT_SETTINGS.bandRatios;
    const r1 = Number(ratios[0]);
    const r2 = Number(ratios[1]);
    settings.bandRatios = [
      Number.isFinite(r1) ? Math.max(0.12, Math.min(0.72, r1)) : DEFAULT_SETTINGS.bandRatios[0],
      Number.isFinite(r2) ? Math.max(0.12, Math.min(0.86, r2)) : DEFAULT_SETTINGS.bandRatios[1],
    ];
    if (settings.bandRatios[0] + settings.bandRatios[1] > 0.88) {
      settings.bandRatios = [...DEFAULT_SETTINGS.bandRatios];
    }
    if (!["all", "hide-bottom", "top-only"].includes(settings.layerFilter)) {
      settings.layerFilter = "all";
    }
    settings.syncIntervalSeconds = Math.max(10, Number(settings.syncIntervalSeconds) || 30);
    settings.autoInjectMetadata = settings.autoInjectMetadata !== false;
    this.settings = settings;
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  suppressWrites(path: string): void {
    this.suppressedWrites.set(normalizePath(path), Date.now() + 2000);
  }

  suppressMove(path: string): void {
    this.suppressedMoves.set(normalizePath(path), Date.now() + 2000);
  }

  /** One-shot check: only the plugin's own next move of this path is skipped. */
  private consumeMoveSuppression(path: string): boolean {
    const key = normalizePath(path);
    const until = this.suppressedMoves.get(key);
    if (until === undefined) return false;
    this.suppressedMoves.delete(key);
    return until >= Date.now();
  }

  private markArchiveRootMove(root: string): void {
    this.archiveRootMoves.set(normalizePath(root), Date.now() + 5000);
  }

  /**
   * Obsidian emits the root folder rename first, then a burst of child folder
   * and file renames. Those child events must not be mistaken for deliberate
   * layer drags while the root is being restored.
   */
  private isArchiveRootMoving(path: string): boolean {
    const key = normalizePath(path);
    const now = Date.now();
    for (const [root, until] of this.archiveRootMoves) {
      if (until < now) {
        this.archiveRootMoves.delete(root);
        continue;
      }
      if (key === root || key.startsWith(`${root}/`)) return true;
    }
    return false;
  }

  private wasSuppressed(path: string): boolean {
    const until = this.suppressedWrites.get(normalizePath(path));
    if (until === undefined) return false;
    if (until < Date.now()) {
      this.suppressedWrites.delete(normalizePath(path));
      return false;
    }
    return true;
  }

  private async rebuildGraph(): Promise<void> {
    if (this.rebuildInFlight) {
      this.rebuildQueued = true;
      return;
    }
    this.rebuildInFlight = true;
    try {
      do {
        this.rebuildQueued = false;
        await this.buildSnapshot();
      } while (this.rebuildQueued);
    } catch (error) {
      console.error("HKN: failed to rebuild graph", error);
    } finally {
      this.rebuildInFlight = false;
    }
  }

  private async buildSnapshot(): Promise<void> {
    const files = this.app.vault.getMarkdownFiles();
    const byPath = new Map<string, TFile>();
    for (const file of files) byPath.set(normalizePath(file.path), file);

    // Remove mappings whose source and copy are both gone. A missing copy
    // alone is not stale (reconcile recreates it); a missing source alone means
    // the copy is now the canonical note.
    let prunedMapping = false;
    for (const [sourceRaw, copyRaw] of Object.entries(this.settings.generatedCopies)) {
      const source = normalizePath(sourceRaw);
      const copy = normalizePath(copyRaw);
      if (!byPath.has(source) && !byPath.has(copy)) {
        delete this.settings.generatedCopies[sourceRaw];
        prunedMapping = true;
      }
    }
    if (prunedMapping) await this.saveSettings();

    const sourceToCopy = new Map<string, string>();
    const copyToSource = new Map<string, string>();
    const excludedCopies = new Set<string>();
    const canonicalCopies = new Map<string, string>();

    for (const [sourceRaw, copyRaw] of Object.entries(this.settings.generatedCopies)) {
      const source = normalizePath(sourceRaw);
      const copy = normalizePath(copyRaw);
      if (!this.archive.isStorePath(copy)) continue;
      if (!byPath.has(copy)) continue;
      sourceToCopy.set(source, copy);
      if (byPath.has(source)) {
        copyToSource.set(copy, source);
        excludedCopies.add(copy);
      } else {
        canonicalCopies.set(copy, source);
      }
    }

    const includedFiles = files.filter((file) => !excludedCopies.has(normalizePath(file.path)));
    const metaResults = new Map<string, MetaCacheEntry | null>();

    let cursor = 0;
    const workerCount = Math.min(6, Math.max(1, includedFiles.length));
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < includedFiles.length) {
        const index = cursor++;
        const file = includedFiles[index];
        try {
          metaResults.set(file.path, await this.readMetaForFile(file));
        } catch (error) {
          console.warn("HKN: failed to read note", file.path, error);
          metaResults.set(file.path, null);
        }
      }
    });
    await Promise.all(workers);

    const notes = new Map<string, NoteInfo>();
    for (const file of includedFiles) {
      const path = normalizePath(file.path);
      const bundle = metaResults.get(file.path);
      if (!bundle) continue;
      const copySource = canonicalCopies.get(path);
      const storeLayer = this.archive.storeLayerForPath(path);
      // Every included file inside remember/subconscious is a canonical,
      // archive-native note (generated mirrors are excluded above). Its folder
      // is the ground truth for the layer: dragging a file into a hidden or
      // visible archive is an explicit move to that layer.
      const isCopy = copySource !== undefined || storeLayer !== null;
      let layer = bundle.meta.layer;
      if (storeLayer !== null) {
        layer = storeLayer;
      } else if (!bundle.hasMarker) {
        const registeredCopy = sourceToCopy.get(path);
        const copyLayer = registeredCopy
          ? this.archive.storeLayerForPath(registeredCopy)
          : null;
        if (copyLayer) layer = copyLayer;
      }
      notes.set(path, {
        path,
        name: file.basename,
        mtime: file.stat.mtime,
        size: file.stat.size,
        meta: { ...bundle.meta, layer },
        isCopy,
        sourcePath: copySource,
      });
    }

    const orphanAliases = new Map<string, string>();
    const addAlias = (key: string, copyPath: string) => {
      const normalized = normalizeLinkKey(key);
      if (normalized && !orphanAliases.has(normalized)) {
        orphanAliases.set(normalized, copyPath);
      }
    };
    for (const [copyPath, sourcePath] of canonicalCopies) {
      addAlias(sourcePath, copyPath);
      addAlias(sourcePath.replace(/\.md$/i, ""), copyPath);
      addAlias(sourcePath.split("/").pop() ?? sourcePath, copyPath);
      addAlias((sourcePath.split("/").pop() ?? sourcePath).replace(/\.md$/i, ""), copyPath);
    }

    const resolveTarget = (targetPath: string): string | null => {
      const normalized = normalizePath(targetPath);
      if (notes.has(normalized)) return normalized;
      const withoutExt = normalized.replace(/\.md$/i, "");
      if (notes.has(`${withoutExt}.md`)) return `${withoutExt}.md`;
      const mappedSource = copyToSource.get(normalized);
      if (mappedSource && notes.has(mappedSource)) return mappedSource;
      const lowerCase = normalized.toLowerCase();
      for (const path of notes.keys()) {
        if (path.toLowerCase() === lowerCase) return path;
      }
      return null;
    };

    const edgeCounts = new Map<string, GraphLink>();
    const addEdge = (source: string, target: string, count: number) => {
      if (source === target || count <= 0) return;
      const key = `${source}\u0000${target}`;
      const existing = edgeCounts.get(key);
      if (existing) existing.count += count;
      else edgeCounts.set(key, { source, target, count });
    };

    for (const [path] of notes) {
      const resolved = this.app.metadataCache.resolvedLinks[path] ?? {};
      for (const [targetRaw, count] of Object.entries(resolved)) {
        const target = resolveTarget(targetRaw);
        if (target) addEdge(path, target, count);
      }
      const unresolved = this.app.metadataCache.unresolvedLinks[path] ?? {};
      for (const [linktext, count] of Object.entries(unresolved)) {
        const alias = resolveUnresolvedAlias(linktext, orphanAliases);
        if (alias && notes.has(alias)) addEdge(path, alias, count);
      }
    }

    const links = aggregateLinks([...edgeCounts.values()]);
    const networks = buildNetworks(notes, links, this.settings.componentNames);
    this.revision++;
    this.model = {
      notes,
      links,
      networks,
      generatedCopies: new Map(sourceToCopy),
      revision: this.revision,
      builtAt: Date.now(),
    };
    this.notifyModel();
    // Explorer hiding and copy-link styling depend on the fresh layer map.
    this.decorator?.schedule();
  }

  private async readMetaForFile(file: TFile): Promise<MetaCacheEntry> {
    const cached = this.metaCache.get(file.path);
    if (
      cached &&
      cached.mtime === file.stat.mtime &&
      cached.size === file.stat.size
    ) {
      return cached;
    }
    const content = await this.app.vault.cachedRead(file);
    const marker = findMetaMarker(content);
    const entry: MetaCacheEntry = {
      mtime: file.stat.mtime,
      size: file.stat.size,
      meta: marker?.meta ?? { ...DEFAULT_NOTE_META },
      hasMarker: marker !== null,
    };
    this.metaCache.set(file.path, entry);
    return entry;
  }

  getSnapshot(): GraphSnapshot | null {
    return this.model;
  }

  getGroups(filter: LayerFilter): DisplayGroup[] {
    if (!this.model) return [];
    return buildDisplayGroups(this.model, filter, this.settings.componentNames);
  }

  getMaxLayer(filter: LayerFilter): Layer {
    return filterMaxLayer(filter);
  }

  getLayerForPath(path: string): Layer | null {
    if (!this.model) return null;
    const normalized = normalizePath(path);
    const direct = this.model.notes.get(normalized);
    if (direct) return direct.meta.layer;
    const source = this.archive.originalForCopyPath(normalized);
    if (source) {
      const sourceNote = this.model.notes.get(normalizePath(source));
      if (sourceNote) return sourceNote.meta.layer;
    }
    return null;
  }

  getRedirectCopyPath(path: string): string | null {
    if (!this.model) return null;
    const normalized = normalizePath(path);
    const note = this.model.notes.get(normalized);
    if (!note || note.isCopy || note.meta.layer === 1 || !note.meta.block) return null;
    const copyPath = this.settings.generatedCopies[normalized];
    if (!copyPath) return null;
    const copy = this.app.vault.getAbstractFileByPath(normalizePath(copyPath));
    return copy instanceof TFile ? copy.path : null;
  }

  findArchivedCopyForLink(linktext: string, sourcePath: string): string | null {
    const resolved = this.app.metadataCache.getFirstLinkpathDest(linktext, sourcePath);
    if (resolved instanceof TFile) {
      const redirect = this.getRedirectCopyPath(resolved.path);
      if (redirect) return redirect;
    }
    const clean = normalizeLinkKey(linktext);
    if (!clean) return null;
    for (const [sourceRaw, copyRaw] of Object.entries(this.settings.generatedCopies)) {
      const source = normalizePath(sourceRaw);
      if (this.app.vault.getAbstractFileByPath(source)) continue;
      const base = normalizeLinkKey(source.split("/").pop() ?? source);
      const pathNoExt = normalizeLinkKey(source.replace(/\.md$/i, ""));
      if (clean === base || clean === pathNoExt) {
        if (this.app.vault.getAbstractFileByPath(normalizePath(copyRaw))) {
          return normalizePath(copyRaw);
        }
      }
    }
    return null;
  }

  renameNetwork(seed: string, name: string): void {
    const clean = name.trim();
    if (clean) this.settings.componentNames[seed] = clean;
    else delete this.settings.componentNames[seed];
    void this.saveSettings();
    this.notifyModel();
  }

  setLayerFilter(filter: LayerFilter): void {
    if (this.settings.layerFilter === filter) return;
    this.settings.layerFilter = filter;
    void this.saveSettings();
  }

  setBandRatios(ratios: [number, number]): void {
    this.settings.bandRatios = ratios;
    void this.saveSettings();
  }

  updateGraphAppearance(
    patch: Partial<Pick<HKNSettings, "nodeScale" | "labelFontSize">>,
  ): void {
    if (patch.nodeScale !== undefined) {
      const n = Number(patch.nodeScale);
      if (Number.isFinite(n)) {
        this.settings.nodeScale = Math.max(0.7, Math.min(3, n));
      }
    }
    if (patch.labelFontSize !== undefined) {
      const n = Number(patch.labelFontSize);
      if (Number.isFinite(n)) {
        this.settings.labelFontSize = Math.max(9, Math.min(28, n));
      }
    }
    this.refreshOverlays();
    this.scheduleSaveSoon();
  }

  setNodePosition(path: string, x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const key = normalizePath(path);
    // Version 2: x is an absolute world coordinate (unbounded), y stays
    // normalized inside the note's layer band.
    this.settings.nodePositions[key] = { x, y, v: 2 };
    this.scheduleSaveSoon();
  }

  resetNodePositions(): void {
    this.settings.nodePositions = {};
    this.refreshOverlays();
    void this.saveSettings();
  }

  transferNodePosition(oldPath: string, newPath: string): void {
    const oldKey = normalizePath(oldPath);
    const newKey = normalizePath(newPath);
    if (oldKey === newKey) return;
    const position = this.settings.nodePositions[oldKey];
    if (!position) return;
    delete this.settings.nodePositions[oldKey];
    this.settings.nodePositions[newKey] = position;
    this.scheduleSaveSoon();
  }

  private refreshOverlays(): void {
    for (const overlay of this.overlays.values()) {
      overlay.refreshDisplaySettings();
    }
  }

  private autoFitOverlays(): void {
    for (const overlay of this.overlays.values()) {
      overlay.requestAutoFit();
    }
  }

  /** Layer implied by an archive path or an existing generated copy. */
  private inferredLayerForPath(path: string): Layer {
    const normalized = normalizePath(path);
    const storeLayer = this.archive.storeLayerForPath(normalized);
    if (storeLayer) return storeLayer;
    const copyPath = this.settings.generatedCopies[normalized];
    if (copyPath) {
      const copyLayer = this.archive.storeLayerForPath(normalizePath(copyPath));
      if (copyLayer) return copyLayer;
    }
    return 1;
  }

  async openNote(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (file instanceof TFile) {
      await this.app.workspace.getLeaf(false).openFile(file);
    }
  }

  async openQuickLinkPicker(sourcePath: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(normalizePath(sourcePath));
    if (!(file instanceof TFile)) return;
    new HKNQuickLinkModal(this.app, this, file.path).open();
  }

  getLinkableFiles(sourcePath: string): TFile[] {
    const source = normalizePath(sourcePath);
    return this.app.vault.getMarkdownFiles().filter((file) => {
      const path = normalizePath(file.path);
      if (path === source) return false;
      if (this.archive.isManagedCopyPath(path)) return false;
      if (
        path.startsWith(`${STORE_DIRS[2]}/`) ||
        path.startsWith(`${STORE_DIRS[3]}/`)
      ) {
        return false;
      }
      return true;
    });
  }

  async insertLinkAtTop(
    sourcePath: string,
    target: TFile | string,
  ): Promise<boolean> {
    const sourceFile = this.app.vault.getAbstractFileByPath(
      normalizePath(sourcePath),
    );
    const targetFile =
      typeof target === "string"
        ? this.app.vault.getAbstractFileByPath(normalizePath(target))
        : target;
    if (
      !(sourceFile instanceof TFile) ||
      sourceFile.extension !== "md" ||
      !(targetFile instanceof TFile) ||
      targetFile.extension !== "md" ||
      normalizePath(sourceFile.path) === normalizePath(targetFile.path)
    ) {
      return false;
    }

    const link = this.app.fileManager.generateMarkdownLink(
      targetFile,
      sourceFile.path,
    );
    let before = "";
    let after = "";
    this.suppressWrites(sourceFile.path);
    try {
      await this.app.vault.process(sourceFile, (old) => {
        before = old;
        after = insertAtBodyStart(old, link);
        return after;
      });
    } catch (error) {
      console.warn("HKN: could not insert link", sourceFile.path, error);
      new Notice("HKN：新建链接失败，请查看开发者控制台。");
      return false;
    }
    if (after === before) return false;

    this.linkUndoStack.push({
      sourcePath: sourceFile.path,
      targetPath: targetFile.path,
      linkText: link,
      before,
      after,
    });
    // Bound the memory footprint for very long sessions while keeping a useful
    // amount of graph-created link history.
    if (this.linkUndoStack.length > 200) this.linkUndoStack.shift();
    this.linkRedoStack = [];
    new Notice(`HKN：已在「${sourceFile.basename}」开头创建指向「${targetFile.basename}」的链接。`);
    this.scheduleModelRebuild();
    this.decorator?.schedule();
    return true;
  }

  /**
   * Undo/redo only applies to links created through HKN (graph gesture or the
   * quick-link picker). The exact before/after snapshots ensure that undoing a
   * link can never remove an identical link the user typed elsewhere.
   */
  async undoLastLinkInsertion(): Promise<boolean> {
    if (this.linkHistoryBusy) return false;
    const entry = this.linkUndoStack[this.linkUndoStack.length - 1];
    if (!entry) {
      new Notice("HKN：没有可撤销的新建链接。");
      return false;
    }
    return this.applyLinkHistoryEntry(entry, "undo");
  }

  async redoLastLinkInsertion(): Promise<boolean> {
    if (this.linkHistoryBusy) return false;
    const entry = this.linkRedoStack[this.linkRedoStack.length - 1];
    if (!entry) {
      new Notice("HKN：没有可重做的新建链接。");
      return false;
    }
    return this.applyLinkHistoryEntry(entry, "redo");
  }

  private async applyLinkHistoryEntry(
    entry: LinkInsertionRecord,
    direction: "undo" | "redo",
  ): Promise<boolean> {
    this.linkHistoryBusy = true;
    try {
      const file = this.app.vault.getAbstractFileByPath(
        normalizePath(entry.sourcePath),
      );
      if (!(file instanceof TFile)) {
        new Notice("HKN：无法撤销，源笔记已不存在。");
        return false;
      }
      const expected = direction === "undo" ? entry.after : entry.before;
      const next = direction === "undo" ? entry.before : entry.after;
      const current = await this.app.vault.read(file);
      if (current !== expected) {
        new Notice(
          direction === "undo"
            ? "HKN：无法撤销，这篇笔记在创建链接后已被修改。"
            : "HKN：无法重做，这篇笔记在撤销后已被修改。",
          5000,
        );
        return false;
      }

      this.suppressWrites(file.path);
      await this.app.vault.process(file, () => next);
      if (direction === "undo") {
        this.linkUndoStack.pop();
        this.linkRedoStack.push(entry);
      } else {
        this.linkRedoStack.pop();
        this.linkUndoStack.push(entry);
      }
      this.metaCache.delete(file.path);
      this.scheduleModelRebuild();
      this.decorator?.schedule();
      new Notice(
        direction === "undo"
          ? `HKN：已撤销「${file.basename}」的新建链接。`
          : `HKN：已重做「${file.basename}」的新建链接。`,
      );
      return true;
    } catch (error) {
      console.warn("HKN: link history action failed", direction, error);
      new Notice("HKN：撤销/重做失败，请查看开发者控制台。");
      return false;
    } finally {
      this.linkHistoryBusy = false;
    }
  }

  async changeLayerForNote(
    path: string,
    layer: Layer,
    options: { notify?: boolean; rebuild?: boolean; decorator?: boolean } = {},
  ): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (!(file instanceof TFile) || file.extension !== "md") return false;
    const note = this.model?.notes.get(normalizePath(file.path));
    if (note && note.meta.layer === layer) return false;

    const oldKey = normalizePath(file.path);
    const copySourcePath = this.archive.originalForCopyPath(file.path);
    const isManagedCopy = copySourcePath !== null;
    const isActiveCopy =
      copySourcePath !== null &&
      this.app.vault.getAbstractFileByPath(normalizePath(copySourcePath)) instanceof TFile;
    // A note physically inside remember/subconscious but not registered as a
    // generated mirror is archive-native: changing its layer moves the file
    // itself between the archive and the vault root.
    const isArchiveResident = !isManagedCopy && this.archive.isStorePath(file.path);

    if (isActiveCopy) {
      // Live mirrors are excluded from the graph; they state their layer only
      // through their original. Re-route the request there if it ever happens.
      return this.changeLayerForNote(copySourcePath, layer, options);
    }

    this.suppressWrites(file.path);
    await this.app.vault.process(file, (old) => {
      return updateMetaLine(old, { layer }).content;
    });
    this.metaCache.delete(file.path);

    if (isManagedCopy) {
      const moved = await this.archive.relocateCanonicalCopy(file.path, layer);
      if (moved) {
        this.metaCache.delete(normalizePath(moved));
        this.transferNodePosition(oldKey, moved);
      }
    } else if (isArchiveResident) {
      const moved = await this.archive.relocateCanonicalCopy(file.path, layer);
      if (moved) {
        this.metaCache.delete(normalizePath(moved));
        this.transferNodePosition(oldKey, moved);
      }
    } else if (layer === 1) {
      await this.archive.removeCopyFor(file.path);
    } else {
      await this.archive.moveCopy(file, layer);
    }

    if (options.notify !== false) {
      new Notice(`HKN：「${file.basename}」已移至${layer === 1 ? "上层" : layer === 2 ? "中层 remember" : "下层 subconscious"}。`);
    }
    if (options.rebuild !== false) await this.rebuildGraph();
    if (options.decorator !== false) this.decorator?.schedule();
    return true;
  }

  /**
   * Moves several notes to one layer with a single rebuild. Used by marquee
   * multi-selection: the majority layer under the dragged group wins, and all
   * selected notes are written to that layer together.
   */
  async changeLayersForNotes(paths: string[], layer: Layer): Promise<void> {
    const unique = [...new Set(paths.map((path) => normalizePath(path)))];
    let changed = 0;
    for (const path of unique) {
      try {
        const didChange = await this.changeLayerForNote(path, layer, {
          notify: false,
          rebuild: false,
          decorator: false,
        });
        if (didChange) changed++;
      } catch (error) {
        console.warn("HKN: could not change layer for", path, error);
      }
    }
    if (changed === 0) return;
    new Notice(
      `HKN：已将 ${changed} 篇笔记移至${layer === 1 ? "上层" : layer === 2 ? "中层 remember" : "下层 subconscious"}。`,
    );
    await this.rebuildGraph();
    this.decorator?.schedule();
  }

  async setMetaOnPath(path: string, patch: Partial<NoteMeta>): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (!(file instanceof TFile) || file.extension !== "md") return;
    // Do not suppress this write: the lifecycle below must observe the new
    // marker immediately (that is what makes context-menu toggles effective
    // even while the note itself is closed).
    await this.app.vault.process(file, (old) => {
      return updateMetaLine(old, patch).content;
    });
    this.metaCache.delete(file.path);
    await this.applyNoteLifecycle(file.path, true);
    await this.rebuildGraph();
  }

  showNodeMenu(event: MouseEvent, path: string): void {
    const note = this.model?.notes.get(normalizePath(path));
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle("在笔记开头新建链接…")
        .setIcon("lucide-link")
        .onClick(() => void this.openQuickLinkPicker(path)),
    );
    menu.addItem((item) =>
      item
        .setTitle("打开笔记")
        .setIcon("lucide-file-text")
        .onClick(() => void this.openNote(path)),
    );
    menu.addSeparator();
    for (const layer of [1, 2, 3] as Layer[]) {
      menu.addItem((item) =>
        item
          .setTitle(layer === 1 ? "移至上层" : layer === 2 ? "移至中层（remember）" : "移至下层（subconscious）")
          .setIcon(layer === 1 ? "lucide-arrow-up" : layer === 2 ? "lucide-minus" : "lucide-arrow-down")
          .setChecked(note?.meta.layer === layer)
          .onClick(() => void this.changeLayerForNote(path, layer)),
      );
    }
    if (note) {
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle(note.meta.block ? "关闭链接屏蔽" : "屏蔽原笔记链接（定位副本）")
          .setIcon("lucide-shield")
          .onClick(() =>
            void this.setMetaOnPath(path, { block: !note.meta.block }),
          ),
      );
      menu.addItem((item) =>
        item
          .setTitle(note.meta.sync ? "关闭后台同步" : "开启后台同步")
          .setIcon("lucide-refresh-cw")
          .onClick(() => void this.setMetaOnPath(path, { sync: !note.meta.sync })),
      );
      if (note.meta.layer !== 1) {
        menu.addItem((item) =>
          item
            .setTitle(
              note.meta.deleteOriginal
                ? "保留原笔记（关闭复制后删除）"
                : "复制后删除原笔记",
            )
            .setIcon("lucide-trash-2")
            .onClick(() =>
              void this.setMetaOnPath(path, {
                deleteOriginal: !note.meta.deleteOriginal,
              }),
            ),
        );
      }
    }
    menu.showAtMouseEvent(event);
  }

  private queueApply(path: string, allowDelete: boolean): void {
    const key = normalizePath(path);
    const existing = this.pendingApplies.get(key);
    if (!existing || allowDelete) {
      this.pendingApplies.set(key, { allowDelete });
    }
    this.scheduleApplyFlush();
  }

  private async flushPendingApplies(): Promise<void> {
    const entries = [...this.pendingApplies.entries()];
    this.pendingApplies.clear();
    for (const [path, options] of entries) {
      await this.applyNoteLifecycle(path, options.allowDelete);
    }
  }

  private async applyNoteLifecycle(path: string, allowDelete: boolean): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (!(file instanceof TFile) || file.extension !== "md") return;

    const copySourcePath = this.archive.originalForCopyPath(file.path);
    if (copySourcePath) {
      const sourceFile = this.app.vault.getAbstractFileByPath(normalizePath(copySourcePath));
      // This is a live mirror of an existing original; changing the original
      // is what drives its archive, so ignore edits made directly to the copy.
      if (sourceFile instanceof TFile) return;
    }
    if (this.wasSuppressed(file.path)) return;

    let content: string;
    try {
      content = await this.app.vault.read(file);
    } catch {
      return;
    }
    const marker = findMetaMarker(content);
    if (!marker) {
      if (!this.settings.autoInjectMetadata) return;
      const inferred = this.inferredLayerForPath(file.path);
      this.suppressWrites(file.path);
      await this.app.vault.process(file, (old) => {
        return ensureMetaLine(old, {
          ...DEFAULT_NOTE_META,
          layer: inferred,
        }).content;
      });
      this.metaCache.delete(file.path);
      return;
    }
    const meta = marker.meta;
    if (copySourcePath) {
      // The original is gone, so this archive copy is now the real note. Keep
      // its storage location aligned with its layer.
      const before = normalizePath(file.path);
      const moved = await this.archive.relocateCanonicalCopy(file.path, meta.layer);
      if (moved) {
        this.metaCache.delete(normalizePath(moved));
        this.transferNodePosition(before, moved);
      }
      return;
    }
    if (this.archive.isStorePath(file.path)) {
      // Archive-native note: editing its layer (or its marker removing the
      // path) moves the actual file between remember/subconscious and root.
      const before = normalizePath(file.path);
      const moved = await this.archive.relocateCanonicalCopy(file.path, meta.layer);
      if (moved) {
        this.metaCache.delete(normalizePath(moved));
        this.transferNodePosition(before, moved);
      }
      return;
    }
    const sourceExists = this.app.vault.getAbstractFileByPath(file.path) instanceof TFile;
    if (!sourceExists) return;

    if (meta.layer === 1) {
      const registered = this.settings.generatedCopies[normalizePath(file.path)];
      if (registered) {
        await this.archive.removeCopyFor(file.path);
        this.scheduleModelRebuild();
      }
      return;
    }

    const registeredPath = this.settings.generatedCopies[normalizePath(file.path)];
    const desiredPath = this.archive.copyPathFor(file.path, meta.layer);
    const inWrongStore =
      registeredPath &&
      desiredPath &&
      !normalizePath(registeredPath).startsWith(
        `${meta.layer === 2 ? STORE_DIRS[2] : STORE_DIRS[3]}/`,
      );
    if (inWrongStore) {
      await this.archive.moveCopy(file, meta.layer);
    } else if (meta.sync || meta.deleteOriginal) {
      await this.archive.ensureCopy(file, meta.layer, true);
    } else {
      const copy = this.archive.getCopyFile(file.path);
      if (!copy) await this.archive.ensureCopy(file, meta.layer, false);
    }

    if (meta.deleteOriginal && allowDelete && !this.isNoteOpen(file.path)) {
      const copy = this.archive.getCopyFile(file.path);
      if (copy) {
        const deleted = await this.archive.deleteOriginal(file);
        if (deleted) {
          new Notice(
            `HKN：「${file.basename}」的原笔记已移除，${meta.layer === 2 ? "remember" : "subconscious"} 中的副本现为正式笔记。`,
          );
          this.scheduleModelRebuild();
        }
      }
    }
  }

  private isNoteOpen(path: string): boolean {
    const normalized = normalizePath(path);
    let open = false;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (open) return;
      const view = leaf.view;
      if (
        view instanceof MarkdownView &&
        view.file &&
        normalizePath(view.file.path) === normalized
      ) {
        open = true;
      }
    });
    return open;
  }

  private updateOpenPaths(_applyClosed: boolean): void {
    const current = new Set<string>();
    // Popout windows have their own leaf tree; include them so a note left open
    // in a popout is never mistaken for a closed note.
    this.app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.file) {
        current.add(normalizePath(view.file.path));
      }
    });
    // Detect closes on every update. `file-open` for the next tab can run
    // before the deferred layout/active-leaf update, so waiting for the
    // `applyClosed` call would let that earlier pass erase the closed path.
    if (this.initialized) {
      for (const path of this.openPaths) {
        if (!current.has(path)) this.queueApply(path, true);
      }
    }
    this.openPaths = current;
  }

  /**
   * Treat file-manager destinations as layer intents. This is the safety net
   * for actions Obsidian allows but HKN must normalise:
   *
   * - dragging a normal note into remember/subconscious,
   * - dragging an archive-native note out of an archive,
   * - renaming/moving a generated mirror between archives,
   * - renaming a source note that owns a generated copy.
   *
   * Internal file moves are suppressed before they happen, so this handler
   * never re-interprets the plugin's own maintenance as a user layer change.
   */
  private async handleRename(file: TFile, oldPath: string): Promise<void> {
    const oldKey = normalizePath(oldPath);
    const newPath = normalizePath(file.path);
    if (oldKey === newPath) return;
    // Deleting always goes through the trash folder as a rename first. It must
    // not be mistaken for the user dragging a note into the vault root.
    if (isTrashPath(oldKey) || isTrashPath(newPath)) {
      this.metaCache.delete(oldKey);
      this.scheduleModelRebuild();
      this.scheduleReconcile();
      return;
    }
    if (this.consumeMoveSuppression(oldKey) || this.consumeMoveSuppression(newPath)) {
      this.metaCache.delete(oldKey);
      this.scheduleModelRebuild();
      return;
    }
    if (this.isArchiveRootMoving(oldKey)) {
      this.metaCache.delete(oldKey);
      this.scheduleModelRebuild();
      return;
    }

    const oldStoreLayer = this.archive.storeLayerForPath(oldKey);
    const newStoreLayer = this.archive.storeLayerForPath(newPath);
    const copySources = Object.keys(this.settings.generatedCopies).filter(
      (source) => normalizePath(this.settings.generatedCopies[source]) === oldKey,
    );
    const sourceCopyPath = this.settings.generatedCopies[oldKey];
    let settingsChanged = false;

    if (copySources.length > 0) {
      // The renamed file is a generated mirror. Its destination folder is the
      // requested layer for the original note, not a new standalone note.
      const source = normalizePath(copySources[0]);
      const sourceFile = this.app.vault.getAbstractFileByPath(source);
      delete this.settings.generatedCopies[source];
      settingsChanged = true;

      const sourceStillIndependent =
        sourceFile instanceof TFile && normalizePath(sourceFile.path) !== newPath;
      if (sourceStillIndependent) {
        const sourceLayer =
          this.model?.notes.get(source)?.meta.layer ??
          this.archive.storeLayerForPath(oldKey) ??
          2;
        const desired: Layer = newStoreLayer ?? 1;
        if (newStoreLayer !== null && sourceLayer === newStoreLayer) {
          // Moving a mirror inside its own archive is just folder
          // reorganisation; keep the file and repoint the mapping.
          this.settings.generatedCopies[source] = newPath;
          await this.setLayerMetadata(sourceFile, newStoreLayer);
        } else {
          await this.setLayerMetadata(sourceFile, desired);
          if (desired === 1) {
            // A mirror outside the archives has no role; the original stays.
            await this.trashManagedFile(file);
          } else {
            this.settings.generatedCopies[source] = newPath;
            await this.archive.moveCopy(sourceFile, desired);
          }
        }
        new Notice("HKN：存档副本由插件管理，已按拖放位置规范化。");
      } else {
        // The original is gone; this is the real note. Moving it out of the
        // archive promotes it to the top layer, moving it inside an archive
        // adopts that archive's layer. This also covers a canonical copy being
        // moved onto its own former original path.

        if (newStoreLayer === null) {
          await this.setLayerMetadata(file, 1);
        } else {
          this.settings.generatedCopies[source] = newPath;
          await this.setLayerMetadata(file, newStoreLayer);
          await this.archive.relocateCanonicalCopy(file.path, newStoreLayer);
        }
        this.transferNodePosition(oldKey, newPath);
      }
      // Reconcile any additional stale mappings for the same copy path.
      for (const otherSource of copySources.slice(1)) {
        if (normalizePath(this.settings.generatedCopies[otherSource] ?? "") === oldKey) {
          delete this.settings.generatedCopies[otherSource];
          settingsChanged = true;
        }
      }
    } else if (newStoreLayer !== null) {
      // A normal note dropped into an archive becomes archive-native. Its own
      // folder now defines the layer, and a previously generated mirror must
      // not keep duplicating it.
      if (sourceCopyPath) {
        await this.archive.removeCopyFor(oldKey);
        settingsChanged = true;
      }
      if (this.settings.generatedCopies[oldKey]) {
        delete this.settings.generatedCopies[oldKey];
        settingsChanged = true;
      }
      await this.setLayerMetadata(file, newStoreLayer);
      this.transferNodePosition(oldKey, newPath);
    } else {
      // Destination is outside both archives.
      if (oldStoreLayer !== null) {
        // Dragging an archive-native note back to the vault root is interpreted
        // as moving it to the top layer instead of leaving hidden metadata.
        await this.setLayerMetadata(file, 1);
      } else if (sourceCopyPath) {
        // Ordinary rename/move of a source note: keep its generated copy in
        // the matching archive with the same relative path.
        const copyLayer =
          this.archive.storeLayerForPath(normalizePath(sourceCopyPath)) ??
          (this.model?.notes.get(oldKey)?.meta.layer === 3 ? 3 : 2);
        await this.archive.relocateCopyForSource(oldKey, newPath, copyLayer);
        const relocatedCopy = this.settings.generatedCopies[oldKey];
        delete this.settings.generatedCopies[oldKey];
        if (relocatedCopy) {
          this.settings.generatedCopies[newPath] = relocatedCopy;
        }
        settingsChanged = true;
      }
      this.transferNodePosition(oldKey, newPath);
    }

    if (settingsChanged) await this.saveSettings();
    this.metaCache.delete(oldKey);
    this.metaCache.delete(newPath);
    this.scheduleModelRebuild();
    this.scheduleReconcile();
  }

  /** Layer implied by a folder path inside an archive (including its root). */
  private storeLayerForFolder(path: string): Layer | null {
    return this.archive.storeLayerForPath(
      `${normalizePath(path)}/__hkn_folder_probe__.md`,
    );
  }

  private collectMarkdownFiles(folder: TFolder): TFile[] {
    const files: TFile[] = [];
    const walk = (current: TFolder): void => {
      for (const child of current.children) {
        if (child instanceof TFile) {
          if (child.extension === "md") files.push(child);
        } else if (child instanceof TFolder) {
          walk(child);
        }
      }
    };
    walk(folder);
    return files;
  }

  /**
   * Folder drags are a bulk version of the same illegal-action cases: a whole
   * tree can enter/leave an archive at once. Treat the destination folder as
   * the layer intent, remove now-redundant generated mirrors, and never leave
   * a mirror outside its archive.
   */
  private async handleFolderRename(
    folder: TFolder,
    oldPath: string,
    newPath: string,
  ): Promise<void> {
    if (oldPath === newPath) return;
    if (isTrashPath(oldPath) || isTrashPath(newPath)) {
      this.scheduleModelRebuild();
      this.scheduleReconcile();
      return;
    }
    if (
      this.consumeMoveSuppression(oldPath) ||
      this.consumeMoveSuppression(newPath)
    ) {
      this.scheduleModelRebuild();
      return;
    }
    if (this.isArchiveRootMoving(oldPath)) {
      // A descendant folder event from a root archive move; the root handler
      // restores the whole tree.
      return;
    }
    const storeRootLayer: Layer | null =
      oldPath === STORE_DIRS[2] ? 2 : oldPath === STORE_DIRS[3] ? 3 : null;
    if (storeRootLayer !== null) {
      // The archive roots have fixed locations. Undo the move as a whole
      // instead of letting the burst of descendant events be mistaken for
      // layer drags. Both roots stay guarded until the undo events drain.
      this.markArchiveRootMove(oldPath);
      this.markArchiveRootMove(newPath);
      await new Promise<void>((resolve) => window.setTimeout(resolve, 80));
      const movedFolder = this.app.vault.getAbstractFileByPath(newPath);
      let restored = false;
      if (movedFolder instanceof TFolder) {
        try {
          await this.app.fileManager.renameFile(movedFolder, oldPath);
          restored = true;
        } catch (error) {
          console.warn("HKN: could not restore archive root", newPath, "->", oldPath, error);
        }
      }
      if (restored) {
        new Notice("HKN：remember / subconscious 是固定存档目录，已恢复到原位置。");
      }
      window.setTimeout(() => {
        this.archiveRootMoves.delete(normalizePath(oldPath));
        this.archiveRootMoves.delete(normalizePath(newPath));
        this.scheduleModelRebuild();
        this.scheduleReconcile();
      }, 1200);
      this.scheduleModelRebuild();
      return;
    }
    const oldStoreLayer = this.storeLayerForFolder(oldPath);
    const newStoreLayer = this.storeLayerForFolder(newPath);
    const currentFolder = normalizePath(folder.path);
    let settingsChanged = false;

    try {
      for (const file of this.collectMarkdownFiles(folder)) {
        const current = normalizePath(file.path);
        if (!current.startsWith(`${currentFolder}/`)) continue;
        const relative = current.slice(currentFolder.length + 1);
        const previous = normalizePath(`${oldPath}/${relative}`);
        const copySources = Object.keys(this.settings.generatedCopies).filter(
          (source) => normalizePath(this.settings.generatedCopies[source]) === previous,
        );
        const sourceCopyPath = this.settings.generatedCopies[previous];

        if (copySources.length > 0) {
          // The moved file is a plugin-managed mirror or a promoted canonical
          // copy whose former original is gone. The drop destination is the
          // layer intent, just like a single-file drag.
          const source = normalizePath(copySources[0]);
          const sourceFile = this.app.vault.getAbstractFileByPath(source);
          const sourceStillIndependent =
            sourceFile instanceof TFile &&
            normalizePath(sourceFile.path) !== current;
          for (const key of copySources) {
            delete this.settings.generatedCopies[key];
            settingsChanged = true;
          }
          if (sourceStillIndependent) {
            const sourceLayer =
              this.model?.notes.get(source)?.meta.layer ?? oldStoreLayer ?? 2;
            const destinationLayer: Layer = newStoreLayer ?? 1;
            if (newStoreLayer !== null && sourceLayer === newStoreLayer) {
              // Reorganising folders inside the same archive is harmless:
              // keep the mirror and just repoint its mapping.
              this.settings.generatedCopies[source] = current;
            } else {
              await this.setLayerMetadata(sourceFile, destinationLayer);
              await this.trashManagedFile(file);
            }
          } else if (newStoreLayer !== null) {
            // Canonical copy moved within an archive: keep the mapping so
            // links to the deleted original still resolve.
            this.settings.generatedCopies[source] = current;
            await this.setLayerMetadata(file, newStoreLayer);
            this.transferNodePosition(previous, current);
          } else {
            // Canonical copy moved out of an archive becomes a top-layer note.
            await this.setLayerMetadata(file, 1);
            this.transferNodePosition(previous, current);
          }
          this.metaCache.delete(previous);
          continue;
        }

        if (newStoreLayer !== null) {
          // Folder moved into an archive: every note is archive-native now.
          if (sourceCopyPath) {
            await this.archive.removeCopyFor(previous);
          }
          if (this.settings.generatedCopies[previous]) {
            delete this.settings.generatedCopies[previous];
            settingsChanged = true;
          }
          await this.setLayerMetadata(file, newStoreLayer);
          this.transferNodePosition(previous, current);
        } else if (oldStoreLayer !== null) {
          // Folder moved out of an archive: archive-native notes become
          // ordinary top-layer notes instead of keeping hidden layer metadata.
          if (sourceCopyPath) {
            await this.archive.removeCopyFor(previous);
          }
          if (this.settings.generatedCopies[previous]) {
            delete this.settings.generatedCopies[previous];
            settingsChanged = true;
          }
          await this.setLayerMetadata(file, 1);
          this.transferNodePosition(previous, current);
        } else {
          // Ordinary folder move: keep generated mirrors next to their source.
          if (sourceCopyPath) {
            const copyLayer =
              this.archive.storeLayerForPath(normalizePath(sourceCopyPath)) ??
              (this.model?.notes.get(previous)?.meta.layer === 3 ? 3 : 2);
            await this.archive.relocateCopyForSource(previous, current, copyLayer);
            const relocated = this.settings.generatedCopies[previous];
            delete this.settings.generatedCopies[previous];
            if (relocated) this.settings.generatedCopies[current] = relocated;
            settingsChanged = true;
          }
          this.transferNodePosition(previous, current);
        }
        this.metaCache.delete(previous);
        this.metaCache.delete(current);
      }
    } catch (error) {
      console.warn("HKN: folder move normalization failed", oldPath, "->", newPath, error);
    }

    if (settingsChanged) await this.saveSettings();
    this.scheduleModelRebuild();
    this.scheduleReconcile();
  }

  private async setLayerMetadata(file: TFile, layer: Layer): Promise<boolean> {
    try {
      const content = await this.app.vault.cachedRead(file);
      const marker = findMetaMarker(content);
      if (marker?.valid && marker.meta.layer === layer) return false;
      this.suppressWrites(file.path);
      await this.app.vault.process(file, (old) => {
        return updateMetaLine(old, { layer }).content;
      });
      this.metaCache.delete(file.path);
      return true;
    } catch (error) {
      console.warn("HKN: could not set layer metadata for", file.path, error);
      return false;
    }
  }

  private async trashManagedFile(file: TFile): Promise<void> {
    this.suppressMove(file.path);
    try {
      const removed = await this.app.fileManager.trashFile(file);
      if (removed === false) {
        console.warn("HKN: could not remove orphaned archive copy", file.path);
      }
    } catch (error) {
      console.warn("HKN: could not remove orphaned archive copy", file.path, error);
    }
  }

  async injectAllMetadata(notify = false): Promise<number> {
    if (!this.settings.autoInjectMetadata && !notify) return 0;
    const files = this.app.vault.getMarkdownFiles().filter((file) => {
      const path = normalizePath(file.path);
      const source = this.archive.originalForCopyPath(path);
      // Live mirrors are maintained from their originals. Canonical archive
      // notes (original deleted) and archive-native notes do get a marker.
      return !(source && this.app.vault.getAbstractFileByPath(normalizePath(source)) instanceof TFile);
    });
    let count = 0;
    let cursor = 0;
    const workerCount = Math.min(4, Math.max(1, files.length));
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < files.length) {
        const file = files[cursor++];
        try {
          const content = await this.app.vault.cachedRead(file);
          const existing = findMetaMarker(content);
          if (existing?.valid) continue;
          const inferred = this.inferredLayerForPath(file.path);
          this.suppressWrites(file.path);
          const changed = await this.app.vault.process(file, (old) => {
            const result = ensureMetaLine(old, {
              ...DEFAULT_NOTE_META,
              layer: inferred,
            });
            return result.changed ? result.content : old;
          });
          if (changed !== content) {
            count++;
            this.metaCache.delete(file.path);
          }
        } catch (error) {
          console.warn("HKN: metadata injection failed for", file.path, error);
        }
      }
    });
    await Promise.all(workers);
    if (count > 0) {
      this.scheduleModelRebuild();
      this.decorator?.schedule();
    }
    return count;
  }

  private async injectMetaForFile(path: string, notify = false): Promise<void> {
    if (!this.settings.autoInjectMetadata) return;
    const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (!(file instanceof TFile) || file.extension !== "md") return;
    const source = this.archive.originalForCopyPath(file.path);
    if (
      source &&
      this.app.vault.getAbstractFileByPath(normalizePath(source)) instanceof TFile
    ) {
      return;
    }
    const content = await this.app.vault.cachedRead(file);
    const existing = findMetaMarker(content);
    if (existing?.valid) return;
    const inferred = this.inferredLayerForPath(file.path);
    this.suppressWrites(file.path);
    await this.app.vault.process(file, (old) => {
      const result = ensureMetaLine(old, {
        ...DEFAULT_NOTE_META,
        layer: inferred,
      });
      return result.changed ? result.content : old;
    });
    this.metaCache.delete(file.path);
    this.scheduleModelRebuild();
    if (notify) new Notice(`HKN：已为「${file.basename}」补充元数据。`);
  }

  private async reconcileArchives(): Promise<void> {
    if (!this.model) return;
    for (const [path, note] of this.model.notes) {
      try {
        if (note.isCopy) {
          // A canonical archived note (its original is gone) follows the same
          // layer-to-folder mapping as everything else.
          await this.archive.relocateCanonicalCopy(path, note.meta.layer);
          continue;
        }
        const layer = note.meta.layer;
        if (layer === 1) {
          if (this.settings.generatedCopies[path]) {
            await this.archive.removeCopyFor(path);
          }
          continue;
        }
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) continue;
        const registered = this.settings.generatedCopies[path];
        if (registered && !normalizePath(registered).startsWith(`${STORE_DIRS[layer]}/`)) {
          await this.archive.moveCopy(file, layer);
          continue;
        }
        const copy = this.archive.getCopyFile(path);
        if (!copy) {
          await this.archive.ensureCopy(file, layer, false);
        } else if (note.meta.sync) {
          await this.archive.ensureCopy(file, layer, true);
        }
      } catch (error) {
        console.warn("HKN: archive reconcile failed for", path, error);
      }
    }
  }

  private async tickBackgroundSync(): Promise<void> {
    if (!this.initialized || !this.model) return;
    const now = Date.now();
    if (now - this.lastSyncAt < this.settings.syncIntervalSeconds * 1000) return;
    await this.syncArchivesNow(false);
  }

  async syncArchivesNow(notify = true): Promise<number> {
    if (this.syncInFlight || !this.model) return 0;
    this.syncInFlight = true;
    this.lastSyncAt = Date.now();
    try {
      const sources: Array<{ file: TFile; layer: Layer }> = [];
      for (const [path, note] of this.model.notes) {
        if (note.isCopy || !note.meta.sync) continue;
        if (note.meta.layer !== 2 && note.meta.layer !== 3) continue;
        const file = this.app.vault.getAbstractFileByPath(path);
        if (file instanceof TFile) sources.push({ file, layer: note.meta.layer });
      }
      const count = await this.archive.syncAll(sources);
      if (count > 0) this.scheduleModelRebuild();
      if (notify) new Notice(`HKN：已同步 ${count} 个副本。`);
      return count;
    } finally {
      this.syncInFlight = false;
    }
  }

  /** Public entry point used by the settings tab to force a fresh scan. */
  async rescan(): Promise<void> {
    await this.injectAllMetadata(false);
    await this.rebuildGraph();
  }

  getOverlayCount(): number {
    return this.overlays.size;
  }
}

function normalizeLinkKey(value: string): string {
  let clean = value.trim();
  clean = clean.replace(/^\[\[|\]\]$/g, "");
  clean = clean.split("|")[0];
  clean = clean.split("#")[0];
  clean = clean.replace(/\\/g, "/");
  clean = clean.replace(/^\.\//, "");
  clean = clean.replace(/\.md$/i, "");
  return normalizePath(clean).toLowerCase();
}

/** Files moved by Obsidian's "delete" action land under .trash first. */
function isTrashPath(path: string): boolean {
  const normalized = normalizePath(path);
  const first = normalized.split("/")[0] ?? "";
  return first === ".trash" || first.startsWith(".trash.");
}

function resolveUnresolvedAlias(
  linktext: string,
  aliases: Map<string, string>,
): string | null {
  const clean = normalizeLinkKey(linktext);
  if (!clean) return null;
  if (aliases.has(clean)) return aliases.get(clean)!;
  const base = clean.split("/").pop();
  if (base && aliases.has(base)) return aliases.get(base)!;
  return null;
}

class HKNSettingsTab extends PluginSettingTab {
  constructor(
    app: App,
    private plugin: HKNPlugin,
  ) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        type: "group",
        heading: "通用",
        items: [
          {
            name: "自动注入隐藏元数据",
            desc: "为所有 Markdown 笔记自动加入 <!-- hkn-meta … --> 注释；阅读模式下不可见。",
            control: {
              type: "toggle",
              key: "autoInjectMetadata",
              defaultValue: DEFAULT_SETTINGS.autoInjectMetadata,
            },
          },
          {
            name: "后台同步间隔",
            desc: "开启 sync 的中层/下层笔记会按此间隔与 remember/subconscious 副本同步（秒）。",
            control: {
              type: "number",
              key: "syncIntervalSeconds",
              defaultValue: DEFAULT_SETTINGS.syncIntervalSeconds,
              min: 10,
              step: 1,
              validate: (value) =>
                Number.isFinite(value) && value >= 10
                  ? undefined
                  : "请输入不小于 10 的秒数。",
            },
          },
        ],
      },
      {
        type: "group",
        heading: "图谱外观",
        items: [
          {
            name: "图谱光点大小",
            desc: "同时作用于图谱中的笔记光点；可在图谱右侧的显示设置中随时调整。",
            control: {
              type: "slider",
              key: "nodeScale",
              defaultValue: DEFAULT_SETTINGS.nodeScale,
              min: 0.7,
              max: 3,
              step: 0.05,
            },
          },
          {
            name: "图谱标签字号",
            desc: "笔记名称标签的基础字号（像素）；默认值比原生图谱更大。",
            control: {
              type: "slider",
              key: "labelFontSize",
              defaultValue: DEFAULT_SETTINGS.labelFontSize,
              min: 9,
              max: 28,
              step: 1,
            },
          },
        ],
      },
      {
        type: "group",
        heading: "维护",
        items: [
          {
            name: "恢复光点位置",
            desc: "清除所有手动拖动的位置，让图谱回到自动分层布局。",
            render: (setting) => {
              setting.addButton((button) =>
                button.setButtonText("恢复默认布局").onClick(() => {
                  this.resetLayout();
                }),
              );
            },
          },
          {
            name: "立即同步副本",
            desc: "同步所有启用了 sync 的中层/下层笔记。",
            render: (setting) => {
              setting.addButton((button) =>
                button.setButtonText("立即同步").onClick(() => {
                  void this.syncCopies();
                }),
              );
            },
          },
          {
            name: "重新扫描",
            desc: "重新读取链接、层级和网络。",
            render: (setting) => {
              setting.addButton((button) =>
                button.setButtonText("重新扫描").onClick(() => {
                  void this.rescanVault();
                }),
              );
            },
          },
        ],
      },
      {
        type: "group",
        heading: "元数据格式",
        items: [
          {
            name: "隐藏注释示例",
            desc: '<!-- hkn-meta {"layer":1,"delete":false,"block":true,"sync":false} -->',
          },
          {
            name: "layer",
            desc: "1 = 上层（白），2 = 中层（浅灰，remember），3 = 下层（深蓝黑，subconscious）。",
          },
          {
            name: "delete",
            desc: "复制完成后删除原笔记；删除行为遵循 Obsidian 的「删除文件」设置。",
          },
          {
            name: "block",
            desc: "其他笔记点击指向它的链接时跳转到副本；原笔记仍可单独打开和正常编辑。",
          },
          {
            name: "sync",
            desc: "按后台间隔把原笔记同步到副本。",
          },
          {
            name: "层级副本说明",
            desc: "上层笔记不会拥有副本；把笔记拖回上层时，插件会移除它生成的副本。",
          },
        ],
      },
    ];
  }

  getControlValue(key: string): unknown {
    switch (key) {
      case "autoInjectMetadata":
        return this.plugin.settings.autoInjectMetadata;
      case "syncIntervalSeconds":
        return this.plugin.settings.syncIntervalSeconds;
      case "nodeScale":
        return this.plugin.settings.nodeScale;
      case "labelFontSize":
        return this.plugin.settings.labelFontSize;
      default:
        return undefined;
    }
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    switch (key) {
      case "autoInjectMetadata": {
        const enabled = value === true;
        this.plugin.settings.autoInjectMetadata = enabled;
        await this.plugin.saveSettings();
        if (enabled) {
          const count = await this.plugin.injectAllMetadata(true);
          new Notice(`HKN：已补充 ${count} 篇笔记的元数据。`);
        }
        break;
      }
      case "syncIntervalSeconds": {
        this.plugin.settings.syncIntervalSeconds = Math.max(
          10,
          Math.round(Number(value) || 30),
        );
        await this.plugin.saveSettings();
        break;
      }
      case "nodeScale":
        this.plugin.updateGraphAppearance({ nodeScale: Number(value) });
        await this.plugin.saveSettings();
        break;
      case "labelFontSize":
        this.plugin.updateGraphAppearance({ labelFontSize: Number(value) });
        await this.plugin.saveSettings();
        break;
    }
  }

  private resetLayout(): void {
    this.plugin.resetNodePositions();
    new Notice("HKN：已恢复图谱的自动布局。");
  }

  private async syncCopies(): Promise<void> {
    await this.plugin.syncArchivesNow(true);
  }

  private async rescanVault(): Promise<void> {
    await this.plugin.rescan();
    const overlayCount = this.plugin.getOverlayCount();
    new Notice(
      `HKN：已扫描 ${this.plugin.model?.notes.size ?? 0} 篇笔记，${overlayCount} 个图谱视图。`,
    );
  }

  /** Fallback for Obsidian versions before 1.13, where declarative settings are unavailable. */
  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("p", {
      text:
        "笔记的层级和存档行为保存在每篇笔记开头的隐藏 HTML 注释中。在源码模式中可以直接编辑；关闭笔记后生效。",
      cls: "setting-item-description",
    });

    new Setting(containerEl)
      .setName("通用")
      .setHeading();

    new Setting(containerEl)
      .setName("自动注入隐藏元数据")
      .setDesc("为所有 Markdown 笔记自动加入 <!-- hkn-meta … --> 注释；阅读模式下不可见。")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoInjectMetadata).onChange((value) => {
          void this.setControlValue("autoInjectMetadata", value);
        }),
      );

    new Setting(containerEl)
      .setName("后台同步间隔")
      .setDesc("开启 sync 的中层/下层笔记会按此间隔与 remember/subconscious 副本同步（秒）。")
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.syncIntervalSeconds))
          .onChange((value) => {
            void this.setControlValue("syncIntervalSeconds", Number(value));
          }),
      );

    new Setting(containerEl)
      .setName("图谱外观")
      .setHeading();

    new Setting(containerEl)
      .setName("图谱光点大小")
      .setDesc("同时作用于图谱中的笔记光点；可在图谱右侧的显示设置中随时调整。")
      .addSlider((slider) =>
        slider
          .setLimits(0.7, 3, 0.05)
          .setValue(this.plugin.settings.nodeScale)
          .onChange((value) => {
            void this.setControlValue("nodeScale", value);
          }),
      );

    new Setting(containerEl)
      .setName("图谱标签字号")
      .setDesc("笔记名称标签的基础字号（像素）；默认值比原生图谱更大。")
      .addSlider((slider) =>
        slider
          .setLimits(9, 28, 1)
          .setValue(this.plugin.settings.labelFontSize)
          .onChange((value) => {
            void this.setControlValue("labelFontSize", value);
          }),
      );

    new Setting(containerEl)
      .setName("维护")
      .setHeading();

    new Setting(containerEl)
      .setName("恢复光点位置")
      .setDesc("清除所有手动拖动的位置，让图谱回到自动分层布局。")
      .addButton((button) =>
        button.setButtonText("恢复默认布局").onClick(() => {
          this.resetLayout();
        }),
      );

    new Setting(containerEl)
      .setName("立即同步副本")
      .setDesc("同步所有启用了 sync 的中层/下层笔记。")
      .addButton((button) =>
        button.setButtonText("立即同步").onClick(() => {
          void this.syncCopies();
        }),
      );

    new Setting(containerEl)
      .setName("重新扫描")
      .setDesc("重新读取链接、层级和网络。")
      .addButton((button) =>
        button.setButtonText("重新扫描").onClick(() => {
          void this.rescanVault();
        }),
      );

    const help = containerEl.createDiv("hkn-settings-help");
    new Setting(help)
      .setName("元数据格式")
      .setHeading();
    const code = help.createEl("pre");
    code.createEl("code", {
      text: '<!-- hkn-meta {"layer":1,"delete":false,"block":true,"sync":false} -->',
    });
    const list = help.createEl("ul");
    list.createEl("li", { text: "layer：1 = 上层（白），2 = 中层（浅灰，remember），3 = 下层（深蓝黑，subconscious）。" });
    list.createEl("li", { text: "delete：复制完成后删除原笔记；删除行为遵循 Obsidian 的「删除文件」设置。" });
    list.createEl("li", { text: "block：其他笔记点击指向它的链接时跳转到副本；原笔记仍可单独打开和正常编辑。" });
    list.createEl("li", { text: "sync：按后台间隔把原笔记同步到副本。" });
    help.createEl("p", {
      text: "上层笔记不会拥有副本；把笔记拖回上层时，插件会移除它生成的副本。",
    });
  }
}
