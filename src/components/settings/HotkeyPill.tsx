import React, { useEffect, useRef, useState } from "react";
import {
  eventToAccelerator,
  formatAcceleratorDisplay,
  isImeComposing,
  normalizeAccelerator,
} from "../../core/keyboard";
import { pauseGlobalHotkeys, type CommandStatus } from "../../core/settingsStore";

interface HotkeyPillProps {
  targetId: string;
  value: string;
  status?: CommandStatus;
  isPaused?: boolean;
  isRecording: boolean;
  onStartRecord: (targetId: string) => void;
  onCancelRecord: () => void;
  onCommit: (accelerator: string) => Promise<boolean>;
}

export const HotkeyPill: React.FC<HotkeyPillProps> = ({
  targetId,
  value,
  status,
  isPaused = false,
  isRecording,
  onStartRecord,
  onCancelRecord,
  onCommit,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const onCancelRecordRef = useRef(onCancelRecord);
  onCancelRecordRef.current = onCancelRecord;
  const [flashOk, setFlashOk] = useState(false);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isRecording) return;

    pauseGlobalHotkeys(true).catch(() => {});

    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;

      e.preventDefault();
      e.stopPropagation();

      if (
        e.key === "Escape" &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey &&
        !e.metaKey
      ) {
        onCancelRecordRef.current();
        return;
      }

      const rawAccel = eventToAccelerator(e);
      if (!rawAccel) return;

      const norm = normalizeAccelerator(rawAccel);
      onCancelRecordRef.current();
      void onCommitRef.current(norm).then((ok) => {
        if (ok) {
          setFlashOk(true);
          if (flashTimerRef.current !== null) {
            window.clearTimeout(flashTimerRef.current);
          }
          flashTimerRef.current = window.setTimeout(() => {
            setFlashOk(false);
          }, 1100);
        }
      });
    };

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (wrapRef.current && target && wrapRef.current.contains(target)) {
        return;
      }
      onCancelRecordRef.current();
    };

    const onWindowBlur = () => {
      onCancelRecordRef.current();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", onWindowBlur);

    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", onWindowBlur);
      pauseGlobalHotkeys(false).catch(() => {});
    };
  }, [isRecording]);

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isRecording) {
      onCancelRecord();
    }
    pauseGlobalHotkeys(false).catch(() => {});
    void onCommit("");
  };

  if (isRecording) {
    return (
      <div className="hk-wrap" ref={wrapRef}>
        <button
          type="button"
          className="hk-pill recording"
          onClick={onCancelRecord}
          title="按下组合键完成录制，按 Esc 取消"
        >
          按下组合键…
        </button>
      </div>
    );
  }

  const trimmed = value.trim();
  const classes = ["hk-pill"];
  if (trimmed) classes.push("bound");
  if (flashOk) classes.push("flash-ok");
  else if (status === "conflict") classes.push("conflict");
  if (isPaused) classes.push("paused-look");

  const label = trimmed ? formatAcceleratorDisplay(trimmed) : "添加快捷键";

  return (
    <div className="hk-wrap" ref={wrapRef}>
      <button
        type="button"
        className={classes.join(" ")}
        onClick={() => {
          setFlashOk(false);
          onStartRecord(targetId);
        }}
        title="点击录制快捷键，录完立即生效"
      >
        {label}
      </button>
      {trimmed && (
        <button
          type="button"
          className="hk-clear"
          onClick={handleClear}
          title="清空快捷键"
          aria-label="清空快捷键"
        >
          ×
        </button>
      )}
    </div>
  );
};
