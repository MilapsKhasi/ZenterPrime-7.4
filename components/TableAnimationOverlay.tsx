import React, { useLayoutEffect, useState } from 'react';
import { RowAnimationState } from '../hooks/useRowAnimations';

interface OverlayCoords {
  top: number;
  left: number;
  width: number;
  height: number;
  viewportLeft: number;
  viewportWidth: number;
}

interface TableAnimationOverlayProps {
  wrapperRef: React.RefObject<HTMLDivElement | null>;
  tableRef: React.RefObject<HTMLTableElement | null>;
  rowRefs: React.MutableRefObject<Map<string, HTMLTableRowElement>>;
  animMap: Record<string, RowAnimationState>;
}

export const TableAnimationOverlay: React.FC<TableAnimationOverlayProps> = ({
  wrapperRef,
  tableRef,
  rowRefs,
  animMap,
}) => {
  const [coordsMap, setCoordsMap] = useState<Record<string, OverlayCoords>>({});
  const activeEntries = Object.values(animMap);

  useLayoutEffect(() => {
    if (activeEntries.length === 0) {
      setCoordsMap({});
      return;
    }

    const updatePositions = () => {
      const wrapEl = wrapperRef.current;
      if (!wrapEl) return;
      const wrapRect = wrapEl.getBoundingClientRect();
      const next: Record<string, OverlayCoords> = {};

      for (const entry of activeEntries) {
        if (entry.type === 'delete' && entry.snapshotRect) {
          next[entry.id] = {
            ...entry.snapshotRect,
            viewportLeft: wrapEl.scrollLeft,
            viewportWidth: wrapEl.clientWidth,
          };
          continue;
        }
        const rowEl = rowRefs.current.get(entry.id);
        if (!rowEl) continue;
        const rowRect = rowEl.getBoundingClientRect();
        next[entry.id] = {
          top: rowRect.top - wrapRect.top + wrapEl.scrollTop,
          left: 0,
          width: Math.max(wrapEl.clientWidth, tableRef.current?.offsetWidth || wrapEl.clientWidth),
          height: rowRect.height,
          viewportLeft: wrapEl.scrollLeft,
          viewportWidth: wrapEl.clientWidth,
        };
      }
      setCoordsMap(next);
    };

    updatePositions();
    const wrapEl = wrapperRef.current;
    wrapEl?.addEventListener('scroll', updatePositions, { passive: true });
    window.addEventListener('resize', updatePositions, { passive: true });
    return () => {
      wrapEl?.removeEventListener('scroll', updatePositions);
      window.removeEventListener('resize', updatePositions);
    };
  }, [activeEntries.map((e) => `${e.id}:${e.key}:${e.type}`).join('|')]);

  if (activeEntries.length === 0) return null;

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{ zIndex: 18 }}
      aria-hidden="true"
    >
      {activeEntries.map((entry) => {
        const coords = coordsMap[entry.id];
        if (!coords) return null;

        const baseStyle: React.CSSProperties = {
          position: 'absolute',
          top: `${coords.top}px`,
          left: `${coords.left}px`,
          width: `${coords.width}px`,
          height: `${coords.height}px`,
          overflow: 'hidden',
          zIndex: entry.type === 'delete' ? 12 : entry.type === 'add' ? 28 : 22,
        };

        if (entry.type === 'edit') {
          return (
            <div key={`${entry.id}-${entry.key}`} style={baseStyle}>
              <div className="tx-overlay-edit-bar" />
            </div>
          );
        }

        if (entry.type === 'delete') {
          return (
            <div
              key={`${entry.id}-${entry.key}`}
              style={baseStyle}
              className="tx-overlay-delete-swipe bg-rose-50/90 dark:bg-rose-950/75"
            >
              <div className="tx-overlay-red-up" />
            </div>
          );
        }

        if (entry.type === 'settle') {
          return (
            <div key={`${entry.id}-${entry.key}`} style={baseStyle}>
              <div className="tx-overlay-settle-bar" />
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: `${coords.viewportLeft}px`,
                  width: `${coords.viewportWidth}px`,
                }}
              >
                <span className="tx-overlay-settle-label inline-flex items-center px-4 py-1 rounded-full bg-emerald-600 text-white text-xs font-bold tracking-wide shadow-md uppercase whitespace-nowrap">
                  Settled
                </span>
              </div>
            </div>
          );
        }

        if (entry.type === 'reject') {
          return (
            <div key={`${entry.id}-${entry.key}`} style={baseStyle}>
              <div className="tx-overlay-reject-bar" />
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: `${coords.viewportLeft}px`,
                  width: `${coords.viewportWidth}px`,
                }}
              >
                <span className="tx-overlay-reject-label inline-flex items-center px-4 py-1 rounded-full bg-rose-600 text-white text-xs font-bold tracking-wide shadow-md uppercase whitespace-nowrap">
                  Rejected
                </span>
              </div>
            </div>
          );
        }

        if (entry.type === 'add') {
          return (
            <div key={`${entry.id}-${entry.key}`} style={baseStyle}>
              <div className="tx-overlay-add-bar" />
            </div>
          );
        }

        return null;
      })}
    </div>
  );
};
