import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CheckIcon, CopyIcon, DownloadIcon } from "./Icons";
import { API_URL } from "../constants";
import { getAuthHeaders } from "../lib/supabase";
import type { PythonSourceFile } from "../utils/codeFiles";

// A tiny, dependency-free Markdown renderer covering what chat replies
// actually use: code fences, inline code, bold/italic, headings, lists, links.

function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("`")) {
      out.push(
        <code key={i++} className="px-1.5 py-0.5 rounded-md bg-white/10 text-[0.9em] font-mono">
          {t.slice(1, -1)}
        </code>
      );
    } else if (t.startsWith("**")) {
      out.push(<strong key={i++} className="font-semibold">{t.slice(2, -2)}</strong>);
    } else if (t.startsWith("*")) {
      out.push(<em key={i++}>{t.slice(1, -1)}</em>);
    } else {
      const [, label, url] = /\[([^\]]+)\]\(([^)]+)\)/.exec(t)!;
      out.push(
        <a key={i++} href={url} target="_blank" rel="noreferrer" className="text-ember underline underline-offset-2">
          {label}
        </a>
      );
    }
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const KEYWORDS = new Set("as async await break case class const continue def del elif else except export extends finally for from function if import in interface let match new pass raise return static switch throw try var while with yield true false null None True False self print console log".split(" "));

function highlightCode(code: string, language: string): ReactNode[] {
  const python = /^(py|python)/i.test(language);
  const tokenPattern = python
    ? /(#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b)/g
    : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b)/g;
  const tokens: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = tokenPattern.exec(code))) {
    if (match.index > last) tokens.push(code.slice(last, match.index));
    const value = match[0];
    const type = (python && value.startsWith("#")) || (!python && (value.startsWith("//") || value.startsWith("/*")))
      ? "text-emerald-300/65"
      : /^["'`]/.test(value) ? "text-amber-200"
        : /^\d/.test(value) ? "text-violet-300"
          : KEYWORDS.has(value) ? "text-sky-300"
            : "text-base-50/90";
    tokens.push(<span key={index++} className={type}>{value}</span>);
    last = match.index + value.length;
  }
  if (last < code.length) tokens.push(code.slice(last));
  return tokens;
}

