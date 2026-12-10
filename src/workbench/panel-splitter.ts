import type { SettingsStore } from "../settings/index.js";

const minEditor = 120;
const minPanel = 128;
const dividerHeight = 8;

export function bindPanelSplitter(stack: HTMLElement, divider: HTMLElement, settings: SettingsStore) {
  stack.style.minHeight = (minEditor + dividerHeight + minPanel) + "px";
  stack.style.setProperty("--divider-height", dividerHeight + "px");
  divider.tabIndex = 0;
  divider.setAttribute("role", "separator");
  divider.setAttribute("aria-orientation", "horizontal");
  divider.setAttribute("aria-valuemin", String(minPanel));
  let height = minPanel;
  let drag: { id: number; y: number; height: number; preview?: number } | undefined;

  function render(preferred = drag?.preview ?? settings.get().panelHeight) {
    const available = stack.clientHeight - dividerHeight;
    if (available < minEditor + minPanel) return; // The iframe may still be hidden.
    const max = available - minEditor;
    height = Math.min(max, Math.max(minPanel, Math.round(preferred ?? available * 0.35)));
    stack.style.setProperty("--panel-height", height + "px");
    divider.setAttribute("aria-valuemax", String(max));
    divider.setAttribute("aria-valuenow", String(height));
    divider.setAttribute("aria-valuetext", height + " px");
  }
  function commit(next: number) {
    const previous = height;
    render(next);
    if (height !== previous) settings.update({ panelHeight: height });
  }
  divider.onkeydown = event => {
    if (drag || event.altKey || event.ctrlKey || event.metaKey) return;
    let next: number;
    switch (event.key) {
      case "ArrowUp": next = height + 16; break;
      case "ArrowDown": next = height - 16; break;
      case "Home": next = minPanel; break;
      case "End": next = stack.clientHeight - dividerHeight - minEditor; break;
      default: return;
    }
    event.preventDefault();
    commit(next);
  };
  divider.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary || drag) return;
    event.preventDefault();
    divider.focus();
    divider.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, y: event.clientY, height };
  };
  divider.onpointermove = event => {
    if (!drag || drag.id !== event.pointerId) return;
    drag.preview = drag.height + drag.y - event.clientY;
    render(drag.preview);
  };
  divider.onpointerup = event => {
    if (!drag || drag.id !== event.pointerId) return;
    const start = drag;
    drag = undefined;
    render(start.height + start.y - event.clientY);
    if (height !== start.height) settings.update({ panelHeight: height });
    else render();
    divider.releasePointerCapture(event.pointerId);
  };
  divider.onpointercancel = divider.onlostpointercapture = event => {
    if (drag?.id !== event.pointerId) return;
    drag = undefined;
    render();
  };
  render();
  const observer = new ResizeObserver(() => render());
  observer.observe(stack);
  const unsubscribe = settings.subscribe(() => render());
  return () => {
    unsubscribe();
    observer.disconnect();
    if (drag && divider.hasPointerCapture(drag.id)) divider.releasePointerCapture(drag.id);
    divider.onpointerdown = divider.onpointermove = divider.onpointerup = null;
    divider.onpointercancel = divider.onlostpointercapture = divider.onkeydown = null;
  };
}
