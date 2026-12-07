import { t, type MessageKey } from "../i18n/index.js";

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "") {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}
export function label(node: HTMLElement, key: MessageKey) {
  node.dataset.label = key;
  node.textContent = t(key);
  return node;
}
export function accessible(node: HTMLElement, key: MessageKey) {
  node.dataset.accessible = key;
  node.setAttribute("aria-label", t(key));
  node.title = t(key);
}
export function translate(root: HTMLElement) {
  for (const node of root.querySelectorAll<HTMLElement>("[data-label]")) {
    node.textContent = t(node.dataset.label as MessageKey);
  }
  for (const node of root.querySelectorAll<HTMLElement>("[data-accessible]")) {
    accessible(node, node.dataset.accessible as MessageKey);
  }
}
export function button(key: MessageKey, action: () => void, icon?: string) {
  const btn = element("button");
  btn.type = "button";
  if (icon) {
    btn.className = "icon-button";
    const glyph = element("span", "codicon codicon-" + icon);
    glyph.setAttribute("aria-hidden", "true");
    btn.append(glyph);
    accessible(btn, key);
  } else label(btn, key);
  btn.addEventListener("click", action);
  return btn;
}
