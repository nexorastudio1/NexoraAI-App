export const PLUGINS = [
  { id: "image-analysis", name: "Image understanding", icon: "image", category: "AI capability", description: "Ask questions about attached images." },
  { id: "document-analysis", name: "Document analysis", icon: "file", category: "AI capability", description: "Read and summarize attached documents." },
  { id: "memory-context", name: "Saved memory", icon: "memory", category: "Personalization", description: "Include saved memory notes in conversations." },
  { id: "web-search", name: "Web search", icon: "globe", category: "Research", description: "Find current information and cite web sources when available." },
  { id: "image-generation", name: "Image generation", icon: "image", category: "Creative", description: "Generate images using the image studio or the chat composer." },
  { id: "weather", name: "Weather", icon: "globe", category: "Research", description: "Draft a live weather question using web search.", prompt: "Search the web for the current weather in " },
  { id: "translation", name: "Translation", icon: "spark", category: "AI shortcut", description: "Draft a translation request in the chat composer.", prompt: "Translate the following text into English: " },
  { id: "coding", name: "Coding assistance", icon: "code", category: "AI shortcut", description: "Draft a coding request for the assistant.", prompt: "Help me write and explain code for " },
  { id: "mathematics", name: "Mathematics", icon: "spark", category: "AI shortcut", description: "Draft a step-by-step mathematics question.", prompt: "Solve this mathematics problem step by step: " },
  { id: "productivity", name: "Productivity", icon: "calendar", category: "AI shortcut", description: "Draft a planning or organization request.", prompt: "Help me make a practical plan for " },
  { id: "research", name: "Research", icon: "globe", category: "AI shortcut", description: "Draft a research request using live web search.", prompt: "Search the web for reliable sources about " },
] as const;

export type PluginId = (typeof PLUGINS)[number]["id"];
export type PluginState = Record<PluginId, boolean>;
export const DEFAULT_PLUGIN_STATE: PluginState = {
  "image-analysis": true,
  "document-analysis": true,
  "memory-context": true,
  "web-search": true,
  "image-generation": true,
  "weather": false,
  "translation": false,
  "coding": false,
  "mathematics": false,
  "productivity": false,
  "research": false,
};

export const PLUGIN_SHORTCUTS = PLUGINS.flatMap((plugin) => "prompt" in plugin ? [{ id: plugin.id, label: plugin.name, prompt: plugin.prompt }] : []);
