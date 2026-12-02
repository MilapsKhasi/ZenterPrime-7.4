import React from 'react';
import { AlertTriangle, X } from 'lucide-react';
import Modal from './Modal';

interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning' | 'success' | 'primary';
}

const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel = 'Delete',
  cancelLabel = 'Cancel',
  variant = 'danger'
}) => {
  const iconToneClass =
    variant === 'danger'
      ? 'bg-red-50 dark:bg-red-900/30 text-red-500 dark:text-red-400'
      : variant === 'success'
      ? 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400'
      : variant === 'primary'
      ? 'bg-primary/10 text-primary'
      : 'bg-amber-50 dark:bg-amber-900/30 text-amber-500 dark:text-amber-400';

  const confirmBtnToneClass =
    variant === 'danger'
      ? 'bg-red-600 hover:bg-red-700'
      : variant === 'success'
      ? 'bg-emerald-600 hover:bg-emerald-700'
      : variant === 'primary'
      ? 'bg-primary hover:bg-primary-dark'
      : 'bg-amber-500 hover:bg-amber-600';

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={title} maxWidth="max-w-md" skipEscWarning={true}>
      <div className="p-6 sm:p-7 flex flex-col items-center text-center">
        <div className={`p-4 rounded-full mb-4 ${iconToneClass}`}>
          <AlertTriangle className="w-8 h-8" />
        </div>
        <p className="text-sm text-slate-600 dark:text-slate-400 mb-7 leading-relaxed">
          {message}
        </p>
        <div className="flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 px-4 py-2.5 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold uppercase text-[10px] tracking-widest rounded-lg hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirm();
              onClose();
            }}
            className={`w-fit shrink-0 whitespace-nowrap px-6 py-2.5 text-white font-bold uppercase text-[10px] tracking-widest rounded-lg transition-all active:scale-95 cursor-pointer ${confirmBtnToneClass}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
};

export default ConfirmDialog;