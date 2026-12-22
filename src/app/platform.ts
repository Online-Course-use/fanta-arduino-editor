import { blankSketch } from "../sketch/model.js";
import type { SketchStore } from "../sketch/types.js";
import type { HostHandlers, HostBridge } from "../host/types.js";
import type { createWorkbench } from "../workbench/index.js";

export function connectPlatform(store: SketchStore,
  ui: Pick<ReturnType<typeof createWorkbench>, "setReadonly" | "load" | "setSaveState" | "notice">,
  start: (handlers: HostHandlers) => HostBridge,
  events: { beforeLoad(refresh: boolean): void; changed(): void; visible(value: boolean): void; download(): void }) {
  let loading = false;
  const bridge = start({
    loadProject(sketch, options) {
      events.beforeLoad(options.preserveView);
      loading = true;
      try {
        ui.load(sketch ?? blankSketch(), { preserveView: options.preserveView });
        ui.setReadonly(options.readonly);
      } finally { loading = false; }
    },
    snapshot: () => store.get(),
    setReadonly: value => ui.setReadonly(value),
    saveState: state => ui.setSaveState(state),
    setVisible: events.visible,
  });
  if (bridge.parentOriginRejected) { ui.setReadonly(true); ui.notice("host.authorized"); }
  let revision = store.revision();
  const unsubscribe = store.subscribe(() => {
    if (store.revision() === revision) return;
    revision = store.revision();
    if (loading) return;
    events.changed();
    bridge.notifyChanged();
  });
  return { bridge, dispose: unsubscribe,
    save() { if (bridge.embedded) bridge.requestSave(); else events.download(); },
  };
}
