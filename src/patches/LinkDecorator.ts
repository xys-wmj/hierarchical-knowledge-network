import { App, MarkdownView, TFile, WorkspaceLeaf } from "obsidian";
import type HKNPlugin from "../main";
import { NoteInfo } from "../core/types";

interface BacklinkRowInternals {
  file?: TFile;
  el?: HTMLElement;
}

interface BacklinkDomInternals {
  el?: HTMLElement;
  vChildren?: {
    children?: BacklinkRowInternals[];
  };
}

interface BacklinkComponentInternals {
  file?: TFile | null;
  backlinkDom?: BacklinkDomInternals;
}

interface ViewWithBacklinks {
  file?: TFile | null;
  containerEl?: HTMLElement;
  backlinks?: BacklinkComponentInternals;
  backlink?: BacklinkComponentInternals;
}

interface LeafSource {
  container: HTMLElement;
  path: string;
}

/**
 * Applies the two document-level consequences of the layer model:
 *
 * 1. Rendered links whose target lives in the bottom layer become plain text.
 * 2. The linked-mentions list of an upper/middle note omits links originating
 *    from bottom-layer notes.
 * 3. Clicks on links to a "blocked" archived note are redirected to its
 *    generated remember/subconscious copy.
 *
 * Obsidian's backlink view keeps the backing TFile only in its internal
 * virtual-list children, so we read those rows when available and fall back to
 * conservative title matching for embedded/older layouts.
 */
export class LinkDecorator {
  private observer: MutationObserver | null = null;
  private timer: number | null = null;
  private controller = new AbortController();
  private running = false;
  private destroyed = false;

  constructor(
    private app: App,
    private plugin: HKNPlugin,
  ) {}

  start(): void {
    document.addEventListener("click", (event) => this.onClick(event), {
      capture: true,
      signal: this.controller.signal,
    });
    this.observer = new MutationObserver(() => this.schedule());
    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
    this.schedule();
    window.setTimeout(() => this.schedule(), 1200);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.observer?.disconnect();
    this.observer = null;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    this.controller.abort();
    for (const el of document.querySelectorAll<HTMLElement>(".hkn-link-to-bottom")) {
      el.classList.remove("hkn-link-to-bottom");
    }
    for (const el of document.querySelectorAll<HTMLElement>(".hkn-backlink-hidden")) {
      el.classList.remove("hkn-backlink-hidden");
    }
    for (const el of document.querySelectorAll<HTMLElement>(".hkn-meta-line-hidden")) {
      el.classList.remove("hkn-meta-line-hidden");
    }
    for (const el of document.querySelectorAll<HTMLElement>(".hkn-file-hidden")) {
      el.classList.remove("hkn-file-hidden");
    }
    for (const el of document.querySelectorAll<HTMLElement>(".hkn-archive-hidden")) {
      el.classList.remove("hkn-archive-hidden");
    }
  }

