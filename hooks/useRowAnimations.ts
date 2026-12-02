import React, { useCallback, useEffect, useRef, useState } from 'react';

export type RowAnimationType = 'edit' | 'delete' | 'settle' | 'reject' | 'add';

export interface RowSnapshotRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface RowAnimationState {
  id: string;
  type: RowAnimationType;
  key: number;
  prevRecord?: any;
  revealedCol?: number;
  deleteIndex?: number;
  snapshotRect?: RowSnapshotRect;
}

interface UseRowAnimationsOptions<T extends { id: string | number }> {
  setItems: React.Dispatch<React.SetStateAction<T[]>>;
  onSilentSync?: () => void;
}

export function useRowAnimations<T extends { id: string | number }>({
  setItems,
  onSilentSync,
}: UseRowAnimationsOptions<T>) {
  const [animMap, setAnimMap] = useState<Record<string, RowAnimationState>>({});
  const [shiftDownBatchKey, setShiftDownBatchKey] = useState<number | null>(null);
  const [deleteBatch, setDeleteBatch] = useState<{ index: number; id: string } | null>(null);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const timersRef = useRef<number[]>([]);
  const rafsRef = useRef<number[]>([]);
  const keyCounterRef = useRef(0);
  const animMapRef = useRef<Record<string, RowAnimationState>>({});
  animMapRef.current = animMap;

  const pendingSyncRef = useRef(false);
  const localMutationRef = useRef(false);
  const suppressUntilRef = useRef(0);
  const onSilentSyncRef = useRef(onSilentSync);
  onSilentSyncRef.current = onSilentSync;

  const scheduleTimer = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timersRef.current.push(id);
    return id;
  }, []);

  useEffect(() => {
    return () => {
      timersRef.current.forEach((t) => window.clearTimeout(t));
      rafsRef.current.forEach((r) => window.cancelAnimationFrame(r));
    };
  }, []);

  const registerRowRef = useCallback((id: string | number, el: HTMLTableRowElement | null) => {
    const key = String(id);
    if (el) {
      rowRefs.current.set(key, el);
    } else {
      rowRefs.current.delete(key);
    }
  }, []);

  const measureRowRect = useCallback((id: string | number): RowSnapshotRect | undefined => {
    const rowEl = rowRefs.current.get(String(id));
    const wrapEl = wrapperRef.current;
    if (!rowEl || !wrapEl) return undefined;
    const wrapRect = wrapEl.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    return {
      top: rowRect.top - wrapRect.top + wrapEl.scrollTop,
      left: 0,
      width: Math.max(wrapEl.clientWidth, tableRef.current?.offsetWidth || wrapEl.clientWidth),
      height: rowRect.height,
    };
  }, []);

  const finishAnimation = useCallback((id: string) => {
    setAnimMap((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    scheduleTimer(() => {
      if (Object.keys(animMapRef.current).length === 0 && pendingSyncRef.current) {
        pendingSyncRef.current = false;
        onSilentSyncRef.current?.();
      }
    }, 60);
  }, [scheduleTimer]);

  const hasActiveAnimations = useCallback(() => {
    return Object.keys(animMapRef.current).length > 0;
  }, []);

  const markMutationSuppress = useCallback((ms = 1200) => {
    suppressUntilRef.current = Math.max(suppressUntilRef.current, Date.now() + ms);
  }, []);

  const withLocalMutation = useCallback(async <R,>(fn: () => Promise<R>): Promise<R> => {
    localMutationRef.current = true;
    try {
      return await fn();
    } finally {
      localMutationRef.current = false;
      suppressUntilRef.current = Math.max(suppressUntilRef.current, Date.now() + 300);
    }
  }, []);

  const shouldDeferSync = useCallback((): boolean => {
    if (localMutationRef.current || Date.now() < suppressUntilRef.current) {
      return true;
    }
    if (Object.keys(animMapRef.current).length > 0) {
      pendingSyncRef.current = true;
      return true;
    }
    return false;
  }, []);

  const queueSilentSyncIfAnimating = useCallback((): boolean => {
    return shouldDeferSync();
  }, [shouldDeferSync]);

  /**
   * Edit: Blue gradient bar from left to right.
   * Backward side of the bar progressively flips cells from oldRecord -> newRecord.
   */
  const triggerEdit = useCallback(
    (id: string | number, prevRecord: T, nextRecord: T) => {
      const strId = String(id);
      const animKey = ++keyCounterRef.current;
      setItems((prev) =>
        prev.map((item) => (String(item.id) === strId ? { ...item, ...nextRecord } : item))
      );

      setAnimMap((prev) => ({
        ...prev,
        [strId]: {
          id: strId,
          type: 'edit',
          key: animKey,
          prevRecord,
          revealedCol: -1,
        },
      }));

      // Measure cell horizontal midpoints on next frame so reveal aligns with blue sweep bar
      const durationMs = 920;
      const startTime = performance.now();
      let thresholds: number[] = [];

      const step = () => {
        if (thresholds.length === 0) {
          const rowEl = rowRefs.current.get(strId);
          if (rowEl && rowEl.cells.length > 0 && rowEl.offsetWidth > 0) {
            const totalW = rowEl.offsetWidth;
            thresholds = Array.from(rowEl.cells).map(
              (cell) => (cell.offsetLeft + cell.offsetWidth * 0.45) / totalW
            );
          } else {
            thresholds = [0.05, 0.16, 0.28, 0.44, 0.58, 0.70, 0.82, 0.90, 0.96];
          }
        }

        const elapsed = performance.now() - startTime;
        const progress = Math.min(1, elapsed / (durationMs * 0.84));
        let nextRevealed = -1;
        for (let c = 0; c < thresholds.length; c++) {
          if (progress >= thresholds[c]) {
            nextRevealed = c;
          }
        }

        setAnimMap((prev) => {
          const cur = prev[strId];
          if (!cur || cur.key !== animKey) return prev;
          if ((cur.revealedCol ?? -1) >= nextRevealed) return prev;
          return {
            ...prev,
            [strId]: { ...cur, revealedCol: nextRevealed },
          };
        });

        if (elapsed < durationMs) {
          const rId = window.requestAnimationFrame(step);
          rafsRef.current.push(rId);
        }
      };

      const initRaf = window.requestAnimationFrame(step);
      rafsRef.current.push(initRaf);

      scheduleTimer(() => {
        finishAnimation(strId);
      }, durationMs + 50);
    },
    [setItems, scheduleTimer, finishAnimation]
  );

  /**
   * Added: Swipes up to the top of entries with bottom-to-top green gradient bar.
   * Appears above below entries; below entries shift down cleanly with Sr + 1.
   */
  const triggerAdd = useCallback(
    (newRecord: T) => {
      const strId = String(newRecord.id);
      const animKey = ++keyCounterRef.current;

      setItems((prev) => {
        const withoutDup = prev.filter((item) => String(item.id) !== strId);
        return [newRecord, ...withoutDup];
      });

      setShiftDownBatchKey(animKey);
      setAnimMap((prev) => ({
        ...prev,
        [strId]: {
          id: strId,
          type: 'add',
          key: animKey,
        },
      }));

      scheduleTimer(() => {
        setShiftDownBatchKey((cur) => (cur === animKey ? null : cur));
      }, 580);

      scheduleTimer(() => {
        finishAnimation(strId);
      }, 920);
    },
    [setItems, scheduleTimer, finishAnimation]
  );

  /**
   * Delete: Bottom-to-top red gradient bar swipes row upward behind the row above it;
   * rows below shift up cleanly with Sr - 1.
   */
  const triggerDelete = useCallback(
    (id: string | number, filteredList: T[]) => {
      const strId = String(id);
      const animKey = ++keyCounterRef.current;
      const idx = filteredList.findIndex((item) => String(item.id) === strId);
      const snapshotRect = measureRowRect(strId);

      setDeleteBatch({ index: idx, id: strId });
      setAnimMap((prev) => ({
        ...prev,
        [strId]: {
          id: strId,
          type: 'delete',
          key: animKey,
          deleteIndex: idx,
          snapshotRect,
        },
      }));

      scheduleTimer(() => {
        setItems((prev) => prev.filter((item) => String(item.id) !== strId));
        setDeleteBatch((cur) => (cur?.id === strId ? null : cur));
        finishAnimation(strId);
      }, 510);
    },
    [measureRowRect, setItems, scheduleTimer, finishAnimation]
  );

  /**
   * Settled: Gradient green bar sweeps left-to-right with sliding 'Settled' text
   * staying 1 second in the middle, then sliding out right as status changes to 'Paid'.
   */
  const triggerSettle = useCallback(
    (id: string | number, settledPatch: Partial<T>) => {
      const strId = String(id);
      const animKey = ++keyCounterRef.current;

      setAnimMap((prev) => ({
        ...prev,
        [strId]: {
          id: strId,
          type: 'settle',
          key: animKey,
        },
      }));

      // Flip row status to Paid as the 'Settled' text slides out on the right side
      scheduleTimer(() => {
        setItems((prev) =>
          prev.map((item) => (String(item.id) === strId ? { ...item, ...settledPatch } : item))
        );
      }, 1720);

      scheduleTimer(() => {
        finishAnimation(strId);
      }, 2050);
    },
    [setItems, scheduleTimer, finishAnimation]
  );

  /**
   * Rejected: Gradient red bar sweeps bottom-to-top with sliding 'Rejected' text
   * staying 1 second in the middle, then sliding out right as row becomes Rejected.
   */
  const triggerReject = useCallback(
    (id: string | number, rejectedPatch: Partial<T>) => {
      const strId = String(id);
      const animKey = ++keyCounterRef.current;

      setAnimMap((prev) => ({
        ...prev,
        [strId]: {
          id: strId,
          type: 'reject',
          key: animKey,
        },
      }));

      // Flip status to Rejected + red tint right as 'Rejected' slides out on the right
      scheduleTimer(() => {
        setItems((prev) =>
          prev.map((item) => (String(item.id) === strId ? { ...item, ...rejectedPatch } : item))
        );
      }, 1720);

      scheduleTimer(() => {
        finishAnimation(strId);
      }, 2050);
    },
    [setItems, scheduleTimer, finishAnimation]
  );

  const getRowClassName = useCallback(
    (id: string | number, rowIdx: number, isRejectedRow = false) => {
      const strId = String(id);
      const anim = animMap[strId];
      const classes: string[] = [];

      if (isRejectedRow) {
        classes.push('tx-row-rejected');
      }
      if (anim?.type === 'delete') {
        classes.push('tx-row-deleting');
      } else if (anim?.type === 'add') {
        classes.push('tx-row-added');
      } else if (shiftDownBatchKey !== null && rowIdx > 0) {
        classes.push('tx-row-shift-down');
      }

      if (deleteBatch && rowIdx === deleteBatch.index - 1) {
        classes.push('tx-row-above-deleting');
      }
      if (deleteBatch && rowIdx > deleteBatch.index) {
        classes.push('tx-row-shift-up');
      }

      return classes.join(' ');
    },
    [animMap, shiftDownBatchKey, deleteBatch]
  );

  const getTheadClassName = useCallback(() => {
    if (deleteBatch && deleteBatch.index === 0) {
      return 'tx-thead-above-deleting';
    }
    return '';
  }, [deleteBatch]);

  const getDisplaySr = useCallback(
    (rowIdx: number) => {
      if (deleteBatch && rowIdx > deleteBatch.index) {
        return rowIdx; // shifted up by -1 cleanly while deleting row collapses above
      }
      return rowIdx + 1;
    },
    [deleteBatch]
  );

  const getColRecord = useCallback(
    (record: T, colIndex: number): T => {
      const anim = animMap[String(record.id)];
      if (anim?.type === 'edit' && anim.prevRecord) {
        if (colIndex > (anim.revealedCol ?? -1)) {
          return anim.prevRecord as T;
        }
      }
      return record;
    },
    [animMap]
  );

  const getColCellClass = useCallback(
    (id: string | number, colIndex: number): string => {
      const anim = animMap[String(id)];
      if (anim?.type === 'edit' && colIndex <= (anim.revealedCol ?? -1)) {
        return 'tx-cell-revealed';
      }
      return '';
    },
    [animMap]
  );

  return {
    wrapperRef,
    tableRef,
    rowRefs,
    animMap,
    registerRowRef,
    hasActiveAnimations,
    queueSilentSyncIfAnimating,
    markMutationSuppress,
    withLocalMutation,
    triggerEdit,
    triggerAdd,
    triggerDelete,
    triggerSettle,
    triggerReject,
    getRowClassName,
    getTheadClassName,
    getDisplaySr,
    getColRecord,
    getColCellClass,
  };
}
