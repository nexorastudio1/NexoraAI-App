import { MenuIcon, TrashIcon } from "./Icons";

interface Props {
  title: string;
  onClear: () => void;
  onOpenSidebar: () => void;
  hasMessages: boolean;
  temporary?: boolean;
  onExitTemporary?: () => void;
}

export function TopBar({ title, onClear, onOpenSidebar, hasMessages, temporary = false, onExitTemporary }: Props) {
  return (
    <div className="topbar flex items-center justify-between gap-3 px-3 sm:px-7 h-16 shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        <button
          onClick={onOpenSidebar}
          className="lg:hidden w-10 h-10 shrink-0 flex items-center justify-center rounded-lg hover:bg-white/10 text-base-50/70"
          title="Open sidebar"
        >
          <MenuIcon />
        </button>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-[0.01em] text-base-50/90">{title}</p>
            <p className="hidden text-[10px] tracking-[0.04em] text-base-50/35 sm:block">Your AI workspace</p>
          </div>
      </div>

      <div className="flex items-center gap-2">
      {temporary && onExitTemporary && (
        <button
          onClick={onExitTemporary}
          className="flex h-9 items-center rounded-xl border border-violet-300/15 px-3 text-xs text-violet-100/75 transition-colors hover:bg-violet-300/10 hover:text-violet-100"
        >
          Exit temporary
        </button>
      )}
      {hasMessages && (
        <button
          onClick={onClear}
          className="flex h-9 items-center gap-1.5 rounded-xl border border-white/[0.08] px-3 text-sm text-base-50/60 transition-colors hover:bg-white/[0.06] hover:text-base-50"
          title="Clear this conversation"
        >
          <TrashIcon width={16} height={16} />
          <span className="hidden sm:inline">Clear</span>
        </button>
      )}
      </div>
    </div>
  );
}
