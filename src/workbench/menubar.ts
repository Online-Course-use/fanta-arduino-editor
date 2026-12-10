import { menus, shortcuts, type Command } from "./commands.js";
import { button, element, accessible, label } from "./dom.js";

export function createMenubar(run: (command: Command) => void, available: (command: Command) => boolean) {
  const bar = element("nav", "menubar");
  bar.setAttribute("role", "menubar");
  accessible(bar, "menu.main");
  const groups = menus.map(([title, commands], index) => {
    const group = element("div", "menu-group");
    group.setAttribute("role", "none");
    const trigger = button(title, () => popup.hidden ? open(index) : close());
    trigger.setAttribute("role", "menuitem");
    trigger.tabIndex = index === 0 ? 0 : -1;
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    const popup = element("div", "menu-popup");
    popup.hidden = true;
    popup.setAttribute("role", "menu");
    accessible(popup, title);
    for (const cmd of commands) {
      const item = element("button");
      item.dataset.command = cmd;
      item.tabIndex = -1;
      item.setAttribute("role", "menuitem");
      item.append(label(element("span"), `cmd.${cmd}`));
      const shortcut = shortcuts[cmd];
      if (shortcut) {
        const key = element("kbd");
        key.textContent = cmd === "format"
          ? (/Mac/i.test(navigator.platform) ? "⌘T" : shortcut) + " / Shift+Alt+F"
          : shortcut;
        item.append(key);
      }
      item.onclick = () => { close(true); run(cmd); };
      popup.append(item);
    }
    group.append(trigger, popup);
    bar.append(group);
    return { trigger, popup };
  });
  function focusMenu(index: number) {
    groups.forEach(({ trigger }, i) => { trigger.tabIndex = i === index ? 0 : -1; });
    groups[index].trigger.focus();
  }
  function close(restore = false) {
    for (const { trigger, popup } of groups) {
      if (restore && !popup.hidden) trigger.focus();
      popup.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
    }
  }
  function refresh() {
    for (const item of bar.querySelectorAll<HTMLButtonElement>("[data-command]")) {
      item.disabled = !available(item.dataset.command as Command);
    }
  }
  function open(index: number, last = false) {
    close();
    refresh();
    focusMenu(index);
    const { trigger, popup } = groups[index];
    trigger.setAttribute("aria-expanded", "true");
    popup.hidden = false;
    const items = popup.querySelectorAll<HTMLButtonElement>("button:enabled");
    (last ? items[items.length - 1] : items[0])?.focus();
  }
  bar.onkeydown = event => {
    const index = groups.findIndex(({ trigger, popup }) => trigger === event.target || popup.contains(event.target as Node));
    if (index < 0) return;
    const { popup } = groups[index];
    const items = Array.from(popup.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const current = items.indexOf(event.target as HTMLButtonElement);
    switch (event.key) {
      case "ArrowRight": case "ArrowLeft": {
        const next = (index + (event.key === "ArrowRight" ? 1 : -1) + groups.length) % groups.length;
        if (popup.hidden) focusMenu(next); else open(next);
        break;
      }
      case "ArrowDown": case "ArrowUp":
        if (popup.hidden) open(index, event.key === "ArrowUp");
        else items[(current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
        break;
      case "Home": case "End":
        if (popup.hidden) focusMenu(event.key === "Home" ? 0 : groups.length - 1);
        else items[event.key === "Home" ? 0 : items.length - 1]?.focus();
        break;
      case "Escape": close(true); break;
      case "Tab": close(true); return;
      default: return;
    }
    event.preventDefault();
  };
  const outside = (e: Event) => { if (!bar.contains(e.target as Node)) close(); };
  document.addEventListener("pointerdown", outside);
  document.addEventListener("focusin", outside);
  return { bar, refresh, dispose() {
    document.removeEventListener("pointerdown", outside);
    document.removeEventListener("focusin", outside);
  } };
}