function namedPythonFiles(source: string): PythonSourceFile[] {
  const files: PythonSourceFile[] = [];
  const fencePattern = /```python(?:\s+|:)([A-Za-z0-9_.-]+\.py)\s*\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fencePattern.exec(source))) files.push({ name: match[1], content: match[2] });
  return files;
}

interface RunResult {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  status: string;
  timedOut?: boolean;
  outputLimited?: boolean;
  error?: string;
}

function previewDocument(code: string, language: string) {
  const cssPolicy = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
  const scriptPolicy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
  const languageKey = language.toLowerCase();
  if (languageKey === "css") return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${cssPolicy}"><style>${code.replace(/<\/style/gi, "<\\/style")}</style></head><body><main style="font:15px system-ui;padding:1rem;color:#ddd">CSS preview</main></body></html>`;
  const safe = code.replace(/<\/script/gi, "<\\/script");
  if (["js", "javascript"].includes(languageKey)) {
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${scriptPolicy}"><style>body{font:14px system-ui;background:#101014;color:#e7e7ed;margin:0;padding:1rem}#output{white-space:pre-wrap;word-break:break-word;color:#a7f3d0}</style></head><body><pre id="output"></pre><script>
const output = document.getElementById('output');
const emit = (kind, values) => parent.postMessage({nexoraCodePreview: true, kind, text: values.map(v => { try { return typeof v === 'string' ? v : JSON.stringify(v); } catch { return String(v); } }).join(' ')}, '*');
for (const kind of ['log','info','warn','error']) console[kind] = (...values) => emit(kind, values);
window.onerror = (message, source, line, column) => emit('error', [message + ' (' + line + ':' + column + ')']);
try { (() => { ${safe} })(); } catch (error) { emit('error', [error && error.stack || String(error)]); }
</script></body></html>`;
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${scriptPolicy}"></head><body>${safe}</body></html>`;
}

function CodeBlock({ code, lang, sourceFiles }: { code: string; lang: string; sourceFiles: PythonSourceFile[] }) {
  const [copied, setCopied] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<RunResult | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [previewUrl, setPreviewUrl] = useState("");
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const fenceMatch = /^([A-Za-z][\w+#.-]*)(?::|\s+)([A-Za-z0-9_.-]+\.[A-Za-z0-9]+)$/i.exec(lang.trim());
  const language = (fenceMatch?.[1] || lang.trim().split(/[:\s]/)[0] || "code").toLowerCase();
  const fileName = fenceMatch?.[2];
  const canRunPython = language === "python" || language === "py";
  const canPreview = ["html", "htm", "css", "js", "javascript"].includes(language);

  useLayoutEffect(() => {
    if (!showPreview || !["js", "javascript"].includes(language)) return;
    const handleMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow || event.data?.nexoraCodePreview !== true) return;
      const text = typeof event.data.text === "string" ? event.data.text.slice(0, 4000) : "";
      setResult((current) => ({
        status: event.data.kind === "error" ? "error" : "completed",
        stdout: event.data.kind === "error" ? current?.stdout : [current?.stdout, text].filter(Boolean).join("\n"),
        stderr: event.data.kind === "error" ? [current?.stderr, text].filter(Boolean).join("\n") : current?.stderr,
      }));
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [showPreview, language]);

  const download = () => {
    const ext = language === "python" ? "py" : language === "javascript" ? "js" : language;
    const blob = new Blob([code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName || `nexora-code.${ext || "txt"}`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const runPython = async () => {
    setRunning(true);
    setResult({ status: "running" });
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const files = sourceFiles.length ? sourceFiles : [];
      const selectedName = fileName || files[0]?.name || "main.py";
      const response = await fetch(`${API_URL}/api/code/execute`, {
        method: "POST", headers: { "Content-Type": "application/json", ...(await getAuthHeaders()) }, signal: controller.signal,
        body: JSON.stringify({ code, files, mainFile: selectedName }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || `Code run failed (HTTP ${response.status}).`);
      setResult(body as RunResult);
    } catch (error) {
      const message = error instanceof DOMException && error.name === "AbortError"
        ? "The sandbox request timed out. Try again with a smaller program."
        : error instanceof Error ? error.message : "Python code could not be run.";
      setResult({ status: message.includes("sandbox") || message.includes("Docker") ? "unavailable" : "error", error: message });
    } finally {
      window.clearTimeout(timeout);
      setRunning(false);
    }
  };

  const togglePreview = () => {
    if (showPreview) { setShowPreview(false); setPreviewUrl(""); return; }
    setResult(null);
    setPreviewUrl(previewDocument(code, language));
    setShowPreview(true);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };
  const statusLabel = result?.status === "completed" ? "Completed" : result?.status === "running" ? "Running…"
    : result?.status === "timeout" || result?.timedOut ? "Timed out" : result?.status === "unavailable" ? "Sandbox unavailable"
      : result?.status === "output_limit" ? "Output limit reached" : result?.status === "error" ? "Error" : "Ready";

  return (
    <div className={`my-3 grid min-w-0 gap-3 ${result || showPreview ? "lg:grid-cols-2" : "grid-cols-1"}`}>
      <div className="min-w-0 overflow-hidden rounded-xl border border-white/10 bg-[#0d0d0d]">
        <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 bg-white/5 px-3 py-2 text-xs text-base-50/60 sm:px-4">
          <span className="font-medium">{fileName || lang || "code"}</span>
          <div className="flex flex-wrap items-center gap-1 sm:gap-2">
            {canRunPython && <button onClick={runPython} disabled={running} className="rounded-md bg-ember/15 px-2.5 py-1.5 font-medium text-ember transition hover:bg-ember/25 disabled:opacity-50">{running ? "Running…" : "▶ Run"}</button>}
            {canPreview && <button onClick={togglePreview} className="rounded-md bg-sky-400/10 px-2.5 py-1.5 font-medium text-sky-200 transition hover:bg-sky-400/20">{showPreview ? "Close preview" : "▶ Preview"}</button>}
            <button onClick={download} className="flex items-center gap-1 rounded-md px-2 py-1.5 hover:bg-white/10 hover:text-base-50 transition-colors"><DownloadIcon width={14} height={14} /><span className="hidden sm:inline">Download</span></button>
            <button onClick={copy} className="flex items-center gap-1 rounded-md px-2 py-1.5 hover:bg-white/10 hover:text-base-50 transition-colors">
              {copied ? <CheckIcon width={14} height={14} /> : <CopyIcon width={14} height={14} />}{copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
        <pre className="max-h-[70vh] overflow-auto p-4 text-[0.85em] leading-relaxed font-mono text-base-50/90"><code>{highlightCode(code, language)}</code></pre>
      </div>
      {result && <section className="min-w-0 overflow-hidden rounded-xl border border-white/10 bg-[#0d0d0d]" aria-live="polite">
        <header className="flex min-h-10 items-center justify-between gap-3 border-b border-white/10 bg-white/5 px-4 py-2 text-xs">
          <span className="font-medium text-base-50/75">Output</span>
          <span className={result.status === "completed" ? "text-emerald-300" : result.status === "running" ? "text-sky-200" : "text-amber-200"}>{statusLabel}{typeof result.exitCode === "number" ? ` · exit ${result.exitCode}` : ""}</span>
        </header>
        {result.error && <p role="alert" className="p-4 text-sm leading-6 text-amber-100/80">{result.error}</p>}
        {result.stdout && <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-5 text-base-50/85">{result.stdout}</pre>}
        {result.stderr && <pre className="max-h-[35vh] overflow-auto whitespace-pre-wrap break-words border-t border-white/10 bg-red-400/[0.04] p-4 font-mono text-xs leading-5 text-red-200/90">{result.stderr}</pre>}
        {!result.error && !result.stdout && !result.stderr && result.status === "completed" && <p className="p-4 text-xs text-base-50/45">Program finished with no output.</p>}
      </section>}
      {showPreview && <section className="min-w-0 overflow-hidden rounded-xl border border-white/10 bg-[#0d0d0d] lg:col-span-2">
        <header className="border-b border-white/10 bg-white/5 px-4 py-2 text-xs text-base-50/65">Isolated preview</header>
        <iframe ref={iframeRef} title={`${language} code preview`} srcDoc={previewUrl} sandbox="allow-scripts" referrerPolicy="no-referrer" className="h-72 w-full bg-white sm:h-96" />
        {result && (result.stdout || result.stderr) && <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words border-t border-white/10 p-3 font-mono text-xs text-base-50/80">{[result.stdout, result.stderr].filter(Boolean).join("\n")}</pre>}
      </section>}
    </div>
  );
}

export function Markdown({ text }: { text: string }) {
  const lines = text.split("\n");
  const pythonFiles = namedPythonFiles(text);
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith("```")) {
      const lang = line.slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) buf.push(lines[i++]);
      i++; // closing fence (or end of stream)
      blocks.push(<CodeBlock key={key++} code={buf.join("\n")} lang={lang} sourceFiles={pythonFiles} />);
      continue;
    }

    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      const size = ["text-xl", "text-lg", "text-base"][heading[1].length - 1];
      blocks.push(
        <p key={key++} className={`font-display ${size} font-semibold mt-4 mb-1`}>
          {renderInline(heading[2])}
        </p>
      );
      i++;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ""));
      blocks.push(
        <ul key={key++} className="list-disc pl-6 my-2 space-y-1">
          {items.map((t, n) => <li key={n}>{renderInline(t)}</li>)}
        </ul>
      );
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ""));
      blocks.push(
        <ol key={key++} className="list-decimal pl-6 my-2 space-y-1">
          {items.map((t, n) => <li key={n}>{renderInline(t)}</li>)}
        </ol>
      );
      continue;
    }

    if (line.trim() === "") {
      i++;
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].startsWith("```") &&
      !/^(#{1,3})\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i])
    ) para.push(lines[i++]);
    blocks.push(
      <p key={key++} className="my-2 leading-relaxed">
        {para.map((l, n) => (
          <Fragment key={n}>
            {n > 0 && <br />}
            {renderInline(l)}
          </Fragment>
        ))}
      </p>
    );
  }

  return <div className="break-words">{blocks}</div>;
}
