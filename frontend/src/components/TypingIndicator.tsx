export function TypingIndicator() {
  return (
    <div className="flex items-center gap-1.5 py-3 w-fit" aria-label="Nexora AI is responding">
      {[0, 160, 320].map((d) => (
        <span
          key={d}
          className="w-2 h-2 rounded-full bg-base-50/70 animate-pulse-dot"
          style={{ animationDelay: `${d}ms` }}
        />
      ))}
    </div>
  );
}
