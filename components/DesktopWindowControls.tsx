import React, { useEffect, useState } from 'react';
import { Maximize, Minimize, X } from 'lucide-react';
import { APP_VERSION } from '../types';
import {
  isElectron,
  minimizeDesktopWindow,
  maximizeDesktopWindow,
  closeDesktopWindow,
  getDesktopMaximizedState,
  subscribeDesktopMaximizedState,
} from '../utils/electronHelper';

export const HeaderBrandMark: React.FC = () => (
  <div className="flex items-center gap-3 min-w-0 select-none">
    <div className="w-[34px] h-[34px] rounded-[4px] bg-[#4338ca] flex items-center justify-center shrink-0">
      <span className="text-white font-bold text-[18px] leading-none tracking-normal select-none">
        Z
      </span>
    </div>
    <div className="flex items-baseline gap-2 min-w-0">
      <span className="text-[16px] font-medium text-[#4338ca] dark:text-indigo-300 tracking-normal leading-none whitespace-nowrap">
        ZenterPrime
      </span>
      <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 leading-none whitespace-nowrap">
        v{APP_VERSION}
      </span>
    </div>
  </div>
);

export const DesktopWindowControls: React.FC = () => {
  const [maximized, setMaximized] = useState(false);
  const desktop = isElectron();

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    getDesktopMaximizedState().then((state) => {
      if (active) setMaximized(state);
    });
    const unsubscribe = subscribeDesktopMaximizedState((nextState) => {
      if (active) setMaximized(nextState);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [desktop]);

  if (!desktop) return null;

  return (
    <div className="flex items-center gap-3 shrink-0 electron-no-drag">
      <button
        type="button"
        onClick={minimizeDesktopWindow}
        className="w-[34px] h-[34px] rounded-[4px] flex items-center justify-center text-[#111827] dark:text-slate-200 hover:bg-[#e7e4fd] dark:hover:bg-white/10 cursor-pointer transition-colors"
        title="Minimize"
        aria-label="Minimize window"
      >
        <span className="block w-3 h-[1.5px] bg-[#111827] dark:bg-slate-200 translate-y-[4px]" />
      </button>

      <button
        type="button"
        onClick={maximizeDesktopWindow}
        className="w-[34px] h-[34px] rounded-[4px] flex items-center justify-center text-[#111827] dark:text-slate-200 hover:bg-[#e7e4fd] dark:hover:bg-white/10 cursor-pointer transition-colors"
        title={maximized ? 'Restore' : 'Maximize'}
        aria-label={maximized ? 'Restore window' : 'Maximize window'}
      >
        {maximized ? (
          <Minimize className="w-[16px] h-[16px] text-[#111827] dark:text-slate-200 stroke-[2]" />
        ) : (
          <Maximize className="w-[16px] h-[16px] text-[#111827] dark:text-slate-200 stroke-[2]" />
        )}
      </button>

      <button
        type="button"
        onClick={closeDesktopWindow}
        className="w-[34px] h-[34px] rounded-[4px] bg-transparent hover:bg-[#ff3131] text-[#111827] dark:text-slate-200 hover:text-white flex items-center justify-center cursor-pointer transition-colors"
        title="Close"
        aria-label="Close window"
      >
        <X className="w-[17px] h-[17px] stroke-[1.8]" />
      </button>
    </div>
  );
};

export const DesktopStandaloneTitleBar: React.FC<{ variant?: 'default' | 'workspace' }> = ({
  variant = 'default',
}) => {
  if (!isElectron()) return null;

  const bgClass =
    variant === 'workspace'
      ? 'bg-[#F7F8FC] dark:bg-slate-950'
      : 'bg-gradient-to-b from-[#f2f1fe] via-[#f5f5fe] to-[#f7f8fe] dark:from-[#161533] dark:via-[#121329] dark:to-slate-950';

  return (
    <div
      onDoubleClick={maximizeDesktopWindow}
      className={`w-full ${bgClass} px-4 py-2.5 flex items-center justify-between shrink-0 select-none electron-drag z-[100]`}
    >
      <HeaderBrandMark />
      <DesktopWindowControls />
    </div>
  );
};
