// Shared shift-record creation and editing form.
// Manages predefined fields, worker assignments, per-day duplicate checks, custom columns,
// inline daily-log overview with delete confirmation, and create/update submission.

"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { PersonCounter } from "./person-counter";
import { AutocompleteInput } from "./autocomplete-input";
import { ConfirmationDialog } from "./confirmation-dialog";
import { CheckCircle2, AlertCircle, ClipboardList, Loader2, Pencil, Trash2 } from "lucide-react";
import { ALL_WORKERS, DEFAULT_SUPPLIERS, parseManagedListOptions } from "@/lib/workforce";

// Shape of a user-defined custom column returned by /api/custom-columns.
interface CustomColumnDef {
  id: string;
  key: string;
  name: string;
  type: string;
  options: string | null;
  required: boolean;
}

// Props for RecordForm: an optional existing record to edit and an optional success callback.
interface RecordFormProps {
  initialRecord?: {
    id: string;
    dateStr: string;
    factoryName: string;
    supplier?: string | null;
    location: string;
    personsCount: number;
    remarks?: string | null;
    customValues?: string | null;
    persons?: { personIndex: number; name: string }[];
  };
  onSuccess?: (recordId: string) => void;
}

// Compact record shape used by the daily-log overview table.
interface DailyRecord {
  id: string;
  factoryName: string;
  supplier?: string | null;
  personsCount: number;
  persons?: { personIndex: number; name: string }[];
}

// localStorage key remembering the date chosen for a new entry during the current day.
const LAST_ENTRY_DATE_KEY = "nexdesk:last-entry-date";
// sessionStorage key carrying a success toast across the post-save navigation/reload.
const SAVE_TOAST_KEY = "nexdesk:save-success-message";

