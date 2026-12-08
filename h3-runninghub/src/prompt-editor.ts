const tokenPattern = () => /@(?:图片|视频|音频)\d+|@失效素材/g;

type PromptPiece = { node: Node; value: string; boundary?: boolean };

function promptPieces(root: HTMLElement): PromptPiece[] {
  const pieces: PromptPiece[] = [];
  function visit(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      pieces.push({ node, value: node.textContent || "" });
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.dataset.reference) {
      pieces.push({ node, value: node.dataset.reference });
      return;
    }
    if (node.tagName === "BR") {
      if (node.nextSibling) pieces.push({ node, value: "\n", boundary: true });
      return;
    }
    if (node !== root && ["DIV", "P"].includes(node.tagName) && pieces.length) {
      pieces.push({ node, value: "\n", boundary: true });
    }
    node.childNodes.forEach(visit);
  }
  visit(root);
  return pieces;
}

export function readPrompt(root: HTMLElement): string {
  return promptPieces(root).map(piece => piece.value).join("").replace(/\u00a0/g, " ");
}

export function promptSelection(root: HTMLElement): { start: number; end: number } {
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!range || !root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    const end = readPrompt(root).length;
    return { start: end, end };
  }
  const offset = (node: Node, index: number) => {
    const prefix = document.createRange();
    prefix.selectNodeContents(root);
    prefix.setEnd(node, index);
    const copy = document.createElement("div");
    copy.append(prefix.cloneContents());
    return readPrompt(copy).length;
  };
  return { start: offset(range.startContainer, range.startOffset), end: offset(range.endContainer, range.endOffset) };
}

export function selectPromptOffset(root: HTMLElement, start: number, end = start) {
  const pieces = promptPieces(root);
  const range = document.createRange();
  const setEdge = (offset: number, edge: "start" | "end") => {
    const text = edge === "start" ? range.setStart.bind(range) : range.setEnd.bind(range);
    const before = edge === "start" ? range.setStartBefore.bind(range) : range.setEndBefore.bind(range);
    const after = edge === "start" ? range.setStartAfter.bind(range) : range.setEndAfter.bind(range);
    for (const { node, value, boundary } of pieces) {
      if (offset <= value.length) {
        if (node.nodeType === Node.TEXT_NODE) text(node, offset);
        else if (offset === 0) before(node);
        else if (boundary && node.nodeName !== "BR") text(node, 0);
        else after(node);
        return;
      }
      offset -= value.length;
    }
    text(root, root.childNodes.length);
  };
  setEdge(start, "start");
  setEdge(end, "end");
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export function drawPrompt(root: HTMLElement, value: string, labels: Map<string, string>) {
  const tokens = [...value.matchAll(tokenPattern())];
  const existing = Array.from(root.querySelectorAll<HTMLElement>("[data-reference]"));
  const tagsMatch = existing.length === tokens.length && tokens.every(([token], index) =>
    existing[index].dataset.reference === token && existing[index].textContent === (labels.get(token) || token));
  if (value === readPrompt(root) && tagsMatch && (value || root.childNodes.length === 0)) return;

  const selection = document.activeElement === root ? promptSelection(root) : null;
  const nodes: Node[] = [];
  let start = 0;
  for (const match of tokens) {
    const token = match[0];
    if (match.index > start) nodes.push(document.createTextNode(value.slice(start, match.index)));
    const tag = document.createElement("span");
    tag.dataset.reference = token;
    tag.contentEditable = "false";
    tag.className = labels.has(token) ? "tag" : "tag missing";
    tag.textContent = labels.get(token) || token;
    nodes.push(tag);
    start = match.index + token.length;
  }
  if (start < value.length) nodes.push(document.createTextNode(value.slice(start)));
  root.replaceChildren(...nodes);
  if (selection) selectPromptOffset(root, selection.start, selection.end);
}
