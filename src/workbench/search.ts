import { accessible, button, element } from "./dom.js";
import { t } from "../i18n/index.js";

export function createSearch(find: (query: string, backward: boolean) => boolean,
  replace: (query: string, replacement: string) => boolean, focusEditor: () => void) {
  const node = element("div", "search-bar");
  node.setAttribute("role", "search");
  node.hidden = true;
  const query = element("input");
  query.type = "search";
  accessible(query, "cmd.find");
  const replacement = element("input");
  accessible(replacement, "search.replacement");
  const status = element("span", "search-status");
  status.setAttribute("role", "status");
  let missed = false;
  function refresh() {
    query.placeholder = t("cmd.find");
    replacement.placeholder = t("search.replacement");
    status.textContent = missed ? t("search.noMatches") : "";
  }
  function step(backward: boolean) {
    missed = !!query.value && !find(query.value, backward);
    refresh();
  }
  function close() { node.hidden = true; focusEditor(); }
  const apply = button("cmd.replace", () => {
    if (query.value) missed = !replace(query.value, replacement.value);
    refresh();
  });
  node.append(query, button("search.previous", () => step(true), "chevron-up"),
    button("search.next", () => step(false), "chevron-down"), replacement, apply, status,
    button("view.close", close, "close"));
  node.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === "Escape") { e.preventDefault(); close(); }
    if (e.key === "Enter" && (e.target === query || e.target === replacement)) { e.preventDefault(); step(e.shiftKey); }
  };
  query.oninput = () => { missed = false; refresh(); };
  function setReplace(show: boolean) { replacement.hidden = apply.hidden = !show; }
  return { node, refresh, setReplace, open(withReplace: boolean, selection: string) {
    node.hidden = false;
    setReplace(withReplace);
    if (selection && !selection.includes("\n")) query.value = selection;
    missed = false;
    refresh();
    query.focus();
    query.select();
  } };
}
