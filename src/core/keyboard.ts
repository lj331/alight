import type { KeyboardEvent as ReactKeyboardEvent } from "react";

export function isImeComposing(
  e: ReactKeyboardEvent | KeyboardEvent
): boolean {
  if ("nativeEvent" in e) {
    return e.nativeEvent.isComposing || e.keyCode === 229;
  }
  return e.isComposing || e.keyCode === 229;
}

const RESERVED_KEYS = new Set([
  "alt+tab",
  "alt+shift+tab",
  "alt+f4",
  "alt+esc",
  "ctrl+alt+delete",
  "ctrl+alt+del",
  "ctrl+shift+esc",
  "win+l",
  "win+d",
  "win+e",
  "win+r",
  "win+tab",
  "win+space",
]);

export function isReservedWindowsHotkey(accel: string): boolean {
  return RESERVED_KEYS.has(normalizeAccelerator(accel).toLowerCase());
}

export function hasModifier(accel: string): boolean {
  const parts = normalizeAccelerator(accel).split("+").filter(Boolean);
  if (parts.length < 2) return false;
  const last = parts[parts.length - 1];
  if (last === "Ctrl" || last === "Alt" || last === "Shift" || last === "Win") {
    return false;
  }
  return parts
    .slice(0, -1)
    .some((p) => p === "Ctrl" || p === "Alt" || p === "Shift" || p === "Win");
}

const CODE_PUNCTUATION_MAP: Record<string, string> = {
  Semicolon: ";",
  Equal: "=",
  Comma: ",",
  Minus: "-",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  BracketLeft: "[",
  Backslash: "\\",
  BracketRight: "]",
  Quote: "'",
  NumpadEnter: "Enter",
};

const INVALID_KEY_NAMES = new Set([
  "control",
  "alt",
  "shift",
  "meta",
  "os",
  "capslock",
  "numlock",
  "scrolllock",
  "dead",
  "process",
  "unidentified",
  "contextmenu",
  "printscreen",
  "pause",
]);

export function normalizeKeyToken(rawKey: string, code?: string): string | null {
  if (code) {
    if (code === "Space") return "Space";
    if (code in CODE_PUNCTUATION_MAP) return CODE_PUNCTUATION_MAP[code];
    if (code.startsWith("Key") && code.length === 4) return code.slice(3).toUpperCase();
    if (code.startsWith("Digit") && code.length === 6) return code.slice(5);
    if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  }

  const lower = rawKey.toLowerCase();
  if (INVALID_KEY_NAMES.has(lower)) {
    return null;
  }

  switch (lower) {
    case " ":
    case "space":
    case "spacebar":
      return "Space";
    case "enter":
    case "return":
      return "Enter";
    case "tab":
      return "Tab";
    case "escape":
    case "esc":
      return "Esc";
    case "backspace":
      return "Backspace";
    case "delete":
    case "del":
      return "Delete";
    case "insert":
    case "ins":
      return "Insert";
    case "home":
      return "Home";
    case "end":
      return "End";
    case "pageup":
      return "PageUp";
    case "pagedown":
      return "PageDown";
    case "arrowup":
    case "up":
      return "Up";
    case "arrowdown":
    case "down":
      return "Down";
    case "arrowleft":
    case "left":
      return "Left";
    case "arrowright":
    case "right":
      return "Right";
    default:
      if (rawKey.length === 1) return rawKey.toUpperCase();
      if (/^f([1-9]|1[0-2])$/i.test(rawKey)) return rawKey.toUpperCase();
      return rawKey;
  }
}

export function normalizeAccelerator(input: string): string {
  const parts = input
    .split("+")
    .map((s) => s.trim())
    .filter(Boolean);
  let ctrl = false;
  let alt = false;
  let shift = false;
  let win = false;
  let key: string | null = null;

  for (const p of parts) {
    const lower = p.toLowerCase();
    if (lower === "ctrl" || lower === "control") ctrl = true;
    else if (lower === "alt" || lower === "option") alt = true;
    else if (lower === "shift") shift = true;
    else if (lower === "win" || lower === "meta" || lower === "super" || lower === "cmd")
      win = true;
    else key = normalizeKeyToken(p) ?? p;
  }

  const out: string[] = [];
  if (ctrl) out.push("Ctrl");
  if (alt) out.push("Alt");
  if (shift) out.push("Shift");
  if (win) out.push("Win");
  if (key) out.push(key);
  return out.join("+");
}

export function formatAcceleratorDisplay(accel: string): string {
  return normalizeAccelerator(accel).split("+").join(" + ");
}

export function eventToAccelerator(e: ReactKeyboardEvent | KeyboardEvent): string | null {
  const key = normalizeKeyToken(e.key, e.code);
  if (!key) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Win");
  parts.push(key);
  return parts.join("+");
}

export function matchesAccelerator(
  e: ReactKeyboardEvent | KeyboardEvent,
  accelerator: string
): boolean {
  const pressed = eventToAccelerator(e);
  if (!pressed) return false;
  return normalizeAccelerator(pressed).toLowerCase() === normalizeAccelerator(accelerator).toLowerCase();
}
