import { button, element, label, accessible } from "./dom.js";
import type { MessageKey } from "../i18n/index.js";
import type { BootloaderRequest } from "../serial/bootloader.js";
import { uploadMessages } from "../upload/messages.js";

export interface Choice { id: string; name: string; category?: string }
export function chooseInDialog(root: HTMLElement, title: MessageKey, prompt: MessageKey, signal: AbortSignal,
  choices?: readonly Choice[]): Promise<string | null> {
  if (signal.aborted) return Promise.resolve(null);
  const dialog = element("dialog", "workbench-dialog");
  accessible(dialog, title);
  const header = element("header");
  header.append(label(element("h2"), title));
  const body = element("div", "dialog-body");
  const content = element("div");
  const field = element("label", "setting-row");
  field.append(label(element("span"), prompt));
  const select = element("select");
  const groups = new Map<string, HTMLOptGroupElement>();
  for (const choice of choices ?? []) {
    let group = choice.category ? groups.get(choice.category) : undefined;
    if (choice.category && !group) {
      group = element("optgroup");
      group.label = choice.category;
      groups.set(choice.category, group);
      select.append(group);
    }
    const option = element("option");
    option.value = choice.id;
    option.textContent = choice.name;
    (group ?? select).append(option);
  }
  if (choices) field.append(select);
  const footer = element("footer");
  const accept = element("button", "primary");
  accept.type = "button";
  label(accept, "form.apply");
  const cancel = button("form.cancel", () => dialog.close());
  footer.append(cancel, accept);
  content.append(field, footer);
  body.append(content);
  dialog.append(header, body);
  root.append(dialog);
  return new Promise(resolve => {
    let result: string | null = null;
    const abort = () => { result = null; dialog.close(); };
    signal.addEventListener("abort", abort, { once: true });
    dialog.onclose = () => {
      signal.removeEventListener("abort", abort);
      dialog.remove();
      resolve(signal.aborted ? null : result);
    };
    function confirm() {
      result = choices ? select.value : "ok";
      dialog.close();
    }
    accept.addEventListener("click", confirm);
    select.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      confirm();
    });
    dialog.showModal();
    (choices ? select : cancel).focus();
  });
}

export function promptBootloader({ board, signal, deadline, choose }: BootloaderRequest) {
  const root = document.getElementById("app");
  if (signal.aborted || !root) return;
  const dialog = element("dialog", "workbench-dialog");
  dialog.setAttribute("aria-label", uploadMessages.bootTitle);
  const header = element("header");
  const title = element("h2");
  title.textContent = uploadMessages.bootTitle;
  header.append(title);
  const body = element("div", "dialog-body");
  const description = element("p");
  description.textContent = uploadMessages.bootPrompt(board.bootloaderUsb!.map(ids => ids.join(":")).join("、"));
  const clock = element("p");
  clock.setAttribute("role", "timer");
  const pick = element("button", "primary");
  pick.textContent = uploadMessages.chooseBoot;
  pick.onclick = async () => {
    pick.disabled = true;
    try { await choose(); } finally { pick.disabled = false; }
  };
  body.append(description, clock, pick);
  dialog.append(header, body);
  root.append(dialog);
  const tick = () => { clock.textContent = uploadMessages.countdown(Math.max(0, Math.ceil((deadline - performance.now()) / 1000))); };
  tick();
  const timer = setInterval(tick, 250);
  const close = () => {
    clearInterval(timer);
    signal.removeEventListener("abort", close);
    dialog.remove();
  };
  signal.addEventListener("abort", close, { once: true });
  dialog.onclose = close;
  dialog.showModal();
  pick.focus();
}

export function chooseFile(root: HTMLElement, signal: AbortSignal): Promise<File | null> {
  if (signal.aborted) return Promise.resolve(null);
  const input = element("input");
  input.type = "file";
  input.accept = ".ino,.zip";
  input.hidden = true;
  root.append(input);
  return new Promise(resolve => {
    function finish() {
      signal.removeEventListener("abort", finish);
      input.remove();
      resolve(signal.aborted ? null : input.files?.[0] ?? null);
    }
    input.onchange = input.oncancel = finish;
    signal.addEventListener("abort", finish, { once: true });
    input.click();
  });
}