// Formats today's local calendar date as YYYY-MM-DD without UTC conversion.
function localDateString() {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Chooses the initial date value: the record's date, a same-day remembered selection, or today.
// Stale remembered dates are removed so a new entry defaults back to the current date.
function defaultEntryDate(initialDate?: string) {
  if (initialDate) return initialDate;
  const today = localDateString();
  if (typeof window === "undefined") return today;

  try {
    const stored = JSON.parse(window.localStorage.getItem(LAST_ENTRY_DATE_KEY) || "null");
    if (stored?.selectedOn === today && /^\d{4}-\d{2}-\d{2}$/.test(stored?.dateStr || "")) {
      return stored.dateStr;
    }
    window.localStorage.removeItem(LAST_ENTRY_DATE_KEY);
  } catch {
    window.localStorage.removeItem(LAST_ENTRY_DATE_KEY);
  }
  return today;
}

// Reads and clears the one-shot success toast stored before a redirect or reload.
function takePendingSaveToast() {
  if (typeof window === "undefined") return null;

  try {
    const message = window.sessionStorage.getItem(SAVE_TOAST_KEY);
    window.sessionStorage.removeItem(SAVE_TOAST_KEY);
    return message;
  } catch {
    return null;
  }
}

// Stores a success toast in sessionStorage so it can survive a page navigation.
function rememberSaveToast(message: string) {
  try {
    window.sessionStorage.setItem(SAVE_TOAST_KEY, message);
  } catch {
    // Ignore unavailable browser storage.
  }
}

// Shift record form component. Inputs: optional initialRecord for edit mode and onSuccess callback.
// Returns the complete form with daily overview, fields, worker list, custom columns, and actions.
export function RecordForm({ initialRecord, onSuccess }: RecordFormProps) {
  // Predefined fields
  // Date defaults via the remembered new-entry date helper; other fields seed from the edited record.
  const [dateStr, setDateStr] = useState(() => defaultEntryDate(initialRecord?.dateStr));
  const [factoryName, setFactoryName] = useState(initialRecord?.factoryName || "");
  const [supplier, setSupplier] = useState(initialRecord?.supplier || "");
  // A saved supplier outside the built-in list opens the free-text "Other" input.
  const [isOtherSupplier, setIsOtherSupplier] = useState(() => Boolean(
    initialRecord?.supplier && !DEFAULT_SUPPLIERS.includes(initialRecord.supplier as (typeof DEFAULT_SUPPLIERS)[number]),
  ));
  const [personsCount, setPersonsCount] = useState<number>(initialRecord?.personsCount || 1);
  const [remarks, setRemarks] = useState(initialRecord?.remarks || "");

  // Dynamic Person Names (Store up to 20 names so changing count doesn't delete typed names!)
  const [personNames, setPersonNames] = useState<string[]>(() => {
    const arr = Array(20).fill("");
    if (initialRecord?.persons) {
      for (const p of initialRecord.persons) {
        if (p.personIndex >= 1 && p.personIndex <= 20) {
          arr[p.personIndex - 1] = p.name;
        }
      }
    }
    return arr;
  });
  // Worker/supplier dropdown options are replaced by the user's managed lists after loading.
  const [workerOptions, setWorkerOptions] = useState<string[]>([...ALL_WORKERS]);
  const [supplierOptions, setSupplierOptions] = useState<string[]>([...DEFAULT_SUPPLIERS]);
  // Slots set to "Others" mode, allowing a manually typed worker name for that position.
  const [otherWorkerIndexes, setOtherWorkerIndexes] = useState<Set<number>>(() => new Set(
    (initialRecord?.persons || []).flatMap((person, index) =>
      !ALL_WORKERS.includes(person.name as (typeof ALL_WORKERS)[number]) ? [index] : [],
    ),
  ));
  // Custom Columns & Values
  const [customColumns, setCustomColumns] = useState<CustomColumnDef[]>([]);
  const [unavailableEmployees, setUnavailableEmployees] = useState<Set<string>>(new Set());
  const [dailyRecords, setDailyRecords] = useState<DailyRecord[]>([]);
  const [isLoadingDailyRecords, setIsLoadingDailyRecords] = useState(false);
  const [dailyRecordsRevision, setDailyRecordsRevision] = useState(0);
  const [deletingRecordId, setDeletingRecordId] = useState<string | null>(null);
  const [recordPendingDeletion, setRecordPendingDeletion] = useState<DailyRecord | null>(null);
  // Previously saved custom field values are parsed from JSON once; invalid JSON starts empty.
  const [customValues, setCustomValues] = useState<Record<string, string>>(() => {
    if (initialRecord?.customValues) {
      try {
        return JSON.parse(initialRecord.customValues);
      } catch {
        return {};
      }
    }
    return {};
  });

  // UI state
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Success toasts restore from sessionStorage after navigation and auto-dismiss after 4 seconds.
  const [successMessage, setSuccessMessage] = useState<string | null>(() => takePendingSaveToast());

  useEffect(() => {
    if (!successMessage) return;

    const timeoutId = window.setTimeout(() => setSuccessMessage(null), 4000);
    return () => window.clearTimeout(timeoutId);
  }, [successMessage]);

  // Load custom columns and the saved worker roster for this user.
  // Reserved managed-list columns configure the dropdowns instead of rendering as custom fields.
  useEffect(() => {
    async function loadFormOptions() {
      try {
        const res = await fetch("/api/custom-columns");
        if (res.ok) {
          const data = await res.json();
          const columns = data.columns || [];
          const employeeColumn = columns.find((column: CustomColumnDef) => column.key === "employee_list");
          const supplierColumn = columns.find((column: CustomColumnDef) => column.key === "supplier_list");
          if (employeeColumn?.options) {
            const normalizedWorkers = parseManagedListOptions(employeeColumn.options, ALL_WORKERS);
            setWorkerOptions(normalizedWorkers);
            setOtherWorkerIndexes(new Set(
              (initialRecord?.persons || []).flatMap((person) => !normalizedWorkers.includes(person.name) ? [person.personIndex - 1] : []),
            ));
          }
          if (supplierColumn?.options) {
            const normalizedSuppliers = parseManagedListOptions(supplierColumn.options, DEFAULT_SUPPLIERS);
            setSupplierOptions(normalizedSuppliers);
            setIsOtherSupplier(Boolean(initialRecord?.supplier && !normalizedSuppliers.includes(initialRecord.supplier)));
          } else {
            setSupplierOptions([...DEFAULT_SUPPLIERS]);
          }
          setCustomColumns(columns.filter((column: CustomColumnDef) => !["employee_list", "supplier_list", "attendance_colors", "factory_list", "location_section_list"].includes(column.key)));
        }
      } catch {
        // ignore
      }
    }

    void loadFormOptions();
  }, [initialRecord?.persons, initialRecord?.supplier]);

  // Load the saved records for the selected date and derive which workers are already assigned elsewhere.
  // Stale responses are ignored after a date change or unmount; failures reset the daily overview.
  useEffect(() => {
    if (!dateStr) {
      setDailyRecords([]);
      setUnavailableEmployees(new Set());
      return;
    }

    let isCurrent = true;
    setIsLoadingDailyRecords(true);
    fetch(`/api/records?date=${encodeURIComponent(dateStr)}&limit=200`)
      .then((res) => res.ok ? res.json() : null)
      .then((data) => {
        if (!isCurrent) return;
        const records = Array.isArray(data?.records) ? data.records as DailyRecord[] : [];
        setDailyRecords(records);
        const names = records
          .filter((record: { id: string }) => record.id !== initialRecord?.id)
          .flatMap((record: { persons?: { name: string }[] }) => record.persons || [])
          .map((person: { name: string }) => person.name);
        setUnavailableEmployees(new Set(names));
      })
      .catch(() => {
        if (!isCurrent) return;
        setDailyRecords([]);
        setUnavailableEmployees(new Set());
      })
      .finally(() => {
        if (isCurrent) setIsLoadingDailyRecords(false);
      });

    return () => {
      isCurrent = false;
    };
  }, [dateStr, initialRecord?.id, dailyRecordsRevision]);

  // Total workers across all saved records on the selected date.
  const dailyWorkerCount = dailyRecords.reduce((total, record) => total + record.personsCount, 0);

  // Update a single worker-name slot without mutating the rest of the fixed 20-slot array.
  const handlePersonNameChange = (index: number, name: string) => {
    setPersonNames((prev) => {
      const next = [...prev];
      next[index] = name;
      return next;
    });
  };

  // Switching to "Other" clears the selected supplier; picking a roster value leaves free-text mode.
  const handleSupplierSelectionChange = (value: string) => {
    if (value === "__other__") {
      setSupplier("");
      setIsOtherSupplier(true);
      return;
    }
    setSupplier(value);
    setIsOtherSupplier(false);
  };
  // Update the date and remember it for new entries on the same calendar day; edits never overwrite it.
  const handleDateChange = (nextDate: string) => {
    setDateStr(nextDate);
    if (initialRecord || !nextDate) return;
    try {
      window.localStorage.setItem(LAST_ENTRY_DATE_KEY, JSON.stringify({
        dateStr: nextDate,
        selectedOn: localDateString(),
      }));
    } catch {
      // Ignore unavailable browser storage.
    }
  };
  // Toggle the slot between roster and "Other" mode, clearing the name when switching to Other.
  const handleWorkerSelectionChange = (index: number, value: string) => {
    setOtherWorkerIndexes((previous) => {
      const next = new Set(previous);
      if (value === "__other__") next.add(index);
      else next.delete(index);
      return next;
    });
    handlePersonNameChange(index, value === "__other__" ? "" : value);
  };
  // Names already chosen in the other visible slots, used to disable duplicate roster options.
  const selectedElsewhere = (index: number) => new Set(
    personNames.filter((name, currentIndex) => currentIndex !== index && name),
  );

  // Update one custom column value in the form state.
  const handleCustomValueChange = (key: string, val: string) => {
    setCustomValues((prev) => ({ ...prev, [key]: val }));
  };

  // Delete a record from the daily overview, show a toast, and bump the revision to reload the list.
  const handleDeleteDailyRecord = async (record: DailyRecord) => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setDeletingRecordId(record.id);
    try {
      const response = await fetch(`/api/records/${record.id}`, { method: "DELETE" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to delete record.");

      setSuccessMessage("Record deleted successfully!");
      setDailyRecordsRevision((revision) => revision + 1);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "An unexpected error occurred.");
    } finally {
      setDeletingRecordId(null);
      setRecordPendingDeletion(null);
    }
  };

  // Validate required fields, submit to POST (new) or PUT (edit), then either call onSuccess or reload.
  // The success toast is stored before navigation so it survives the page transition.
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    // Basic validation
    if (!dateStr || !factoryName.trim()) {
      setErrorMessage("Please fill in all required fields (Date, Factory).");
      return;
    }
    if (personNames.slice(0, personsCount).some((name) => !name.trim())) {
      setErrorMessage("Select a worker for each required slot.");
      return;
    }

    // Custom required columns check
    for (const col of customColumns) {
      if (col.required && !customValues[col.key]?.trim()) {
        setErrorMessage(`Custom field "${col.name}" is required.`);
        return;
      }
    }

    setIsSubmitting(true);

    // Normalize optional fields to null and send only visible worker slots.
    const payload = {
      dateStr,
      factoryName: factoryName.trim(),
      supplier: supplier.trim() || null,
      location: "",
      personsCount,
      remarks: remarks.trim() || null,
      personNames: personNames.slice(0, personsCount),
      otherWorkerIndexes: personNames.slice(0, personsCount).flatMap((name, index) => name && !workerOptions.includes(name) ? [index] : []),
      customValues,
    };

    try {
      const isEditing = !!initialRecord?.id;
      const url = isEditing ? `/api/records/${initialRecord.id}` : "/api/records";
      const method = isEditing ? "PUT" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Failed to save record.");
      }

      const successText = isEditing ? "Shift record updated." : "Shift record saved.";
      rememberSaveToast(successText);

      if (onSuccess) {
        onSuccess(data.record.id);
      } else {
        window.location.assign(isEditing ? "/add-record" : window.location.href);
      }
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "An unexpected error occurred.");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Render the delete confirmation, alerts/toast, daily overview table, record fields, and submit button.
  return (
    <form onSubmit={handleSubmit} className="space-y-6 pb-12">
      <ConfirmationDialog
        isOpen={Boolean(recordPendingDeletion)}
        title="Delete shift record?"
        description={recordPendingDeletion ? `Delete the shift record for ${recordPendingDeletion.factoryName}? This cannot be undone.` : ""}
        confirmLabel="Delete record"
        isBusy={Boolean(deletingRecordId)}
        onConfirm={() => recordPendingDeletion ? handleDeleteDailyRecord(recordPendingDeletion) : undefined}
        onCancel={() => setRecordPendingDeletion(null)}
      />
      {/* Alert Messages */}
      {errorMessage && (
        <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
          <span>{errorMessage}</span>
        </div>
      )}
      {successMessage && (
        <div role="status" aria-live="polite" className="fixed right-4 top-4 z-[70] flex max-w-sm items-center gap-2.5 rounded-lg border border-emerald-200 bg-white px-4 py-3 text-sm font-medium text-[#155e3a] shadow-[0_12px_28px_rgba(19,20,22,0.18)]">
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />
          <span>{successMessage}</span>
        </div>
      )}

      <section data-ui aria-labelledby="daily-log-overview-title" className="overflow-hidden rounded-lg border border-[#d9e1e3] bg-white">
        <div className="flex flex-col gap-3 border-b border-[#dfe5e6] bg-[#f4f7f7] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <ClipboardList className="mt-0.5 h-4 w-4 shrink-0 text-[#376875]" aria-hidden="true" />
            <div>
              <h2 id="daily-log-overview-title" className="text-sm font-semibold text-[#131416]">Daily log overview</h2>
              <p className="mt-0.5 text-xs text-[#5d5f60]">
                Entries already saved for <span className="font-medium tabular-nums text-[#313537]">{dateStr || "the selected date"}</span>
              </p>
            </div>
          </div>
          <div className="flex items-baseline gap-2 text-xs tabular-nums text-[#5d5f60]">
            <span className="font-medium text-[#313537]">
              {isLoadingDailyRecords ? "Loading…" : `${dailyRecords.length} ${dailyRecords.length === 1 ? "entry" : "entries"}`}
            </span>
            {!isLoadingDailyRecords && <span>{dailyWorkerCount} {dailyWorkerCount === 1 ? "worker" : "workers"}</span>}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[700px] table-fixed text-left text-sm">
            <caption className="sr-only">Saved shift logs for the selected date</caption>
            <thead className="text-xs font-normal text-[#5d5f60]">
              <tr>
                <th scope="col" className="w-[24%] px-4 py-2.5 font-medium">Factory</th>
                <th scope="col" className="w-[19%] px-4 py-2.5 font-medium">Supplier</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Assigned workers</th>
                <th scope="col" className="w-[150px] px-4 py-2.5 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="text-[#313537]">
              {isLoadingDailyRecords && (
                <tr>
                  <td colSpan={4} className="border-t border-[#edf0f0] px-4 py-4 text-sm text-[#5d5f60]">Loading saved logs for this date…</td>
                </tr>
              )}
              {!isLoadingDailyRecords && dailyRecords.length === 0 && (
                <tr>
                  <td colSpan={4} className="border-t border-[#edf0f0] px-4 py-4 text-sm text-[#5d5f60]">No shift logs have been added for this date yet.</td>
                </tr>
              )}
              {!isLoadingDailyRecords && dailyRecords.map((record) => {
                const workerNames = record.persons?.map((person) => person.name).filter(Boolean).join(", ") || "—";
                return (
                  <tr key={record.id} className="border-t border-[#edf0f0] align-top">
                    <td className="truncate px-4 py-3 font-medium" title={record.factoryName}>{record.factoryName || "—"}</td>
                    <td className="truncate px-4 py-3 text-[#5d5f60]" title={record.supplier || undefined}>{record.supplier || "—"}</td>
                    <td className="px-4 py-3 text-[#5d5f60]" title={workerNames}>{workerNames}</td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex flex-nowrap justify-end gap-1 whitespace-nowrap">
                        <Link href={`/add-record?edit=${encodeURIComponent(record.id)}`} className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[#1b6c80] hover:bg-[#e8f2f4] hover:text-[#125467]">
                          <Pencil className="h-3 w-3" aria-hidden="true" />
                          Edit
                        </Link>
                        <button type="button" onClick={() => setRecordPendingDeletion(record)} disabled={deletingRecordId === record.id} className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[#b33a3a] hover:bg-[#fceaea] hover:text-[#8f2424] disabled:cursor-not-allowed disabled:opacity-50">
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {/* Date Field */}
        <div>
          <label htmlFor="record-date" className="mb-1.5 block text-sm font-medium text-[#131416]">
            Shift Date <span className="text-red-400">*</span>
          </label>
          <input
            id="record-date"
            type="date"
            value={dateStr}
            onChange={(e) => handleDateChange(e.target.value)}
            required
            className="w-full rounded-md border border-[#cdced1] bg-white px-3.5 py-2.5 text-sm text-[#131416] focus:border-[#1b6c80] focus:outline-none focus:ring-2 focus:ring-[#1b6c80]/20"
          />
        </div>

        <div>
          <label htmlFor="factoryName" className="mb-1.5 block text-sm font-medium text-[#131416]">
            Factory Name <span className="text-red-400">*</span>
          </label>
          <AutocompleteInput id="factoryName" field="factoryName" value={factoryName} onChange={setFactoryName} placeholder="Enter factory name" required />
        </div>

        <div>
          <label htmlFor="supplier" className="mb-1.5 block text-sm font-medium text-[#131416]">Supplier <span className="text-xs font-normal text-[#5d5f60]">(optional)</span></label>
          <select
            id="supplier"
            value={isOtherSupplier ? "__other__" : supplier}
            onChange={(e) => handleSupplierSelectionChange(e.target.value)}
            className="w-full rounded-md border border-[#cdced1] bg-white px-3.5 py-2.5 text-sm text-[#131416] focus:border-[#1b6c80] focus:outline-none focus:ring-2 focus:ring-[#1b6c80]/20"
          >
            <option value="">Select supplier (optional)</option>
            {supplierOptions.map((option) => <option key={option} value={option}>{option}</option>)}
            <option value="__other__">Other supplier…</option>
          </select>
          {isOtherSupplier && (
            <input
              value={supplier}
              onChange={(e) => setSupplier(e.target.value)}
              placeholder="Enter supplier name"
              maxLength={200}
              className="mt-2 w-full rounded-md border border-[#cdced1] bg-white px-3.5 py-2.5 text-sm text-[#131416] focus:border-[#1b6c80] focus:outline-none focus:ring-2 focus:ring-[#1b6c80]/20"
            />
          )}
        </div>
      </div>

      <div>
        <label htmlFor="remarks" className="mb-1.5 block text-sm font-medium text-[#131416]">Remarks</label>
        <textarea id="remarks" value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={1000} rows={3} placeholder="Add any note or remark" className="w-full rounded-md border border-[#cdced1] bg-white px-3.5 py-2.5 text-sm text-[#131416] focus:border-[#1b6c80] focus:outline-none focus:ring-2 focus:ring-[#1b6c80]/20" />
      </div>

      {/* Worker count (1 to 20) */}
      <div className="space-y-4 rounded-lg bg-[#f4f6f8] p-4">
        <PersonCounter value={personsCount} onChange={setPersonsCount} min={1} max={20} />

        {/* Dynamically generated worker inputs */}
        <div className="space-y-3 border-t border-[#e0e4e5] pt-4">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-[#131416]">
              Assigned Workers List ({personsCount})
            </span>
            <span className="text-xs text-[#5d5f60]">Suggestions from past records</span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {Array.from({ length: personsCount }).map((_, i) => (
              <div key={i} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2">
                <span className="w-6 shrink-0 text-center text-xs tabular-nums text-[#5d5f60]">
                  {i + 1}.
                </span>
                <div>
                  <select
                    value={otherWorkerIndexes.has(i) ? "__other__" : workerOptions.includes(personNames[i]) ? personNames[i] : ""}
                    onChange={(e) => handleWorkerSelectionChange(i, e.target.value)}
                    className="w-full rounded-md border border-[#cdced1] bg-white px-3 py-2 text-sm text-[#131416]"
                  >
                    <option value="">Select worker</option>
                    {workerOptions.map((employee) => (
                      <option key={employee} value={employee} disabled={unavailableEmployees.has(employee) || selectedElsewhere(i).has(employee)}>
                        {employee}{unavailableEmployees.has(employee) ? " (already assigned today)" : ""}
                      </option>
                    ))}
                    <option value="__other__">Others</option>
                  </select>
                  {otherWorkerIndexes.has(i) && (
                    <input value={personNames[i] || ""} onChange={(e) => handlePersonNameChange(i, e.target.value)} placeholder="Enter worker name" className="mt-2 w-full rounded-md border border-[#cdced1] bg-white px-3 py-2 text-sm text-[#131416]" />
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Custom Columns (if defined by user) */}
      {customColumns.length > 0 && (
        <div className="space-y-3 rounded-lg bg-[#f4f6f8] p-4">
          <div className="text-sm font-medium text-[#131416]">
            Custom Supervisor Columns
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {customColumns.map((col) => {
              const val = customValues[col.key] || "";
              let optionsList: string[] = [];
              if (col.type === "SELECT" && col.options) {
                try {
                  optionsList = JSON.parse(col.options);
                } catch {
                  // ignore
                }
              }

              return (
                <div key={col.id}>
                  <label className="mb-1 block text-sm font-medium text-[#131416]">
                    {col.name} {col.required && <span className="text-red-400">*</span>}
                  </label>
                  {col.type === "SELECT" ? (
                    <select
                      value={val}
                      onChange={(e) => handleCustomValueChange(col.key, e.target.value)}
                      required={col.required}
                      className="w-full rounded-md border border-[#cdced1] bg-white px-3 py-2 text-sm text-[#131416] focus:border-[#1b6c80] focus:outline-none focus:ring-2 focus:ring-[#1b6c80]/20"
                    >
                      <option value="">Select an option</option>
                      {optionsList.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  ) : col.type === "DATE" ? (
                    <input
                      type="date"
                      value={val}
                      onChange={(e) => handleCustomValueChange(col.key, e.target.value)}
                      required={col.required}
                      className="w-full rounded-md border border-[#cdced1] bg-white px-3 py-2 text-sm text-[#131416]"
                    />
                  ) : col.type === "NUMBER" ? (
                    <input
                      type="number"
                      value={val}
                      onChange={(e) => handleCustomValueChange(col.key, e.target.value)}
                      required={col.required}
                      placeholder={col.name}
                      className="w-full rounded-md border border-[#cdced1] bg-white px-3 py-2 text-sm text-[#131416]"
                    />
                  ) : (
                    <input
                      type="text"
                      value={val}
                      onChange={(e) => handleCustomValueChange(col.key, e.target.value)}
                      required={col.required}
                      placeholder={col.name}
                      className="w-full rounded-md border border-[#cdced1] bg-white px-3 py-2 text-sm text-[#131416]"
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Save Button */}
      <button
        type="submit"
        disabled={isSubmitting}
        className="flex h-12 w-full items-center justify-center gap-2 rounded-md bg-[#131416] py-3 text-sm font-semibold text-white transition-colors hover:bg-[#2d3032] disabled:opacity-50"
      >
        {isSubmitting ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Saving record…</span>
          </>
        ) : (
          <span>{initialRecord?.id ? "Update Shift Record" : "Save Shift Record"}</span>
        )}
      </button>
    </form>
  );
}
