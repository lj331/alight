import React from "react";
import { formatAcceleratorDisplay } from "../core/keyboard";

interface SearchBarProps {
  inputRef: React.RefObject<HTMLInputElement | null>;
  value: string;
  toggleHotkey: string;
  onChange: (nextValue: string) => void;
  onCompositionStart?: () => void;
  onCompositionEnd?: () => void;
}

export const SearchBar: React.FC<SearchBarProps> = ({
  inputRef,
  value,
  toggleHotkey,
  onChange,
  onCompositionStart,
  onCompositionEnd,
}) => {
  return (
    <div className="search-bar" data-tauri-drag-region>
      <svg
        className="search-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        data-tauri-drag-region
      >
        <circle cx="11" cy="11" r="7.5" />
        <line x1="16.8" y1="16.8" x2="21" y2="21" />
      </svg>
      <input
        ref={inputRef}
        className="search-input"
        type="text"
        value={value}
        placeholder="搜应用、算式、换算，或输入 . 运行命令..."
        aria-label="搜索应用、算式、换算或命令"
        autoFocus
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onCompositionStart={onCompositionStart}
        onCompositionEnd={onCompositionEnd}
      />
      <span className="keycap" title="当前全局呼出热键" data-tauri-drag-region>
        {formatAcceleratorDisplay(toggleHotkey)}
      </span>
    </div>
  );
};
