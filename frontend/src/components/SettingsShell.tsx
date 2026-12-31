import type { ReactNode } from "react";
import { BackIcon, MemoryIcon, SettingsIcon, UserIcon } from "./Icons";
import type { View } from "./Sidebar";

interface Props {
  view: View;
  onChangeView: (v: View) => void;
  children: ReactNode;
  demoMode?: boolean;
}

const TABS: { id: View; label: string; icon: ReactNode }[] = [
  { id: "settings", label: "General", icon: <SettingsIcon /> },
  { id: "profile", label: "Profile", icon: <UserIcon /> },
  { id: "memory", label: "Memory", icon: <MemoryIcon /> },
];

// Full-page settings layout: its own left nav (like a account/settings screen)
// on desktop, and a row of tabs on mobile.
export function SettingsShell({ view, onChangeView, children, demoMode = false }: Props) {
  return (
    <div className="flex flex-1 min-h-0 min-w-0 flex-col lg:flex-row">
      <aside className="settings-nav lg:w-64 shrink-0 lg:border-r border-white/10 bg-base-950 p-3 lg:p-4">
        <button
          onClick={() => onChangeView("chat")}
          className="flex items-center gap-3 px-3 py-2 mb-2 rounded-lg text-sm text-base-50/80 hover:bg-white/5 transition-colors"
        >
          <BackIcon /> Back to app
        </button>
        <nav className="flex lg:flex-col gap-1 overflow-x-auto">
          {TABS.filter((tab) => !(demoMode && tab.id === "profile")).map((t) => (
            <button
              key={t.id}
              onClick={() => onChangeView(t.id)}
              className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm whitespace-nowrap transition-colors ${
                view === t.id ? "bg-white/10 text-base-50" : "text-base-50/70 hover:bg-white/5"
              }`}
            >
              <span className="text-base-50/60">{t.icon}</span>
              {t.label}
            </button>
          ))}
        </nav>
      </aside>
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">{children}</div>
    </div>
  );
}
