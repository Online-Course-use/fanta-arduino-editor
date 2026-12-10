import { avrPackage } from "../boards/package.js";
import { locale, t } from "../i18n/index.js";
import { findLibrary, libraries } from "../libraries/index.js";
import { editLibrary, readProfile } from "../sketch/library-profile.js";
import type { SketchStore } from "../sketch/types.js";
import { accessible, element, label } from "./dom.js";
import "./managers.css";

function text<K extends keyof HTMLElementTagNameMap>(tag: K, value: string) {
  const node = element(tag);
  node.textContent = value;
  return node;
}
export function createManagers(store: SketchStore, report: (error: unknown) => unknown) {
  const boards = element("section", "manager");
  accessible(boards, "view.boards");
  const board = element("article", "manager-card");
  boards.append(board);
  function refreshBoard() {
    board.replaceChildren(text("h3", avrPackage.name), text("p", t("library.installed") + " · " + avrPackage.version),
      text("p", avrPackage.board.name));
  }

  const panel = element("section", "manager");
  accessible(panel, "view.libraries");
  const search = element("input");
  search.type = "search";
  accessible(search, "library.search");
  const profile = element("select");
  accessible(profile, "library.profile");
  const include = element("input");
  include.type = "checkbox";
  const includeLabel = element("label", "manager-option");
  includeLabel.append(include, label(element("span"), "library.include"));
  const notice = element("p", "manager-notice");
  notice.setAttribute("role", "status");
  const results = element("div");
  panel.append(search, profile, includeLabel, notice, results);
  let lastYaml: string | undefined;
  let lastReadonly: boolean | undefined;
  let selected: string | undefined;
  let lastSketch: string | undefined;

  function refresh(force = false) {
    if (panel.hidden) return;
    const sketch = store.get();
    const yaml = sketch.files.find(f => f.path === "sketch.yaml")?.content ?? "";
    const readonly = store.readonly();
    if (!force && yaml === lastYaml && readonly === lastReadonly && sketch.name === lastSketch) return;
    if (lastSketch !== sketch.name) selected = undefined;
    lastYaml = yaml;
    lastReadonly = readonly;
    lastSketch = sketch.name;
    include.disabled = readonly;
    search.placeholder = t("library.search");
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.library;
    const actions = new Map<string, HTMLButtonElement>();
    results.replaceChildren();
    notice.textContent = "";
    let project;
    try { project = readProfile(yaml, selected); }
    catch {
      profile.hidden = true;
      notice.textContent = t("library.yamlError");
      return;
    }
    selected = project.profileName;
    profile.hidden = project.profiles.length < 2;
    profile.replaceChildren(...project.profiles.map(name => {
      const option = text("option", name);
      option.value = name;
      return option;
    }));
    profile.value = selected;
    const query = search.value.trim().toLowerCase();
    const matches = (value: string) => value.toLowerCase().includes(query);
    for (const lib of libraries) {
      const description = lib.description[locale()];
      if (!matches(lib.name) && !matches(description)) continue;
      const pin = project.pins.find(p => p.name.toLowerCase() === lib.name.toLowerCase());
      const card = element("article", "manager-card");
      const state = lib.builtin ? t("library.builtin") : pin?.version === lib.version ? t("library.installed") : "";
      card.append(text("h3", lib.name), text("p", [lib.version, state].filter(Boolean).join(" · ")),
        text("p", description), text("code", "#include <" + lib.header + ">"));
      if (lib.dependencies.length) card.append(text("p", t("library.depends", { names: lib.dependencies.join(", ") })));
      if (!lib.builtin) {
        const required = project.pins.some(p => findLibrary(p.name)?.dependencies.includes(lib.name));
        if (pin && pin.version !== lib.version)
          card.append(text("p", pin.version + " · " + t("library.unavailable")));
        const action = text("button", pin ? t("library.remove") : t("library.install"));
        action.type = "button";
        action.dataset.library = lib.name;
        action.setAttribute("aria-label", action.textContent + " " + lib.name);
        action.disabled = readonly || (!!pin && required);
        if (pin && required) card.append(text("p", t("library.required")));
        action.onclick = () => {
          try {
            const current = store.get();
            store.updateFiles(editLibrary(current.files, current.name + ".ino", lib, !pin, include.checked, selected));
            notice.textContent = t(pin ? "library.removedNotice" : "library.installedNotice", { name: lib.name });
          } catch (error) { report(error); }
        };
        actions.set(lib.name, action);
        card.append(action);
      }
      results.append(card);
    }
    const unknown = [...project.pins.filter(p => !findLibrary(p.name)).map(p => p.name + " (" + p.version + ")"), ...project.local];
    for (const name of new Set(unknown.filter(matches))) {
      const card = element("article", "manager-card");
      card.append(text("h3", name), text("p", t("library.unavailable")));
      results.append(card);
    }
    if (!results.children.length) notice.textContent = t("library.noResults");
    if (focused) {
      const action = actions.get(focused);
      (action && !action.disabled ? action : search).focus();
    }
  }
  search.oninput = () => refresh(true);
  profile.onchange = () => { selected = profile.value; refresh(true); };
  return { boards, panel, refresh, refreshBoard };
}
