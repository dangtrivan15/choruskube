import type { Heading, Root, RootContent } from "mdast";

function headings(nodes: readonly RootContent[], out: Heading[]): Heading[] {
  for (const node of nodes) {
    if (node.type === "heading") out.push(node);
    else if ("children" in node) headings(node.children as RootContent[], out);
  }
  return out;
}

/**
 * remark plugin that lifts every heading so the shallowest one is a `#`. It reads the parsed tree,
 * so a `#` line inside a fenced code block is code, never a heading.
 */
export function remarkShallowestFirst() {
  return (tree: Root) => {
    const found = headings(tree.children, []);
    if (found.length === 0) return;
    const lift = Math.min(...found.map((h) => h.depth)) - 1;
    if (lift === 0) return;
    for (const h of found) h.depth = (h.depth - lift) as Heading["depth"];
  };
}
