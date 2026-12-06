"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { PersonCounter } from "./person-counter";
import { AutocompleteInput } from "./autocomplete-input";
import { CheckCircle2, AlertCircle, Loader2 } from "lucide-react";
import { ALL_WORKERS, DEFAULT_SUPPLIERS } from "@/lib/workforce";

interface CustomColumnDef {
  id: string;
  key: string;
  name: string;
  type: string;
  options: string | null;
  required: boolean;
}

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

const LAST_ENTRY_DATE_KEY = "nexdesk:last-entry-date";

function localDateString() {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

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

export function RecordForm({ initialRecord, onSuccess }: RecordFormProps) {
  const router = useRouter();

  // Predefined fields
  const [dateStr, setDateStr] = useState(() => defaultEntryDate(initialRecord?.dateStr));
  const [factoryName, setFactoryName] = useState(initialRecord?.factoryName || "");
  const [supplier, setSupplier] = useState(initialRecord?.supplier || "");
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
  const [workerOptions, setWorkerOptions] = useState<string[]>([...ALL_WORKERS]);
  const [supplierOptions, setSupplierOptions] = useState<string[]>([...DEFAULT_SUPPLIERS]);
  const [otherWorkerIndexes, setOtherWorkerIndexes] = useState<Set<number>>(() => new Set(
    (initialRecord?.persons || []).flatMap((person, index) =>
      !ALL_WORKERS.includes(person.name as (typeof ALL_WORKERS)[number]) ? [index] : [],
    ),
  ));
  // Custom Columns & Values
  const [customColumns, setCustomColumns] = useState<CustomColumnDef[]>([]);
  const [unavailableEmployees, setUnavailableEmployees] = useState<Set<string>>(new Set());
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
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Load custom columns and the saved worker roster for this user.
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
            try {
              const savedWorkers = JSON.parse(employeeColumn.options);
              if (Array.isArray(savedWorkers)) {
                const normalizedWorkers = Array.from(new Set(savedWorkers
                  .filter((worker): worker is string => typeof worker === "string" && Boolean(worker.trim()))
                  .map((worker) => worker.trim())));
                setWorkerOptions(normalizedWorkers);
                setOtherWorkerIndexes(new Set(
                  (initialRecord?.persons || []).flatMap((person) => !normalizedWorkers.includes(person.name) ? [person.personIndex - 1] : []),
                ));
              }
            } catch {
              setWorkerOptions([...ALL_WORKERS]);
            }
          }
          if (supplierColumn?.options) {
            try {
              const savedSuppliers = JSON.parse(supplierColumn.options);
              if (Array.isArray(savedSuppliers)) {
                setSupplierOptions(Array.from(new Set(savedSuppliers
                  .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
                  .map((item) => item.trim()))));
              }
            } catch {
              setSupplierOptions([...DEFAULT_SUPPLIERS]);
            }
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
  }, [initialRecord?.persons]);

  useEffect(() => {
    if (!dateStr) return;
    fetch(`/api/records?date=${encodeURIComponent(dateStr)}&limit=200`)
      .then((res) => res.ok ? res.json() : null)
      .then((data) => {
        const names = (data?.records || [])
          .filter((record: { id: string }) => record.id !== initialRecord?.id)
          .flatMap((record: { persons?: { name: string }[] }) => record.persons || [])
          .map((person: { name: string }) => person.name);
        setUnavailableEmployees(new Set(names));
      })
      .catch(() => setUnavailableEmployees(new Set()));
  }, [dateStr, initialRecord?.id]);

  const handlePersonNameChange = (index: number, name: string) => {
    setPersonNames((prev) => {
      const next = [...prev];
      next[index] = name;
      return next;
    });
  };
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
  const handleWorkerSelectionChange = (index: number, value: string) => {
    setOtherWorkerIndexes((previous) => {
      const next = new Set(previous);
      if (value === "__other__") next.add(index);
      else next.delete(index);
      return next;
    });
    handlePersonNameChange(index, value === "__other__" ? "" : value);
  };
  const selectedElsewhere = (index: number) => new Set(
    personNames.filter((name, currentIndex) => currentIndex !== index && name),
  );

  const handleCustomValueChange = (key: string, val: string) => {
    setCustomValues((prev) => ({ ...prev, [key]: val }));
  };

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

      setSuccessMessage(isEditing ? "Record updated successfully!" : "Record saved successfully!");

      if (onSuccess) {
        onSuccess(data.record.id);
      } else {
        router.push("/history");
        router.refresh();
      }
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "An unexpected error occurred.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6 pb-12">
      {/* Alert Messages */}
      {errorMessage && (
        <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
          <span>{errorMessage}</span>
        </div>
      )}
      {successMessage && (
        <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
          <span>{successMessage}</span>
        </div>
      )}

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
          <input
            id="supplier"
            list="supplier-options"
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
            placeholder="Select or enter supplier"
            maxLength={200}
            className="w-full rounded-md border border-[#cdced1] bg-white px-3.5 py-2.5 text-sm text-[#131416] focus:border-[#1b6c80] focus:outline-none focus:ring-2 focus:ring-[#1b6c80]/20"
          />
          <datalist id="supplier-options">
            {supplierOptions.map((option) => <option key={option} value={option} />)}
          </datalist>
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
