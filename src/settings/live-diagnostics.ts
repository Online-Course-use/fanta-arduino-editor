import type { SettingsStore } from "./index.js";

export function liveDiagnosticsCheckbox(settings: SettingsStore) {
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = !!settings.get().liveDiagnostics;
  input.onchange = () => settings.update({ liveDiagnostics: input.checked });
  return input;
}
