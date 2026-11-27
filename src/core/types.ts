export type Layer = 1 | 2 | 3;

export type LayerFilter = "all" | "hide-bottom" | "top-only";

export interface NoteMeta {
  layer: Layer;
  /** Remove the original note after its archive copy has been written. */
  deleteOriginal: boolean;
  /** Resolve links to the archive copy instead of the original note. */
  block: boolean;
  /** Periodically copy edits from the original to its archive copy. */
  sync: boolean;
}

export interface NoteInfo {
  path: string;
  name: string;
  mtime: number;
  size: number;
  meta: NoteMeta;
  /** True when this graph note is a generated copy whose original is gone. */
  isCopy: boolean;
  sourcePath?: string;
}

export interface GraphLink {
  source: string;
  target: string;
  count: number;
}

export interface BaseNetwork {
  id: string;
  seed: string;
  letter: string;
  name: string;
  nodes: string[];
  links: GraphLink[];
  linkCount: number;
}

export interface DisplayGroup {
  id: string;
  baseId: string;
  seed: string;
  letter: string;
  fragmentIndex: number;
  prefix: string;
  /** The editable, un-prefixed network name. */
  baseName: string;
  /** The complete name shown in the UI. */
  name: string;
  nodes: string[];
  links: GraphLink[];
  linkCount: number;
}

export interface GraphSnapshot {
  notes: Map<string, NoteInfo>;
  links: GraphLink[];
  networks: BaseNetwork[];
  generatedCopies: Map<string, string>;
  revision: number;
  builtAt: number;
}

/**
 * Manual graph position.
 *
 * Version 2 stores an absolute world X so a note can be dragged anywhere,
 * including outside its original network lane. `y` stays normalized inside
 * the note's layer band, so moving a divider or changing a band ratio keeps
 * the note at the same relative height.
 *
 * Legacy entries (no `v`) stored a lane-relative normalized X. They are still
 * read and are upgraded the first time the graph lays them out.
 */
export interface NodePosition {
  x: number;
  y: number;
  v?: 2;
}

export interface HKNSettings {
  componentNames: Record<string, string>;
  generatedCopies: Record<string, string>;
  bandRatios: [number, number];
  layerFilter: LayerFilter;
  autoInjectMetadata: boolean;
  syncIntervalSeconds: number;
  useTrashForDelete: boolean;
  shelfOpen: boolean;
  /** Multiplier for graph node radius. */
  nodeScale: number;
  /** Screen-space label font size at roughly 100% zoom. */
  labelFontSize: number;
  /** Manually dragged node positions, keyed by note path. */
  nodePositions: Record<string, NodePosition>;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Camera {
  scale: number;
  panX: number;
  panY: number;
}

export interface PlacedNode {
  id: string;
  note: NoteInfo;
  x: number;
  y: number;
  radius: number;
  degree: number;
  groupId: string;
  accent: string;
  label: string;
}

export interface PlacedLink {
  source: PlacedNode;
  target: PlacedNode;
  count: number;
  accent: string;
  /** Slight curve offset so reciprocal links stay distinguishable. */
  bend: number;
}

export interface LayoutResult {
  nodes: PlacedNode[];
  links: PlacedLink[];
  bounds: Rect;
  layerBounds: [number, number];
  visibleNodeIds: Set<string>;
}

export const LAYER_NAMES: Record<Layer, string> = {
  1: "上层",
  2: "中层",
  3: "下层",
};

export const LAYER_LABELS: Record<Layer, string> = {
  1: "TOP",
  2: "REMEMBER",
  3: "SUBCONSCIOUS",
};

export const STORE_DIRS = {
  2: "remember",
  3: "subconscious",
} as const;

export const DEFAULT_NOTE_META: NoteMeta = {
  layer: 1,
  deleteOriginal: false,
  block: true,
  sync: false,
};

export const DEFAULT_SETTINGS: HKNSettings = {
  componentNames: {},
  generatedCopies: {},
  bandRatios: [0.38, 0.3],
  layerFilter: "all",
  autoInjectMetadata: true,
  syncIntervalSeconds: 30,
  useTrashForDelete: true,
  shelfOpen: false,
  nodeScale: 1.7,
  labelFontSize: 14,
  nodePositions: {},
};

export const LAYER_FILTERS: Array<{
  id: LayerFilter;
  label: string;
  hint: string;
  maxLayer: Layer;
}> = [
  { id: "all", label: "全部", hint: "显示三个层级", maxLayer: 3 },
  { id: "hide-bottom", label: "隐藏下层", hint: "隐藏 subconscious 层并重新连通", maxLayer: 2 },
  { id: "top-only", label: "仅上层", hint: "隐藏中层和下层并重新连通", maxLayer: 1 },
];
