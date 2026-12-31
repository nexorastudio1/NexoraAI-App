import { useCallback, useEffect, useState } from "react";
import { deleteOwnSearchHistory, loadOwnSearchHistory, type SearchHistoryItem } from "../admin/api";
import { TrashIcon } from "./Icons";

function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown date" : date.toLocaleString();
}

export function SearchHistoryPanel() {
  const [items, setItems] = useState<SearchHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setItems(await loadOwnSearchHistory());
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Search history could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const removeItem = async (item: SearchHistoryItem) => {
    if (!confirm("Delete this search from your history?")) return;
    setBusyId(item.id);
    setError("");
    try {
      await deleteOwnSearchHistory(item.id);
      setItems((current) => current.filter((entry) => entry.id !== item.id));
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Search history could not be deleted.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="flex-1 min-h-0 overflow-y-auto px-4 py-6 sm:px-8 sm:py-8">
      <div className="mx-auto w-full max-w-3xl">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between mb-6">
          <div>
            <p className="text-xs uppercase tracking-[0.14em] text-base-50/35">Your account</p>
            <h1 className="mt-1 font-display text-xl font-bold text-base-50">Search history</h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-base-50/50">Web searches used to answer current questions are saved privately to your account. You can remove any entry.</p>
          </div>
          <button type="button" onClick={() => void refresh()} disabled={loading} className="shrink-0 rounded-xl border border-white/10 bg-surface px-3 py-2 text-sm text-base-50/70 hover:text-base-50 disabled:opacity-50">
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
        {error && <p role="alert" className="mb-4 rounded-xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-sm text-red-200">{error}</p>}
        <div className="rounded-2xl border border-white/[0.08] bg-surface p-3 sm:p-4">
          {loading && items.length === 0 ? <p className="p-4 text-sm text-base-50/40">Loading your searches…</p>
            : items.length === 0 ? <p className="p-4 text-sm text-base-50/40">No web searches have been saved yet.</p>
              : <ul className="divide-y divide-white/[0.06]">
                {items.map((item) => (
                  <li key={item.id} className="flex items-start gap-3 px-2 py-4 sm:px-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm leading-6 text-base-50/85">{item.query}</p>
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-base-50/40">
                        <span className="uppercase tracking-wide">{item.search_type}</span>
                        <time>{dateLabel(item.created_at)}</time>
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label="Delete search history entry"
                      disabled={busyId === item.id}
                      onClick={() => void removeItem(item)}
                      className="rounded-lg p-2 text-base-50/40 hover:bg-red-400/10 hover:text-red-200 disabled:opacity-50"
                    >
                      <TrashIcon width={16} height={16} />
                    </button>
                  </li>
                ))}
              </ul>}
        </div>
        <p className="mt-3 text-xs text-base-50/35">Regular chat messages are not copied into search history.</p>
      </div>
    </section>
  );
}
