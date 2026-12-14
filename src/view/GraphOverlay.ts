import {
  App,
  Notice,
  TFile,
  WorkspaceLeaf,
  setIcon,
  setTooltip,
} from "obsidian";
import type HKNPlugin from "../main";
import {
  DEFAULT_SETTINGS,
  DisplayGroup,
  GraphSnapshot,
  LayoutResult,
  LAYER_FILTERS,
  LAYER_LABELS,
  LAYER_NAMES,
  Layer,
  LayerFilter,
  PlacedNode,
} from "../core/types";
import { accentForGroup } from "../core/graph";
import { computeLayout, WORLD_HEIGHT } from "./layout";

const COLORS = {
  top: "#ffffff",
  middle: "#e9e9ed",
  bottom: "#08111f",
  blue: "#2f6bff",
  magenta: "#c21b6a",
  topText: "#111827",
  middleText: "#1f2937",
  bottomText: "#f8fafc",
  topNode: "#152033",
  middleNode: "#1c2739",
  bottomNode: "#ffffff",
  edgeDefault: "#2563eb",
};

type DragMode =
  | "none"
  | "pan"
  | "node-press"
  | "node-drag"
  | "divider"
  | "hold"
  | "select"
  | "marquee-pending"
  | "marquee";

interface CameraState {
  scale: number;
  panX: number;
  panY: number;
}

interface HoldState {
  nodeId: string;
  startTime: number;
  screenX: number;
  screenY: number;
  pointerX: number;
  pointerY: number;
  moved: boolean;
  triggered: boolean;
  cancelled: boolean;
  targetId: string | null;
}

interface DragMember {
  id: string;
  startX: number;
  startY: number;
  startLayer: Layer;
}

interface SearchToken {
  key: "any" | "file" | "path" | "tag" | "content";
  value: string;
  negated: boolean;
}

export class GraphOverlay {
  private app: App;
  private plugin: HKNPlugin;
  private leaf: WorkspaceLeaf;
  private host: HTMLElement;

  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private rail: HTMLElement;
  private shelf: HTMLElement;
  private shelfList: HTMLElement;
  private shelfSummary: HTMLElement;
  private shelfFooter: HTMLElement;
  private emptyEl: HTMLElement;
  private tooltip: HTMLElement;
  private filterButtons = new Map<LayerFilter, HTMLButtonElement>();
  private fitButton: HTMLElement | null = null;
  private displayPanel!: HTMLElement;
  private nodeScaleInput!: HTMLInputElement;
  private labelSizeInput!: HTMLInputElement;
  private nodeScaleValue!: HTMLElement;
  private labelSizeValue!: HTMLElement;
  private searchBar!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private searchCount!: HTMLElement;
  private searchClear!: HTMLButtonElement;
  private searchQuery = "";
  private searchMatches: Set<string> | null = null;
  private searchGeneration = 0;
  private searchTimer: number | null = null;
  private searchContentCache = new Map<string, { mtime: number; text: string }>();

  private snapshot: GraphSnapshot | null = null;
  private groups: DisplayGroup[] = [];
  private selectedGroupIds = new Set<string>();
  private selectedBaseIds = new Set<string>();
  private knownBaseIds = new Set<string>();
  private selectionInitialized = false;
  private filter: LayerFilter;
  private bandRatios: [number, number];
  private layout: LayoutResult | null = null;

  private camera: CameraState = { scale: 1, panX: 40, panY: 40 };
  private cameraInitialized = false;
  private cameraUserAdjusted = false;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private resizeObserver: ResizeObserver | null = null;
  private unsubscribe: (() => void) | null = null;
  private controller = new AbortController();

  private hoveredId: string | null = null;
  private hoveredDivider: number | null = null;
  private mouseX = 0;
  private mouseY = 0;
  private cursor = "default";

  private dragMode: DragMode = "none";
  private dragNodeId: string | null = null;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragMoved = false;
  private dragTargetLayer: Layer | null = null;
  private dragPointerX = 0;
  private dragPointerY = 0;
  private dragOffsetWorldX = 0;
  private dragOffsetWorldY = 0;
  private dragGroup: DragMember[] = [];
  private selectedNodeIds = new Set<string>();
  private dividerIndex: number | null = null;
  private dividerGrabOffset = 0;
  private panStart = { x: 0, y: 0, panX: 0, panY: 0 };
  private hold: HoldState | null = null;
  private holdTimer: number | null = null;
  private holdRaf: number | null = null;
  private marqueeTimer: number | null = null;
  private marqueeRaf: number | null = null;
  private marqueeStartTime = 0;
  private marqueeStartX = 0;
  private marqueeStartY = 0;
  private marqueeCurrentX = 0;
  private marqueeCurrentY = 0;
  private marqueeAdditive = false;
  private marqueePreview = new Set<string>();
  private contextMenuBlockUntil = 0;

  private rafId: number | null = null;
  private renderDirty = true;
  private destroyed = false;

  constructor(app: App, plugin: HKNPlugin, leaf: WorkspaceLeaf, host: HTMLElement) {
    this.app = app;
    this.plugin = plugin;
    this.leaf = leaf;
    this.host = host;
    this.filter = plugin.settings.layerFilter;
    this.bandRatios = [...plugin.settings.bandRatios];

    host.addClass("hkn-enhanced");
    this.root = host.createDiv({ cls: "hkn-root" });
    this.canvas = this.root.createEl("canvas", { cls: "hkn-canvas" });
    const context = this.canvas.getContext("2d");
    if (!context) throw new Error("Canvas 2D is unavailable");
    this.ctx = context;
    this.canvas.tabIndex = 0;

    this.buildSearch();
    this.buildRail();
    this.shelf = this.root.createDiv({ cls: "hkn-shelf hkn-is-hidden" });
    this.buildShelf();
    this.buildDisplayPanel();
    this.emptyEl = this.root.createDiv({ cls: "hkn-empty hkn-is-hidden" });
    this.tooltip = this.root.createDiv({ cls: "hkn-tooltip hkn-is-hidden" });
    const hint = this.root.createDiv({ cls: "hkn-hint" });
    hint.setText(
      "左键拖动光点自由移动（跨分隔线即换层） · 单击空白（含 Ctrl+左键单击）取消选择 · Ctrl+点击光点多选 · 空白处 Ctrl+左键 / 右键长按拉框选择 · 拖动选中光点整体移动 · 右键长按光点后拖向目标笔记，松开即新建链接 · Ctrl+Z / Ctrl+Y 撤销 / 重做",
    );

    this.snapshot = plugin.getSnapshot();
    this.refreshGroups("initial");
    this.recomputeLayout(true);
    this.bindCanvasEvents();
    this.setupResizeObserver();
    this.unsubscribe = plugin.subscribeModel((snapshot) => {
      this.snapshot = snapshot;
      this.refreshGroups("model");
      this.recomputeLayout(false);
      this.renderShelf();
    });

    if (plugin.settings.shelfOpen) this.setShelfOpen(true, false);
    this.renderShelf();
    this.requestRender();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.controller.abort();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
    this.rafId = null;
    if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
    this.searchTimer = null;
    this.clearHold();
    this.clearMarquee();
    this.root.remove();
    this.host.removeClass("hkn-enhanced");
  }

  // ---------------------------------------------------------------------------
  // DOM

