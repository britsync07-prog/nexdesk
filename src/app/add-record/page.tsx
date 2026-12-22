// Add/edit shift record route. Verifies authentication, loads an existing record when the
// edit query parameter is present, and renders the shared RecordForm inside the app shell.

"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, AlertCircle } from "lucide-react";
import { Header } from "@/components/header";
import { RecordForm } from "@/components/record-form";

// Minimal loading state shown while the Suspense boundary or record fetch is pending.
function AddRecordLoading() {
  return <div className="min-h-screen grid place-items-center text-zinc-400 text-sm">Loading record…</div>;
}

// Inner client component that uses search params (hence the Suspense wrapper below).
// Reads ?edit=<id>, redirects unauthenticated users, loads the record, and renders the form.
function AddRecordContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const recordId = searchParams.get("edit");
  const [record, setRecord] = useState<Record<string, unknown> | undefined>();
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Remount the form whenever the edited record changes so initial state resets cleanly.
  const recordFormKey = typeof record?.id === "string" ? record.id : "new";

  // Redirect to login when no authenticated user is returned or the session check fails.
  useEffect(() => {
    fetch("/api/auth/session")
      .then((response) => response.json())
      .then(({ user }) => {
        if (!user) router.replace("/login");
      })
      .catch(() => router.replace("/login"));
  }, [router]);

  // Load the record in edit mode, guarding against out-of-order responses after a param change or unmount.
  useEffect(() => {
    let isCurrent = true;
    setReady(false);
    setLoadError(null);

    if (!recordId) {
      setRecord(undefined);
      setReady(true);
      return () => {
        isCurrent = false;
      };
    }

    fetch(`/api/records/${encodeURIComponent(recordId)}`)
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load this shift record.");
        return data;
      })
      .then((data) => {
        if (isCurrent) setRecord(data.record);
      })
      .catch((error: unknown) => {
        if (!isCurrent) return;
        setRecord(undefined);
        setLoadError(error instanceof Error ? error.message : "Unable to load this shift record.");
      })
      .finally(() => {
        if (isCurrent) setReady(true);
      });

    return () => {
      isCurrent = false;
    };
  }, [recordId]);

  // Avoid flashing the form until either the new-entry state or the record fetch settles.
  if (!ready) return <AddRecordLoading />;

  // App shell with header, context-aware title, and either a load error or the form itself.
  return (
    <div className="nex-app min-h-screen bg-[#e4eae6] p-2 md:pl-[236px]">
      <Header />
      <div className="mx-auto min-h-[calc(100svh-1rem)] max-w-4xl space-y-6 rounded-[16px] border border-[#e8eaec] bg-white px-4 py-6 md:px-8">
        <div className="flex items-center justify-between">
          <Link href="/dashboard" className="inline-flex items-center gap-1.5 text-xs text-zinc-500"><ArrowLeft className="h-3.5 w-3.5" />Back to Dashboard</Link>
          <span className="text-xs text-[#1b6c80]">{record ? "Edit mode" : "New entry"}</span>
        </div>
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.03em] text-[#131416]">{record ? "Edit shift record" : "New factory shift record"}</h1>
          <p className="mt-1 text-sm text-[#5d5f60]">Record shift attendance, supervisor details, worker headcounts, and custom data.</p>
        </div>
        {loadError ? (
          <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700" role="alert">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{loadError}</span>
          </div>
        ) : (
          <div className="rounded-lg border border-[#e8eaec] bg-white p-5">
            <RecordForm key={recordFormKey} initialRecord={record as never} />
          </div>
        )}
      </div>
    </div>
  );
}

// Page entry point that wraps the search-params consumer in Suspense as required by Next.js.
// Takes no props and returns the suspense boundary with its loading fallback.
export default function AddRecordPage() {
  return (
    <Suspense fallback={<AddRecordLoading />}>
      <AddRecordContent />
    </Suspense>
  );
}
