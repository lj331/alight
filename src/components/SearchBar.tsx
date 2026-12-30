import React from "react";
import { formatAcceleratorDisplay } from "../core/keyboard";

interface SearchBarProps {
  inputRef: React.RefObject<HTMLInputElement | null>;
  value: string;
  toggleHotkey: string;
  scopeColor?: string;
  disableDrag?: boolean;
  onChange: (nextValue: string) => void;
  onCompositionStart?: () => void;
  onCompositionEnd?: () => void;
}

export const SearchBar: React.FC<SearchBarProps> = ({
  inputRef,
  value,
  toggleHotkey,
  scopeColor,
  disableDrag = false,
  onChange,
  onCompositionStart,
  onCompositionEnd,
}) => {
  const barStyle = scopeColor
    ? ({ "--scope-color": scopeColor } as React.CSSProperties)
    : undefined;
  const dragAttr = disableDrag ? undefined : true;

  return (
    <div
      className={`search-bar ${scopeColor ? "has-scope" : ""}`}
      style={barStyle}
      data-tauri-drag-region={dragAttr}
    >
      <svg
        className="search-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        data-tauri-drag-region={dragAttr}
      >
        <circle cx="11" cy="11" r="7.5" />
        <line x1="16.8" y1="16.8" x2="21" y2="21" />
      </svg>
      <input
        ref={inputRef}
        className="search-input"
        type="text"
        value={value}
        placeholder="搜应用、算式、设置、蓝牙、文件，或输入 . 运行命令..."
        aria-label="搜索应用、算式、设置、蓝牙、文件或命令"
        autoFocus
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onCompositionStart={onCompositionStart}
        onCompositionEnd={onCompositionEnd}
      />
      <span className="keycap" title="当前全局呼出热键" data-tauri-drag-region={dragAttr}>
        {formatAcceleratorDisplay(toggleHotkey)}
      </span>
    </div>
  );
};
