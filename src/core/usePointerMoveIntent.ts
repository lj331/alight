import { useCallback, useEffect, useRef } from "react";
import type React from "react";

const MOVE_THRESHOLD_SQ = 9; // >= 3px real physical pointer movement

/**
 * Prevents stationary mouse cursors from hijacking keyboard selection when:
 * - the launcher window opens directly under the cursor,
 * - keyboard arrow navigation scrolls rows beneath the cursor, or
 * - the query / item list refreshes beneath the cursor.
 */
export function usePointerMoveIntent(resetKey: string | number) {
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    lastPointerRef.current = null;
  }, [resetKey]);

  const checkPointerMoved = useCallback((e: React.MouseEvent): boolean => {
    const prev = lastPointerRef.current;
    const x = e.clientX;
    const y = e.clientY;
    if (prev === null) {
      // Absorb the first synthetic mousemove after reveal / scroll / keyboard nav
      lastPointerRef.current = { x, y };
      return false;
    }
    const dx = x - prev.x;
    const dy = y - prev.y;
    if (dx * dx + dy * dy < MOVE_THRESHOLD_SQ) {
      return false;
    }
    lastPointerRef.current = { x, y };
    return true;
  }, []);

  return checkPointerMoved;
}
