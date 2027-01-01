import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { corsHeaders, jsonResponse, readJson } from "../_shared/http.ts";
import { createAdminClient, requireAdmin } from "../_shared/authz.ts";
import { resolveCanonicalStaffName } from "../_shared/staffSecurity.ts";

function isMissingStorageObjectError(error: any): boolean {
  if (!error) return false;
  const status = Number(error.statusCode ?? error.status ?? 0);
  if (status === 404) return true;
  const message = String(error.message ?? "").toLowerCase();
  return message.includes("not found") || message.includes("does not exist");
}

interface StorageCleanupResult {
  deletedFiles: string[];
  error: string | null;
}

async function deletePrefixStorageFiles(admin: any, prefix: string): Promise<StorageCleanupResult> {
  const deletedFiles: string[] = [];
  try {
    const { data: files, error: listErr } = await admin.storage.from("crm-backups").list(prefix.replace(/\/$/, ""), {
      limit: 100,
      offset: 0,
    });
    if (listErr && !isMissingStorageObjectError(listErr)) {
      return { deletedFiles, error: listErr.message || "Failed to list backup storage files" };
    }
    if (files && files.length > 0) {
      const pathsToDelete = files.map((f: any) => `${prefix}${f.name}`);
      const { data: removed, error: removeErr } = await admin.storage.from("crm-backups").remove(pathsToDelete);
      if (removeErr && !isMissingStorageObjectError(removeErr)) {
        return { deletedFiles, error: removeErr.message || "Failed to delete backup storage files" };
      }
      if (removed) {
        deletedFiles.push(...removed.map((r: any) => r.name || r));
      }
    }

    const tablesPrefix = `${prefix}tables`;
    const { data: tableFiles, error: tableListErr } = await admin.storage.from("crm-backups").list(tablesPrefix, {
      limit: 500,
    });
    if (tableListErr && !isMissingStorageObjectError(tableListErr)) {
      return { deletedFiles, error: tableListErr.message || "Failed to list backup table files" };
    }
    if (tableFiles && tableFiles.length > 0) {
      const tablePathsToDelete = tableFiles.map((f: any) => `${tablesPrefix}/${f.name}`);
      const { data: removedTables, error: removeTablesErr } = await admin.storage.from("crm-backups").remove(tablePathsToDelete);
      if (removeTablesErr && !isMissingStorageObjectError(removeTablesErr)) {
        return { deletedFiles, error: removeTablesErr.message || "Failed to delete backup table files" };
      }
      if (removedTables) {
        deletedFiles.push(...removedTables.map((r: any) => r.name || r));
      }
    }
  } catch (err) {
    console.error(`Error deleting storage files for prefix ${prefix}:`, err);
    return { deletedFiles, error: err instanceof Error ? err.message : String(err) };
  }
  return { deletedFiles, error: null };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const adminAuth = await requireAdmin(req);
  if (!adminAuth.ok) {
    return jsonResponse({ error: adminAuth.error }, { status: adminAuth.status });
  }

  const admin = createAdminClient();
  let body: { backup_id?: string };
  try {
    body = await readJson<{ backup_id?: string }>(req);
  } catch (error) {
    console.error("Invalid backup deletion request JSON:", error);
    return jsonResponse({ error: "Invalid JSON body" }, { status: 400 });
  }
  const backupId = body.backup_id;

  if (!backupId) {
    return jsonResponse({ error: "backup_id is required" }, { status: 400 });
  }

  try {
    // Retrieve target job
    const { data: job, error: jobErr } = await admin
      .from("backup_jobs")
      .select("*")
      .eq("id", backupId)
      .maybeSingle();

    if (jobErr || !job) {
      return jsonResponse({ error: "Backup job not found" }, { status: 404 });
    }

    // Guard 1: Cannot delete a pinned backup
    if (job.is_pinned) {
      return jsonResponse({ error: "Cannot delete a pinned backup. Unpin first." }, { status: 409 });
    }

    // Guard 2: Cannot delete the single newest completed backup across all backups.
    // Fail closed: a lookup error must never skip newest-backup protection.
    const { data: newestCompleted, error: newestCompletedError } = await admin
      .from("backup_jobs")
      .select("id")
      .eq("status", "completed")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (newestCompletedError) {
      console.error("Newest backup lookup failed:", newestCompletedError);
      return jsonResponse(
        { error: "Could not verify newest backup protection" },
        { status: 500 },
      );
    }

    if (newestCompleted && newestCompleted.id === job.id) {
      return jsonResponse(
        { error: "Safety Net Violation: the most recent backup cannot be deleted." },
        { status: 409 },
      );
    }

    // Resolve admin identity
    const { data: profile, error: profileError } = await admin
      .from("profiles")
      .select("full_name")
      .eq("id", adminAuth.userId)
      .maybeSingle();

    if (profileError) {
      console.error("Backup deletion attribution lookup failed:", profileError);
      return jsonResponse({ error: "Could not resolve canonical staff attribution" }, { status: 500 });
    }
    const deletedBy = resolveCanonicalStaffName(profile?.full_name);
    if (!deletedBy) {
      return jsonResponse({ error: "A valid profiles.full_name is required to delete a backup" }, { status: 403 });
    }

    // Delete storage files BEFORE marking the job deleted. Any real storage
    // failure aborts so orphaned backup files are never left behind.
    const prefix = job.storage_prefix || `backups/${job.id}/`;
    const storageCleanup = await deletePrefixStorageFiles(admin, prefix);
    if (storageCleanup.error) {
      console.error(`Backup storage deletion failed for prefix ${prefix}: ${storageCleanup.error}`);
      return jsonResponse(
        { error: `Failed to delete backup storage files: ${storageCleanup.error}` },
        { status: 500 },
      );
    }
    const deletedFiles = storageCleanup.deletedFiles;

    const nowIso = new Date().toISOString();

    // Update backup_jobs status
    const { error: updateError } = await admin
      .from("backup_jobs")
      .update({
        status: "manually_deleted",
        zip_path: null,
        manifest_path: null,
        pruned_at: nowIso,
        updated_at: nowIso,
      })
      .eq("id", job.id);

    if (updateError) {
      console.error("Backup job deletion status update failed:", updateError);
      return jsonResponse({ error: "Failed to update backup job" }, { status: 500 });
    }

    // Record in backup_deletion_log
    const { error: deletionLogError } = await admin.from("backup_deletion_log").insert({
      backup_job_id: job.id,
      backup_tier: job.backup_tier,
      backup_created_at: job.created_at,
      deleted_by: deletedBy,
      deletion_reason: "manual",
      files_deleted: deletedFiles,
    });
    if (deletionLogError) {
      console.error("Backup deletion audit log insert failed:", deletionLogError);
      return jsonResponse({ error: "Failed to record backup deletion" }, { status: 500 });
    }

    return jsonResponse({
      status: "success",
      message: "Backup manually deleted",
      backup_id: job.id,
    });
  } catch (err) {
    console.error("Error in crm-backup-delete:", err);
    return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
});
