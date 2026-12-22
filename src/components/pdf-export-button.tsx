// Client-side button that generates and downloads a PDF report of the currently filtered records.
// Shows a spinner while working and displays generation errors inline.

"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { generateShiftLogPDF, PDFExportRecord, PDFExportFilterSummary, PDFCustomColumnDef } from "@/lib/pdf";
import { AttendanceColors } from "@/lib/attendance-colors";

// Props for PDFExportButton: the row data, filter labels, and optional report customization.
interface PDFExportButtonProps {
  records: PDFExportRecord[];
  filterSummary: PDFExportFilterSummary;
  customColumns?: PDFCustomColumnDef[];
  workerRoster?: string[];
  attendanceColors?: AttendanceColors;
}

// PDF export button component. Returns the button, busy label, and any error message.
export function PDFExportButton({
  records,
  filterSummary,
  customColumns = [],
  workerRoster,
  attendanceColors,
}: PDFExportButtonProps) {
  const [isExporting, setIsExporting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Build the report, derive a filename from the active date filters, and trigger a browser download.
  const handleExport = async () => {
    if (records.length === 0) {
      setErrorMessage("No records match the active filters to export.");
      return;
    }

    setIsExporting(true);
    setErrorMessage(null);
    try {
      // Yield to main thread so loading spinner renders
      await new Promise((r) => setTimeout(r, 50));

      const doc = generateShiftLogPDF(records, filterSummary, customColumns, workerRoster, attendanceColors);
      // Prefer a date range, then a single filtered date, then today's date for the filename.
      const filenameDate =
        filterSummary.startDate && filterSummary.endDate
          ? `${filterSummary.startDate}_to_${filterSummary.endDate}`
          : filterSummary.date || new Date().toISOString().split("T")[0];

      doc.save(`ShiftLog_Report_${filenameDate}.pdf`);
    } catch (err: unknown) {
      setErrorMessage("Failed to generate PDF: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setIsExporting(false);
    }
  };

  // Disable the action when no records match the filters; render an inline alert on failure.
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={handleExport}
        disabled={isExporting || records.length === 0}
        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-semibold border border-zinc-700/80 active:scale-95 transition-all shadow-sm disabled:opacity-40 disabled:pointer-events-none"
      >
        {isExporting ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400" />
            <span>Generating PDF...</span>
          </>
        ) : (
          <>
            <Download className="w-3.5 h-3.5 text-blue-400" />
            <span>Export Filtered PDF</span>
          </>
        )}
      </button>
      {errorMessage && <p className="text-xs text-red-400" role="alert">{errorMessage}</p>}
    </div>
  );
}
