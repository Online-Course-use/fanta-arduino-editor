import { vi } from "vitest";

// Only the DOM operations used by these workbench tests.
export class TestElement extends EventTarget {
  children: TestElement[] = [];
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  classList = new Set<string>();
  clientHeight = 0;
  style = { setProperty: vi.fn() };
  value = "";
  textContent = "";
  checked = false;
  disabled = false;
  hidden = false;
  append(...nodes: TestElement[]) { this.children.push(...nodes); }
  prepend(...nodes: TestElement[]) { this.children.unshift(...nodes); }
  replaceChildren(...nodes: TestElement[]) { this.children = nodes; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  removeChild(node: TestElement) { this.children.splice(this.children.indexOf(node), 1); }
  querySelectorAll() { return []; }
}

export function mockDocument() {
  const controls: TestElement[] = [];
  const document = Object.assign(new EventTarget(), {
    documentElement: new TestElement(),
    body: new TestElement(),
    createElement() {
      const element = new TestElement();
      controls.push(element);
      return element;
    },
  });
  vi.stubGlobal("document", document);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  return controls;
}
