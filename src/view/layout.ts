import {
  DisplayGroup,
  GraphLink,
  GraphSnapshot,
  Layer,
  LayoutResult,
  NodePosition,
  NoteInfo,
  PlacedLink,
  PlacedNode,
  Rect,
} from "../core/types";
import { accentForGroup } from "../core/graph";

export const WORLD_HEIGHT = 1000;
const LANE_GAP = 96;
const INNER_PAD_X = 62;
const MIN_LANE_WIDTH = 132;
// The starting interval of a network grows with its note count. Keeping the
// width close to a multiple of the actual content prevents a single-note
// network from reserving as much room as a dense one while still giving a
// crowded network extra breathing space. These are layout hints only: after
// the first arrangement the user may drag notes anywhere.
const LANE_WIDTH_STEP = 48;
const NODE_MIN_SPACING = 52;
const LANE_EDGE_PADDING = 84;

function hashString(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function jitterFor(value: string, spread: number): number {
  const h = hashString(value);
  const n = ((h % 2001) / 1000 - 1) * spread;
  return n;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

interface CondensedRanks {
  rankByNode: Map<string, number>;
  rootIndexByNode: Map<string, number>;
}

function tarjan(
  nodeIds: string[],
  outgoing: Map<string, Set<string>>,
): { componentOf: Map<string, number>; components: string[][] } {
  let index = 0;
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const componentOf = new Map<string, number>();
  const components: string[][] = [];

  const visit = (v: string): void => {
    indices.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    for (const w of outgoing.get(v) ?? []) {
      if (!indices.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, indices.get(w)!));
      }
    }

    if (low.get(v) === indices.get(v)) {
      const component: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        componentOf.set(w, components.length);
        component.push(w);
      } while (w !== v);
      components.push(component.sort((a, b) => a.localeCompare(b)));
    }
  };

  for (const id of nodeIds) {
    if (!indices.has(id)) visit(id);
  }
  return { componentOf, components };
}

