import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { Sidebar, type View } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { ChatView } from "./components/ChatView";
import { WelcomeScreen, type WelcomeAction } from "./components/WelcomeScreen";
import { TemporaryChatIcon } from "./components/Icons";
import { SpeechControls } from "./components/SpeechControls";
import { voicePreviewText } from "./utils/appearance";
import { SettingsShell } from "./components/SettingsShell";
import { ChatInput, type ChatInputHandle } from "./components/ChatInput";
import { MemoryPanel } from "./components/MemoryPanel";
import { ProfilePage } from "./components/ProfilePage";
import { SettingsPanel } from "./components/SettingsPanel";
import { LockScreen } from "./components/LockScreen";
import { PluginsPanel } from "./components/PluginsPanel";
import { SearchHistoryPanel } from "./components/SearchHistoryPanel";
import { useChats } from "./hooks/useChats";
import { useMemories } from "./hooks/useMemories";
import { useSettings } from "./hooks/useSettings";
import { useSpeech } from "./hooks/useSpeech";
import { usePlugins } from "./hooks/usePlugins";
import { API_URL, LOCAL_DEMO_MODE } from "./constants";
import { AuthScreen, AuthLoadingScreen, AuthSetupScreen } from "./auth/AuthScreen";
import { useAuth } from "./auth/AuthProvider";
import { WorkspaceProvider, useWorkspaceSyncError, useSaveWorkspaceBeforeLeaving } from "./workspace/WorkspaceProvider";
import { useProfile } from "./hooks/useProfile";
import { getAuthHeaders, supabaseConfigured } from "./lib/supabase";
import { verifyAdminAccess } from "./admin/api";
import type { BuddyMode, ChatMessage, Conversation, MemoryEntry, Settings } from "./types";
import type { FilePayload } from "./utils/uploads";
import { saveGeneratedImage, type GeneratedImageData } from "./utils/generatedImages";
import { ACCENT_COLORS } from "./constants";

const ImagesPanel = lazy(async () => {
  const module = await import("./components/ImagesPanel");
  return { default: module.ImagesPanel };
});
const AdminPage = lazy(async () => {
  const module = await import("./admin/AdminPage");
  return { default: module.AdminPage };
});

function readLegacyBrowserData() {
  const read = (key: string): unknown => {
    try { const stored = window.localStorage.getItem(key); return stored ? JSON.parse(stored) : null; }
    catch { return null; }
  };
  return {
    conversations: read("nexora-conversations"),
    activeId: read("nexora-active-chat"),
    memories: read("nexora-memories"),
    settings: read("nexora-settings"),
    plugins: read("nexora-plugins"),
  };
}

function hasLegacyBrowserData() {
  const legacy = readLegacyBrowserData();
  return (Array.isArray(legacy.conversations) && legacy.conversations.length > 0)
    || (Array.isArray(legacy.memories) && legacy.memories.length > 0)
    || Boolean(legacy.settings || legacy.plugins);
}

export default function App() {
  const auth = useAuth();

  if (!auth.configured) return <AuthSetupScreen />;
  if (auth.loading) return <AuthLoadingScreen />;
  if (auth.passwordRecovery) return <AuthScreen mode="recovery" onRecoveryComplete={auth.clearPasswordRecovery} />;
  if (!auth.user) return <AuthScreen />;
  if (!auth.user.email_confirmed_at && !auth.user.confirmed_at) {
    return <AuthScreen mode="verify" verificationEmail={auth.user.email || ""} />;
  }
  if (window.location.pathname === "/admin" || window.location.pathname.startsWith("/admin/")) {
    return <Suspense fallback={<AuthLoadingScreen message="Loading the admin dashboard…" />}><AdminPage /></Suspense>;
  }

  return <WorkspaceProvider key={auth.user.id} userId={auth.user.id}><AssistantApp user={auth.user} /></WorkspaceProvider>;
}

