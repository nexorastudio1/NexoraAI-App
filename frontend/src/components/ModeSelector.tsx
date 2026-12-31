import { MODES } from "../constants";
import type { BuddyMode } from "../types";

interface Props {
  value: BuddyMode;
  onChange: (mode: BuddyMode) => void;
  compact?: boolean;
}

export function ModeSelector({ value, onChange, compact }: Props) {
  if (compact) {
    return (
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as BuddyMode)}
        title="Assistant mode"
        className="bg-transparent hover:bg-white/10 rounded-full px-3 py-1.5 text-sm text-base-50/80 outline-none cursor-pointer transition-colors"
      >
        {MODES.map((m) => (
          <option key={m.id} value={m.id} className="bg-surface-light text-base-50">
            {m.emoji} {m.label}
          </option>
        ))}
      </select>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      {MODES.map((m) => (
        <button
          key={m.id}
          onClick={() => onChange(m.id)}
          className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm transition-all border ${
            value === m.id
              ? "bg-ember/15 border-ember/50 text-ember"
              : "bg-surface-light border-white/5 text-base-50/70 hover:border-white/15"
          }`}
          title={m.description}
        >
          <span>{m.emoji}</span>
          <span>{m.label}</span>
        </button>
      ))}
    </div>
  );
}