  private buildSearch(): void {
    this.searchBar = this.root.createDiv({ cls: "hkn-search" });
    const icon = this.searchBar.createSpan({ cls: "hkn-search-icon" });
    setIcon(icon, "lucide-search");
    this.searchInput = this.searchBar.createEl("input", {
      cls: "hkn-search-input",
      attr: {
        type: "search",
        placeholder: "搜索笔记（名称 / 路径 / #标签 / 正文）",
        spellcheck: "false",
        "aria-label": "搜索图谱中的笔记",
      },
    });
    this.searchCount = this.searchBar.createSpan({ cls: "hkn-search-count" });
    this.searchClear = this.searchBar.createEl("button", {
      cls: "hkn-search-clear",
      attr: { type: "button", "aria-label": "清除搜索" },
    });
    setIcon(this.searchClear, "lucide-x");
    this.searchClear.addClass("hkn-is-hidden");

    this.searchInput.addEventListener("input", () => {
      this.searchBar.toggleClass(
        "hkn-search-has-query",
        this.searchInput.value.trim().length > 0,
      );
      this.searchClear.toggleClass(
        "hkn-is-hidden",
        this.searchInput.value.trim().length === 0,
      );
      this.scheduleSearch(180);
    });
    this.searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.clearSearch();
        this.searchInput.blur();
      }
      event.stopPropagation();
    });
    this.searchInput.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
    });
    this.searchClear.addEventListener("click", () => {
      this.clearSearch();
      this.searchInput.focus();
    });
  }

  private clearSearch(): void {
    this.searchInput.value = "";
    this.searchQuery = "";
    this.searchMatches = null;
    this.searchGeneration++;
    this.searchBar.removeClass("hkn-search-has-query");
    this.searchClear.addClass("hkn-is-hidden");
    this.updateSearchCount();
    this.requestRender();
  }

  private scheduleSearch(delay = 160): void {
    if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
    this.searchTimer = window.setTimeout(() => {
      this.searchTimer = null;
      void this.runSearch();
    }, delay);
  }

  private parseSearchTokens(query: string): SearchToken[] {
    const tokens: SearchToken[] = [];
    const tokenRe = /"([^"]*)"|(\S+)/g;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(query)) !== null) {
      let raw = (match[1] ?? match[2] ?? "").trim();
      if (!raw) continue;
      let negated = false;
      if (raw.startsWith("-") && raw.length > 1) {
        negated = true;
        raw = raw.slice(1);
      }
      let key: SearchToken["key"] = "any";
      let value = raw;
      const operator = /^(file|path|tag|content):(.*)$/i.exec(raw);
      if (operator) {
        key = operator[1].toLowerCase() as SearchToken["key"];
        value = operator[2].trim();
      } else if (raw.startsWith("#") && raw.length > 1) {
        key = "tag";
        value = raw.slice(1);
      }
      value = value.replace(/^#/, "").trim().toLowerCase();
      if (!value) continue;
      tokens.push({ key, value, negated });
    }
    return tokens;
  }

  private async runSearch(): Promise<void> {
    if (this.destroyed) return;
    const query = this.searchInput.value.trim();
    this.searchQuery = query;
    this.searchGeneration++;
    const generation = this.searchGeneration;
    if (!query || !this.layout) {
      this.searchMatches = null;
      this.updateSearchCount();
      this.requestRender();
      return;
    }
    const tokens = this.parseSearchTokens(query);
    if (tokens.length === 0) {
      this.searchMatches = null;
      this.updateSearchCount();
      this.requestRender();
      return;
    }
    this.searchCount.setText("搜索中…");
    const nodes = [...this.layout.nodes];
    const needsContent = tokens.some(
      (token) => token.key === "any" || token.key === "content",
    );
    const matched = new Set<string>();
    let cursor = 0;
    const workerCount = Math.min(8, Math.max(1, nodes.length));
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < nodes.length) {
        if (generation !== this.searchGeneration || this.destroyed) return;
        const node = nodes[cursor++];
        try {
          if (
            await this.noteMatchesSearch(
              node.id,
              node.note.name,
              tokens,
              needsContent,
            )
          ) {
            matched.add(node.id);
          }
        } catch (error) {
          console.warn("HKN: search failed for", node.id, error);
        }
      }
    });
    await Promise.all(workers);
    if (generation !== this.searchGeneration || this.destroyed) return;
    const visible = this.layout?.visibleNodeIds;
    this.searchMatches = visible
      ? new Set([...matched].filter((id) => visible.has(id)))
      : matched;
    this.updateSearchCount();
    this.requestRender();
  }

  private async noteMatchesSearch(
    path: string,
    name: string,
    tokens: SearchToken[],
    needsContent: boolean,
  ): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    let content = "";
    const cache = file instanceof TFile ? this.app.metadataCache.getFileCache(file) : null;
    const aliases: string[] = [];
    const tags = new Set<string>();
    if (cache) {
      const frontmatter = (cache.frontmatter ?? {}) as Record<string, unknown>;
      const aliasValue = frontmatter.aliases ?? frontmatter.alias;
      if (typeof aliasValue === "string") aliases.push(aliasValue);
      else if (Array.isArray(aliasValue)) {
        for (const entry of aliasValue) {
          if (typeof entry === "string") aliases.push(entry);
        }
      }
      for (const tag of cache.tags ?? []) {
        tags.add(tag.tag.replace(/^#/, "").toLowerCase());
      }
      const fmTags = frontmatter.tags ?? frontmatter.tag;
      if (typeof fmTags === "string") tags.add(fmTags.replace(/^#/, "").toLowerCase());
      else if (Array.isArray(fmTags)) {
        for (const entry of fmTags) {
          if (typeof entry === "string") {
            tags.add(entry.replace(/^#/, "").toLowerCase());
          }
        }
      }
    }
    if (needsContent && file instanceof TFile) {
      const cached = this.searchContentCache.get(path);
      if (cached && cached.mtime === file.stat.mtime) {
        content = cached.text;
      } else {
        try {
          const text = (await this.app.vault.cachedRead(file)).toLowerCase();
          this.searchContentCache.set(path, { mtime: file.stat.mtime, text });
          content = text;
        } catch {
          content = "";
        }
      }
    }
    const haystack = [
      name.toLowerCase(),
      path.toLowerCase(),
      ...aliases.map((value) => value.toLowerCase()),
      ...tags,
      content,
    ].join("\n");
    const fileText = name.toLowerCase();
    const pathText = path.toLowerCase();
    for (const token of tokens) {
      let hit = false;
      if (token.key === "file") hit = fileText.includes(token.value);
      else if (token.key === "path") hit = pathText.includes(token.value);
      else if (token.key === "tag") {
        for (const tag of tags) {
          if (tag.includes(token.value)) {
            hit = true;
            break;
          }
        }
      } else if (token.key === "content") hit = content.includes(token.value);
      else hit = haystack.includes(token.value);
      if (token.negated ? hit : !hit) return false;
    }
    return true;
  }

  private updateSearchCount(): void {
    if (!this.searchQuery) {
      this.searchCount.setText("");
      return;
    }
    if (this.searchMatches === null) {
      this.searchCount.setText("搜索中…");
      return;
    }
    this.searchCount.setText(`${this.searchMatches.size} 个匹配`);
  }

  private buildRail(): void {
    this.rail = this.root.createDiv({ cls: "hkn-rail" });
    const reset = this.iconButton("lucide-rotate-ccw", "恢复默认分层比例");
    reset.addEventListener(
      "click",
      () => {
        this.bandRatios = [...DEFAULT_SETTINGS.bandRatios];
        this.plugin.setBandRatios(this.bandRatios);
        this.recomputeLayout(false);
        this.fitView();
      },
      { signal: this.controller.signal },
    );
    this.fitButton = this.iconButton("lucide-maximize-2", "适配全部笔记（无边界画布）");
    this.fitButton.addEventListener(
      "click",
      () => {
        this.cameraUserAdjusted = true;
        this.fitView();
      },
      { signal: this.controller.signal },
    );
    const displayButton = this.iconButton("lucide-sliders-horizontal", "显示设置");
    displayButton.addEventListener(
      "click",
      () => {
        this.setDisplayOpen(
          this.displayPanel?.classList.contains("hkn-is-hidden") ?? false,
        );
      },
      { signal: this.controller.signal },
    );
    const shelfButton = this.iconButton("lucide-library", "知识网络书架");
    shelfButton.addClass("hkn-shelf-toggle");
    shelfButton.addEventListener(
      "click",
      () => this.setShelfOpen(this.shelf.classList.contains("hkn-is-hidden")),
      { signal: this.controller.signal },
    );
  }

  private buildDisplayPanel(): void {
    this.displayPanel = this.root.createDiv({
      cls: "hkn-display-panel hkn-is-hidden",
    });
    const header = this.displayPanel.createDiv({ cls: "hkn-display-header" });
    header.createSpan({ text: "显示设置" });
    const close = header.createDiv({ cls: "hkn-shelf-close" });
    setIcon(close, "lucide-x");
    setTooltip(close, "关闭显示设置");
    close.addEventListener("click", () => this.setDisplayOpen(false), {
      signal: this.controller.signal,
    });

    const makeRow = (
      label: string,
      min: number,
      max: number,
      step: number,
      value: number,
      format: (n: number) => string,
      apply: (n: number) => void,
    ): { input: HTMLInputElement; valueEl: HTMLElement } => {
      const row = this.displayPanel.createDiv({ cls: "hkn-display-row" });
      const head = row.createDiv({ cls: "hkn-display-row-head" });
      head.createSpan({ text: label });
      const valueEl = head.createSpan({ cls: "hkn-display-value" });
      const input = row.createEl("input", {
        cls: "hkn-display-slider",
        attr: {
          type: "range",
          min: String(min),
          max: String(max),
          step: String(step),
          value: String(value),
          "aria-label": label,
        },
      });
      valueEl.setText(format(value));
      input.addEventListener("input", () => {
        const n = Number(input.value);
        valueEl.setText(format(n));
        apply(n);
      });
      return { input, valueEl };
    };

    const nodeRow = makeRow(
      "光点大小",
      0.7,
      3,
      0.05,
      this.plugin.settings.nodeScale,
      (n) => `×${n.toFixed(2)}`,
      (n) => this.plugin.updateGraphAppearance({ nodeScale: n }),
    );
    this.nodeScaleInput = nodeRow.input;
    this.nodeScaleValue = nodeRow.valueEl;
    const labelRow = makeRow(
      "标签字号",
      9,
      28,
      1,
      this.plugin.settings.labelFontSize,
      (n) => `${Math.round(n)} px`,
      (n) => this.plugin.updateGraphAppearance({ labelFontSize: n }),
    );
    this.labelSizeInput = labelRow.input;
    this.labelSizeValue = labelRow.valueEl;

    const reset = this.displayPanel.createEl("button", {
      cls: "hkn-text-button hkn-display-reset",
      text: "重置所有光点位置",
      attr: { type: "button" },
    });
    reset.addEventListener(
      "click",
      () => {
        this.plugin.resetNodePositions();
        new Notice("HKN：已重置光点位置。");
      },
      { signal: this.controller.signal },
    );
    this.displayPanel.createDiv({
      cls: "hkn-display-hint",
      text: "拖动光点后的位置会保存；换层仍可通过跨过分界线完成。",
    });
  }

  private setDisplayOpen(open: boolean): void {
    this.displayPanel?.toggleClass("hkn-is-hidden", !open);
    if (open) {
      this.shelf?.addClass("hkn-is-hidden");
      this.root.removeClass("hkn-shelf-open");
      this.syncDisplayPanel();
    }
    this.requestRender();
  }

  private syncDisplayPanel(): void {
    if (!this.displayPanel) return;
    const { nodeScale, labelFontSize } = this.plugin.settings;
    if (this.nodeScaleInput) {
      this.nodeScaleInput.value = String(nodeScale);
      this.nodeScaleValue?.setText(`×${nodeScale.toFixed(2)}`);
    }
    if (this.labelSizeInput) {
      this.labelSizeInput.value = String(labelFontSize);
      this.labelSizeValue?.setText(`${Math.round(labelFontSize)} px`);
    }
  }

  refreshDisplaySettings(): void {
    if (this.destroyed) return;
    this.syncDisplayPanel();
    this.recomputeLayout(false);
    this.requestRender();
    if (this.searchQuery) this.scheduleSearch(80);
  }

  private iconButton(icon: string, label: string): HTMLElement {
    const button = this.rail.createDiv({ cls: "hkn-icon-button" });
    button.setAttribute("role", "button");
    button.setAttribute("aria-label", label);
    button.setAttribute("tabindex", "0");
    setIcon(button, icon);
    setTooltip(button, label);
    button.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        button.click();
      }
    });
    return button;
  }

  private buildShelf(): void {
    const header = this.shelf.createDiv({ cls: "hkn-shelf-header" });
    const title = header.createDiv({ cls: "hkn-shelf-title" });
    const titleIcon = title.createSpan({ cls: "hkn-shelf-title-icon" });
    setIcon(titleIcon, "lucide-library");
    title.createSpan({ text: "知识网络" });
    const close = header.createDiv({ cls: "hkn-shelf-close" });
    setIcon(close, "lucide-x");
    setTooltip(close, "关闭书架");
    close.addEventListener("click", () => this.setShelfOpen(false), {
      signal: this.controller.signal,
    });

    const filterRow = this.shelf.createDiv({ cls: "hkn-filter-row" });
    for (const entry of LAYER_FILTERS) {
      const button = filterRow.createEl("button", {
        cls: "hkn-filter-button",
        attr: { type: "button", title: entry.hint },
        text: entry.label,
      });
      button.addEventListener(
        "click",
        () => {
          if (this.filter === entry.id) return;
          this.filter = entry.id;
          this.plugin.setLayerFilter(entry.id);
          this.refreshGroups("filter");
          this.renderShelf();
          this.updateFilterButtons();
          this.recomputeLayout(true);
          this.renderShelf();
        },
        { signal: this.controller.signal },
      );
      this.filterButtons.set(entry.id, button);
    }

    this.shelfSummary = this.shelf.createDiv({ cls: "hkn-shelf-summary" });
    this.shelfList = this.shelf.createDiv({ cls: "hkn-shelf-list" });
    this.shelfFooter = this.shelf.createDiv({ cls: "hkn-shelf-footer" });

    const selectAll = this.shelfFooter.createEl("button", {
      cls: "hkn-text-button",
      text: "全选",
      attr: { type: "button" },
    });
    const selectNone = this.shelfFooter.createEl("button", {
      cls: "hkn-text-button",
      text: "全不选",
      attr: { type: "button" },
    });
    const spacer = this.shelfFooter.createDiv({ cls: "hkn-flex-spacer" });
    this.shelfFooter.createSpan({ cls: "hkn-selection-count" });
    selectAll.addEventListener(
      "click",
      () => {
        this.selectedGroupIds = new Set(this.groups.map((group) => group.id));
        this.selectedBaseIds = new Set(this.groups.map((group) => group.baseId));
        this.afterSelectionChange(true);
        this.renderShelf();
      },
      { signal: this.controller.signal },
    );
    selectNone.addEventListener(
      "click",
      () => {
        this.selectedGroupIds.clear();
        this.selectedBaseIds.clear();
        this.afterSelectionChange(false);
        this.renderShelf();
      },
      { signal: this.controller.signal },
    );
    void spacer;
  }

  private setShelfOpen(open: boolean, persist = true): void {
    this.shelf.toggleClass("hkn-is-hidden", !open);
    this.root.toggleClass("hkn-shelf-open", open);
    if (open) {
      this.displayPanel?.addClass("hkn-is-hidden");
      this.renderShelf();
    }
    if (persist) {
      this.plugin.settings.shelfOpen = open;
      void this.plugin.saveSettings();
    }
    this.requestRender();
  }

  private updateFilterButtons(): void {
    for (const [id, button] of this.filterButtons) {
      button.toggleClass("is-active", id === this.filter);
    }
  }

  private renderShelf(): void {
    this.updateFilterButtons();
    const selectedCount = this.selectedGroupIds.size;
    const visibleLinkCount = this.groups.reduce(
      (sum, group) => sum + (this.selectedGroupIds.has(group.id) ? group.linkCount : 0),
      0,
    );
    const visibleNodeCount = this.groups.reduce(
      (sum, group) => sum + (this.selectedGroupIds.has(group.id) ? group.nodes.length : 0),
      0,
    );
    const filterInfo = LAYER_FILTERS.find((entry) => entry.id === this.filter);
    this.shelfSummary.setText(
      `${this.groups.length} 套 · 已选 ${selectedCount} 套 · ${visibleLinkCount} 链接 · ${visibleNodeCount} 笔记${filterInfo && this.filter !== "all" ? " · 已重新连通" : ""}`,
    );

    const previousScroll = this.shelfList.scrollTop;
    this.shelfList.empty();
    if (this.groups.length === 0) {
      this.shelfList.createDiv({
        cls: "hkn-shelf-empty",
        text: "当前筛选下没有可显示的网络。",
      });
    }

    for (const group of this.groups) {
      const row = this.shelfList.createDiv({
        cls: "hkn-network-row",
      });
      const selected = this.selectedGroupIds.has(group.id);
      row.toggleClass("is-selected", selected);
      row.dataset.groupId = group.id;
      row.dataset.baseId = group.baseId;

      const checkbox = row.createEl("input", {
        cls: "hkn-network-checkbox",
        attr: { type: "checkbox" },
      });
      checkbox.checked = selected;
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          this.selectedGroupIds.add(group.id);
          this.selectedBaseIds.add(group.baseId);
        } else {
          this.selectedGroupIds.delete(group.id);
          const stillSelected = this.groups.some(
            (other) =>
              other.baseId === group.baseId &&
              other.id !== group.id &&
              this.selectedGroupIds.has(other.id),
          );
          if (!stillSelected) this.selectedBaseIds.delete(group.baseId);
        }
        this.afterSelectionChange(checkbox.checked);
        this.renderShelf();
      });

      const accent = accentForGroup(group.letter);
      const swatch = row.createDiv({ cls: "hkn-network-swatch" });
      swatch.style.setProperty("--hkn-accent", accent);

      const nameWrap = row.createDiv({ cls: "hkn-network-name" });
      if (group.prefix) {
        nameWrap.createSpan({ cls: "hkn-network-prefix", text: group.prefix });
      }
      const input = nameWrap.createEl("input", {
        cls: "hkn-network-input",
        attr: {
          type: "text",
          value: group.baseName,
          spellcheck: "false",
          "aria-label": "网络名称",
        },
      });
      const commitName = () => {
        const value = input.value.trim();
        if (value && value !== group.baseName) {
          this.plugin.renameNetwork(group.seed, value);
        } else {
          input.value = group.baseName;
        }
      };
      input.addEventListener("change", commitName);
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          input.blur();
        } else if (event.key === "Escape") {
          input.value = group.baseName;
          input.blur();
        }
      });
      input.addEventListener("click", (event) => event.stopPropagation());
      input.addEventListener("pointerdown", (event) => event.stopPropagation());

      const stats = row.createDiv({ cls: "hkn-network-stats" });
      stats.setText(`${group.linkCount} 链接 · ${group.nodes.length} 笔记`);
      stats.setAttribute(
        "title",
        `按链接总数排序；${group.prefix ? `分片 ${group.prefix}` : "完整网络"}`,
      );

      row.addEventListener("click", (event) => {
        if ((event.target as HTMLElement).closest("input")) return;
        checkbox.checked = !checkbox.checked;
        checkbox.dispatchEvent(new Event("change"));
      });
    }
    this.shelfList.scrollTop = previousScroll;

    this.shelfFooter.querySelector(".hkn-selection-count")?.setText(
      `已选 ${this.selectedGroupIds.size} / ${this.groups.length}`,
    );
    this.shelf.toggleClass("hkn-is-empty", this.groups.length === 0);
    this.updateEmptyState();
  }

  private refreshGroups(mode: "initial" | "model" | "filter"): void {
    const groups = this.plugin.getGroups(this.filter);
    const oldGroupIds = new Set(this.groups.map((group) => group.id));
    const oldSelected = new Set(this.selectedGroupIds);
    const baseIds = new Set(groups.map((group) => group.baseId));

    if (!this.selectionInitialized || mode === "initial") {
      this.selectedGroupIds = new Set(groups.map((group) => group.id));
      this.selectedBaseIds = new Set(baseIds);
      this.selectionInitialized = true;
    } else {
      for (const baseId of baseIds) {
        if (!this.knownBaseIds.has(baseId)) {
          // A newly discovered connected network is selected by default.
          this.selectedBaseIds.add(baseId);
        }
      }
      const next = new Set<string>();
      for (const group of groups) {
        if (mode === "filter") {
          if (this.selectedBaseIds.has(group.baseId)) next.add(group.id);
        } else if (oldSelected.has(group.id)) {
          next.add(group.id);
        } else if (!oldGroupIds.has(group.id) && this.selectedBaseIds.has(group.baseId)) {
          next.add(group.id);
        }
      }
      this.selectedGroupIds = next;
    }
    this.knownBaseIds = baseIds;
    this.groups = groups;
  }

  private afterSelectionChange(fit: boolean): void {
    this.recomputeLayout(fit);
  }

  // ---------------------------------------------------------------------------
  // Layout/camera

  private recomputeLayout(fit: boolean): void {
    if (!this.snapshot) return;
    this.layout = computeLayout({
      snapshot: this.snapshot,
      groups: this.groups,
      selectedGroupIds: this.selectedGroupIds,
      bandRatios: this.bandRatios,
      accentByGroupId: new Map(),
      nodePositions: this.plugin.settings.nodePositions,
      nodeScale: this.plugin.settings.nodeScale,
    });
    if (this.hoveredId && !this.layout.visibleNodeIds.has(this.hoveredId)) {
      this.hoveredId = null;
      this.hideTooltip();
    }
    for (const id of [...this.selectedNodeIds]) {
      if (!this.layout.visibleNodeIds.has(id)) this.selectedNodeIds.delete(id);
    }
    this.migrateLegacyNodePositions();
    if (this.searchQuery) this.scheduleSearch(80);
    if (!this.width || !this.height) {
      this.updateEmptyState();
      return;
    }
    if (fit || !this.cameraInitialized) this.fitView(false);
    else this.requestRender();
    this.updateEmptyState();
  }

  private fitView(schedule = true): void {
    if (!this.layout || !this.width || !this.height) return;
    const bounds = this.layout.bounds;
    const margin = 46;
    const availW = Math.max(160, this.width - margin * 2);
    const availH = Math.max(160, this.height - margin * 2);
    // Fit the actual unbounded content on both axes. There is no fixed world
    // strip to fill: the canvas can be panned past every edge, and fitting is
    // allowed to zoom out far enough to show far-flung dragged notes.
    const widthFit = availW / Math.max(1, bounds.width);
    const heightFit = availH / Math.max(1, bounds.height);
    const scale = Math.max(0.05, Math.min(1.55, Math.min(widthFit, heightFit)));
    this.camera.scale = scale;
    this.camera.panX =
      (this.width - bounds.width * scale) / 2 - bounds.x * scale;
    this.camera.panY =
      (this.height - bounds.height * scale) / 2 - bounds.y * scale;
    this.cameraInitialized = true;
    if (schedule) this.requestRender();
  }

  /**
   * Re-fits after startup data settles. The workspace can size a restored
   * graph leaf before the vault index (and therefore the final layout) is
   * ready, which would otherwise freeze a stale startup fit. A user who has
   * already panned or zoomed keeps their viewport.
   */
  requestAutoFit(): void {
    if (this.destroyed || this.cameraUserAdjusted) return;
    this.fitView(false);
  }

  /**
   * Version 1 of NodePosition stored a lane-relative X. The first time such
   * an entry appears in a laid-out graph, freeze its current world position
   * and mark it version 2. From then on interval resizing never drags a
   * manually placed note back toward its original network.
   */
  private migrateLegacyNodePositions(): void {
    if (!this.layout) return;
    const placed = new Map(this.layout.nodes.map((node) => [node.id, node]));
    for (const [path, position] of Object.entries(
      this.plugin.settings.nodePositions,
    )) {
      if (position.v === 2) continue;
      const node = placed.get(path);
      if (!node) continue;
      this.plugin.setNodePosition(path, node.x, position.y);
    }
  }

  private setupResizeObserver(): void {
    this.resizeObserver = new ResizeObserver(() => this.resizeCanvas());
    this.resizeObserver.observe(this.host);
    this.resizeCanvas();
  }

  private resizeCanvas(): void {
    const rect = this.host.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    if (width === this.width && height === this.height && this.cameraInitialized) return;
    this.width = width;
    this.height = height;
    this.dpr = Math.max(1, window.devicePixelRatio || 1);
    this.canvas.width = Math.floor(width * this.dpr);
    this.canvas.height = Math.floor(height * this.dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    // While the workspace is still settling (sidebars opening, tabs moving),
    // keep fitting the whole world. Once the user pans or zooms, resizing the
    // window preserves their viewport instead.
    if (!this.cameraInitialized || !this.cameraUserAdjusted) this.fitView(false);
    this.requestRender();
  }

  private worldToScreen(x: number, y: number): { x: number; y: number } {
    return {
      x: this.camera.panX + x * this.camera.scale,
      y: this.camera.panY + y * this.camera.scale,
    };
  }

  private screenToWorld(x: number, y: number): { x: number; y: number } {
    return {
      x: (x - this.camera.panX) / this.camera.scale,
      y: (y - this.camera.panY) / this.camera.scale,
    };
  }

  private screenLayerBounds(): [number, number] {
    if (!this.layout) return [0, 0];
    return [
      this.camera.panY + this.layout.layerBounds[0] * this.camera.scale,
      this.camera.panY + this.layout.layerBounds[1] * this.camera.scale,
    ];
  }

  /**
   * Organic, gently waving layer boundaries. The phase is anchored in world
   * coordinates so the curves move with the graph while panning instead of
   * sliding under it.
   */
  private dividerScreenY(index: 0 | 1, x: number): number {
    const base = this.screenLayerBounds()[index];
    const worldX = (x - this.camera.panX) / this.camera.scale;
    const phase = index * 1.73 + 0.6;
    const amplitude = clamp(this.camera.scale, 0.3, 1.4) * 11;
    const wave =
      Math.sin(worldX * 0.0085 + phase) * 0.66 +
      Math.sin(worldX * 0.0031 + phase * 1.9) * 0.34;
    return base + wave * amplitude;
  }

  private layerAtScreenY(x: number, screenY: number): Layer {
    if (screenY < this.dividerScreenY(0, x)) return 1;
    if (screenY < this.dividerScreenY(1, x)) return 2;
    return 3;
  }

  /** Vertical extent (screen space) of a layer band at a given x. */
  private layerBandAt(x: number, layer: Layer): [number, number] {
    if (layer === 1) return [0, this.dividerScreenY(0, x)];
    if (layer === 2) {
      return [this.dividerScreenY(0, x), this.dividerScreenY(1, x)];
    }
    return [this.dividerScreenY(1, x), this.height];
  }

  // ---------------------------------------------------------------------------
  // Rendering

  private requestRender(): void {
    if (this.destroyed) return;
    this.renderDirty = true;
    if (this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      if (this.destroyed) return;
      if (this.renderDirty) this.draw();
    });
  }

  private draw(): void {
    this.renderDirty = false;
    if (!this.width || !this.height) return;
    const ctx = this.ctx;
    const width = this.width;
    const height = this.height;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    this.drawZones(ctx, width, height);
    if (!this.layout) {
      this.drawDividers(ctx, width, height);
      return;
    }

    this.drawLinks(ctx);
    this.drawNodes(ctx);
    this.drawDividers(ctx, width, height);
    this.drawDragFeedback(ctx);
    this.drawMarquee(ctx);
    this.drawHoldProgress(ctx);
    this.drawLinkPreview(ctx);
  }

  private drawZones(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    ctx.fillStyle = COLORS.top;
    ctx.fillRect(0, 0, width, height);
    const [first, second] = this.screenLayerBounds();
    const step = Math.max(5, Math.round(width / 180));

    // Top zone follows the first curve along its bottom edge.
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(width, 0);
    for (let x = width; x >= 0; x -= step) {
      ctx.lineTo(x, this.dividerScreenY(0, x));
    }
    ctx.lineTo(0, this.dividerScreenY(0, 0));
    ctx.closePath();
    ctx.fillStyle = COLORS.top;
    ctx.fill();

    // Middle zone is the ribbon between both curves.
    ctx.beginPath();
    for (let x = 0; x <= width; x += step) {
      ctx.lineTo(x, this.dividerScreenY(0, x));
    }
    for (let x = width; x >= 0; x -= step) {
      ctx.lineTo(x, this.dividerScreenY(1, x));
    }
    ctx.closePath();
    ctx.fillStyle = COLORS.middle;
    ctx.fill();

    // Bottom zone starts at the second curve.
    ctx.beginPath();
    for (let x = 0; x <= width; x += step) {
      ctx.lineTo(x, this.dividerScreenY(1, x));
    }
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.closePath();
    ctx.fillStyle = COLORS.bottom;
    ctx.fill();

    // A little zone typography, kept low-contrast so it doesn't compete with
    // the notes. The top label sits below the search field.
    const zones: Array<{ start: number; end: number; layer: Layer }> = [
      { start: 0, end: first, layer: 1 },
      { start: first, end: second, layer: 2 },
      { start: second, end: height, layer: 3 },
    ];
    ctx.save();
    ctx.font = "600 10px ui-sans-serif, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    for (const zone of zones) {
      const top = Math.max(0, zone.start);
      const bottom = Math.min(height, zone.end);
      if (bottom - top < 28) continue;
      const y =
        zone.layer === 1
          ? Math.min(Math.max(54, top + 16), bottom - 16)
          : Math.min(top + 16, bottom - 16);
      const dark = zone.layer === 3;
      ctx.fillStyle = dark ? "rgba(248,250,252,0.36)" : "rgba(17,24,39,0.28)";
      ctx.fillText(
        `${LAYER_NAMES[zone.layer]}  ${LAYER_LABELS[zone.layer]}`,
        16,
        y,
      );
    }
    ctx.restore();
  }

  private drawDividers(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
  ): void {
    this.drawDivider(ctx, COLORS.blue, 0, width, height);
    this.drawDivider(ctx, COLORS.magenta, 1, width, height);
  }

  private drawDivider(
    ctx: CanvasRenderingContext2D,
    color: string,
    index: 0 | 1,
    width: number,
    height: number,
  ): void {
    const active = this.hoveredDivider === index || this.dividerIndex === index;
    const step = Math.max(5, Math.round(width / 180));
    ctx.save();
    ctx.strokeStyle = withAlpha(color, active ? 1 : 0.92);
    ctx.lineWidth = active ? 3 : 2;
    ctx.shadowColor = withAlpha(color, 0.55);
    ctx.shadowBlur = active ? 12 : 6;
    ctx.beginPath();
    for (let x = 0; x <= width; x += step) {
      ctx.lineTo(x, this.dividerScreenY(index, x));
    }
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Grip at the right edge. The whole line is interactive, but this makes the
    // right-drag affordance visible.
    const gripX = width - 22;
    const y = this.dividerScreenY(index, gripX);
    if (y < -16 || y > height + 16) {
      ctx.restore();
      return;
    }
    ctx.strokeStyle = withAlpha(color, active ? 0.95 : 0.62);
    ctx.lineWidth = 1.5;
    for (let i = -1; i <= 1; i++) {
      ctx.beginPath();
      ctx.moveTo(gripX - 5, y + i * 4);
      ctx.lineTo(gripX + 5, y + i * 4);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawLinks(ctx: CanvasRenderingContext2D): void {
    if (!this.layout) return;
    const hovered = this.hoveredId;
    const matches = this.searchMatches;
    const searchActive = matches !== null;

    const positions = new Map<string, { x: number; y: number; r: number }>();
    for (const node of this.layout.nodes) {
      const p = this.worldToScreen(node.x, node.y);
      positions.set(node.id, { x: p.x, y: p.y, r: node.radius * this.camera.scale });
    }

    for (const link of this.layout.links) {
      const source = positions.get(link.source.id);
      const target = positions.get(link.target.id);
      if (!source || !target) continue;
      const touches =
        !hovered ||
        link.source.id === hovered ||
        link.target.id === hovered;
      const emphasized =
        hovered !== null &&
        (link.source.id === hovered || link.target.id === hovered);
      const dx = target.x - source.x;
      const dy = target.y - source.y;
      const distance = Math.hypot(dx, dy);
      if (distance < 0.001) continue;
      const nx = -dy / distance;
      const ny = dx / distance;
      const bend = link.bend * this.camera.scale;
      const midX = (source.x + target.x) / 2 + nx * bend;
      const midY = (source.y + target.y) / 2 + ny * bend;

      const tangentX = target.x - midX;
      const tangentY = target.y - midY;
      const tangentLen = Math.hypot(tangentX, tangentY) || 1;
      const ux = tangentX / tangentLen;
      const uy = tangentY / tangentLen;
      const arrowTipX = target.x - ux * (target.r + 1.5);
      const arrowTipY = target.y - uy * (target.r + 1.5);
      // Stop the curve just short of the arrowhead so the stroke does not
      // muddy the triangle.
      const endX = arrowTipX - ux * 2.5;
      const endY = arrowTipY - uy * 2.5;

      const baseAlpha = link.target.note.meta.layer === 3 ? 0.7 : 0.55;
      let alpha = touches ? (emphasized ? 0.95 : baseAlpha) : 0.12;
      if (searchActive) {
        const sourceMatched = matches.has(link.source.id);
        const targetMatched = matches.has(link.target.id);
        if (sourceMatched && targetMatched) {
          alpha = Math.max(alpha, 0.78);
        } else if (sourceMatched || targetMatched) {
          alpha = Math.min(Math.max(alpha, 0.4), 0.6);
        } else {
          alpha = Math.min(alpha, 0.05);
        }
      }
      ctx.save();
      ctx.strokeStyle = withAlpha(link.accent || COLORS.edgeDefault, alpha);
      ctx.fillStyle = withAlpha(link.accent || COLORS.edgeDefault, Math.min(1, alpha + 0.1));
      ctx.lineWidth = emphasized ? 2 : Math.max(1, Math.min(1.7, 0.85 + Math.log2(link.count + 1) * 0.4));
      ctx.beginPath();
      ctx.moveTo(source.x, source.y);
      ctx.quadraticCurveTo(midX, midY, endX, endY);
      ctx.stroke();

      const arrowSize = emphasized ? 8 : 6.5;
      const perpX = -uy;
      const perpY = ux;
      const baseX = arrowTipX - ux * arrowSize;
      const baseY = arrowTipY - uy * arrowSize;
      ctx.beginPath();
      ctx.moveTo(arrowTipX, arrowTipY);
      ctx.lineTo(baseX + perpX * arrowSize * 0.48, baseY + perpY * arrowSize * 0.48);
      ctx.lineTo(baseX - perpX * arrowSize * 0.48, baseY - perpY * arrowSize * 0.48);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  private drawNodes(ctx: CanvasRenderingContext2D): void {
    if (!this.layout) return;
    const hovered = this.hoveredId;
    const matches = this.searchMatches;
    const searchActive = matches !== null;
    // While drawing a new link or marquee, every note is a potential target.
    // Do not dim the rest of the graph just because one note is hovered.
    const linking = this.dragMode === "hold" && Boolean(this.hold?.triggered);
    const selecting =
      this.dragMode === "marquee" || this.dragMode === "marquee-pending";
    const neighborIds = new Set<string>();
    if (hovered) {
      neighborIds.add(hovered);
      for (const link of this.layout.links) {
        if (link.source.id === hovered) neighborIds.add(link.target.id);
        if (link.target.id === hovered) neighborIds.add(link.source.id);
      }
    }

    interface LabelCandidate {
      node: PlacedNode;
      x: number;
      y: number;
      aboveY: number;
      rect: Rect;
      aboveRect: Rect;
      text: string;
      layer: Layer;
      fontSize: number;
      priority: number;
      always: boolean;
      above: boolean;
    }

    interface RectOwner {
      rect: Rect;
      nodeId: string;
    }

    const labels: LabelCandidate[] = [];
    const occupied: RectOwner[] = [];
    const draggedId = this.dragMode === "node-drag" ? this.dragNodeId : null;
    const ordered = [...this.layout.nodes].sort((a, b) => {
      if (a.id === draggedId) return 1;
      if (b.id === draggedId) return -1;
      return a.y - b.y;
    });
    for (const node of ordered) {
      const p = this.worldToScreen(node.x, node.y);
      const radius = Math.max(3.2, node.radius * this.camera.scale);
      if (p.x < -radius - 70 || p.x > this.width + radius + 70) continue;
      if (p.y < -radius - 70 || p.y > this.height + radius + 70) continue;

      const isHovered = hovered === node.id;
      const isDragging = this.dragMode === "node-drag" && this.dragNodeId === node.id;
      const inDragGroup =
        this.dragMode === "node-drag" &&
        this.dragGroup.some((entry) => entry.id === node.id);
      const isSelected =
        this.selectedNodeIds.has(node.id) || this.marqueePreview.has(node.id);
      const layer =
        inDragGroup && this.dragTargetLayer
          ? this.dragTargetLayer
          : node.note.meta.layer;
      const isNear =
        selecting ||
        linking ||
        !hovered ||
        neighborIds.has(node.id) ||
        isDragging ||
        inDragGroup ||
        isSelected;
      const isMatched = matches?.has(node.id) ?? false;
      let alpha = isNear ? 1 : 0.2;
      if (searchActive && !isDragging && !inDragGroup) {
        alpha = isMatched ? Math.max(alpha, 0.92) : Math.min(alpha, 0.14);
      }

      ctx.save();
      ctx.globalAlpha = isDragging || inDragGroup ? 0.92 : alpha;

      if (isMatched && !isHovered) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius + 5, 0, Math.PI * 2);
        ctx.strokeStyle = withAlpha(node.accent, 0.72);
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      if (isSelected) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius + 6, 0, Math.PI * 2);
        ctx.strokeStyle = withAlpha(COLORS.blue, layer === 3 ? 0.95 : 0.9);
        ctx.lineWidth = 2.3;
        ctx.stroke();
      }

      if (isHovered) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius + 8, 0, Math.PI * 2);
        const glow = ctx.createRadialGradient(p.x, p.y, radius, p.x, p.y, radius + 9);
        glow.addColorStop(0, withAlpha(node.accent, layer === 3 ? 0.75 : 0.35));
        glow.addColorStop(1, withAlpha(node.accent, 0));
        ctx.fillStyle = glow;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(p.x, p.y, radius + 1.25, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(node.accent, layer === 3 ? 0.95 : 0.8);
      ctx.lineWidth = Math.max(1, Math.min(2, this.camera.scale * 1.4));
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fillStyle =
        layer === 3 ? COLORS.bottomNode : layer === 2 ? COLORS.middleNode : COLORS.topNode;
      if (isHovered || isMatched) {
        ctx.fillStyle = withAlpha(node.accent, layer === 3 && !isHovered ? 1 : 0.95);
      }
      ctx.fill();
      ctx.restore();

      if (isNear || isHovered || isMatched) {
        occupied.push({
          rect: {
            x: p.x - radius - 2,
            y: p.y - radius - 2,
            width: radius * 2 + 4,
            height: radius * 2 + 4,
          },
          nodeId: node.id,
        });
      }

      const showLabel =
        isNear &&
        (!searchActive || isMatched || isHovered) &&
        this.camera.scale > (searchActive ? 0.11 : 0.17);
      if (showLabel) {
        const fontSize = Math.max(
          10.5,
          Math.min(
            26,
            this.plugin.settings.labelFontSize *
              (0.86 + Math.min(1.4, this.camera.scale) * 0.22),
          ),
        );
        ctx.font = `500 ${fontSize}px ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        const maxWidth = Math.max(105, Math.min(250, fontSize * 12));
        const text = this.fitLabel(node.label, ctx, maxWidth);
        const textWidth = ctx.measureText(text).width;
        const labelGap = Math.max(4, fontSize * 0.28);
        const labelY = p.y + radius + labelGap;
        const aboveY = p.y - radius - labelGap;
        labels.push({
          node,
          x: p.x,
          y: labelY,
          aboveY,
          rect: {
            x: p.x - textWidth / 2 - 3,
            y: labelY - 1,
            width: textWidth + 6,
            height: fontSize + 4,
          },
          aboveRect: {
            x: p.x - textWidth / 2 - 3,
            y: aboveY - fontSize - 1,
            width: textWidth + 6,
            height: fontSize + 4,
          },
          text,
          layer,
          fontSize,
          priority: isMatched ? -1 : isHovered ? 0 : neighborIds.has(node.id) && hovered ? 1 : 2,
          always: isHovered,
          above: false,
        });
      }
    }

    // Labels are the densest part of a zoomed-out vault graph. Greedily cull
    // colliding labels, keeping high-degree and hovered notes readable.
    labels.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (b.node.degree !== a.node.degree) return b.node.degree - a.node.degree;
      return a.node.y - b.node.y;
    });
    const reserved: RectOwner[] = [...occupied];
    const draw: LabelCandidate[] = [];
    for (const label of labels) {
      const collides = (rect: Rect): boolean =>
        reserved.some(
          (entry) =>
            entry.nodeId !== label.node.id &&
            rectsOverlap(entry.rect, rect, 3),
        );
      if (!label.always) {
        if (collides(label.rect)) {
          // Try the space above the note before dropping the label entirely.
          if (collides(label.aboveRect)) continue;
          label.above = true;
          label.rect = label.aboveRect;
        }
      }
      reserved.push({ rect: label.rect, nodeId: label.node.id });
      draw.push(label);
    }
    // Hovered label last so it sits above its neighbours.
    draw.sort((a, b) => (a.always ? 1 : 0) - (b.always ? 1 : 0));

    for (const label of draw) {
      ctx.save();
      ctx.font = `500 ${label.fontSize}px ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = label.above ? "bottom" : "top";
      const textY = label.above ? label.aboveY : label.y;
      ctx.lineWidth = Math.max(2.2, label.fontSize * 0.28);
      ctx.strokeStyle =
        label.layer === 3 ? "rgba(5,11,22,0.78)" : "rgba(255,255,255,0.9)";
      ctx.strokeText(label.text, label.x, textY);
      ctx.fillStyle =
        label.layer === 3
          ? COLORS.bottomText
          : label.layer === 2
            ? COLORS.middleText
            : COLORS.topText;
      ctx.fillText(label.text, label.x, textY);
      ctx.restore();
    }
  }

  private fitLabel(label: string, ctx: CanvasRenderingContext2D, maxWidth: number): string {
    if (ctx.measureText(label).width <= maxWidth) return label;
    let text = label;
    while (text.length > 2 && ctx.measureText(`${text}…`).width > maxWidth) {
      text = text.slice(0, -1);
    }
    return `${text}…`;
  }

  private drawDragFeedback(ctx: CanvasRenderingContext2D): void {
    if (this.dragMode !== "node-drag" || !this.dragTargetLayer) return;
    if (!this.dragGroup.length) return;
    const placed = new Map(
      (this.layout?.nodes ?? []).map((node) => [node.id, node]),
    );
    // Same-layer free dragging needs no drop-zone noise; only signal an
    // imminent layer change. For a multi-selection, the majority layer wins.
    const changesLayer = this.dragGroup.some((member) => {
      const node = placed.get(member.id);
      return (
        node &&
        (node.note.meta.layer !== this.dragTargetLayer ||
          this.nodeVisualLayer(node) !== this.dragTargetLayer)
      );
    });
    if (!changesLayer) return;

    const layer = this.dragTargetLayer;
    const groupSize = this.dragGroup.length;
    const step = Math.max(5, Math.round(this.width / 180));
    const topAt = (x: number): number =>
      layer === 1 ? 0 : this.dividerScreenY(layer === 2 ? 0 : 1, x);
    const bottomAt = (x: number): number =>
      layer === 3 ? this.height : this.dividerScreenY(layer === 2 ? 1 : 0, x);
    const accent =
      layer === 1 ? COLORS.blue : layer === 2 ? "#6b7280" : COLORS.magenta;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, topAt(0));
    for (let x = step; x <= this.width; x += step) ctx.lineTo(x, topAt(x));
    ctx.lineTo(this.width, topAt(this.width));
    for (let x = this.width; x >= 0; x -= step) ctx.lineTo(x, bottomAt(x));
    ctx.lineTo(0, bottomAt(0));
    ctx.closePath();
    ctx.fillStyle = withAlpha(accent, 0.07);
    ctx.fill();
    ctx.strokeStyle = withAlpha(accent, 0.65);
    ctx.lineWidth = 1.5;
    ctx.setLineDash([8, 7]);
    ctx.stroke();
    ctx.setLineDash([]);

    const label =
      groupSize > 1
        ? `${groupSize} 篇笔记 → ${LAYER_NAMES[layer]} · 松开统一写入`
        : `移至${LAYER_NAMES[layer]} · 松开鼠标应用`;
    ctx.font = "600 13px ui-sans-serif, -apple-system, BlinkMacSystemFont, sans-serif";
    const textWidth = ctx.measureText(label).width;
    const boxWidth = textWidth + 26;
    const boxX = Math.max(16, Math.min(this.width - boxWidth - 16, this.dragPointerX - boxWidth / 2));
    const boxY = Math.max(16, Math.min(this.height - 50, this.dragPointerY - 46));
    ctx.fillStyle = "rgba(15,23,42,0.9)";
    roundRect(ctx, boxX, boxY, boxWidth, 32, 8);
    ctx.fill();
    ctx.fillStyle = "#f8fafc";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, boxX + 13, boxY + 16);
    ctx.restore();
  }

  private drawMarquee(ctx: CanvasRenderingContext2D): void {
    if (this.dragMode !== "marquee") return;
    const [left, top, right, bottom] = this.marqueeRect();
    const width = Math.max(1, right - left);
    const height = Math.max(1, bottom - top);
    ctx.save();
    ctx.fillStyle = withAlpha(COLORS.blue, 0.08);
    ctx.fillRect(left, top, width, height);
    ctx.strokeStyle = withAlpha(COLORS.blue, 0.92);
    ctx.lineWidth = 1.6;
    ctx.setLineDash([7, 5]);
    ctx.strokeRect(left, top, width, height);
    if (this.marqueePreview.size > 0) {
      const label = `已选 ${this.marqueePreview.size} 篇`;
      ctx.font = "600 12px ui-sans-serif, -apple-system, BlinkMacSystemFont, sans-serif";
      const textWidth = ctx.measureText(label).width;
      const boxWidth = textWidth + 18;
      const boxX = Math.max(10, Math.min(this.width - boxWidth - 10, right + 8));
      const boxY = Math.max(10, Math.min(this.height - 28, bottom + 8));
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(15,23,42,0.88)";
      roundRect(ctx, boxX, boxY, boxWidth, 24, 6);
      ctx.fill();
      ctx.fillStyle = "#f8fafc";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(label, boxX + 9, boxY + 12);
    }
    ctx.restore();
  }

  private drawHoldProgress(ctx: CanvasRenderingContext2D): void {
    if (this.dragMode === "marquee-pending" && this.marqueeTimer !== null) {
      const progress = Math.min(
        1,
        (performance.now() - this.marqueeStartTime) / 450,
      );
      ctx.save();
      ctx.beginPath();
      ctx.arc(
        this.marqueeStartX,
        this.marqueeStartY,
        16,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * progress,
      );
      ctx.strokeStyle = withAlpha(COLORS.blue, 0.9);
      ctx.lineWidth = 2.5;
      ctx.lineCap = "round";
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (!this.hold || this.hold.triggered || this.hold.cancelled) return;
    const progress = Math.min(1, (performance.now() - this.hold.startTime) / 620);
    ctx.save();
    ctx.beginPath();
    ctx.arc(this.hold.screenX, this.hold.screenY, 19, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
    ctx.strokeStyle = withAlpha(COLORS.magenta, 0.95);
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();
  }

  /**
   * While the right button stays down past the hold threshold, draw the
   * prospective link from the source note to the cursor (or snap to the target
   * note under it). Direction is source -> target, matching the actual link
   * that will be inserted into the source note on release.
   */
  private drawLinkPreview(ctx: CanvasRenderingContext2D): void {
    const hold = this.hold;
    if (!hold?.triggered || hold.cancelled || !this.layout) return;
    const source = this.layout.nodes.find((node) => node.id === hold.nodeId);
    if (!source) return;
    const target = hold.targetId
      ? this.layout.nodes.find((node) => node.id === hold.targetId) ?? null
      : null;
    const from = this.worldToScreen(source.x, source.y);
    const to = target
      ? this.worldToScreen(target.x, target.y)
      : { x: hold.pointerX, y: hold.pointerY };
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const distance = Math.hypot(dx, dy);
    const sourceRadius = Math.max(5, source.radius * this.camera.scale);
    const targetRadius = target
      ? Math.max(5, target.radius * this.camera.scale)
      : 0;

    // Keep a visible "link mode" ring around the source even before the
    // pointer has left the source circle.
    ctx.save();
    ctx.beginPath();
    ctx.arc(from.x, from.y, sourceRadius + 8, 0, Math.PI * 2);
    ctx.strokeStyle = withAlpha(COLORS.magenta, 0.72);
    ctx.lineWidth = 1.8;
    ctx.setLineDash([3, 4]);
    ctx.stroke();
    ctx.restore();

    if (distance < 0.5) return;
    const ux = dx / distance;
    const uy = dy / distance;
    const startX = from.x + ux * (sourceRadius + 3);
    const startY = from.y + uy * (sourceRadius + 3);
    const tipX = to.x - ux * (targetRadius + 2);
    const tipY = to.y - uy * (targetRadius + 2);
    if (Math.hypot(tipX - startX, tipY - startY) < 2) return;

    const arrowSize = 10;
    const perpX = -uy;
    const perpY = ux;
    const baseX = tipX - ux * arrowSize;
    const baseY = tipY - uy * arrowSize;

    ctx.save();
    ctx.lineCap = "round";
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = withAlpha(COLORS.magenta, 0.98);
    ctx.lineWidth = 2.4;
    ctx.shadowColor = withAlpha(COLORS.magenta, 0.55);
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(baseX, baseY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(baseX + perpX * arrowSize * 0.5, baseY + perpY * arrowSize * 0.5);
    ctx.lineTo(baseX - perpX * arrowSize * 0.5, baseY - perpY * arrowSize * 0.5);
    ctx.closePath();
    ctx.fillStyle = withAlpha(COLORS.magenta, 1);
    ctx.fill();

    if (target) {
      ctx.beginPath();
      ctx.arc(to.x, to.y, targetRadius + 8, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(COLORS.magenta, 0.9);
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 4]);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(hold.pointerX, hold.pointerY, 6, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(COLORS.magenta, 0.9);
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // Hit testing and interaction

  private eventPoint(event: MouseEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private hitNode(x: number, y: number, padding = 0): PlacedNode | null {
    if (!this.layout) return null;
    const nodes = [...this.layout.nodes].sort((a, b) => b.y - a.y);
    for (const node of nodes) {
      const p = this.worldToScreen(node.x, node.y);
      const radius = Math.max(4.5, node.radius * this.camera.scale + 4 + padding);
      if ((p.x - x) ** 2 + (p.y - y) ** 2 <= radius * radius) return node;
    }
    return null;
  }

  private hitDivider(x: number, y: number): number | null {
    const first = Math.abs(y - this.dividerScreenY(0, x));
    const second = Math.abs(y - this.dividerScreenY(1, x));
    if (first <= 8 && first <= second) return 0;
    if (second <= 8) return 1;
    return null;
  }

  // ---------------------------------------------------------------------------
  // Multi-selection and group dragging

  private toggleNodeSelection(id: string): void {
    if (this.selectedNodeIds.has(id)) this.selectedNodeIds.delete(id);
    else this.selectedNodeIds.add(id);
    this.requestRender();
  }

  private captureDragGroup(primary: PlacedNode): DragMember[] {
    if (!this.layout) return [];
    const ids =
      this.selectedNodeIds.has(primary.id) && this.selectedNodeIds.size > 1
        ? [...this.selectedNodeIds]
        : [primary.id];
    const placed = new Map(this.layout.nodes.map((node) => [node.id, node]));
    const members: DragMember[] = [];
    for (const id of ids) {
      const node = placed.get(id);
      if (!node) continue;
      members.push({
        id,
        startX: node.x,
        startY: node.y,
        startLayer: node.note.meta.layer,
      });
    }
    if (!members.some((member) => member.id === primary.id)) {
      members.push({
        id: primary.id,
        startX: primary.x,
        startY: primary.y,
        startLayer: primary.note.meta.layer,
      });
    }
    return members;
  }

  private beginMarquee(x: number, y: number, additive: boolean): void {
    this.clearMarquee();
    this.dragMode = "marquee-pending";
    this.marqueeStartTime = performance.now();
    this.marqueeStartX = x;
    this.marqueeStartY = y;
    this.marqueeCurrentX = x;
    this.marqueeCurrentY = y;
    this.marqueeAdditive = additive;
    this.dragStartX = x;
    this.dragStartY = y;
    this.dragGroup = [];
    this.hideTooltip();
    this.contextMenuBlockUntil = Date.now() + 1500;
    this.marqueeTimer = window.setTimeout(() => {
      this.marqueeTimer = null;
      if (this.dragMode !== "marquee-pending") return;
      this.activateMarquee();
    }, 450);
    this.startMarqueeAnimation();
    this.updateCursor();
    this.requestRender();
  }

  private startMarqueeAnimation(): void {
    if (this.marqueeRaf !== null) return;
    const frame = () => {
      this.marqueeRaf = null;
      if (this.destroyed) return;
      this.requestRender();
      if (this.dragMode === "marquee-pending") {
        this.marqueeRaf = window.requestAnimationFrame(frame);
      }
    };
    this.marqueeRaf = window.requestAnimationFrame(frame);
  }

  private activateMarquee(): void {
    if (this.dragMode !== "marquee-pending") return;
    if (this.marqueeTimer !== null) {
      window.clearTimeout(this.marqueeTimer);
      this.marqueeTimer = null;
    }
    this.dragMode = "marquee";
    this.marqueeCurrentX = this.mouseX;
    this.marqueeCurrentY = this.mouseY;
    this.updateMarqueePreview();
    this.updateCursor();
    this.requestRender();
  }

  private clearMarquee(): void {
    if (this.marqueeTimer !== null) {
      window.clearTimeout(this.marqueeTimer);
      this.marqueeTimer = null;
    }
    if (this.marqueeRaf !== null) {
      window.cancelAnimationFrame(this.marqueeRaf);
      this.marqueeRaf = null;
    }
    this.marqueePreview.clear();
    this.marqueeAdditive = false;
  }

  private marqueeRect(): [number, number, number, number] {
    return [
      Math.min(this.marqueeStartX, this.marqueeCurrentX),
      Math.min(this.marqueeStartY, this.marqueeCurrentY),
      Math.max(this.marqueeStartX, this.marqueeCurrentX),
      Math.max(this.marqueeStartY, this.marqueeCurrentY),
    ];
  }

  private nodesInMarquee(): Set<string> {
    const ids = new Set<string>();
    if (!this.layout || this.dragMode !== "marquee") return ids;
    const [left, top, right, bottom] = this.marqueeRect();
    for (const node of this.layout.nodes) {
      const p = this.worldToScreen(node.x, node.y);
      const radius = Math.max(3.2, node.radius * this.camera.scale) + 3;
      const nearestX = Math.max(left, Math.min(right, p.x));
      const nearestY = Math.max(top, Math.min(bottom, p.y));
      if ((p.x - nearestX) ** 2 + (p.y - nearestY) ** 2 <= radius * radius) {
        ids.add(node.id);
      }
    }
    return ids;
  }

  private updateMarqueePreview(): void {
    this.marqueePreview = this.nodesInMarquee();
    this.requestRender();
  }

  private finishMarquee(): void {
    const [left, top, right, bottom] = this.marqueeRect();
    const additive = this.marqueeAdditive;
    if (right - left < 4 && bottom - top < 4) {
      // A right long press without pulling the frame keeps the existing
      // selection. The additive Ctrl/Cmd gesture, however, is still a blank
      // left click when it never becomes a drag, so it clears the selection.
      this.clearMarquee();
      this.dragMode = "none";
      if (additive) this.resetCanvasSelection();
      this.requestRender();
      return;
    }
    const hits = this.nodesInMarquee();
    if (this.marqueeAdditive) {
      for (const id of hits) this.selectedNodeIds.add(id);
    } else {
      this.selectedNodeIds.clear();
      for (const id of hits) this.selectedNodeIds.add(id);
    }
    this.clearMarquee();
    this.dragMode = "none";
    this.requestRender();
  }

  private layerBandBounds(layer: Layer): [number, number] {
    const first = this.layout?.layerBounds[0] ?? WORLD_HEIGHT * 0.38;
    const second = this.layout?.layerBounds[1] ?? WORLD_HEIGHT * 0.68;
    if (layer === 1) return [0, first];
    if (layer === 2) return [first, second];
    return [second, WORLD_HEIGHT];
  }

  private nodeVisualLayer(node: PlacedNode): Layer {
    const p = this.worldToScreen(node.x, node.y);
    return this.layerAtScreenY(p.x, p.y);
  }

  private resolveGroupTargetLayer(
    group: DragMember[],
    primaryId: string | null,
  ): Layer {
    if (!this.layout || group.length === 0) return 1;
    const counts = new Map<Layer, number>([
      [1, 0],
      [2, 0],
      [3, 0],
    ]);
    const placed = new Map(this.layout.nodes.map((node) => [node.id, node]));
    let fallback: Layer = 1;
    for (const member of group) {
      const node = placed.get(member.id);
      if (!node) continue;
      const layer = this.nodeVisualLayer(node);
      counts.set(layer, (counts.get(layer) ?? 0) + 1);
      if (member.id === primaryId) fallback = layer;
    }
    if (primaryId === null) {
      const first = group[0] ? placed.get(group[0].id) : null;
      if (first) fallback = this.nodeVisualLayer(first);
    }
    let best = fallback;
    let bestCount = counts.get(best) ?? 0;
    for (const layer of [1, 2, 3] as Layer[]) {
      const count = counts.get(layer) ?? 0;
      if (count > bestCount) {
        best = layer;
        bestCount = count;
      }
    }
    return best;
  }

  private keepNodeInsideLayer(node: PlacedNode, layer: Layer): void {
    const [top, bottom] = this.layerBandBounds(layer);
    node.y = clamp(node.y, top + 34, bottom - 38);
  }

  private rememberNodePosition(node: PlacedNode, layer: Layer): void {
    const [top, bottom] = this.layerBandBounds(layer);
    const height = Math.max(40, bottom - top);
    this.plugin.setNodePosition(node.id, node.x, (node.y - top) / height);
  }

  /**
   * Applies the final multi-selection move. The layer chosen by the majority
   * of the selected notes is written to every selected note; notes that ended
   * up in a different band are nudged just inside the winning band so the
   * graph and the stored layer metadata agree.
   */
  private commitDraggedGroup(
    group: DragMember[],
    targetLayer: Layer,
  ): boolean {
    if (!this.layout || group.length === 0) return false;
    const placed = new Map(this.layout.nodes.map((node) => [node.id, node]));
    const changed: string[] = [];
    for (const member of group) {
      const node = placed.get(member.id);
      if (!node) continue;
      // Selected notes may already carry the winning layer metadata while a
      // drag left them visually in another band. Pull every selected note
      // into the winning band; single-note drags may still roam past the
      // top/bottom edges of their layer.
      if (
        group.length > 1 &&
        this.nodeVisualLayer(node) !== targetLayer
      ) {
        this.keepNodeInsideLayer(node, targetLayer);
      }
      if (node.note.meta.layer !== targetLayer) {
        changed.push(node.id);
      }
      this.rememberNodePosition(node, targetLayer);
    }
    if (changed.length === 0) {
      this.recomputeLayout(false);
      return false;
    }
    if (group.length === 1) {
      void this.plugin.changeLayerForNote(changed[0], targetLayer);
    } else {
      void this.plugin.changeLayersForNotes(changed, targetLayer);
    }
    return true;
  }

  private bindCanvasEvents(): void {
    const signal = this.controller.signal;
    // Window capture runs before Obsidian's document-level command handling,
    // so Ctrl+Z belongs to the HKN link history while the canvas is focused.
    window.addEventListener("keydown", (event) => this.onHistoryKeyDown(event), {
      capture: true,
      signal,
    });
    this.canvas.addEventListener("pointerdown", (event) => this.onPointerDown(event), { signal });
    this.canvas.addEventListener("pointermove", (event) => this.onPointerMove(event), { signal });
    this.canvas.addEventListener("pointerup", (event) => this.onPointerUp(event), { signal });
    this.canvas.addEventListener("pointercancel", () => this.cancelDrag(), { signal });
    this.canvas.addEventListener("pointerleave", () => {
      if (this.dragMode === "none") {
        this.hoveredId = null;
        this.hoveredDivider = null;
        this.hideTooltip();
        this.updateCursor();
        this.requestRender();
      }
    }, { signal });
    this.canvas.addEventListener("wheel", (event) => this.onWheel(event), {
      signal,
      passive: false,
    });
    this.canvas.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
    }, { signal });
    this.canvas.addEventListener("dblclick", (event) => {
      const p = this.eventPoint(event);
      if (!this.hitNode(p.x, p.y) && this.hitDivider(p.x, p.y) === null) {
        this.cameraUserAdjusted = true;
        this.fitView();
      }
    }, { signal });
  }

  private onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 && event.button !== 2) return;
    const p = this.eventPoint(event);
    this.mouseX = p.x;
    this.mouseY = p.y;
    const node = this.hitNode(p.x, p.y);
    const divider = this.hitDivider(p.x, p.y);
    // `dragMoved` is shared by node drags and empty-canvas pans. It must reset
    // for every new press; otherwise a pan or node drag leaves it true and a
    // later plain click on empty canvas is mistaken for a drag, so the node
    // selection is never cleared.
    this.dragMoved = false;
    this.canvas.focus({ preventScroll: true });

    if (event.button === 2) {
      event.preventDefault();
      if (node) {
        this.beginHold(node, p.x, p.y);
        this.canvas.setPointerCapture?.(event.pointerId);
      } else if (divider !== null) {
        this.dragMode = "divider";
        this.dividerIndex = divider;
        this.dragStartY = p.y;
        this.dividerGrabOffset = p.y - this.screenLayerBounds()[divider];
        this.contextMenuBlockUntil = Date.now() + 1500;
        this.canvas.setPointerCapture?.(event.pointerId);
        this.updateCursor();
        this.requestRender();
      } else {
        // Right-hold on empty canvas is the mouse-only marquee gesture.
        this.beginMarquee(p.x, p.y, false);
        this.canvas.setPointerCapture?.(event.pointerId);
      }
      return;
    }

    event.preventDefault();
    if (node) {
      if (event.ctrlKey || event.metaKey) {
        // Ctrl/Cmd+click mirrors a file manager's multi-select toggle. It
        // deliberately does not open the note.
        this.toggleNodeSelection(node.id);
        this.dragMode = "select";
        this.dragNodeId = node.id;
        this.dragStartX = p.x;
        this.dragStartY = p.y;
        this.dragMoved = false;
        this.hoveredId = node.id;
        this.hideTooltip();
        this.canvas.setPointerCapture?.(event.pointerId);
        this.updateCursor();
        this.requestRender();
        return;
      }

      const keepGroup =
        this.selectedNodeIds.has(node.id) && this.selectedNodeIds.size > 1;
      if (!keepGroup) {
        this.selectedNodeIds.clear();
        this.selectedNodeIds.add(node.id);
      }
      this.dragGroup = this.captureDragGroup(node);
      const world = this.screenToWorld(p.x, p.y);
      this.dragMode = "node-press";
      this.dragNodeId = node.id;
      this.dragStartX = p.x;
      this.dragStartY = p.y;
      this.dragMoved = false;
      this.dragTargetLayer = node.note.meta.layer;
      this.dragOffsetWorldX = node.x - world.x;
      this.dragOffsetWorldY = node.y - world.y;
      this.hoveredId = node.id;
      this.canvas.setPointerCapture?.(event.pointerId);
      this.updateCursor();
      this.requestRender();
    } else if (event.ctrlKey || event.metaKey) {
      // Ctrl/Cmd+left-hold on empty canvas is the additive marquee gesture.
      this.beginMarquee(p.x, p.y, true);
      this.canvas.setPointerCapture?.(event.pointerId);
    } else {
      this.dragMode = "pan";
      this.dragStartX = p.x;
      this.dragStartY = p.y;
      this.panStart = {
        x: p.x,
        y: p.y,
        panX: this.camera.panX,
        panY: this.camera.panY,
      };
      this.canvas.setPointerCapture?.(event.pointerId);
      this.hideTooltip();
      this.updateCursor();
    }
  }

  private beginHold(node: PlacedNode, x: number, y: number): void {
    this.clearHold();
    this.dragMode = "hold";
    this.dragNodeId = node.id;
    this.dragStartX = x;
    this.dragStartY = y;
    this.dragMoved = false;
    this.hold = {
      nodeId: node.id,
      startTime: performance.now(),
      screenX: x,
      screenY: y,
      pointerX: x,
      pointerY: y,
      moved: false,
      triggered: false,
      cancelled: false,
      targetId: null,
    };
    this.hoveredId = node.id;
    this.contextMenuBlockUntil = Date.now() + 1500;
    this.startHoldAnimation();
    this.holdTimer = window.setTimeout(() => {
      if (
        !this.hold ||
        this.hold.triggered ||
        this.hold.cancelled ||
        this.dragMode !== "hold"
      ) {
        return;
      }
      this.hold.triggered = true;
      // Stay in hold mode until the right button is released. The preview
      // arrow is drawn from this point on, and movement selects the target.
      const target = this.hitNode(this.hold.pointerX, this.hold.pointerY, 8);
      this.hold.targetId =
        target && target.id !== this.hold.nodeId ? target.id : null;
      this.hideTooltip();
      this.updateCursor();
      this.requestRender();
    }, 620);
  }

  private startHoldAnimation(): void {
    if (this.holdRaf !== null) return;
    const frame = () => {
      this.holdRaf = null;
      if (!this.hold || this.destroyed) return;
      this.requestRender();
      if (this.hold.triggered || this.hold.cancelled || this.dragMode !== "hold") return;
      this.holdRaf = window.requestAnimationFrame(frame);
    };
    this.holdRaf = window.requestAnimationFrame(frame);
  }

  private clearHold(): void {
    if (this.holdTimer !== null) window.clearTimeout(this.holdTimer);
    this.holdTimer = null;
    if (this.holdRaf !== null) window.cancelAnimationFrame(this.holdRaf);
    this.holdRaf = null;
    if (this.hold) {
      this.hold = null;
      this.requestRender();
    }
  }

  private onPointerMove(event: PointerEvent): void {
    const p = this.eventPoint(event);
    this.mouseX = p.x;
    this.mouseY = p.y;

    if (this.dragMode === "hold") {
      const hold = this.hold;
      if (!hold) return;
      hold.pointerX = p.x;
      hold.pointerY = p.y;
      if (Math.hypot(p.x - this.dragStartX, p.y - this.dragStartY) > 4) {
        hold.moved = true;
        this.hideTooltip();
      }
      if (hold.triggered) {
        const target = this.hitNode(p.x, p.y, 8);
        hold.targetId =
          target && target.id !== hold.nodeId ? target.id : null;
        // Keep the source note highlighted so the arrow origin remains clear,
        // while the dashed ring marks the prospective target under the cursor.
        this.hoveredId = hold.nodeId;
        this.updateCursor();
      }
      this.requestRender();
      return;
    }

    if (this.dragMode === "marquee-pending") {
      if (Math.hypot(p.x - this.dragStartX, p.y - this.dragStartY) <= 4) return;
      // Moving before the hold timer is also a clear marquee gesture.
      this.activateMarquee();
    }

    if ((this.dragMode as DragMode) === "marquee") {
      this.marqueeCurrentX = p.x;
      this.marqueeCurrentY = p.y;
      this.updateMarqueePreview();
      return;
    }

    if (this.dragMode === "select") return;

    if (this.dragMode === "divider" && this.dividerIndex !== null) {
      const worldY =
        (p.y - this.dividerGrabOffset - this.camera.panY) / this.camera.scale;
      const fraction = worldY / WORLD_HEIGHT;
      if (this.dividerIndex === 0) {
        this.bandRatios[0] = clamp(fraction, 0.12, 0.86 - this.bandRatios[1] - 0.12);
      } else {
        this.bandRatios[1] = clamp(
          fraction - this.bandRatios[0],
          0.12,
          0.88 - this.bandRatios[0],
        );
      }
      this.recomputeLayout(false);
      this.requestRender();
      return;
    }

    if (this.dragMode === "node-press" || this.dragMode === "node-drag") {
      if (Math.hypot(p.x - this.dragStartX, p.y - this.dragStartY) > 4) {
        this.dragMoved = true;
        this.dragMode = "node-drag";
        this.hideTooltip();
      }
      if (this.dragMode === "node-drag") {
        this.dragPointerX = p.x;
        this.dragPointerY = p.y;
        const world = this.screenToWorld(p.x, p.y);
        const primary = this.dragGroup.find(
          (entry) => entry.id === this.dragNodeId,
        );
        if (primary) {
          const targetX = world.x + this.dragOffsetWorldX;
          const targetY = world.y + this.dragOffsetWorldY;
          const dx = targetX - primary.startX;
          const dy = targetY - primary.startY;
          const placed = new Map(
            (this.layout?.nodes ?? []).map((node) => [node.id, node]),
          );
          for (const member of this.dragGroup) {
            const node = placed.get(member.id);
            if (!node) continue;
            // No lane or world-edge clamp: notes are free to move anywhere,
            // including into another network's starting interval.
            node.x = member.startX + dx;
            node.y = member.startY + dy;
          }
          this.dragTargetLayer = this.resolveGroupTargetLayer(
            this.dragGroup,
            this.dragNodeId,
          );
        }
        this.updateCursor();
        this.requestRender();
      }
      return;
    }

    if (this.dragMode === "pan") {
      // Ignore tiny pointer jitter until it becomes a real drag. Besides
      // matching the node/marquee threshold, this keeps a normal click on
      // empty canvas from nudging the camera and from losing its
      // "click to clear selection" meaning.
      if (!this.dragMoved) {
        if (Math.hypot(p.x - this.dragStartX, p.y - this.dragStartY) <= 4) {
          return;
        }
        this.dragMoved = true;
        this.cameraInitialized = true;
        this.cameraUserAdjusted = true;
      }
      this.camera.panX = this.panStart.panX + p.x - this.panStart.x;
      this.camera.panY = this.panStart.panY + p.y - this.panStart.y;
      this.requestRender();
      return;
    }

    const node = this.hitNode(p.x, p.y);
    const divider = this.hitDivider(p.x, p.y);
    const hoveredId = node?.id ?? null;
    if (hoveredId !== this.hoveredId || divider !== this.hoveredDivider) {
      this.hoveredId = hoveredId;
      this.hoveredDivider = divider;
      this.renderTooltip(node, p.x, p.y);
      this.updateCursor();
      this.requestRender();
    } else if (node) {
      this.positionTooltip(p.x, p.y);
    }
  }

  private onPointerUp(event: PointerEvent): void {
    const p = this.eventPoint(event);
    if (this.dragMode === "hold") {
      window.clearTimeout(this.holdTimer ?? undefined);
      this.holdTimer = null;
      const hold = this.hold;
      const triggered = hold?.triggered ?? false;
      const cancelled = hold?.cancelled ?? false;
      const nodeId = hold?.nodeId ?? null;
      const wasMoved = hold?.moved ?? false;
      let targetId = hold?.targetId ?? null;
      if (triggered) {
        const target = this.hitNode(p.x, p.y, 8);
        targetId = target && target.id !== nodeId ? target.id : null;
      }
      this.clearHold();
      this.dragMode = "none";
      this.dragNodeId = null;
      this.requestRender();
      if (triggered) {
        if (nodeId && targetId) {
          void this.plugin.insertLinkAtTop(nodeId, targetId);
        } else {
          new Notice("HKN：请在目标笔记光点上松开鼠标，已取消新建链接。");
        }
      } else if (!cancelled && !wasMoved && nodeId) {
        this.plugin.showNodeMenu(event, nodeId);
      }
      this.updateHoverAt(p.x, p.y);
      return;
    }

    if (this.dragMode === "marquee-pending") {
      const additive = this.marqueeAdditive;
      this.clearMarquee();
      this.dragMode = "none";
      // A Ctrl/Cmd+left click on empty canvas is still a blank click even
      // when the hold never grows into a marquee, so it clears the selection
      // just like an ordinary blank click.
      if (additive) this.resetCanvasSelection();
      this.updateHoverAt(p.x, p.y);
      this.updateCursor();
      this.requestRender();
      return;
    }

    if (this.dragMode === "marquee") {
      this.marqueeCurrentX = p.x;
      this.marqueeCurrentY = p.y;
      this.finishMarquee();
      this.updateHoverAt(p.x, p.y);
      this.updateCursor();
      this.requestRender();
      return;
    }

    if (this.dragMode === "select") {
      this.dragMode = "none";
      this.dragNodeId = null;
      this.updateHoverAt(p.x, p.y);
      this.updateCursor();
      this.requestRender();
      return;
    }

    if (this.dragMode === "divider") {
      this.dragMode = "none";
      this.dividerIndex = null;
      this.plugin.setBandRatios([...this.bandRatios] as [number, number]);
      this.updateHoverAt(p.x, p.y);
      this.requestRender();
      return;
    }

    if (this.dragMode === "node-press") {
      const nodeId = this.dragNodeId;
      this.dragMode = "none";
      this.dragNodeId = null;
      this.dragGroup = [];
      if (nodeId && !this.dragMoved) {
        void this.plugin.openNote(nodeId);
      }
      this.updateHoverAt(p.x, p.y);
      this.requestRender();
      return;
    }

    if (this.dragMode === "node-drag") {
      const group = this.dragGroup;
      const targetLayer =
        this.resolveGroupTargetLayer(group, this.dragNodeId) ||
        this.dragTargetLayer ||
        group[0]?.startLayer ||
        1;
      this.dragMode = "none";
      this.dragNodeId = null;
      this.dragTargetLayer = null;
      this.dragGroup = [];
      this.renderDirty = true;
      this.requestRender();

      const layerChanged = this.commitDraggedGroup(group, targetLayer);
      if (layerChanged) {
        // The layer metadata is still the old one until the async rebuild
        // finishes; showing its tooltip now would state the previous layer.
        this.hoveredId = null;
        this.hideTooltip();
        this.updateCursor();
        this.requestRender();
      } else {
        this.updateHoverAt(p.x, p.y);
      }
      return;
    }

    if (this.dragMode === "pan") {
      this.dragMode = "none";
      // A plain left click on empty canvas behaves like clicking the blank
      // area of a file manager: it clears the node selection and every
      // transient canvas interaction state. Persistent controls such as the
      // network shelf, search and layer filters are left untouched.
      if (!this.dragMoved) this.resetCanvasSelection();
      this.updateHoverAt(p.x, p.y);
      this.updateCursor();
    }
  }

  private resetCanvasSelection(): void {
    const hadTransientState =
      this.selectedNodeIds.size > 0 ||
      this.marqueePreview.size > 0 ||
      this.dragGroup.length > 0 ||
      this.hoveredId !== null ||
      this.hoveredDivider !== null ||
      !this.tooltip.hasClass("hkn-is-hidden");
    this.selectedNodeIds.clear();
    this.marqueePreview.clear();
    this.dragGroup = [];
    this.hoveredId = null;
    this.hoveredDivider = null;
    this.contextMenuBlockUntil = 0;
    this.hideTooltip();
    if (hadTransientState) {
      this.updateCursor();
      this.requestRender();
    }
  }

  private cancelDrag(): void {
    this.clearHold();
    this.clearMarquee();
    const wasNodeDrag = this.dragMode === "node-drag" || this.dragMode === "node-press";
    this.dragMode = "none";
    this.dragNodeId = null;
    this.dragTargetLayer = null;
    this.dragGroup = [];
    this.dividerIndex = null;
    if (wasNodeDrag) this.recomputeLayout(false);
    this.updateCursor();
    this.requestRender();
  }

  private onWheel(event: WheelEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const p = this.eventPoint(event);
    let delta = event.deltaY;
    if (event.deltaMode === 1) delta *= 16;
    else if (event.deltaMode === 2) delta *= 100;
    const factor = Math.exp(-delta * 0.0015);
    const before = this.screenToWorld(p.x, p.y);
    const nextScale = clamp(this.camera.scale * factor, 0.05, 3.5);
    if (nextScale === this.camera.scale) return;
    this.camera.scale = nextScale;
    this.camera.panX = p.x - before.x * nextScale;
    this.camera.panY = p.y - before.y * nextScale;
    this.cameraInitialized = true;
    this.cameraUserAdjusted = true;
    this.hoveredId = null;
    this.hoveredDivider = null;
    this.hideTooltip();
    this.updateHoverAt(p.x, p.y);
    this.requestRender();
  }

  private onHistoryKeyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    // Only take over undo when the graph canvas itself has focus. Editors,
    // search fields and the prompt modal keep their own native undo stacks.
    if (document.activeElement !== this.canvas) return;
    const key = event.key.toLowerCase();
    const redo = key === "y" || (key === "z" && event.shiftKey);
    if (key !== "z" && key !== "y") return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    if (redo) void this.plugin.redoLastLinkInsertion();
    else void this.plugin.undoLastLinkInsertion();
  }

  private updateHoverAt(x: number, y: number): void {
    const node = this.hitNode(x, y);
    const divider = this.hitDivider(x, y);
    this.hoveredId = node?.id ?? null;
    this.hoveredDivider = divider;
    this.renderTooltip(node, x, y);
    this.updateCursor();
    this.requestRender();
  }

  private updateCursor(): void {
    let cursor = "default";
    if (this.dragMode === "pan") cursor = "grabbing";
    else if (this.dragMode === "node-drag") cursor = "grabbing";
    else if (this.dragMode === "node-press") cursor = "pointer";
    else if (this.dragMode === "select") cursor = "pointer";
    else if (this.dragMode === "marquee-pending" || this.dragMode === "marquee") {
      cursor = "crosshair";
    } else if (this.dragMode === "hold") {
      cursor = this.hold?.triggered ? "crosshair" : "progress";
    } else if (this.dragMode === "divider") cursor = "ns-resize";
    else if (this.hoveredDivider !== null) cursor = "ns-resize";
    else if (this.hoveredId) cursor = "pointer";
    else cursor = "grab";
    if (cursor !== this.cursor) {
      this.cursor = cursor;
      this.canvas.style.cursor = cursor;
    }
  }

  private renderTooltip(node: PlacedNode | null, x: number, y: number): void {
    if (!node) {
      this.hideTooltip();
      return;
    }
    const layer = node.note.meta.layer;
    const accent = accentForGroup(
      this.groups.find((group) => group.id === node.groupId)?.letter ?? "A",
    );
    this.tooltip.empty();
    const title = this.tooltip.createDiv({ cls: "hkn-tooltip-title" });
    const dot = title.createSpan({ cls: "hkn-tooltip-dot" });
    dot.style.setProperty("--hkn-accent", accent);
    title.createSpan({ text: node.note.name });
    this.tooltip.createDiv({
      cls: "hkn-tooltip-meta",
      text: `${LAYER_NAMES[layer]} · ${node.degree} 条连接${node.note.isCopy ? " · 存档副本" : ""}`,
    });
    this.tooltip.createDiv({
      cls: "hkn-tooltip-path",
      text: node.note.path,
    });
    const selected = this.selectedNodeIds.size;
    this.tooltip.createDiv({
      cls: "hkn-tooltip-hint",
      text:
        selected > 1 && this.selectedNodeIds.has(node.id)
          ? `已选 ${selected} 篇 · 拖动任一选中光点可整体移动 / 换层 · Ctrl+点击可取消选择`
          : "单击打开 · 拖动调整位置/换层 · Ctrl+点击多选 · 右键长按后拖向目标笔记并松开以建链接",
    });
    this.tooltip.removeClass("hkn-is-hidden");
    this.positionTooltip(x, y);
  }

  private positionTooltip(x: number, y: number): void {
    if (this.tooltip.hasClass("hkn-is-hidden")) return;
    const padding = 14;
    const rect = this.tooltip.getBoundingClientRect();
    let left = x + padding;
    let top = y + padding;
    if (left + rect.width > this.width - 8) left = x - rect.width - padding;
    if (top + rect.height > this.height - 8) top = y - rect.height - padding;
    this.tooltip.style.left = `${Math.max(8, left)}px`;
    this.tooltip.style.top = `${Math.max(8, top)}px`;
  }

  private hideTooltip(): void {
    if (!this.tooltip.hasClass("hkn-is-hidden")) this.tooltip.addClass("hkn-is-hidden");
  }

  private updateEmptyState(): void {
    if (!this.layout) {
      this.emptyEl.removeClass("hkn-is-hidden");
      this.emptyEl.setText("正在读取知识网络…");
      return;
    }
    if (this.layout.nodes.length === 0) {
      this.emptyEl.removeClass("hkn-is-hidden");
      if (this.groups.length === 0) {
        this.emptyEl.setText("仓库中还没有可显示的 Markdown 笔记。");
      } else {
        this.emptyEl.setText("没有勾选任何知识网络，请在右侧书架中勾选。");
      }
    } else {
      this.emptyEl.addClass("hkn-is-hidden");
    }
  }

  /**
   * Used only by hover rendering; keeps the last cursor anchored if the DOM
   * tooltip needs repositioning after a resize.
   */
  getHoveredNode(): PlacedNode | null {
    if (!this.hoveredId || !this.layout) return null;
    return this.layout.nodes.find((node) => node.id === this.hoveredId) ?? null;
  }
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function rectsOverlap(a: Rect, b: Rect, padding = 0): boolean {
  return (
    a.x - padding < b.x + b.width &&
    a.x + a.width + padding > b.x &&
    a.y - padding < b.y + b.height &&
    a.y + a.height + padding > b.y
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function withAlpha(hex: string, alpha: number): string {
  let value = hex.replace("#", "");
  if (value.length === 3) {
    value = value
      .split("")
      .map((char) => `${char}${char}`)
      .join("");
  }
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1)})`;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
}
