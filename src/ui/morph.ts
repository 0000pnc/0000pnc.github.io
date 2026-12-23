/**
 * 轻量 DOM 原地更新（morph）。
 *
 * 页面渲染不再每次都用 innerHTML 整体重建，而是把新 HTML 解析成模板后
 * 逐节点同步到现有 DOM：
 * - 未变化的节点保持同一引用，不重播 CSS 入场动画，显著减少低性能设备上的闪黑与卡顿；
 * - 保留输入框焦点/光标、滚动位置与正在播放的技能演示动画；
 * - 只更新真正发生变化的属性、文本与增删节点。
 */

function elementKey(node: ChildNode): string | null {
  if (!(node instanceof Element)) return null;
  if (node.id) return `id:${node.id}`;
  const el = node as HTMLElement;
  const data = el.dataset;
  if (data.focusKey) return `fk:${data.focusKey}`;
  if (data.seat !== undefined) return `seat:${data.seat}`;
  if (data.coord) return `coord:${data.coord}`;
  if (data.setupName !== undefined) return `name:${data.setupName}`;
  if (data.setupSkill !== undefined) return `skill:${data.setupSkill}`;
  if (data.setupController !== undefined) return `ctrl:${data.setupController}`;
  if (data.version) return `ver:${data.version}`;
  if (data.step !== undefined) return `step:${data.step}`;
  if (data.skillId) return `skillid:${data.skillId}`;
  if (data.skill) return `skill:${data.skill}`;
  if (data.tokenFor !== undefined) return `token:${data.tokenFor}`;
  if (data.action) {
    const parts = [data.action];
    if (data.op) parts.push(data.op);
    if (data.index !== undefined) parts.push(data.index);
    if (data.count !== undefined) parts.push(data.count);
    if (data.mode) parts.push(data.mode);
    if (data.difficulty) parts.push(data.difficulty);
    if (data.direction) parts.push(data.direction);
    if (data.type) parts.push(data.type);
    return `act:${parts.join(':')}`;
  }
  return null;
}

function compatibleNode(oldNode: ChildNode, newNode: ChildNode): boolean {
  if (oldNode.nodeType !== newNode.nodeType) return false;
  if (oldNode.nodeType === Node.ELEMENT_NODE) {
    return (oldNode as Element).tagName === (newNode as Element).tagName;
  }
  return true;
}

function syncAttributes(existing: Element, next: Element): void {
  const nextAttrs = new Map<string, string>();
  for (const attr of Array.from(next.attributes)) {
    nextAttrs.set(attr.name, attr.value);
  }
  for (const attr of Array.from(existing.attributes)) {
    if (!nextAttrs.has(attr.name)) existing.removeAttribute(attr.name);
  }
  for (const [name, value] of nextAttrs) {
    if (existing.getAttribute(name) !== value) existing.setAttribute(name, value);
  }
}

function morphNode(existing: ChildNode, next: ChildNode): void {
  if (existing.nodeType !== Node.ELEMENT_NODE) {
    if (existing.nodeValue !== next.nodeValue) existing.nodeValue = next.nodeValue;
    return;
  }
  if (!(existing instanceof Element) || !(next instanceof Element)) return;

  syncAttributes(existing, next);
  morphChildren(existing, next);

  // 表单控件：把状态值同步到实际 value/选中项（属性更新对已修改过的控件不一定生效）。
  if (existing instanceof HTMLInputElement && next instanceof HTMLInputElement) {
    if (existing.type !== 'file' && existing.value !== next.value) {
      existing.value = next.value;
    }
  } else if (existing instanceof HTMLSelectElement && next instanceof HTMLSelectElement) {
    if (existing.value !== next.value) existing.value = next.value;
  }
}

function morphChildren(target: Node, source: Node): void {
  const oldChildren = Array.from(target.childNodes);
  const used = new Set<ChildNode>();
  const keyedOld = new Map<string, ChildNode>();
  for (const old of oldChildren) {
    const key = elementKey(old);
    if (key && !keyedOld.has(key)) keyedOld.set(key, old);
  }

  let cursor: ChildNode | null = target.firstChild;
  for (const nextNode of Array.from(source.childNodes)) {
    let match: ChildNode | null = null;
    const key = elementKey(nextNode);
    if (key) {
      const candidate = keyedOld.get(key);
      if (candidate && !used.has(candidate) && compatibleNode(candidate, nextNode)) {
        match = candidate;
      }
    }
    if (!match) {
      let scan = cursor;
      while (scan) {
        if (!used.has(scan) && compatibleNode(scan, nextNode)) {
          match = scan;
          break;
        }
        scan = scan.nextSibling;
      }
    }

    if (match) {
      used.add(match);
      if (match !== cursor) {
        target.insertBefore(match, cursor);
      } else {
        cursor = cursor.nextSibling;
      }
      morphNode(match, nextNode);
    } else {
      const imported = document.importNode(nextNode, true);
      target.insertBefore(imported, cursor);
    }
  }

  for (const old of oldChildren) {
    if (!used.has(old) && old.parentNode === target) {
      target.removeChild(old);
    }
  }
}

/** 将 container 的子节点原地同步为 html 的内容（container 自身属性不变）。 */
export function morphHtml(container: Element, html: string): void {
  const template = document.createElement('template');
  template.innerHTML = html;
  morphChildren(container, template.content);
}