function AssistantApp({ user }: { user: User }) {
  const demoMode = LOCAL_DEMO_MODE && !supabaseConfigured;
  const auth = useAuth();
  const profile = useProfile(user);
  const workspaceSyncError = useWorkspaceSyncError();
  const saveBeforeLeaving = useSaveWorkspaceBeforeLeaving();
  const {
    conversations,
    activeConversation: savedActiveConversation,
    activeId,
    setActiveId,
    createConversation,
    deleteConversation,
    renameConversation,
    setConversationMode,
    addMessage,
    updateMessage,
    clearAllHistory,
    setConversations,
  } = useChats();

  const { memories, setMemories, addMemory, updateMemory, deleteMemory, clearMemories } = useMemories();
  const { settings, updateSettings } = useSettings();
  const plugins = usePlugins();
  const speech = useSpeech();

  const [view, setView] = useState<View>("chat");
  const [isThinking, setIsThinking] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [legacyDataAvailable, setLegacyDataAvailable] = useState(hasLegacyBrowserData);
  const [isAdmin, setIsAdmin] = useState(false);
  // Mode chosen before a conversation exists (the welcome screen has no chat yet)
  const [pendingMode, setPendingMode] = useState<BuddyMode>("friendly");
  const composerRef = useRef<ChatInputHandle>(null);
  const [draftRequest, setDraftRequest] = useState<{ id: number; text: string } | null>(null);
  const [temporaryActive, setTemporaryActive] = useState(false);
  const [temporaryConversation, setTemporaryConversation] = useState<Conversation | null>(null);
  const activeRequestRef = useRef<AbortController | null>(null);
  const temporaryScopeRef = useRef(0);
  const activeConversation = temporaryActive ? temporaryConversation : savedActiveConversation;
  const displayedView = useRef(view);
  const displayedConversation = useRef(activeConversation?.id);
  displayedView.current = view;
  displayedConversation.current = activeConversation?.id;

  useEffect(() => () => activeRequestRef.current?.abort(), []);

  useEffect(() => {
    if (demoMode) {
      setIsAdmin(false);
      return;
    }
    let current = true;
    void verifyAdminAccess().then(() => {
      if (current) setIsAdmin(true);
    }).catch(() => {
      if (current) setIsAdmin(false);
    });
    return () => { current = false; };
  }, [user.id, demoMode]);

  // The Profile page's display name wins if the user set one; otherwise
  // fall back to a "Name" memory entry the buddy may have picked up in chat.
  const userName =
    profile.profile.displayName || settings.displayName || memories.find((m) => m.label.toLowerCase() === "name")?.value || "";

  const saveProfileName = async (displayName: string) => {
    await profile.updateDisplayName(displayName);
    updateSettings({ displayName });
  };

  const signOut = async () => {
    try { await saveBeforeLeaving(); await auth.signOut(); }
    catch (error) { setError(error instanceof Error ? error.message : "Could not log out. Try again."); }
  };

  const importLegacyData = () => {
    const legacy = readLegacyBrowserData();
    const oldConversations = Array.isArray(legacy.conversations)
      ? legacy.conversations.filter((item): item is Conversation => Boolean(item && typeof item.id === "string" && Array.isArray(item.messages)))
      : [];
    const oldMemories = Array.isArray(legacy.memories)
      ? legacy.memories.filter((item): item is MemoryEntry => Boolean(item && typeof item.id === "string" && typeof item.label === "string" && typeof item.value === "string"))
      : [];
    const count = oldConversations.length + oldMemories.length;
    if (!confirm(`Copy ${oldConversations.length} conversations and ${oldMemories.length} memories from this browser into ${user.email || "this Nexora account"}? Import only if these browser data belong to you. Existing account data will be kept.`)) return;

    setConversations((current) => {
      const ids = new Set(current.map((item) => item.id));
      return [...oldConversations.filter((item) => !ids.has(item.id)), ...current];
    });
    setMemories((current) => {
      const ids = new Set(current.map((item) => item.id));
      return [...oldMemories.filter((item) => !ids.has(item.id)), ...current];
    });
    if (typeof legacy.activeId === "string" && oldConversations.some((item) => item.id === legacy.activeId)) {
      setActiveId((current) => current || legacy.activeId as string);
    }

    if (legacy.settings && typeof legacy.settings === "object" && !Array.isArray(legacy.settings)) {
      const old = legacy.settings as Partial<Settings>;
      const imported: Partial<Settings> = {};
      if (["dark", "light", "system"].includes(old.theme || "")) imported.theme = old.theme;
      if (["sm", "md", "lg"].includes(old.fontSize || "")) {
        imported.fontSize = old.fontSize;
        imported.textSizePx = { sm: 13, md: 16, lg: 17 }[old.fontSize!];
      }
      if (typeof old.personality === "string") imported.personality = old.personality.slice(0, 2000);
      if (typeof old.voiceInputEnabled === "boolean") imported.voiceInputEnabled = old.voiceInputEnabled;
      if (typeof old.voiceOutputEnabled === "boolean") imported.voiceOutputEnabled = old.voiceOutputEnabled;
      if (typeof old.voiceRate === "number" && old.voiceRate >= 0.5 && old.voiceRate <= 1.5) imported.voiceRate = old.voiceRate;
      if (typeof old.voiceURI === "string") imported.voiceURI = old.voiceURI;
      if (typeof old.displayName === "string") imported.displayName = old.displayName.slice(0, 80);
      if (ACCENT_COLORS.some((color) => color.id === old.accentColor)) imported.accentColor = old.accentColor;
      if (old.passcode && typeof old.passcode.enabled === "boolean") imported.passcode = old.passcode;
      updateSettings(imported);
    }

    if (legacy.plugins && typeof legacy.plugins === "object" && !Array.isArray(legacy.plugins)) {
      const old = legacy.plugins as Record<string, unknown>;
      plugins.replace({
        ...plugins.state,
        "image-analysis": typeof old["image-analysis"] === "boolean" ? old["image-analysis"] : true,
        "document-analysis": typeof old["document-analysis"] === "boolean" ? old["document-analysis"] : true,
        "memory-context": typeof old["memory-context"] === "boolean" ? old["memory-context"] : true,
      });
    }
    setLegacyDataAvailable(false);
    setError(null);
    if (count === 0) setError("No legacy conversations or memories were found. Any saved settings and plugin choices were imported.");
  };

  const createTemporaryConversation = (): Conversation => ({
    id: crypto.randomUUID(),
    title: "Temporary chat",
    mode: pendingMode,
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const startTemporaryChat = () => {
    activeRequestRef.current?.abort();
    activeRequestRef.current = null;
    temporaryScopeRef.current += 1;
    setTemporaryConversation(createTemporaryConversation());
    setTemporaryActive(true);
    setIsThinking(false);
    setError(null);
    setView("chat");
  };

  const exitTemporaryChat = () => {
    activeRequestRef.current?.abort();
    activeRequestRef.current = null;
    temporaryScopeRef.current += 1;
    setTemporaryActive(false);
    setTemporaryConversation(null);
    setIsThinking(false);
    setError(null);
  };

  const ensureConversation = () => {
    if (temporaryActive) {
      if (temporaryConversation) return temporaryConversation.id;
      const conversation = createTemporaryConversation();
      setTemporaryConversation(conversation);
      return conversation.id;
    }
    if (savedActiveConversation) return savedActiveConversation.id;
    return createConversation(pendingMode);
  };

  const addConversationMessage = (id: string, message: ChatMessage) => {
    if (!temporaryActive) {
      addMessage(id, message);
      return;
    }
    setTemporaryConversation((current) => {
      if (!current || current.id !== id) return current;
      const conversation = current;
      const firstUserMessage = conversation.messages.length === 0 && message.role === "user";
      const title = firstUserMessage
        ? message.content.trim().replace(/\s+/g, " ").slice(0, 40) || "Temporary chat"
        : conversation.title;
      return { ...conversation, title, messages: [...conversation.messages, message], updatedAt: Date.now() };
    });
  };

  const updateConversationMessage = (id: string, messageId: string, content: string, geminiSteps?: Record<string, unknown>[]) => {
    if (!temporaryActive) {
      updateMessage(id, messageId, content, geminiSteps);
      return;
    }
    setTemporaryConversation((current) => {
      if (!current || current.id !== id) return current;
      return {
        ...current,
        messages: current.messages.map((message) => message.id === messageId ? { ...message, content, ...(geminiSteps ? { geminiSteps } : {}) } : message),
        updatedAt: Date.now(),
      };
    });
  };

  const sendMessage = async (text: string, attachments: FilePayload[] = []) => {
    if (activeRequestRef.current) return;
    const convoId = ensureConversation();
    setError(null);

    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: text,
      createdAt: Date.now(),
      attachments: attachments.map(({ name, mimeType, size, uploadId }) => ({ name, mimeType, size, uploadId })),
    };
    addConversationMessage(convoId, userMessage);
    if (demoMode) {
      setError("Live AI replies are unavailable in local demo mode. Configure Supabase and an AI provider to chat.");
      return;
    }

    const convo = temporaryActive
      ? temporaryConversation
      : conversations.find((c) => c.id === convoId) || savedActiveConversation;
    const mode = convo?.mode || pendingMode;
    const history = [...(convo?.messages || []), userMessage];

    const assistantMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: "assistant",
      content: "",
      createdAt: Date.now(),
    };

    setIsThinking(true);
    const requestController = new AbortController();
    activeRequestRef.current = requestController;
    const requestScope = temporaryScopeRef.current;
    const requestTimeout = window.setTimeout(() => requestController.abort(), 360_000);

    try {
      const imagePrompt = /^\/image(?:\s+([\s\S]+))?$/i.exec(text.trim());
      if (imagePrompt) {
        if (!plugins.state["image-generation"]) throw new Error("Enable the Image generation plugin to generate images.");
        const prompt = imagePrompt[1]?.trim();
        if (!prompt || attachments.length) throw new Error("Use /image followed by a description without attachments.");
        const response = await fetch(`${API_URL}/api/images/generate`, {
          method: "POST", headers: { "Content-Type": "application/json", ...(await getAuthHeaders()) },
          signal: requestController.signal, body: JSON.stringify({ prompt }),
        });
        const result = await response.json().catch(() => null) as (GeneratedImageData & { provider?: string; error?: string }) | null;
        if (!response.ok || !result?.data) throw new Error(result?.error || "Image generation failed. Please try again.");
        const image = temporaryActive
          ? { generatedImageDataUrl: "data:" + result.mimeType + ";base64," + result.data }
          : { generatedImageId: await saveGeneratedImage(result, prompt, user.id) };
        if (temporaryScopeRef.current !== requestScope) return;
        addConversationMessage(convoId, { ...assistantMessage, content: "Generated image: " + prompt, provider: result.provider, ...image });
        return;
      }
      const response = await fetch(`${API_URL}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await getAuthHeaders()) },
        signal: requestController.signal,
        body: JSON.stringify({
          messages: history.map((m) => {
            const files = (m.id === userMessage.id ? attachments : m.attachments || [])
              .filter((file) => file.mimeType.startsWith("image/")
                ? plugins.state["image-analysis"] : plugins.state["document-analysis"])
              .map(({ name, mimeType, size, uploadId }) => ({ name, mimeType, size, uploadId }));
            return { role: m.role, content: m.content, ...(files.length ? { attachments: files } : {}),
              ...(m.role === "assistant" && m.geminiSteps ? { geminiSteps: m.geminiSteps } : {}) };
          }),
          mode,
          temporary: temporaryActive,
          webSearchEnabled: plugins.state["web-search"],
          memories: !temporaryActive && plugins.state["memory-context"] ? memories : [],
          userName: temporaryActive ? "" : userName,
          personality: settings.personality,
        }),
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        let result: { error?: string } | null = null;
        try { result = JSON.parse(body); } catch { /* use status text below */ }
        throw new Error(result?.error || `The chat request failed (HTTP ${response.status}).`);
      }
      if (!response.body) throw new Error("The backend did not return a response stream. Check the backend connection and retry.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let fullText = "";
      let streamError: string | null = null;
      let geminiSteps: Record<string, unknown>[] | undefined;
      let answeringProvider: string | undefined;
      let assistantStarted = false;
      let renderFrame: number | null = null;
      const renderText = () => {
        renderFrame = null;
        updateConversationMessage(convoId, assistantMessage.id, fullText);
      };

      const handleEvent = (event: string) => {
        const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart()).join("\n");
        if (!data) return;
        try {
          const payload = JSON.parse(data);
          if (typeof payload.provider === "string") answeringProvider = payload.provider;
          if (payload.delta) {
            if (!assistantStarted) {
              addConversationMessage(convoId, { ...assistantMessage, provider: answeringProvider });
              assistantStarted = true;
            }
            fullText += payload.delta;
            if (renderFrame === null) renderFrame = window.requestAnimationFrame(renderText);
          }
          if (payload.done && Array.isArray(payload.geminiSteps)) geminiSteps = payload.geminiSteps;
          if (payload.error) streamError = payload.error;
        } catch {
          streamError = "The backend returned an invalid response stream. Retry the message.";
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() || "";
        events.forEach(handleEvent);
      }
      if (buffer.trim()) handleEvent(buffer);
      if (renderFrame !== null) {
        window.cancelAnimationFrame(renderFrame);
        renderText();
      }

      if (streamError) throw new Error(streamError);
      if (!fullText.trim()) throw new Error("The AI provider returned an empty answer. Try sending the message again.");
      if (geminiSteps) updateConversationMessage(convoId, assistantMessage.id, fullText, geminiSteps);

      if (settings.voiceOutputEnabled && fullText && displayedView.current === "chat" && displayedConversation.current === convoId) {
        speech.speak(fullText, settings.voiceRate, settings.voiceURI, settings.voiceLanguage, { autoDetect: settings.voiceAutoDetect !== false, provider: settings.voiceProvider || "browser", cloudVoice: settings.cloudVoice || "female" });
      }
    } catch (err) {
      if (activeRequestRef.current === requestController) setIsThinking(false);
      if (requestScope !== temporaryScopeRef.current) return;
      const message = err instanceof Error ? err.message : "";
      setError(err instanceof DOMException && err.name === "AbortError"
        ? "The AI request timed out. Check the backend connection and try again."
        : message.toLowerCase() === "failed to fetch"
          ? "Couldn't reach the AI backend. Check that it is running and that its allowed website origin matches this page."
          : message || "Couldn't get a reply. Check the backend connection and try again.");
    } finally {
      window.clearTimeout(requestTimeout);
      if (activeRequestRef.current === requestController) {
        activeRequestRef.current = null;
        setIsThinking(false);
      }
    }
  };

  const handleMicToggle = () => {
    if (speech.isListening) {
      speech.stopListening();
    } else {
      speech.startListening(settings.voiceLanguage);
    }
  };

  const addGeneratedImageToChat = (imageId: string, prompt: string) => {
    const convoId = ensureConversation();
    addConversationMessage(convoId, {
      id: crypto.randomUUID(),
      role: "assistant",
      content: `Generated image: ${prompt}`,
      createdAt: Date.now(),
      generatedImageId: imageId,
    });
    setView("chat");
    setError(null);
  };

  const handleClearConversation = () => {
    if (!activeConversation) return;
    if (!confirm(temporaryActive ? "Clear this temporary conversation? Its current messages will be discarded." : "Clear this conversation?")) return;
    if (temporaryActive) {
      activeRequestRef.current?.abort();
      activeRequestRef.current = null;
      temporaryScopeRef.current += 1;
      setTemporaryConversation(createTemporaryConversation());
      setIsThinking(false);
    } else {
      deleteConversation(activeConversation.id);
    }
    setError(null);
  };

  const changeView = (nextView: View) => {
    if (nextView !== view) speech.stopSpeaking();
    if (temporaryActive && nextView !== "chat") exitTemporaryChat();
    setError(null);
    setView(nextView);
  };

  if (settings.passcode.enabled && settings.passcode.hash && !unlocked) {
    return <LockScreen hash={settings.passcode.hash} onUnlock={() => setUnlocked(true)} />;
  }

  const currentMode = activeConversation?.mode ?? pendingMode;
  const hasMessages = Boolean(activeConversation?.messages.length);
  const speechControls = speech.isSpeaking ? <SpeechControls paused={speech.isPaused} onPause={speech.pauseSpeaking}
    onResume={speech.resumeSpeaking} onStop={speech.stopSpeaking} /> : null;

  const handleWelcomeAction = (action: WelcomeAction) => {
    if (action === "file") { composerRef.current?.openFiles(); return; }
    const text = action === "image" ? "/image " : action === "search" ? "Search the web for " : action.prompt;
    composerRef.current?.setDraft(text);
  };

  const input = (
    <ChatInput
      ref={composerRef}
      draftRequest={draftRequest}
      onDraftConsumed={() => setDraftRequest(null)}
      imageGenerationEnabled={plugins.state["image-generation"]}
      onSend={sendMessage}
      disabled={isThinking}
      voiceSupported={settings.voiceInputEnabled && speech.speechRecognitionSupported}
      isListening={speech.isListening}
      onToggleListening={handleMicToggle}
      liveTranscript={speech.isListening ? speech.transcript : undefined}
      mode={currentMode}
      onModeChange={(mode) => {
        if (temporaryActive && activeConversation) {
          setTemporaryConversation((current) => current ? { ...current, mode } : current);
        } else if (savedActiveConversation) {
          setConversationMode(savedActiveConversation.id, mode);
        } else {
          setPendingMode(mode);
        }
      }}
      autoFocus
      imageAnalysisEnabled={plugins.state["image-analysis"]}
      documentAnalysisEnabled={plugins.state["document-analysis"]}
      uploadsEnabled={!demoMode}
    />
  );

  const primaryView = view === "chat" || view === "plugins" || view === "images" || view === "search-history";
  const pageTitle = temporaryActive ? "Temporary chat" : view === "plugins" ? "Plugins" : view === "images" ? "Image studio" : view === "search-history" ? "Search history" : hasMessages ? activeConversation!.title : "Nexora";

  return (
    <div className="workspace-app flex h-dvh min-h-0 w-full overflow-hidden bg-base-900 font-body">
      {primaryView && (
        <Sidebar
          conversations={conversations}
          activeId={temporaryActive ? null : activeId}
          onSelect={(id) => { speech.stopSpeaking(); if (temporaryActive) exitTemporaryChat(); setActiveId(id); }}
          onNewChat={() => { speech.stopSpeaking(); if (temporaryActive) exitTemporaryChat(); setError(null); setActiveId(null); }}
          onNewTemporaryChat={startTemporaryChat}
          temporaryActive={temporaryActive}
          onRename={renameConversation}
          onDelete={deleteConversation}
          view={view}
          onChangeView={changeView}
          userName={userName}
          userEmail={user.email || ""}
          avatarUrl={profile.profile.avatarUrl}
          emailVerified={Boolean(user.email_confirmed_at || user.confirmed_at)}
          isAdmin={isAdmin}
          demoMode={demoMode}
          onOpenAdmin={() => window.location.assign("/admin")}
          onSwitchAccount={signOut}
          onLogout={signOut}
          isOpen={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
        />
      )}

      {primaryView ? (
        <main className={"app-main flex-1 flex flex-col min-w-0 min-h-0" + (temporaryActive ? " temporary-workspace" : "")}>
          <TopBar
            title={pageTitle}
            onClear={view === "chat" ? handleClearConversation : () => {}}
            onOpenSidebar={() => setSidebarOpen(true)}
            hasMessages={view === "chat" && hasMessages}
            temporary={temporaryActive}
            onExitTemporary={exitTemporaryChat}
          />
          {demoMode && <div role="status" className="border-b border-amber-200/10 bg-amber-300/[0.045] px-4 py-2 text-center text-[11px] text-amber-100/75">Local demo · data stays in this browser · live AI and images need account and provider setup</div>}

          {view === "chat" && speech.speechError && <div role="status" className="settings-note mx-4">{speech.speechError}</div>}
          {view === "chat" && error && (
            <div className="mx-4 mb-2 sm:mx-auto sm:max-w-3xl w-auto px-4 py-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-300 text-sm">
              {error}
            </div>
          )}

          {view === "chat" && temporaryActive && (
            <section className="temporary-banner" aria-label="Temporary chat">
              <span className="temporary-icon"><TemporaryChatIcon width={23} height={23} /></span>
              <div><h2>Temporary chat</h2><p>Messages aren’t saved to chat history. The AI service processes your prompts to reply.</p></div>
              <button type="button" onClick={exitTemporaryChat}>Exit temporary chat</button>
            </section>
          )}

          {workspaceSyncError && <div role="status" className="mx-4 mb-2 sm:mx-auto sm:max-w-3xl w-auto px-4 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-200 text-xs">{workspaceSyncError}</div>}

          {view === "chat" && (hasMessages || isThinking) ? (
            <>
              <ChatView
                messages={activeConversation?.messages || []}
                isThinking={isThinking}
                onSpeak={(text) => speech.speak(text, settings.voiceRate, settings.voiceURI, settings.voiceLanguage, { autoDetect: settings.voiceAutoDetect !== false, provider: settings.voiceProvider || "browser", cloudVoice: settings.cloudVoice || "female" })}
                canSpeak={speech.speechSynthesisSupported || speech.cloudSpeechAvailable}
              />
              <div className="shrink-0 px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-2 sm:px-6 sm:pb-4">{speechControls}{input}</div>
            </>
          ) : view === "chat" ? (
            <WelcomeScreen userName={userName} onAction={handleWelcomeAction}
              filesEnabled={!demoMode && (plugins.state["image-analysis"] || plugins.state["document-analysis"])}
              imagesEnabled={!demoMode && plugins.state["image-generation"]} searchEnabled={plugins.state["web-search"]}>
              {input}
            </WelcomeScreen>
          ) : view === "plugins" ? (
            <PluginsPanel state={plugins.state} onToggle={plugins.toggle} onLaunch={(text) => { setDraftRequest({ id: Date.now(), text }); setView("chat"); }} />
          ) : view === "search-history" ? (
            <SearchHistoryPanel />
          ) : view === "images" ? (
            <Suspense fallback={<div className="flex flex-1 items-center justify-center gap-2 text-sm text-base-50/50"><span className="generation-spinner" /> Loading image studio…</div>}>
              {plugins.state["image-generation"] ? <ImagesPanel user={user} onAddToChat={addGeneratedImageToChat} /> : <div className="settings-note m-6">Image generation is disabled. <button className="settings-button" onClick={() => setView("plugins")}>Open plugins</button></div>}
            </Suspense>
          ) : (
            null
          )}
        </main>
      ) : (
        <SettingsShell view={view} onChangeView={changeView} demoMode={demoMode}>
          {view === "memory" && (
            <MemoryPanel
              memories={memories}
              onAdd={addMemory}
              onUpdate={updateMemory}
              onDelete={deleteMemory}
              onClearAll={clearMemories}
            />
          )}
          {view === "profile" && <ProfilePage
            settings={settings}
            onUpdate={updateSettings}
            user={user}
            profile={profile.profile}
            profileLoading={profile.loading}
            profileError={profile.error}
            onSaveName={saveProfileName}
            onSaveUsername={profile.updateUsername}
            onUploadAvatar={profile.uploadAvatar}
            onRemoveAvatar={profile.removeAvatar}
            onSignOut={signOut}
            onChangeEmail={auth.updateEmail}
            onChangePassword={auth.updatePassword}
            onSignOutOtherSessions={auth.signOutOtherSessions}
            onSignOutEverywhere={auth.signOutEverywhere}
          />}
          {view === "settings" && (
            <SettingsPanel
              settings={settings}
              onOpenProfile={demoMode ? undefined : () => changeView("profile")}
              onUpdate={updateSettings}
              onClearMemories={clearMemories}
              onClearHistory={clearAllHistory}
              voiceInputSupported={speech.speechRecognitionSupported}
              voiceOutputSupported={speech.speechSynthesisSupported || speech.cloudSpeechAvailable}
              cloudSpeechAvailable={speech.cloudSpeechAvailable}
              speechError={speech.speechError}
              voices={speech.voices}
              onPreviewVoice={(voiceURI, language) => speech.speak(voicePreviewText(language), settings.voiceRate, voiceURI, language, { autoDetect: false, provider: settings.voiceProvider || "browser", cloudVoice: settings.cloudVoice || "female" })}
              speechControls={speechControls}
              hasLegacyData={legacyDataAvailable}
              onImportLegacyData={importLegacyData}
            />
          )}
        </SettingsShell>
      )}
    </div>
  );
}
