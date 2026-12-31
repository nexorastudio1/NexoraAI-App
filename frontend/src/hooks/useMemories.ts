import { useCallback } from "react";
import type { MemoryEntry } from "../types";
import { useWorkspaceSlice } from "../workspace/WorkspaceProvider";

export function useMemories() {
  const [memories, setMemories] = useWorkspaceSlice("memories");

  const addMemory = useCallback(
    (label: string, value: string) => {
      if (!label.trim() || !value.trim()) return;
      const entry: MemoryEntry = {
        id: crypto.randomUUID(),
        label: label.trim(),
        value: value.trim(),
        createdAt: Date.now(),
      };
      setMemories((prev) => [entry, ...prev]);
    },
    [setMemories]
  );

  const updateMemory = useCallback(
    (id: string, label: string, value: string) => {
      setMemories((prev) => prev.map((m) => (m.id === id ? { ...m, label, value } : m)));
    },
    [setMemories]
  );

  const deleteMemory = useCallback(
    (id: string) => {
      setMemories((prev) => prev.filter((m) => m.id !== id));
    },
    [setMemories]
  );

  const clearMemories = useCallback(() => {
    setMemories([]);
  }, [setMemories]);

  return { memories, setMemories, addMemory, updateMemory, deleteMemory, clearMemories };
}