function condensedRanks(nodeIds: string[], links: GraphLink[]): CondensedRanks {
  const outgoing = new Map<string, Set<string>>();
  for (const id of nodeIds) outgoing.set(id, new Set());
  for (const link of links) {
    if (outgoing.has(link.source) && outgoing.has(link.target)) {
      outgoing.get(link.source)!.add(link.target);
    }
  }

  const { componentOf, components } = tarjan(nodeIds, outgoing);
  const compOut = new Map<number, Set<number>>();
  const compIn = new Map<number, Set<number>>();
  for (let i = 0; i < components.length; i++) {
    compOut.set(i, new Set());
    compIn.set(i, new Set());
  }
  for (const link of links) {
    const a = componentOf.get(link.source);
    const b = componentOf.get(link.target);
    if (a === undefined || b === undefined || a === b) continue;
    compOut.get(a)!.add(b);
    compIn.get(b)!.add(a);
  }

  const indegree = new Map<number, number>();
  const queue: number[] = [];
  for (let i = 0; i < components.length; i++) {
    indegree.set(i, compIn.get(i)!.size);
    if (compIn.get(i)!.size === 0) queue.push(i);
  }
  queue.sort((a, b) => (components[a][0] ?? "").localeCompare(components[b][0] ?? ""));

  const rank = new Map<number, number>();
  for (let i = 0; i < components.length; i++) rank.set(i, 0);
  const order: number[] = [];
  while (queue.length) {
    const current = queue.shift()!;
    order.push(current);
    for (const next of [...compOut.get(current)!].sort((a, b) => a - b)) {
      rank.set(next, Math.max(rank.get(next) ?? 0, (rank.get(current) ?? 0) + 1));
      const remaining = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }
  const roots = components
    .map((nodes, index) => ({ index, root: nodes[0] ?? "" }))
    .filter(({ index }) => compIn.get(index)!.size === 0)
    .sort((a, b) => a.root.localeCompare(b.root));
  const rootIndex = new Map<number, number>();
  roots.forEach((entry, i) => rootIndex.set(entry.index, i));

  const rankByNode = new Map<string, number>();
  const rootIndexByNode = new Map<string, number>();
  components.forEach((nodes, compIndex) => {
    for (const node of nodes) {
      rankByNode.set(node, Math.min(rank.get(compIndex) ?? 0, 30));
      rootIndexByNode.set(node, rootIndex.get(compIndex) ?? compsFallbackRoot(compIndex, roots.length));
    }
  });
  return { rankByNode, rootIndexByNode };
}

function compsFallbackRoot(index: number, rootCount: number): number {
  return rootCount + index;
}

interface LaneLayout {
  positions: Map<string, { x: number; y: number; xNorm: number; yNorm: number }>;
  width: number;
  accent: string;
}

function estimateLaneWidth(nodeCount: number, maxNodesInLayer: number): number {
  return Math.max(
    MIN_LANE_WIDTH,
    MIN_LANE_WIDTH + Math.max(0, nodeCount - 1) * LANE_WIDTH_STEP,
    maxNodesInLayer * NODE_MIN_SPACING + LANE_EDGE_PADDING,
  );
}

function layoutLane(
  group: DisplayGroup,
  nodeLayers: Map<string, Layer>,
  layerBounds: [number, number],
  nodePositions: Record<string, NodePosition>,
  laneX: number,
  width: number,
): LaneLayout {
  const nodeIds = group.nodes;
  const nodesByLayer = new Map<Layer, string[]>([
    [1, []],
    [2, []],
    [3, []],
  ]);
  for (const id of nodeIds) {
    const layer = nodeLayers.get(id) ?? 1;
    nodesByLayer.get(layer)?.push(id);
  }

  const degree = new Map<string, number>();
  for (const id of nodeIds) degree.set(id, 0);
  for (const link of group.links) {
    degree.set(link.source, (degree.get(link.source) ?? 0) + 1);
    degree.set(link.target, (degree.get(link.target) ?? 0) + 1);
  }

  const ranks = condensedRanks(nodeIds, group.links);
  const neighborMap = new Map<string, string[]>();
  for (const id of nodeIds) neighborMap.set(id, []);
  for (const link of group.links) {
    neighborMap.get(link.source)?.push(link.target);
    neighborMap.get(link.target)?.push(link.source);
  }

  // Initial horizontal order in every layer. Sorting by condensation depth
  // first keeps source-side notes together; hash jitter breaks visual grids.
  const orders = new Map<Layer, string[]>();
  for (const layer of [1, 2, 3] as Layer[]) {
    const ids = [...(nodesByLayer.get(layer) ?? [])].sort((a, b) => {
      const rankDiff = (ranks.rankByNode.get(a) ?? 0) - (ranks.rankByNode.get(b) ?? 0);
      if (rankDiff !== 0) return rankDiff;
      const rootDiff =
        (ranks.rootIndexByNode.get(a) ?? 0) - (ranks.rootIndexByNode.get(b) ?? 0);
      if (rootDiff !== 0) return rootDiff;
      return a.localeCompare(b);
    });
    orders.set(layer, ids);
  }

  // A few barycentric sweeps align connected notes vertically without making
  // the layout look like a rigid grid.
  for (let iteration = 0; iteration < 8; iteration++) {
    const positions = new Map<string, number>();
    for (const layer of [1, 2, 3] as Layer[]) {
      const ids = orders.get(layer) ?? [];
      ids.forEach((id, index) => {
        positions.set(id, ids.length <= 1 ? 0.5 : (index + 0.5) / ids.length);
      });
    }

    for (const layer of iteration % 2 === 0 ? ([1, 2, 3] as Layer[]) : ([3, 2, 1] as Layer[])) {
      const ids = orders.get(layer) ?? [];
      if (ids.length <= 1) continue;
      const barycenter = new Map<string, number>();
      for (const id of ids) {
        const neighbors = neighborMap.get(id) ?? [];
        if (neighbors.length === 0) {
          barycenter.set(id, positions.get(id) ?? 0.5);
          continue;
        }
        let total = 0;
        let weight = 0;
        for (const other of neighbors) {
          if (!positions.has(other)) continue;
          const isSameLayer = nodesByLayer.get(layer)?.includes(other);
          total += (positions.get(other) ?? 0.5) * (isSameLayer ? 0.35 : 1);
          weight += isSameLayer ? 0.35 : 1;
        }
        barycenter.set(id, weight > 0 ? total / weight : positions.get(id) ?? 0.5);
      }
      ids.sort((a, b) => {
        const diff = (barycenter.get(a) ?? 0.5) - (barycenter.get(b) ?? 0.5);
        if (Math.abs(diff) > 0.0001) return diff;
        return hashString(a) - hashString(b);
      });
      orders.set(layer, ids);
    }
  }

  const positions = new Map<string, { x: number; y: number; xNorm: number; yNorm: number }>();
  for (const layer of [1, 2, 3] as Layer[]) {
    const ids = orders.get(layer) ?? [];
    if (ids.length === 0) continue;
    const count = ids.length;
    const [boundary1, boundary2] = layerBounds;
    const bandTop = layer === 1 ? 0 : layer === 2 ? boundary1 : boundary2;
    const bandBottom = layer === 1 ? boundary1 : layer === 2 ? boundary2 : WORLD_HEIGHT;
    const bandHeight = Math.max(40, bandBottom - bandTop);
    const rankValues = ids.map((id) => ranks.rankByNode.get(id) ?? 0);
    const minRank = Math.min(...rankValues);
    const maxRank = Math.max(...rankValues);
    const spanRank = maxRank - minRank;
    const padTop = Math.max(48, Math.min(96, bandHeight * 0.14));
    const padBottom = Math.max(48, Math.min(110, bandHeight * 0.16));
    const usableH = Math.max(40, bandHeight - padTop - padBottom);
    const spacing = width / Math.max(1, count);

    ids.forEach((id, index) => {
      const xNorm = count <= 1 ? 0.5 : (index + 0.5) / count;
      const rank = ranks.rankByNode.get(id) ?? 0;
      // Sources are lower, targets higher. Strong deterministic scatter is
      // deliberate: aligned rows make arrows overlap and the graph feel rigid.
      // When everything is one SCC there is no direction, so nodes breathe
      // freely around the middle of the band.
      const rankNorm = spanRank > 0 ? (rank - minRank) / spanRank : 0.5;
      const yNorm = spanRank > 0 ? 1 - rankNorm : 0.5;
      const xJitter = jitterFor(id, Math.min(34, spacing * 0.24));
      const yJitter = jitterFor(
        `y:${id}`,
        spanRank > 0 ? bandHeight * 0.075 : bandHeight * 0.16,
      );
      const usableX = Math.max(40, width - INNER_PAD_X * 2);
      const x = laneX + clamp(
        INNER_PAD_X + xJitter + xNorm * usableX,
        14,
        width - 14,
      );
      const y = clamp(
        bandTop + padTop + yJitter + yNorm * usableH,
        bandTop + 34,
        bandBottom - 38,
      );
      positions.set(id, { x, y, xNorm, yNorm });
    });
  }

  // A manually dragged note keeps its exact world position. Version 2 stores
  // an absolute X, so it can leave its original network interval entirely.
  // Legacy entries were lane-relative; convert them once using the current
  // interval width.
  for (const id of nodeIds) {
    const manual = nodePositions[id];
    if (!manual) continue;
    const layer = nodeLayers.get(id) ?? 1;
    const [boundary1, boundary2] = layerBounds;
    const bandTop = layer === 1 ? 0 : layer === 2 ? boundary1 : boundary2;
    const bandBottom = layer === 1 ? boundary1 : layer === 2 ? boundary2 : WORLD_HEIGHT;
    const bandHeight = Math.max(40, bandBottom - bandTop);
    const absolute = manual.v === 2;
    const x = absolute
      ? manual.x
      : laneX + clamp(manual.x * width, 10, width - 10);
    // Absolute positions may sit above/below the nominal band: the top and
    // bottom layers extend to the viewport edge, so the canvas is unbounded.
    const y = absolute
      ? bandTop + manual.y * bandHeight
      : clamp(
          bandTop + manual.y * bandHeight,
          bandTop + 25,
          bandBottom - 30,
        );
    positions.set(id, {
      x,
      y,
      xNorm: (x - laneX) / width,
      yNorm: (y - bandTop) / bandHeight,
    });
  }

  // Notes that share a rank can land almost on top of one another, which
  // tangles their arrows. Relax overlapping pairs inside each layer while
  // keeping every manually placed note exactly where the user put it.
  for (const layer of [1, 2, 3] as Layer[]) {
    const ids = nodeIds.filter((id) => (nodeLayers.get(id) ?? 1) === layer);
    if (ids.length < 2) continue;
    const [boundary1, boundary2] = layerBounds;
    const bandTop = layer === 1 ? 0 : layer === 2 ? boundary1 : boundary2;
    const bandBottom = layer === 1 ? boundary1 : layer === 2 ? boundary2 : WORLD_HEIGHT;
    const minDistance = 46;
    for (let iteration = 0; iteration < 12; iteration++) {
      let moved = false;
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          if (nodePositions[ids[i]] && nodePositions[ids[j]]) continue;
          const a = positions.get(ids[i]);
          const b = positions.get(ids[j]);
          if (!a || !b) continue;
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let distance = Math.hypot(dx, dy);
          if (distance >= minDistance) continue;
          if (distance < 0.001) {
            const angle = ((hashString(`${ids[i]}|${ids[j]}`) % 360) * Math.PI) / 180;
            dx = Math.cos(angle);
            dy = Math.sin(angle);
            distance = 1;
          }
          const overlap = minDistance - distance;
          const ux = dx / distance;
          const uy = dy / distance;
          // Only automatically arranged notes participate; a manual note is
          // never nudged or clamped by the relaxation pass.
          const moveA = !nodePositions[ids[i]];
          const moveB = !nodePositions[ids[j]];
          const aShare = moveA && moveB ? 0.5 : moveA ? 1 : 0;
          const bShare = moveA && moveB ? 0.5 : moveB ? 1 : 0;
          if (aShare > 0) {
            a.x = clamp(a.x - ux * overlap * aShare, laneX + 14, laneX + width - 14);
            a.y = clamp(a.y - uy * overlap * aShare, bandTop + 30, bandBottom - 34);
          }
          if (bShare > 0) {
            b.x = clamp(b.x + ux * overlap * bShare, laneX + 14, laneX + width - 14);
            b.y = clamp(b.y + uy * overlap * bShare, bandTop + 30, bandBottom - 34);
          }
          moved = true;
        }
      }
      if (!moved) break;
    }
  }

  return {
    positions,
    width,
    accent: accentForGroup(group.letter),
  };
}

