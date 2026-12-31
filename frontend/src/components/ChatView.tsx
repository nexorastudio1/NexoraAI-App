import { useEffect, useRef } from "react";
import { MessageBubble } from "./MessageBubble";
import { TypingIndicator } from "./TypingIndicator";
import type { ChatMessage } from "../types";

interface Props {
  messages: ChatMessage[];
  isThinking: boolean;
  onSpeak?: (text: string) => void;
  canSpeak?: boolean;
}

export function ChatView({ messages, isThinking, onSpeak, canSpeak }: Props) {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: isThinking ? "auto" : "smooth" });
  }, [messages, isThinking]);

  return (
    <div className="chat-transcript min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
      <div className="max-w-3xl mx-auto flex flex-col gap-6">
        {messages.map((m) => (
          <MessageBubble key={m.id} message={m} onSpeak={onSpeak} canSpeak={canSpeak} />
        ))}
        {isThinking && messages[messages.length - 1]?.role !== "assistant" && <TypingIndicator />}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
