import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type SetStateAction } from "react";
import type { Conversation, MemoryEntry, Settings } from "../types";
import { DEFAULT_SETTINGS } from "../constants";
import { DEFAULT_PLUGIN_STATE, type PluginState } from "../plugins/catalog";
import { supabase } from "../lib/supabase";
import { AuthErrorScreen, AuthLoadingScreen } from "../auth/AuthScreen";
import { LOCAL_DEMO_MODE } from "../constants";

export interface UserWorkspace {
  conversations: Conversation[];
  activeId: string | null;
  memories: MemoryEntry[];
  settings: Settings;
  plugins: PluginState;
}

const DEFAULT_WORKSPACE: UserWorkspace = {
  conversations: [],
  activeId: null,
  memories: [],
  settings: DEFAULT_SETTINGS,
  plugins: DEFAULT_PLUGIN_STATE,
};
const LOCAL_DEMO_WORKSPACE_KEY = "nexora-local-demo-workspace-v1";
const workspaceWrites = new Map<string, Promise<void>>();

function readLocalDemoWorkspace() {
  try {
    const saved = window.localStorage.getItem(LOCAL_DEMO_WORKSPACE_KEY);
    return saved ? normalizeWorkspace(JSON.parse(saved)) : DEFAULT_WORKSPACE;
  } catch {
    return DEFAULT_WORKSPACE;
  }
}

function normalizeWorkspace(value: unknown): UserWorkspace {
  if (!value || typeof value !== "object" || Array.isArray(value)) return DEFAULT_WORKSPACE;
  const incoming = value as Partial<UserWorkspace>;
  return {
    ...DEFAULT_WORKSPACE,
    ...incoming,
    conversations: Array.isArray(incoming.conversations) ? incoming.conversations : [],
    memories: Array.isArray(incoming.memories) ? incoming.memories : [],
    settings: {
      ...DEFAULT_SETTINGS,
      ...(incoming.settings || {}),
      textSizePx: incoming.settings?.textSizePx ?? ({ sm: 13, md: 16, lg: 17 }[incoming.settings?.fontSize || "md"] || 16),
      passcode: { ...DEFAULT_SETTINGS.passcode, ...(incoming.settings?.passcode || {}) },
    },
    plugins: { ...DEFAULT_PLUGIN_STATE, ...(incoming.plugins || {}) },
  };
}

