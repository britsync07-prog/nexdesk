// Accessible modal dialog that asks the user to confirm or cancel a destructive action.
// Closes only through the provided callbacks and reflects a busy state on its buttons.

"use client";

import { useEffect, useRef } from "react";
import { AlertTriangle } from "lucide-react";

// Props for ConfirmationDialog; callbacks control closing and confirming.
interface ConfirmationDialogProps {
  isOpen: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  isBusy?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

// Confirmation modal component. Inputs: visibility, copy, busy flag, and confirm/cancel handlers.
// Returns a dialog element when open, or null when closed.
export function ConfirmationDialog({
  isOpen,
  title,
  description,
  confirmLabel,
  isBusy = false,
  onConfirm,
  onCancel,
}: ConfirmationDialogProps) {
  const confirmButtonRef = useRef<HTMLButtonElement>(null);

  // While open, support Escape-to-cancel, move focus to the confirm button, and restore focus on close.
  useEffect(() => {
    if (!isOpen) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isBusy) onCancel();
    };

    document.addEventListener("keydown", handleKeyDown);
    const focusTimer = window.setTimeout(() => confirmButtonRef.current?.focus(), 0);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      window.clearTimeout(focusTimer);
      previouslyFocused?.focus();
    };
  }, [isBusy, isOpen, onCancel]);

  // Render nothing unless the dialog is open.
  if (!isOpen) return null;

  // Modal backdrop, warning icon, title/description, and Cancel/Confirm buttons.
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#131416]/35 p-4" role="presentation">
      <div role="dialog" aria-modal="true" aria-labelledby="confirmation-dialog-title" aria-describedby="confirmation-dialog-description" className="w-full max-w-md rounded-xl border border-[#d9e1e3] bg-white p-5 text-[#131416] shadow-xl">
        <div className="flex gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#fceaea] text-[#b33a3a]">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 id="confirmation-dialog-title" className="text-base font-semibold">{title}</h2>
            <p id="confirmation-dialog-description" className="mt-1.5 text-sm leading-5 text-[#5d5f60]">{description}</p>
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2.5">
          <button type="button" onClick={onCancel} disabled={isBusy} className="rounded-md border border-[#cdced1] px-3.5 py-2 text-sm font-medium text-[#313537] hover:bg-[#f4f7f7] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50">
            Cancel
          </button>
          <button ref={confirmButtonRef} type="button" onClick={() => void onConfirm()} disabled={isBusy} className="rounded-md bg-[#b33a3a] px-3.5 py-2 text-sm font-medium text-white hover:bg-[#8f2424] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50">
            {isBusy ? "Working..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
