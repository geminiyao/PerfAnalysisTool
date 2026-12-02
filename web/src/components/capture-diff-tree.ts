import type { CapturePaths } from '../../shared/capture-report';

export type WidthBasis = 'mean' | 'a' | 'b';

export interface StackNode {
  id: number;
  name: string;
  path: string;
  parent?: StackNode;
  children: Map<string, StackNode>;
  a: number;
  b: number;
  selfA: number;
  selfB: number;
  seenA: boolean;
  seenB: boolean;
}

function makeNode(id: number, name: string, parent?: StackNode): StackNode {
  return {
    id, name, path: parent?.parent ? parent.path + ' › ' + name : name,
    parent, children: new Map(), a: 0, b: 0, selfA: 0, selfB: 0, seenA: false, seenB: false,
  };
}

export function mergeCaptureStacks(a: CapturePaths, b: CapturePaths, thread: string) {
  const root = makeNode(-1, thread);
  const nodes: StackNode[] = [];
  for (const [side, data] of [a, b].entries()) {
    const rows = data.rows[data.threads.indexOf(thread)] ?? [];
    // Path IDs and marker names belong to one recording. Match a name only under its merged parent.
    const byLocalId = new Map<number, StackNode>();
    function resolve(id: number): StackNode {
      const cached = byLocalId.get(id);
      if (cached) return cached;
      const [parentId, nameId] = data.parents[id];
      const parent = parentId < 0 ? root : resolve(parentId);
      const name = data.names[nameId];
      let node = parent.children.get(name);
      if (!node) {
        node = makeNode(nodes.length, name, parent);
        nodes.push(node);
        parent.children.set(name, node);
      }
      byLocalId.set(id, node);
      return node;
    }
    for (const [id, self, total] of rows) {
      const node = resolve(id);
      if (side === 0) {
        node.seenA = true;
        node.a += total;
        node.selfA += self;
      } else {
        node.seenB = true;
        node.b += total;
        node.selfB += self;
      }
    }
    if (side === 0) root.seenA = rows.length > 0;
    else root.seenB = rows.length > 0;
  }
  // Total already includes descendants. Only top-level markers contribute to the thread root.
  for (const child of root.children.values()) {
    root.a += child.a;
    root.b += child.b;
  }
  return {root, nodes};
}

function widthValue(node: StackNode, basis: WidthBasis) {
  return basis === 'mean' ? (node.a + node.b) / 2 : node[basis];
}

export function layoutFlame(root: StackNode, basis: WidthBasis, width: number) {
  const frames: {node: StackNode; left: number; width: number; depth: number}[] = [];
  let maxDepth = 0;
  function place(node: StackNode, left: number, pixels: number, depth: number) {
    if (pixels < 1 || widthValue(node, basis) <= 0) return;
    frames.push({node, left, width: pixels, depth});
    maxDepth = Math.max(maxDepth, depth);
    const children = Array.from(node.children.values()).sort((a,b) =>
      widthValue(b, basis) - widthValue(a, basis) || a.name.localeCompare(b.name));
    const childTotal = children.reduce((sum, child) => sum + widthValue(child, basis), 0);
    // Leave the parent's Self unfilled. Account for rounding when child Totals exceed the parent slightly.
    const scale = pixels / Math.max(widthValue(node, basis), childTotal);
    let x = left;
    for (const child of children) {
      const w = widthValue(child, basis) * scale;
      place(child, x, w, depth + 1);
      x += w;
    }
  }
  place(root, 0, width, 0);
  return {frames, maxDepth};
}