interface WorkspaceContextValue {
  workspace: UserWorkspace;
  updateWorkspace: (updater: (previous: UserWorkspace) => UserWorkspace) => void;
  syncError: string | null;
  pluginSaving: boolean;
  saveBeforeLeaving: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const localDemo = LOCAL_DEMO_MODE && !supabase;
  const [workspace, setWorkspace] = useState<UserWorkspace>(DEFAULT_WORKSPACE);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [pluginSaving, setPluginSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const lastQueued = useRef<UserWorkspace | null>(null);
  const pending = useRef<UserWorkspace | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    let active = true;
    setReady(false);
    setLoadError(null);
    setSyncError(null);
    if (localDemo) {
      const loaded = readLocalDemoWorkspace();
      lastQueued.current = loaded;
      pending.current = null;
      setWorkspace(loaded);
      setReady(true);
      return () => { active = false; };
    }
    if (!supabase) {
      setLoadError("Supabase is not configured in this build.");
      setReady(true);
      return () => { active = false; };
    }

    void (async () => {
      const { data, error } = await supabase
        .from("user_workspaces")
        .select("data")
        .eq("user_id", userId)
        .maybeSingle();
      if (!active) return;
      if (error) {
        setLoadError(`The private workspace could not be loaded. Check that supabase/schema.sql has been applied. ${error.message}`);
        setReady(true);
        return;
      }
      const loaded = normalizeWorkspace(data?.data);
      lastQueued.current = loaded;
      pending.current = null;
      setWorkspace(loaded);
      setReady(true);
    })().catch((error: unknown) => {
      if (!active) return;
      setLoadError(error instanceof Error ? error.message : "The private workspace could not be loaded.");
      setReady(true);
    });

    return () => { active = false; };
  }, [userId, retry, localDemo]);

  const flushWorkspace = useCallback(() => {
    window.clearTimeout(timer.current);
    const snapshot = pending.current;
    if (!snapshot || snapshot === lastQueued.current) return;
    const pluginsChanged = snapshot.plugins !== lastQueued.current?.plugins;
    pending.current = null;
    lastQueued.current = snapshot;
    if (localDemo) {
      try {
        window.localStorage.setItem(LOCAL_DEMO_WORKSPACE_KEY, JSON.stringify(snapshot));
        setSyncError(null);
      } catch {
        setSyncError("This browser could not save the local demo data.");
      }
      return;
    }
    const client = supabase;
    if (!client) return;
    const previous = workspaceWrites.get(userId) || Promise.resolve();
    const write = previous.catch(() => {}).then(async () => {
      const { error } = await client.from("user_workspaces").upsert({
        user_id: userId, data: snapshot, updated_at: new Date().toISOString(),
      }, { onConflict: "user_id" });
      if (error) throw new Error(error.message);
    });
    workspaceWrites.set(userId, write);
    if (pluginsChanged) setPluginSaving(true);
    void write.then(() => setSyncError(null), (error: unknown) => {
      if (lastQueued.current === snapshot) {
        lastQueued.current = null;
        pending.current = snapshot;
      }
      setSyncError(`Workspace changes could not be saved. ${error instanceof Error ? error.message : "Please retry."}`);
    }).finally(() => {
      if (pluginsChanged) setPluginSaving(false);
      if (workspaceWrites.get(userId) === write) workspaceWrites.delete(userId);
    });
  }, [userId, localDemo]);

  const saveBeforeLeaving = useCallback(async () => {
    flushWorkspace();
    await workspaceWrites.get(userId);
  }, [flushWorkspace, userId]);

  useEffect(() => {
    if (!ready || loadError || workspace === lastQueued.current) return;
    pending.current = workspace;
    // Plugin switches should persist promptly. Batch frequent chat updates.
    if (workspace.plugins !== lastQueued.current?.plugins) flushWorkspace();
    else timer.current = window.setTimeout(flushWorkspace, 650);
    return () => window.clearTimeout(timer.current);
  }, [workspace, ready, loadError, flushWorkspace]);

  useEffect(() => {
    const onVisibility = () => { if (document.visibilityState === "hidden") flushWorkspace(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      flushWorkspace();
    };
  }, [flushWorkspace]);

  const updateWorkspace = useCallback((updater: (previous: UserWorkspace) => UserWorkspace) => {
    setWorkspace((previous) => updater(previous));
  }, []);
  const contextValue = useMemo(() => ({ workspace, updateWorkspace, syncError, pluginSaving, saveBeforeLeaving }), [workspace, updateWorkspace, syncError, pluginSaving, saveBeforeLeaving]);

  if (!ready) return <AuthLoadingScreen message="Loading your private conversations and settings…" />;
  if (loadError) return <AuthErrorScreen message={loadError} onRetry={() => setRetry((value) => value + 1)} />;

  return <WorkspaceContext.Provider value={contextValue}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspaceSlice<K extends keyof UserWorkspace>(key: K): [UserWorkspace[K], (next: SetStateAction<UserWorkspace[K]>) => void] {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error("Workspace hooks must be used inside WorkspaceProvider.");
  const setSlice = useCallback((next: SetStateAction<UserWorkspace[K]>) => {
    context.updateWorkspace((previous) => ({
      ...previous,
      [key]: typeof next === "function"
        ? (next as (value: UserWorkspace[K]) => UserWorkspace[K])(previous[key])
        : next,
    }));
  }, [context.updateWorkspace, key]);
  return [context.workspace[key], setSlice];
}

export function useWorkspaceSyncError() {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error("useWorkspaceSyncError must be used inside WorkspaceProvider.");
  return context.syncError;
}

export function useSaveWorkspaceBeforeLeaving() {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error("Workspace hooks must be used inside WorkspaceProvider.");
  return context.saveBeforeLeaving;
}

export function usePluginSync() {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error("Workspace hooks must be used inside WorkspaceProvider.");
  return { saving: context.pluginSaving, error: context.syncError, retry: context.saveBeforeLeaving };
}
