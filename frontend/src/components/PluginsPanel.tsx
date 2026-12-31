import { useState } from "react";
import { FileIcon, ImageIcon, MemoryIcon, GlobeIcon, SparkIcon, CodeIcon, CalendarIcon } from "./Icons";
import { PLUGINS, type PluginId, type PluginState } from "../hooks/usePlugins";
import { usePluginSync } from "../workspace/WorkspaceProvider";

const ICONS = { image: ImageIcon, file: FileIcon, memory: MemoryIcon, globe: GlobeIcon, spark: SparkIcon, code: CodeIcon, calendar: CalendarIcon } as const;

export function PluginsPanel({ state, onToggle, onLaunch }: { state: PluginState; onToggle: (id: PluginId) => void; onLaunch: (prompt: string) => void }) {
  const sync = usePluginSync();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "enabled">("all");
  const enabledCount = PLUGINS.filter((plugin) => state[plugin.id]).length;
  const visible = PLUGINS.filter((plugin) => (filter === "all" || state[plugin.id]) && (plugin.name + " " + plugin.category + " " + plugin.description).toLowerCase().includes(query.toLowerCase().trim()));
  return <div className="plugins-page"><div className="plugins-content">
    <header className="plugins-heading"><div><p className="eyebrow">NEXORA WORKSPACE</p><h1>Plugin discovery</h1><p>Choose capabilities and shortcuts for your assistant.</p></div><span className="plugin-count">{enabledCount} of {PLUGINS.length} enabled</span></header>
    <div className="plugin-discovery"><input aria-label="Search plugins" placeholder="Search plugins" value={query} onChange={(event) => setQuery(event.target.value)} />
      <div className="settings-segment" role="group" aria-label="Filter plugins">{(["all", "enabled"] as const).map((item) => <button key={item} type="button" aria-pressed={filter === item} onClick={() => setFilter(item)}>{item === "all" ? "All" : "Enabled"}</button>)}</div>
    </div>
    <div className="plugin-sync" role="status" aria-live="polite">{sync.saving ? <><span className="generation-spinner" /> Saving plugin settings…</> : sync.error ? <>Changes could not be saved. <button type="button" onClick={() => void sync.retry().catch(() => {})}>Retry</button></> : "Changes are saved automatically."}</div>
    <div className="plugin-grid">{visible.map((plugin) => {
      const Icon = ICONS[plugin.icon];
      const enabled = state[plugin.id];
      const needsSearch = plugin.id === "weather" || plugin.id === "research";
      return <article className="plugin-card" key={plugin.id}>
        <div className="plugin-card-top"><span className="plugin-icon"><Icon width={22} height={22} /></span><span className={"plugin-status " + (enabled ? "enabled" : "")}>{enabled ? "Enabled" : "Disabled"}</span></div>
        <p className="plugin-category">{plugin.category}</p><h2>{plugin.name}</h2><p className="plugin-description">{plugin.description}</p>
        {needsSearch && <p className="plugin-detail">{state["web-search"] ? "Uses the workspace web search provider." : "Enable Web search to use this shortcut."}</p>}
        {"prompt" in plugin && enabled && <button className="settings-button self-start" type="button" disabled={needsSearch && !state["web-search"]} onClick={() => onLaunch(plugin.prompt)}>Open in chat</button>}
        <div className="plugin-card-footer"><span>{sync.saving ? "Saving…" : enabled ? "Active in workspace" : "Inactive"}</span>
          <button type="button" role="switch" aria-checked={enabled} disabled={sync.saving} aria-label={plugin.name} onClick={() => onToggle(plugin.id)} className={"plugin-switch " + (enabled ? "on" : "")}><span aria-hidden="true" /></button></div>
      </article>;
    })}</div>
    {!visible.length && <p className="settings-note">No plugins match your search.</p>}
  </div></div>;
}
