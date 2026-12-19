import { createClient } from "@/lib/supabase/server";
import { Card } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { uploadRecordFile, deleteRecordFile } from "@/app/dashboard/phase2-actions";
import { fmtDate } from "@/lib/utils";

/**
 * Attachments on any record, stored in the private org-files bucket
 * (path <org_id>/... enforced by storage policies). Downloads use
 * short-lived signed URLs generated server-side.
 */
export async function RecordFiles({
  orgId,
  relatedType,
  relatedId,
  back,
}: {
  orgId: string;
  relatedType: string;
  relatedId: string;
  back: string;
}) {
  const supabase = await createClient();
  const { data: files } = await supabase
    .from("record_files")
    .select("id, file_name, storage_path, size_bytes, created_at")
    .eq("org_id", orgId)
    .eq("related_type", relatedType)
    .eq("related_id", relatedId)
    .order("created_at", { ascending: false })
    .limit(50);

  const withUrls = await Promise.all(
    (files ?? []).map(async (f) => {
      const { data } = await supabase.storage
        .from("org-files")
        .createSignedUrl(f.storage_path, 3600);
      return { ...f, url: data?.signedUrl ?? null };
    })
  );

  return (
    <Card className="p-5 print:hidden">
      <h2 className="font-semibold text-slate-900">Attachments</h2>
      {withUrls.length > 0 && (
        <ul className="mt-3 space-y-2 text-sm">
          {withUrls.map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-2.5">
              <span className="min-w-0 truncate">
                {f.url ? (
                  <a href={f.url} target="_blank" rel="noreferrer" className="font-medium text-indigo-700 hover:underline">
                    {f.file_name}
                  </a>
                ) : (
                  <span className="font-medium text-slate-700">{f.file_name}</span>
                )}
                <span className="ml-2 text-xs text-slate-400">
                  {(f.size_bytes / 1024).toFixed(0)} KB · {fmtDate(f.created_at)}
                </span>
              </span>
              <form action={deleteRecordFile.bind(null, f.id, back)}>
                <button className="shrink-0 text-xs font-semibold text-red-600">Delete</button>
              </form>
            </li>
          ))}
        </ul>
      )}
      <form action={uploadRecordFile} className="mt-4 flex flex-wrap items-center gap-2">
        <input type="hidden" name="related_type" value={relatedType} />
        <input type="hidden" name="related_id" value={relatedId} />
        <input type="hidden" name="back" value={back} />
        <input
          type="file"
          name="file"
          required
          aria-label="Choose a file to attach"
          accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.md,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.mp3,.mp4,.wav"
          className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
        />
        <SubmitButton pendingText="Uploading…" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
          Attach file
        </SubmitButton>
      </form>
      <p className="mt-2 text-xs text-slate-400">Private to your workspace · up to 10 MB per file.</p>
    </Card>
  );
}
