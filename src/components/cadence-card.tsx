import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Card, Badge, inputCls } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { enrollmentStatusLabel } from "@/lib/crm-lifecycle";
import { enrollInSequence } from "@/app/dashboard/growth-actions";

/**
 * Cadences on the record (audit S3/S4): enroll this lead/contact
 * directly — the enrollment carries the record FK, so a reply by
 * email or WhatsApp stops it automatically and its mail lands on
 * this record's timeline. Status (incl. stopped-on-reply) is shown
 * here, not only on the Sequences page.
 */
export async function CadenceCard({
  orgId,
  kind,
  recordId,
  email,
  name,
}: {
  orgId: string;
  kind: "lead" | "contact";
  recordId: string;
  email: string | null;
  name: string;
}) {
  const supabase = await createClient();
  const fk = kind === "lead" ? "lead_id" : "contact_id";
  const [{ data: sequences }, { data: enrollments }] = await Promise.all([
    supabase.from("sequences").select("id, name, status")
      .eq("org_id", orgId).eq("status", "active")
      .order("created_at", { ascending: false }).limit(50)
      .then((r) => r, () => ({ data: null })),
    supabase.from("sequence_enrollments")
      .select("id, sequence_id, email, status, current_step, next_send_at, stopped_at, stop_reason, created_at, sequences(name)")
      .eq("org_id", orgId).eq(fk, recordId)
      .order("created_at", { ascending: false }).limit(20)
      .then((r) => r, () => ({ data: null })),
  ]);
  const rows = (enrollments ?? []) as unknown as {
    id: string; status: string; current_step: number;
    next_send_at: string; stopped_at?: string | null;
    stop_reason?: string | null;
    sequences: { name: string } | null;
  }[];
  const returnTo = kind === "lead"
    ? `/dashboard/leads/${recordId}` : `/dashboard/contacts/${recordId}`;

  return (
    <Card className="p-5">
      <h2 className="font-semibold text-slate-900">Cadences</h2>
      <p className="mt-1 text-xs text-slate-500">
        Enroll {name} in a follow-up sequence. If they reply by email or
        WhatsApp, the cadence stops automatically.
      </p>
      {rows.length > 0 && (
        <ul className="mt-3 space-y-2 text-sm">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3 py-2.5">
              <Link href="/dashboard/sequences" className="font-medium text-indigo-700 hover:underline">
                {row.sequences?.name ?? "Sequence"}
              </Link>
              <Badge tone={row.status === "active" ? "green" : row.status === "stopped" ? "amber" : "slate"}>
                {enrollmentStatusLabel(row)}
              </Badge>
              <span className="text-xs text-slate-500">
                step {row.current_step + 1}
                {row.status === "active"
                  ? ` · next ${fmtDateTime(row.next_send_at)}`
                  : row.stopped_at
                    ? ` · stopped ${fmtDateTime(row.stopped_at)}`
                    : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      {email ? (
        (sequences ?? []).length > 0 ? (
          <form action={enrollInSequence} className="mt-4 flex flex-wrap gap-2">
            <input type="hidden" name="email" value={email} />
            <input type="hidden" name="name" value={name} />
            <input type="hidden" name={fk} value={recordId} />
            <input type="hidden" name="return_to" value={returnTo} />
            <select name="sequence_id" required className={`${inputCls} max-w-xs`} aria-label="Sequence">
              {(sequences ?? []).map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
            <button className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Enroll
            </button>
          </form>
        ) : (
          <p className="mt-3 text-sm text-slate-500">
            No active sequence yet —{" "}
            <Link href="/dashboard/sequences" className="font-semibold text-indigo-700 hover:underline">
              create one in Sequences
            </Link>{" "}
            first.
          </p>
        )
      ) : (
        <p className="mt-3 text-sm text-slate-500">
          Add an email address to enroll this {kind} in a cadence.
        </p>
      )}
    </Card>
  );
}