export interface LayoutInput {
  snapshot: GraphSnapshot;
  groups: DisplayGroup[];
  selectedGroupIds: Set<string>;
  bandRatios: [number, number];
  accentByGroupId: Map<string, string>;
  nodePositions: Record<string, NodePosition>;
  nodeScale: number;
}

/**
 * Builds the entire world layout. Layer zones are horizontal and world-space;
 * the camera is free to pan and zoom around them.
 */
export function computeLayout(input: LayoutInput): LayoutResult {
  const {
    snapshot,
    groups,
    selectedGroupIds,
    bandRatios,
    nodePositions,
    nodeScale,
  } = input;
  const r1 = Math.max(0.12, Math.min(0.72, bandRatios[0]));
  const r2 = Math.max(0.12, Math.min(0.86 - r1, bandRatios[1]));
  const layerBounds: [number, number] = [
    WORLD_HEIGHT * r1,
    WORLD_HEIGHT * (r1 + r2),
  ];

  const selectedGroups = groups.filter((group) => selectedGroupIds.has(group.id));
  const laneSpecs = selectedGroups.map((group) => {
    const layers = new Map<string, Layer>();
    const layerCounts = new Map<Layer, number>([
      [1, 0],
      [2, 0],
      [3, 0],
    ]);
    for (const node of group.nodes) {
      const layer = snapshot.notes.get(node)?.meta.layer ?? 1;
      layers.set(node, layer);
      layerCounts.set(layer, (layerCounts.get(layer) ?? 0) + 1);
    }
    const maxNodesInLayer = Math.max(1, ...layerCounts.values());
    return {
      group,
      layers,
      width: estimateLaneWidth(group.nodes.length, maxNodesInLayer),
    };
  });

  const laneLayouts: Array<{ group: DisplayGroup; lane: LaneLayout }> = [];
  let laneX = 0;
  for (const spec of laneSpecs) {
    laneLayouts.push({
      group: spec.group,
      lane: layoutLane(
        spec.group,
        spec.layers,
        layerBounds,
        nodePositions,
        laneX,
        spec.width,
      ),
    });
    laneX += spec.width + LANE_GAP;
  }

  const placedNodes: PlacedNode[] = [];
  const idToPlaced = new Map<string, PlacedNode>();

  for (const { group, lane } of laneLayouts) {
    const degree = new Map<string, number>();
    for (const id of group.nodes) degree.set(id, 0);
    for (const link of group.links) {
      degree.set(link.source, (degree.get(link.source) ?? 0) + 1);
      degree.set(link.target, (degree.get(link.target) ?? 0) + 1);
    }

    for (const id of group.nodes) {
      const pos = lane.positions.get(id);
      const note = snapshot.notes.get(id);
      if (!pos || !note) continue;
      const deg = degree.get(id) ?? 0;
      const radius =
        (4.4 + Math.min(8.6, Math.sqrt(deg + 1) * 1.55)) * nodeScale;
      const placed: PlacedNode = {
        id,
        note,
        x: pos.x,
        y: pos.y,
        radius,
        degree: deg,
        groupId: group.id,
        accent: lane.accent,
        label: note.name.length > 26 ? `${note.name.slice(0, 25)}…` : note.name,
      };
      placedNodes.push(placed);
      idToPlaced.set(id, placed);
    }
  }

  const directional = new Set<string>();
  for (const { group } of laneLayouts) {
    for (const link of group.links) {
      directional.add(`${link.source}→${link.target}`);
    }
  }

  const placedLinks: PlacedLink[] = [];
  const seen = new Set<string>();
  for (const { group } of laneLayouts) {
    for (const link of group.links) {
      const source = idToPlaced.get(link.source);
      const target = idToPlaced.get(link.target);
      if (!source || !target || source === target) continue;
      const key = `${link.source}→${link.target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const reverseKey = `${link.target}→${link.source}`;
      const reciprocal = directional.has(reverseKey);
      const bend = reciprocal
        ? (link.source.localeCompare(link.target) < 0 ? 1 : -1) * 30
        : jitterFor(`b:${key}`, 14);
      placedLinks.push({
        source,
        target,
        count: link.count,
        accent: group ? accentForGroup(group.letter) : source.accent,
        bend,
      });
    }
  }

  // The world has no fixed right/bottom edge. Bounds are only used for the
  // "fit" action; panning and node dragging use the unbounded world directly.
  const minX = placedNodes.length
    ? Math.min(...placedNodes.map((node) => node.x - node.radius - 58))
    : 0;
  const maxX = placedNodes.length
    ? Math.max(...placedNodes.map((node) => node.x + node.radius + 58))
    : 430;
  const minY = placedNodes.length
    ? Math.min(...placedNodes.map((node) => node.y - node.radius - 48))
    : 0;
  const maxY = placedNodes.length
    ? Math.max(...placedNodes.map((node) => node.y + node.radius + 48))
    : WORLD_HEIGHT;
  const left = Math.min(0, minX);
  const top = Math.min(0, minY);
  const right = Math.max(maxX, left + (placedNodes.length ? 1 : 430));
  const bottom = Math.max(WORLD_HEIGHT, maxY);
  const bounds: Rect = {
    x: left,
    y: top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };

  const visibleNodeIds = new Set(placedNodes.map((node) => node.id));

  return {
    nodes: placedNodes,
    links: placedLinks,
    bounds,
    layerBounds,
    visibleNodeIds,
  };
}
