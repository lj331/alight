export interface NativeDesktopGuardOptions {
  /**
   * When true (default), editable text inputs/textareas/contenteditable keep
   * their native Cut/Copy/Paste context menu. Non-editable chrome suppresses
   * the WebView2 default browser context menu (Back/Reload/Save/Print/More tools).
   */
  allowEditableContextMenu?: boolean;
}

const EDITABLE_INPUT_TYPES = new Set([
  "",
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number",
]);

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  const editable = target.closest(
    "input, textarea, [contenteditable='true'], [contenteditable='']"
  );
  if (!editable) {
    return false;
  }

  if (editable instanceof HTMLTextAreaElement) {
    return !editable.disabled && !editable.readOnly;
  }

  if (editable instanceof HTMLInputElement) {
    const type = (editable.getAttribute("type") ?? "").toLowerCase();
    return EDITABLE_INPUT_TYPES.has(type) && !editable.disabled && !editable.readOnly;
  }

  return editable instanceof HTMLElement && editable.isContentEditable;
}

export function installNativeDesktopGuards(
  options: NativeDesktopGuardOptions = {}
): void {
  const allowEditableContextMenu = options.allowEditableContextMenu ?? true;

  window.addEventListener(
    "contextmenu",
    (event) => {
      if (allowEditableContextMenu && isEditableTarget(event.target)) {
        return;
      }
      event.preventDefault();
    },
    true
  );

  window.addEventListener(
    "keydown",
    (event) => {
      const ctrlOrMeta = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      // Always suppress browser-only actions (print, save page, browser back/forward)
      if (ctrlOrMeta && (key === "p" || key === "s")) {
        event.preventDefault();
        return;
      }
      if (event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        return;
      }

      // In production builds, also suppress reload / browser find-next / view-source
      if (!import.meta.env.DEV) {
        if (event.key === "F5" || (ctrlOrMeta && key === "r")) {
          event.preventDefault();
          return;
        }
        if (event.key === "F3" || (ctrlOrMeta && (key === "g" || key === "u"))) {
          event.preventDefault();
          return;
        }
      }
    },
    true
  );
}
