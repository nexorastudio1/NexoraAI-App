import { useCallback, useEffect } from "react";
import { useWorkspaceSlice } from "../workspace/WorkspaceProvider";
import type { BuddyMode, ChatMessage, Conversation } from "../types";

function newId() {
  return crypto.randomUUID();
}

function titleFromFirstMessage(text: string) {
  const trimmed = text.trim().replace(/\s+/g, " ");
  if (trimmed.length <= 40) return trimmed || "New chat";
  return trimmed.slice(0, 40).trimEnd() + "…";
}

export function useChats() {
  const [conversations, setConversations] = useWorkspaceSlice("conversations");
  const [activeId, setActiveId] = useWorkspaceSlice("activeId");

  useEffect(() => {
    const validModes = ["friendly", "coding", "study", "creative"];
    if (!conversations.some((conversation) => !validModes.includes(conversation.mode))) return;
    setConversations((previous) => previous.map((conversation) => ({
      ...conversation,
      mode: validModes.includes(conversation.mode) ? conversation.mode : "friendly",
    })));
  }, [conversations, setConversations]);

  const activeConversation = conversations.find((c) => c.id === activeId) || null;

  const createConversation = useCallback(
    (mode: BuddyMode = "friendly") => {
      const convo: Conversation = {
        id: newId(),
        title: "New chat",
        mode,
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      setConversations((prev) => [convo, ...prev]);
      setActiveId(convo.id);
      return convo.id;
    },
    [setConversations, setActiveId]
  );

  const deleteConversation = useCallback(
    (id: string) => {
      setConversations((prev) => prev.filter((c) => c.id !== id));
      setActiveId((current) => (current === id ? null : current));
    },
    [setConversations, setActiveId]
  );

  const renameConversation = useCallback(
    (id: string, title: string) => {
      setConversations((prev) =>
        prev.map((c) => (c.id === id ? { ...c, title: title.trim() || c.title } : c))
      );
    },
    [setConversations]
  );

  const setConversationMode = useCallback(
    (id: string, mode: BuddyMode) => {
      setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, mode } : c)));
    },
    [setConversations]
  );

  const addMessage = useCallback(
    (id: string, message: ChatMessage) => {
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== id) return c;
          const isFirstUserMessage = c.messages.length === 0 && message.role === "user";
          return {
            ...c,
            messages: [...c.messages, message],
            title: isFirstUserMessage ? titleFromFirstMessage(message.content) : c.title,
            updatedAt: Date.now(),
          };
        })
      );
    },
    [setConversations]
  );

  const updateMessage = useCallback(
    (id: string, messageId: string, content: string, geminiSteps?: Record<string, unknown>[]) => {
      setConversations((prev) =>
        prev.map((c) =>
          c.id !== id
            ? c
            : {
                ...c,
                messages: c.messages.map((m) => (m.id === messageId ? { ...m, content, ...(geminiSteps ? { geminiSteps } : {}) } : m)),
                updatedAt: Date.now(),
              }
        )
      );
    },
    [setConversations]
  );

  const clearAllHistory = useCallback(() => {
    setConversations([]);
    setActiveId(null);
  }, [setConversations, setActiveId]);

  return {
    conversations,
    activeConversation,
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
  };
}
