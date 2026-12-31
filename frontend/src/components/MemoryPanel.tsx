import { useState } from "react";
import type { MemoryEntry } from "../types";

interface Props {
  memories: MemoryEntry[];
  onAdd: (label: string, value: string) => void;
  onUpdate: (id: string, label: string, value: string) => void;
  onDelete: (id: string) => void;
  onClearAll: () => void;
}

export function MemoryPanel({ memories, onAdd, onUpdate, onDelete, onClearAll }: Props) {
  const [label, setLabel] = useState("");
  const [value, setValue] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editValue, setEditValue] = useState("");

  const handleAdd = () => {
    if (!label.trim() || !value.trim()) return;
    onAdd(label, value);
    setLabel("");
    setValue("");
  };

  const startEdit = (m: MemoryEntry) => {
    setEditingId(m.id);
    setEditLabel(m.label);
    setEditValue(m.value);
  };

  const commitEdit = () => {
    if (editingId) onUpdate(editingId, editLabel, editValue);
    setEditingId(null);
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8 sm:py-8 max-w-2xl mx-auto w-full">
      <h1 className="font-display text-xl font-bold text-base-50 mb-1">🧠 Memory</h1>
      <p className="text-sm text-base-50/50 mb-6">
        Things your buddy remembers about you — like your name, interests, projects, goals, and
        preferences. Add, edit, or remove anything below.
      </p>

      <div className="bg-surface rounded-2xl border border-white/5 p-4 mb-6">
        <p className="text-xs font-medium text-base-50/50 mb-3 uppercase tracking-wide">
          Add a memory
        </p>
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Label (e.g. Name, Goal)"
            className="flex-1 bg-surface-light rounded-lg px-3 py-2 text-sm text-base-50 outline-none border border-transparent focus:border-ember/40"
          />
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="Value (e.g. Alex)"
            onKeyDown={(e) => e.key === "Enter" && handleAdd()}
            className="flex-[2] bg-surface-light rounded-lg px-3 py-2 text-sm text-base-50 outline-none border border-transparent focus:border-ember/40"
          />
          <button
            onClick={handleAdd}
            disabled={!label.trim() || !value.trim()}
            className="px-4 py-2 rounded-lg bg-ember text-onaccent text-sm font-medium disabled:opacity-30 hover:brightness-110 transition-all"
          >
            Add
          </button>
        </div>
      </div>

      {memories.length === 0 ? (
        <div className="text-center py-12">
          <p className="text-base-50/30 text-sm">
            No memories yet. Your buddy will start noticing things as you chat, or you can add some
            yourself above.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {memories.map((m) => (
            <div
              key={m.id}
              className="bg-surface rounded-xl border border-white/5 p-3 flex items-start gap-3"
            >
              {editingId === m.id ? (
                <div className="flex-1 flex flex-col sm:flex-row gap-2">
                  <input
                    value={editLabel}
                    onChange={(e) => setEditLabel(e.target.value)}
                    className="flex-1 bg-surface-light rounded-lg px-2.5 py-1.5 text-sm text-base-50 outline-none"
                  />
                  <input
                    value={editValue}
                    onChange={(e) => setEditValue(e.target.value)}
                    className="flex-[2] bg-surface-light rounded-lg px-2.5 py-1.5 text-sm text-base-50 outline-none"
                  />
                  <button
                    onClick={commitEdit}
                    className="text-xs px-3 py-1.5 rounded-lg bg-ember/15 text-ember"
                  >
                    Save
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs text-ember font-medium">{m.label}</p>
                    <p className="text-sm text-base-50/80 break-words">{m.value}</p>
                  </div>
                  <button
                    onClick={() => startEdit(m)}
                    className="text-xs text-base-50/40 hover:text-ember px-1 shrink-0"
                  >
                    ✎
                  </button>
                  <button
                    onClick={() => onDelete(m.id)}
                    className="text-xs text-base-50/40 hover:text-red-400 px-1 shrink-0"
                  >
                    🗑
                  </button>
                </>
              )}
            </div>
          ))}

          <button
            onClick={() => confirm("Delete all memories?") && onClearAll()}
            className="text-xs text-base-50/30 hover:text-red-400 mt-4"
          >
            Clear all memories
          </button>
        </div>
      )}
    </div>
  );
}
