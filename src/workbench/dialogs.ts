import { t, type MessageKey } from "../i18n/index.js";
import { maxFontSize, minFontSize, type SettingsStore } from "../settings/index.js";
import { liveDiagnosticsCheckbox } from "../settings/live-diagnostics.js";
import { button, element, label } from "./dom.js";

export function createDialogs(settings: SettingsStore) {
  const dialog = element("dialog", "workbench-dialog");
  const heading = element("h2");
  heading.id = "dialog-heading";
  dialog.setAttribute("aria-labelledby", heading.id);
  const close = button("view.close", () => dialog.close(), "close");
  const header = element("header");
  header.append(heading, close);
  const body = element("div", "dialog-body");
  dialog.append(header, body);
  function open(title: MessageKey, ...children: HTMLElement[]) {
    label(heading, title);
    body.replaceChildren(...children);
    if (!dialog.open) dialog.showModal();
  }
  function field(title: MessageKey, control: HTMLElement) {
    const row = element("label", "setting-row");
    row.append(label(element("span"), title), control);
    return row;
  }
  function select<K extends "theme" | "language" | "warnings">(key: K,
    choices: ReadonlyArray<readonly [ReturnType<SettingsStore["get"]>[K], MessageKey | null]>) {
    const node = element("select");
    for (const [value, title] of choices) {
      const option = element("option");
      option.value = value;
      if (title) label(option, title);
      else option.textContent = value === "en" ? "English" : "繁體中文";
      node.append(option);
    }
    node.value = settings.get()[key];
    node.onchange = () => settings.update({ [key]: node.value });
    return node;
  }

  return {
    dialog,
    settings() {
      const size = element("input");
      size.type = "number";
      size.min = String(minFontSize);
      size.max = String(maxFontSize);
      size.value = String(settings.get().fontSize);
      size.onchange = () => {
        settings.update({ fontSize: size.valueAsNumber });
        size.value = String(settings.get().fontSize);
      };
      open("cmd.settings",
        field("settings.theme", select("theme", [["light", "settings.light"], ["dark", "settings.dark"]])),
        field("settings.font", size),
        field("settings.language", select("language", [["zh-TW", null], ["en", null]])),
        field("settings.warnings", select("warnings", [["none", "settings.none"], ["default", "settings.default"],
          ["more", "settings.more"], ["all", "settings.all"]])),
        field("settings.liveDiagnostics", liveDiagnosticsCheckbox(settings))
      );
    },
    about(sourceUrl: string | undefined) {
      const text = label(element("p"), "about.text");
      let url: URL | undefined;
      try { if (sourceUrl) url = new URL(sourceUrl); } catch { /* No valid configured URL. */ }
      if (url && ["https:", "http:"].includes(url.protocol)) {
        const link = element("a");
        link.href = url.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        label(link, "about.source");
        open("cmd.about", text, link);
      } else open("cmd.about", text, label(element("p"), "about.unset"));
    },
    board(board: string, port: string | null, choose: () => void) {
      const name = element("strong");
      name.textContent = board;
      const current = element("p");
      if (port) current.textContent = port; else label(current, "status.noPort");
      open("cmd.board", name, current, button("cmd.choosePort", () => { dialog.close(); choose(); }));
    },
    file(action: "add" | "rename" | "remove", path: string, apply: (value: string) => string | undefined) {
      const content = element("div");
      const input = element("input");
      input.value = action === "rename" ? path : "";
      input.required = true;
      input.autocomplete = "off";
      if (action === "remove") {
        const question = element("p");
        question.textContent = t("sketch.confirmRemove", { path });
        content.append(question);
      } else content.append(field("sketch.filename", input));
      const footer = element("footer");
      const accept = button(action === "remove" ? "sketch.remove" : "form.apply", confirm);
      accept.className = "primary";
      const cancel = button("form.cancel", () => dialog.close());
      footer.append(cancel, accept);
      const errorMessage = element("p", "form-error");
      errorMessage.setAttribute("role", "alert");
      content.append(errorMessage, footer);
      function confirm() {
        if (!dialog.open || content.parentElement === null) return;
        if (action !== "remove" && !input.reportValidity()) return;
        const message = apply(input.value);
        if (message) errorMessage.textContent = message;
        else dialog.close();
      }
      input.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        confirm();
      });
      open(`sketch.${action}`, content);
      if (action === "remove") cancel.focus();
      else { input.focus(); input.select(); }
    },
  };
}