  schedule(): void {
    if (this.destroyed) return;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.decorate();
    }, 80);
  }

  private decorate(): void {
    if (this.destroyed || this.running) return;
    this.running = true;
    try {
      const sources = this.getMarkdownSources();
      this.decorateReadingLinks(sources);
      this.decorateLivePreviewLinks(sources);
      this.decorateBacklinks();
      this.decorateExplorer();
    } catch (error) {
      console.error("HKN: link decoration failed", error);
    } finally {
      this.running = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Link colors

  private decorateReadingLinks(sources: LeafSource[]): void {
    const anchors = document.querySelectorAll<HTMLAnchorElement>(
      "a.internal-link[data-href]",
    );
    for (const anchor of anchors) {
      if (!this.isRenderedNoteElement(anchor)) continue;
      const href = anchor.getAttribute("data-href");
      if (!href) {
        anchor.classList.remove("hkn-link-to-bottom");
        continue;
      }
      const sourcePath = this.sourcePathForEl(anchor, sources);
      const target = this.resolveLinkTarget(href, sourcePath);
      const layer = target ? this.plugin.getLayerForPath(target.path) : null;
      anchor.classList.toggle("hkn-link-to-bottom", layer === 3);
    }
  }

  private decorateLivePreviewLinks(sources: LeafSource[]): void {
    const spans = document.querySelectorAll<HTMLElement>(
      ".markdown-source-view.is-live-preview .cm-hmd-internal-link",
    );
    for (const span of spans) {
      if (!this.isRenderedNoteElement(span)) continue;
      const sourcePath = this.sourcePathForEl(span, sources);
      const text = this.linktextFromRenderedSpan(span.textContent ?? "");
      if (!text) {
        span.classList.remove("hkn-link-to-bottom");
        continue;
      }
      const target = this.resolveLinkTarget(text, sourcePath);
      const layer = target ? this.plugin.getLayerForPath(target.path) : null;
      span.classList.toggle("hkn-link-to-bottom", layer === 3);
    }
  }

  private isRenderedNoteElement(el: HTMLElement): boolean {
    const container = el.closest<HTMLElement>(
      ".markdown-preview-view, .markdown-reading-view, .markdown-embed, .hover-popover, .popover, .markdown-source-view",
    );
    if (!container) return false;
    if (container.classList.contains("markdown-source-view")) {
      return container.classList.contains("is-live-preview");
    }
    return true;
  }

  private getMarkdownSources(): LeafSource[] {
    const sources: LeafSource[] = [];
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.file && view.containerEl) {
        sources.push({ container: view.containerEl, path: view.file.path });
      }
    }
    return sources;
  }

  private sourcePathForEl(el: HTMLElement, sources: LeafSource[]): string {
    for (const source of sources) {
      if (source.container.contains(el)) return source.path;
    }
    return this.app.workspace.getActiveFile()?.path ?? "";
  }

  private linktextFromRenderedSpan(text: string): string {
    let clean = text.trim();
    clean = clean.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
    clean = clean.split("|")[0];
    clean = clean.split("#")[0];
    return clean.trim();
  }

  private resolveLinkTarget(linktext: string, sourcePath: string): TFile | null {
    let clean = linktext.trim();
    clean = clean.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
    clean = clean.split("|")[0];
    const hashIndex = clean.indexOf("#");
    if (hashIndex === 0) return null;
    if (hashIndex > 0) clean = clean.slice(0, hashIndex);
    clean = clean.trim();
    if (!clean) return null;
    const target = this.app.metadataCache.getFirstLinkpathDest(clean, sourcePath);
    return target instanceof TFile ? target : null;
  }

  // ---------------------------------------------------------------------------
  // File explorer

  /**
   * Bottom-layer notes stay at their original path when "block" is enabled,
   * so a stylesheet rule for subconscious/ alone cannot hide them. Mark the
   * explorer rows from the live model instead; rows are unmarked again as soon
   * as a note leaves layer 3 (dragging it up, changing metadata, etc.).
   */
  private decorateExplorer(): void {
    const handledRows = new Set<HTMLElement>();
    const handledWrappers = new Set<HTMLElement>();
    const rows = document.querySelectorAll<HTMLElement>(
      ".nav-file-title[data-path], .nav-file[data-path] > .nav-file-title",
    );
    for (const row of rows) {
      const path =
        row.getAttribute("data-path") ??
        row.closest<HTMLElement>(".nav-file[data-path]")?.getAttribute("data-path") ??
        "";
      if (!path) continue;
      const layer = this.plugin.getLayerForPath(path);
      const hide = layer === 3;
      row.classList.toggle("hkn-file-hidden", hide);
      const wrapper = row.closest<HTMLElement>(".nav-file");
      if (wrapper) {
        wrapper.classList.toggle("hkn-file-hidden", hide);
        handledWrappers.add(wrapper);
      }
      row.setAttribute("data-hkn-explorer-managed", "1");
      handledRows.add(row);
    }
    for (const stale of document.querySelectorAll<HTMLElement>(".hkn-file-hidden")) {
      if (!handledRows.has(stale) && !handledWrappers.has(stale)) {
        stale.classList.remove("hkn-file-hidden");
      }
    }

    // CSS cannot select an ancestor without :has, so mark the tree-item
    // wrappers of the hidden archive entries directly.
    const handledArchive = new Set<HTMLElement>();
    const archiveTitles = document.querySelectorAll<HTMLElement>(
      '.nav-folder-title[data-path="subconscious"], .nav-folder-title[data-path^="subconscious/"], .nav-file-title[data-path^="subconscious/"]',
    );
    for (const title of archiveTitles) {
      const wrapper = title.closest<HTMLElement>(".nav-folder, .nav-file");
      if (!wrapper) continue;
      wrapper.classList.add("hkn-archive-hidden");
      handledArchive.add(wrapper);
    }
    for (const stale of document.querySelectorAll<HTMLElement>(".hkn-archive-hidden")) {
      if (!handledArchive.has(stale)) stale.classList.remove("hkn-archive-hidden");
    }
  }

  // ---------------------------------------------------------------------------
  // Backlinks

  private decorateBacklinks(): void {
    const model = this.plugin.model;
    if (!model) return;

    const handled = new Set<HTMLElement>();
    const sourceMap = this.buildBacklinkSourceMap();

    this.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
      const view = leaf.view as unknown as ViewWithBacklinks;
      const component = view.backlinks ?? view.backlink;
      if (!component?.backlinkDom) return;
      const targetFile = component.file ?? view.file;
      if (!(targetFile instanceof TFile)) return;
      const targetLayer = this.plugin.getLayerForPath(targetFile.path);
      if (targetLayer === null || targetLayer === 3) {
        this.markBacklinkRows(component.backlinkDom, false, handled);
        return;
      }
      const rows = component.backlinkDom.vChildren?.children;
      if (Array.isArray(rows)) {
        for (const row of rows) {
          const el = row.el;
          if (!(el instanceof HTMLElement)) continue;
          const sourceLayer = row.file
            ? this.plugin.getLayerForPath(row.file.path)
            : null;
          const hide = sourceLayer === 3;
          el.classList.toggle("hkn-backlink-hidden", hide);
          el.setAttribute("data-hkn-backlink-managed", "1");
          handled.add(el);
        }
      }
    });

    this.decorateBacklinksFallback(sourceMap, handled);

    for (const stale of document.querySelectorAll<HTMLElement>(".hkn-backlink-hidden")) {
      if (!handled.has(stale)) stale.classList.remove("hkn-backlink-hidden");
    }
  }

  private markBacklinkRows(
    dom: BacklinkDomInternals,
    hide: boolean,
    handled: Set<HTMLElement>,
  ): void {
    const rows = dom.vChildren?.children;
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      const el = row.el;
      if (!(el instanceof HTMLElement)) continue;
      el.classList.toggle("hkn-backlink-hidden", hide);
      el.setAttribute("data-hkn-backlink-managed", "1");
      handled.add(el);
    }
  }

  private buildBacklinkSourceMap(): Map<string, Set<string>> {
    const map = new Map<string, Set<string>>();
    if (!this.plugin.model) return map;
    for (const link of this.plugin.model.links) {
      let sources = map.get(link.target);
      if (!sources) {
        sources = new Set();
        map.set(link.target, sources);
      }
      sources.add(link.source);
    }
    return map;
  }

  /**
   * Embedded backlinks or an Obsidian internals change can leave rows without
   * an accessible TFile. In that case only hide a row when every candidate
   * note with that display title is a bottom-layer source, so we never risk
   * hiding a visible note that happens to share a basename.
   */
  private decorateBacklinksFallback(
    sourceMap: Map<string, Set<string>>,
    handled: Set<HTMLElement>,
  ): void {
    const model = this.plugin.model;
    if (!model) return;
    for (const pane of document.querySelectorAll<HTMLElement>(".backlink-pane")) {
      const targetFile = this.findFileForElement(pane);
      if (!(targetFile instanceof TFile)) continue;
      const targetLayer = this.plugin.getLayerForPath(targetFile.path);
      if (targetLayer === null) continue;
      const linkedContainers = pane.querySelectorAll<HTMLElement>(
        ".search-result-container",
      );
      const linkedContainer = linkedContainers[0];
      if (!linkedContainer) continue;
      const sources = sourceMap.get(targetFile.path);
      if (!sources || sources.size === 0) continue;

      const rows = linkedContainer.querySelectorAll<HTMLElement>(
        ".search-result",
      );
      for (const row of rows) {
        if (handled.has(row)) continue;
        const titleEl = row.querySelector<HTMLElement>(
          ".search-result-file-title .tree-item-inner, .tree-item-inner",
        );
        const title = titleEl?.textContent?.trim() ?? "";
        if (!title) continue;
        const candidates: NoteInfo[] = [];
        for (const path of sources) {
          const note = model.notes.get(path);
          if (note && this.titleMatchesNote(title, note)) candidates.push(note);
        }
        const hide =
          targetLayer <= 2 &&
          candidates.length > 0 &&
          candidates.every((note) => note.meta.layer === 3);
        row.classList.toggle("hkn-backlink-hidden", hide);
        row.setAttribute("data-hkn-backlink-managed", "1");
        handled.add(row);
      }
    }
  }

  private titleMatchesNote(title: string, note: NoteInfo): boolean {
    const withoutExt = note.path.replace(/\.md$/i, "");
    return (
      title === note.name ||
      title === note.path ||
      title === withoutExt ||
      title.endsWith(`/${note.name}`) ||
      title.endsWith(`/${withoutExt}`) ||
      withoutExt.endsWith(`/${title}`)
    );
  }

  private findFileForElement(el: HTMLElement): TFile | null {
    let found: TFile | null = null;
    this.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
      if (found) return;
      const view = leaf.view as unknown as ViewWithBacklinks;
      if (view.containerEl?.contains(el) && view.file instanceof TFile) {
        found = view.file;
      }
    });
    return found;
  }

  // ---------------------------------------------------------------------------
  // Blocked-link redirection

  private onClick(event: MouseEvent): void {
    if (event.defaultPrevented || event.button !== 0) return;
    const targetEl = event.target as HTMLElement | null;
    if (!targetEl) return;

    const anchor = targetEl.closest<HTMLAnchorElement>(
      "a.internal-link[data-href]",
    );
    const span = anchor
      ? null
      : targetEl.closest<HTMLElement>(
          ".markdown-source-view.is-live-preview .cm-hmd-internal-link",
        );
    const el = anchor ?? span;
    if (!el || !this.isRenderedNoteElement(el)) return;

    const sources = this.getMarkdownSources();
    const sourcePath = this.sourcePathForEl(el, sources);
    let linktext: string | null = null;
    if (anchor) {
      linktext = anchor.getAttribute("data-href");
    } else if (span) {
      linktext = this.linktextFromRenderedSpan(span.textContent ?? "");
    }
    if (!linktext) return;
    const targetFile = this.resolveLinkTarget(linktext, sourcePath);
    if (!targetFile) return;
    const copyPath = this.plugin.getRedirectCopyPath(targetFile.path);
    if (!copyPath) return;
    const copyFile = this.app.vault.getAbstractFileByPath(copyPath);
    if (!(copyFile instanceof TFile)) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    const subpath = this.subpathFromLink(linktext);
    const newLeafMode = event.ctrlKey || event.metaKey
      ? event.altKey
        ? "split"
        : "tab"
      : false;
    const leaf = this.app.workspace.getLeaf(newLeafMode);
    void leaf.openFile(copyFile, subpath ? { eState: { subpath } } : undefined);
  }

  private subpathFromLink(linktext: string): string | null {
    const clean = linktext.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
    const hashIndex = clean.indexOf("#");
    if (hashIndex < 0) return null;
    const subpath = clean.slice(hashIndex).split("|")[0].trim();
    return subpath.length > 1 ? subpath : null;
  }
}
