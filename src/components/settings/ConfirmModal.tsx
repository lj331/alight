import React, { useCallback, useEffect, useRef } from "react";
import type { ConfirmState } from "./types";

interface ConfirmModalProps {
  state: ConfirmState | null;
  onClose: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({ state, onClose }) => {
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);

  const handleConfirm = useCallback(async () => {
    if (!state) return;
    const fn = state.onConfirm;
    onClose();
    await fn();
  }, [state, onClose]);

  useEffect(() => {
    if (!state) return;
    confirmBtnRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "Enter") {
        if (
          e.target instanceof HTMLButtonElement &&
          e.target !== confirmBtnRef.current
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        void handleConfirm();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [state, onClose, handleConfirm]);

  if (!state) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="modal-box">
        <h3 id="confirm-modal-title">{state.title}</h3>
        <p>{state.message}</p>
        <div className="modal-actions">
          <button type="button" className="ctrl-btn" onClick={onClose}>
            取消
          </button>
          <button
            ref={confirmBtnRef}
            type="button"
            autoFocus
            className={`btn-primary ${state.danger ? "danger" : ""}`}
            onClick={() => void handleConfirm()}
          >
            {state.confirmLabel ?? "确认执行"}
          </button>
        </div>
      </div>
    </div>
  );
};
