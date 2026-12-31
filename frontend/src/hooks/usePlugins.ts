import { useWorkspaceSlice } from "../workspace/WorkspaceProvider";
import { DEFAULT_PLUGIN_STATE, type PluginId, type PluginState } from "../plugins/catalog";

export { DEFAULT_PLUGIN_STATE, PLUGINS } from "../plugins/catalog";
export type { PluginId, PluginState } from "../plugins/catalog";

export function usePlugins() {
  const [state, setState] = useWorkspaceSlice("plugins");
  const toggle = (id: PluginId) => setState((current) => ({ ...DEFAULT_PLUGIN_STATE, ...current, [id]: !current[id] }));
  const replace = (next: PluginState) => setState({ ...DEFAULT_PLUGIN_STATE, ...next });
  return { state: { ...DEFAULT_PLUGIN_STATE, ...state }, toggle, replace };
}
