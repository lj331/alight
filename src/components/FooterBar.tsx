import React from "react";

interface FooterBarProps {
  memoryMb: number | null;
  showMemoryInFooter: boolean;
  hintText?: string;
  onOpenSettings: () => void;
}

export const FooterBar: React.FC<FooterBarProps> = ({
  memoryMb,
  showMemoryInFooter,
  hintText = "↑↓ 选择 · Enter 执行 · Tab 补全 · Esc 隐藏",
  onOpenSettings,
}) => {
  const memLabel =
    memoryMb !== null && memoryMb > 0 ? `${Math.round(memoryMb)}MB` : "—";

  return (
    <div className="footer-bar" data-tauri-drag-region>
      <div className="footer-left" data-tauri-drag-region>
        <span className="status-dot" aria-hidden="true" data-tauri-drag-region />
        <span data-tauri-drag-region>
          {showMemoryInFooter ? `Alight 就绪 · ${memLabel}` : "Alight 就绪"}
        </span>
      </div>

      <div className="footer-right" data-tauri-drag-region>
        <span className="footer-hint" data-tauri-drag-region>{hintText}</span>
        <button
          type="button"
          className="hotkey-trigger"
          title="打开设置 (Ctrl+,)"
          onMouseDown={(e) => {
            e.preventDefault();
          }}
          onClick={onOpenSettings}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
          <span>设置</span>
        </button>
      </div>
    </div>
  );
};
