import type { ReactNode } from "react";
import { FileIcon, GlobeIcon, ImageIcon, SparkIcon } from "./Icons";

export type WelcomeAction = "file" | "image" | "search" | { prompt: string };
const suggestions = [
  { label: "Explore an idea", prompt: "Help me brainstorm ideas for " },
  { label: "Learn something", prompt: "Explain a topic to me with examples: " },
  { label: "Make a plan", prompt: "Help me make a practical plan for " },
];

export function WelcomeScreen({ userName, children, onAction, filesEnabled, imagesEnabled, searchEnabled }: {
  userName?: string; children: ReactNode; onAction: (action: WelcomeAction) => void;
  filesEnabled: boolean; imagesEnabled: boolean; searchEnabled: boolean;
}) {
  return <section className="welcome-screen" aria-label="New chat"><div className="welcome-content">
    <div className="welcome-mark" aria-hidden="true"><span className="welcome-orbit" /><img src="/logo-mark.png" alt="" /></div>
    <p className="eyebrow">NEXORA AI WORKSPACE</p>
    <h1>{userName ? `Hello, ${userName}` : "Hello!"} How can I help you today?</h1>
    <p className="welcome-description">Think, create, and explore with your personal AI workspace.</p>
    <div className="welcome-composer">{children}</div>
    <div className="welcome-actions" aria-label="Quick actions">
      {filesEnabled && <button type="button" onClick={() => onAction("file")}><FileIcon width={17} height={17} /> Attach a file</button>}
      {imagesEnabled && <button type="button" onClick={() => onAction("image")}><ImageIcon width={17} height={17} /> Create an image</button>}
      {searchEnabled && <button type="button" onClick={() => onAction("search")}><GlobeIcon width={17} height={17} /> Search the web</button>}
    </div>
    <div className="welcome-suggestions"><p className="eyebrow"><SparkIcon width={15} height={15} /> Suggested starters</p>
      <div>{suggestions.map((item) => <button key={item.label} type="button" onClick={() => onAction({ prompt: item.prompt })}><strong>{item.label}</strong><span>Start a conversation</span></button>)}</div>
    </div>
    <a className="welcome-about" href="/about.html">About Nexora AI</a>
  </div></section>;
}
