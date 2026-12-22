// Expandable shift record card used in the history feed.
// Shows record summary, sync state, worker names, custom details, edit/delete actions,
// and an inline confirmation dialog for deletion.

"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Users,
  MapPin,
  Building,
  Calendar,
  Cloud,
  CloudOff,
  Clock,
  Trash2,
  Edit2,
  ChevronDown,
  ChevronUp,
} from "lucide-react";

// Record shape rendered by RecordCard, including sync metadata and ordered person names.
export interface RecordItem {
  id: string;
  dateStr: string;
  factoryName: string;
  supplier?: string | null;
  location: string;
  personsCount: number;
  remarks?: string | null;
  customValues?: string | null;
  syncStatus: string;
  lastSyncedAt?: string | null;
  persons: { id: string; personIndex: number; name: string }[];
}

// Props for RecordCard; onDelete notifies the parent after a successful deletion.
interface RecordCardProps {
  record: RecordItem;
  onDelete?: (id: string) => void;
}

// Record card component. Inputs: a record and optional delete callback. Returns the collapsible card UI.
export function RecordCard({ record, onDelete }: RecordCardProps) {
  // UI state for expanded details and the inline delete confirmation flow.
  const [isExpanded, setIsExpanded] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Custom column values are stored as a JSON string; malformed legacy data falls back to an empty map.
  let customMap: Record<string, string> = {};
  if (record.customValues) {
    try {
      customMap = JSON.parse(record.customValues);
    } catch {
      // ignore
    }
  }

  // Delete the record through the API, close the dialog and notify the parent on success, or show an error.
  const handleDelete = async () => {
    setIsDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch(`/api/records/${record.id}`, { method: "DELETE" });
      if (res.ok && onDelete) {
        setShowDeleteConfirm(false);
        onDelete(record.id);
      } else if (!res.ok) {
        setDeleteError("Failed to delete record. Please try again.");
      }
    } catch {
      setDeleteError("Failed to delete record. Please try again.");
    } finally {
      setIsDeleting(false);
    }
  };

  // Render the summary grid, worker tray, expandable details/custom fields, actions, and delete modal.
  return (
    <div className="rounded-2xl bg-[#121215] border border-zinc-800/90 hover:border-zinc-700/80 transition-all p-4 space-y-3 shadow-sm">
      {/* Top Meta Bar */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {/* Date */}
          <span className="text-xs font-mono font-medium text-zinc-300 flex items-center gap-1">
            <Calendar className="w-3.5 h-3.5 text-zinc-500" />
            {record.dateStr}
          </span>
        </div>

        {/* Sync Status Badge */}
        <div className="flex items-center gap-1">
          {record.syncStatus === "synced" ? (
            <span
              className="inline-flex items-center gap-1 text-[11px] font-mono text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20"
              title="Synchronized with Google Sheets"
            >
              <Cloud className="w-3 h-3" /> Synced
            </span>
          ) : record.syncStatus === "failed" ? (
            <span
              className="inline-flex items-center gap-1 text-[11px] font-mono text-rose-400 bg-rose-500/10 px-2 py-0.5 rounded-full border border-rose-500/20"
              title="Sync failed"
            >
              <CloudOff className="w-3 h-3" /> Error
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1 text-[11px] font-mono text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20"
              title="Pending sync"
            >
              <Clock className="w-3 h-3" /> Pending
            </span>
          )}
        </div>
      </div>

      {/* Main Details Grid */}
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="flex items-center gap-1.5 text-zinc-300">
          <Building className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          <span className="truncate">{record.factoryName}</span>
        </div>
        {record.supplier && (
          <div className="flex items-center gap-1.5 text-zinc-300">
            <span className="w-3.5 shrink-0 text-center text-zinc-500">S</span>
            <span className="truncate">{record.supplier}</span>
          </div>
        )}
        <div className="flex items-center gap-1.5 text-zinc-300">
          <MapPin className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          <span className="truncate">{record.location}</span>
        </div>
        <div className="flex items-center gap-1.5 text-blue-400 font-mono font-semibold">
          <Users className="w-3.5 h-3.5 text-blue-400 shrink-0" />
          <span>{record.personsCount} Workers</span>
        </div>
      </div>

      {/* Worker Names Pill Tray */}
      {record.persons && record.persons.length > 0 && (
        <div className="pt-2 border-t border-zinc-800/80">
          <div className="flex flex-wrap gap-1.5">
            {record.persons.slice(0, isExpanded ? 20 : 5).map((p) => (
              <span key={p.id} className="inline-block rounded-md bg-zinc-800/90 px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                {p.name || `Person ${p.personIndex}`}
              </span>
            ))}
            {!isExpanded && record.persons.length > 5 && (
              <span className="inline-block px-1.5 py-0.5 rounded-md bg-zinc-900 text-zinc-500 text-[11px] font-mono">
                +{record.persons.length - 5} more
              </span>
            )}
          </div>
        </div>
      )}

      {/* Expandable Section for Custom Fields */}
      {isExpanded && (
        <div className="pt-3 border-t border-zinc-800 space-y-2 text-xs animate-in fade-in duration-150">
          {record.remarks && <div className="space-y-1"><span className="text-[10px] font-mono uppercase text-zinc-500">Remarks:</span><p className="text-zinc-200 whitespace-pre-wrap">{record.remarks}</p></div>}
          {Object.keys(customMap).length > 0 && (
            <div className="space-y-1">
              <span className="text-[10px] font-mono uppercase text-zinc-500">Custom Fields:</span>
              <div className="grid grid-cols-2 gap-1.5">
                {Object.entries(customMap).map(([key, val]) => (
                  <div key={key} className="bg-zinc-900/80 p-2 rounded-lg border border-zinc-800/60">
                    <span className="text-[10px] font-mono text-zinc-500 block uppercase">{key}:</span>
                    <span className="text-zinc-200 font-medium">{val}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

        </div>
      )}

      {/* Card Actions Footer */}
      <div className="pt-2 flex items-center justify-between border-t border-zinc-800/80">
        <button
          type="button"
          onClick={() => setIsExpanded(!isExpanded)}
          className="text-xs text-zinc-400 hover:text-zinc-200 flex items-center gap-1 font-mono"
        >
          {isExpanded ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" /> Less
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" /> Details
            </>
          )}
        </button>

        <div className="flex items-center gap-2">
          <Link
            href={`/add-record?edit=${record.id}`}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-blue-400 hover:bg-zinc-800 transition-colors"
            title="Edit Record"
          >
            <Edit2 className="w-3.5 h-3.5" />
          </Link>
          <button
            type="button"
            onClick={() => { setDeleteError(null); setShowDeleteConfirm(true); }}
            disabled={isDeleting}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-zinc-800 transition-colors disabled:opacity-50"
            title="Delete Record"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {showDeleteConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby={`delete-record-${record.id}`}
        >
          <div className="w-full max-w-sm rounded-xl border border-[#e0e4e5] bg-white p-5 text-[#131416] shadow-xl">
            <h2 id={`delete-record-${record.id}`} className="text-base font-semibold">Delete this record?</h2>
            <p className="mt-2 text-sm text-[#5d5f60]">
              This will permanently delete the {record.dateStr} record for {record.factoryName}.
            </p>
            {deleteError && <p className="mt-3 text-sm text-red-600" role="alert">{deleteError}</p>}
            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                disabled={isDeleting}
                className="rounded-md border border-[#cdced1] px-4 py-2 text-sm font-medium disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDelete}
                disabled={isDeleting}
                className="rounded-md bg-[#131416] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {isDeleting ? "Deleting..." : "Delete record"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
