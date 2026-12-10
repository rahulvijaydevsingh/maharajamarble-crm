import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { isRejectedAttachment, prepareAttachmentFile } from "@/lib/attachmentPreparation";
import { resolveSafeStaffName } from "@/lib/staffAttribution";
import { resolveCanonicalActivityActorName } from "@/lib/activityAttribution";
import { logToStaffActivity } from "@/lib/staffActivityLogger";

export type AttachmentEntityType = "lead" | "customer" | "task" | "professional";

export interface EntityAttachmentRow {
  id: string;
  entity_type: AttachmentEntityType;
  entity_id: string;
  file_name: string;
  file_path: string | null;
  mime_type: string | null;
  file_size: number | null;
  uploaded_by: string;
  created_at: string;
  source_type?: "activity" | "task" | "note" | "direct" | null;
  source_id?: string | null;
  source_label?: string | null;
  storage_missing?: boolean | null;
}

export interface EntityAttachment extends EntityAttachmentRow {
  signedUrl?: string;
}

const BUCKET = "crm-attachments";

/** The maximum size of one prepared attachment (10 MiB). */
const ENTITY_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

/** The canonical MIME types the entity attachments tab accepts. */
const ENTITY_ATTACHMENT_ALLOWED_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
] as const;

/** The document/image extensions the entity attachments tab accepts. */
const ENTITY_ATTACHMENT_ALLOWED_EXTENSIONS = [
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "csv",
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "heic",
  "heif",
] as const;

function sanitizeFileName(name: string) {
  return (name
    .replace(/\s+/g, "-")
    .replace(/[^a-zA-Z0-9._-]/g, "")
    .slice(0, 120)) || "file";
}

function buildPath(entityType: AttachmentEntityType, entityId: string, file: File) {
  const safe = sanitizeFileName(file.name);
  const ext = safe.includes(".") ? safe.split(".").pop() : "";
  const random = crypto.randomUUID();
  const base = ext ? `${random}.${ext}` : random;
  return `${entityType}/${entityId}/${base}-${safe}`;
}

export function useEntityAttachments(
  entityType: AttachmentEntityType,
  entityId: string | null | undefined,
  options: { skipFetch?: boolean } = {}
) {
  const { toast } = useToast();
  const { user, profile } = useAuth();
  const [rows, setRows] = useState<EntityAttachmentRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  /**
   * Identifies the newest attachment request.
   *
   * A slow response that belongs to a record the user has already left must
   * never overwrite the files of the record that is open now, so every
   * request carries its own id and only the newest one may write to state.
   */
  const requestIdRef = useRef(0);

  const fetchAttachments = useCallback(async () => {
    if (!entityId) {
      requestIdRef.current += 1;
      setRows([]);
      return;
    }
    requestIdRef.current += 1;
    const requestId = requestIdRef.current;
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from("entity_attachments")
        .select("*")
        .eq("entity_type", entityType)
        .eq("entity_id", entityId)
        .order("created_at", { ascending: false });

      if (requestIdRef.current !== requestId) return;
      if (error) throw error;
      setRows((data || []) as unknown as EntityAttachmentRow[]);
    } catch (e: any) {
      if (requestIdRef.current !== requestId) return;
      console.error("Failed to fetch attachments:", e);
      toast({ title: "Failed to load attachments", description: e.message, variant: "destructive" });
    } finally {
      if (requestIdRef.current === requestId) setLoading(false);
    }
  }, [entityId, entityType, toast]);

  useEffect(() => {
    // Switching records invalidates every in-flight request and empties the
    // list, so the previous record's files can never bleed into the new one.
    requestIdRef.current += 1;
    setRows([]);
    if (options.skipFetch) return;
    void fetchAttachments();
  }, [fetchAttachments, options.skipFetch]);

  const getSignedUrl = useCallback(async (filePath: string | null | undefined) => {
    if (!filePath) throw new Error("This file is unavailable because it is not stored in CRM.");
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(filePath, 60 * 60);
    if (error) throw error;
    return data.signedUrl;
  }, []);

  const downloadFileBlob = useCallback(async (filePath: string): Promise<Blob> => {
    const { data, error } = await supabase.storage
      .from(BUCKET)
      .download(filePath);
    if (error || !data) {
      throw error ?? new Error("Could not download attachment.");
    }
    return data;
  }, []);

  const attachments = useMemo(() => {
    return rows.map((r) => ({ ...r }));
  }, [rows]);

  const mirrorAttachmentActivity = async (
    activityType: "attachment_added" | "attachment_removed",
    actionType: "upload_attachment" | "delete_attachment",
    attachment: { id?: string; file_name: string; file_path?: string | null },
  ) => {
    if (!entityId || entityType === "task") return;
    try {
      const userName = await resolveCanonicalActivityActorName({
        userId: user?.id,
        userEmail: user?.email,
        profileFullName: profile?.full_name,
      });
      const entityFields = entityType === "lead"
        ? { lead_id: entityId }
        : entityType === "customer"
          ? { customer_id: entityId }
          : { related_entity_type: "professional", related_entity_id: entityId };
      const description = `${activityType === "attachment_added" ? "Uploaded" : "Deleted"} attachment: ${attachment.file_name}`;
      const { error } = await supabase.from("activity_log" as any).insert({
        ...entityFields,
        activity_type: activityType,
        activity_category: "attachment",
        title: activityType === "attachment_added" ? "Attachment Uploaded" : "Attachment Removed",
        description,
        user_id: user?.id ?? null,
        user_name: userName,
        metadata: { attachment_id: attachment.id ?? null, file_name: attachment.file_name, file_path: attachment.file_path ?? null },
      });
      if (error) throw error;
      if (user) {
        await logToStaffActivity(actionType, user.email || "", user.id, description, entityType, entityId, {
          attachment_id: attachment.id ?? null,
          file_name: attachment.file_name,
        });
      }
    } catch (activityError) {
      console.warn("[attachments] Activity mirror failed.", activityError);
    }
  };

  const uploadFiles = useCallback(
    async (files: File[], uploadOptions: { logActivity?: boolean } = {}) => {
      if (!entityId) return;
      if (!files.length) return;

      // INVARIANT-04: the attribution column stores the canonical staff full
      // name — never the auth email and never a UUID.
      const uploadedBy = resolveSafeStaffName(profile?.full_name ?? null, profile?.full_name ?? null);
      if (!uploadedBy) {
        toast({
          title: "Upload failed",
          description:
            "Your staff profile needs a valid full name before files can be uploaded.",
          variant: "destructive",
        });
        return;
      }

      setUploading(true);
      const rejected: string[] = [];
      let uploaded = 0;
      try {
        for (const file of files) {
          // One preparation path for every upload: a canonical MIME type, a
          // compressed image and a hard size/type gate.
          const prepared = await prepareAttachmentFile(file, {
            allowedMimes: ENTITY_ATTACHMENT_ALLOWED_MIMES,
            allowedExtensions: ENTITY_ATTACHMENT_ALLOWED_EXTENSIONS,
            maxBytes: ENTITY_ATTACHMENT_MAX_BYTES,
            compressionPreset: "standard",
            verifyPdfMagicBytes: true,
          });

          if (isRejectedAttachment(prepared)) {
            rejected.push(`${file.name}: ${prepared.message}`);
            continue;
          }

          const preparedFile = prepared.file;
          const filePath = buildPath(entityType, entityId, preparedFile);

          const { error: uploadError } = await supabase.storage.from(BUCKET).upload(filePath, preparedFile, {
            contentType: prepared.canonicalMime,
            upsert: false,
          });
          if (uploadError) throw uploadError;

          const { data: insertedAttachment, error: insertError } = await supabase
            .from("entity_attachments")
            .insert({
              entity_type: entityType,
              entity_id: entityId,
              file_name: preparedFile.name,
              file_path: filePath,
              mime_type: prepared.canonicalMime,
              file_size: preparedFile.size,
              uploaded_by: uploadedBy,
            })
            .select("id")
            .single();
          if (insertError) {
            await supabase.storage.from(BUCKET).remove([filePath]);
            throw insertError;
          }
          uploaded += 1;
          if (uploadOptions.logActivity !== false) {
            void mirrorAttachmentActivity("attachment_added", "upload_attachment", {
              id: insertedAttachment?.id,
              file_name: preparedFile.name,
              file_path: filePath,
            });
          }
        }

        if (uploaded > 0) {
          toast({ title: "Uploaded", description: `Added ${uploaded} attachment(s)` });
        }
        if (rejected.length > 0) {
          toast({
            title: rejected.length === 1 ? "A file was skipped" : `${rejected.length} files were skipped`,
            description: rejected.join(" · "),
            variant: "destructive",
          });
        }
        await fetchAttachments();
      } catch (e: any) {
        console.error("Upload failed:", e);
        toast({ title: "Upload failed", description: e.message, variant: "destructive" });
      } finally {
        setUploading(false);
      }
    },
    [entityId, entityType, fetchAttachments, profile?.full_name, toast, user]
  );

  const removeAttachment = useCallback(
    async (attachmentId: string): Promise<boolean> => {
      try {
        const attachment = rows.find((row) => row.id === attachmentId);
        if (!attachment) {
          toast({
            title: "Delete failed",
            description: "This attachment is no longer in the list.",
            variant: "destructive",
          });
          return false;
        }

        // The database row is deleted FIRST. A delete that matches no row is
        // NOT an error for PostgREST, so the affected row is requested
        // explicitly — an empty result means the RLS policy blocked the write
        // and the Storage object must not be touched.
        const { data: deletedRows, error } = await supabase
          .from("entity_attachments")
          .delete()
          .eq("id", attachmentId)
          .select("id");
        if (error) throw error;
        if (!deletedRows || deletedRows.length === 0) {
          throw new Error("You do not have permission to delete this attachment.");
        }

        // The row is gone, so the Storage object is cleaned up afterwards. A
        // failed cleanup leaves an orphan file, which is recoverable — a
        // deleted file behind a live row is not.
        if (attachment.file_path) {
          const { error: storageError } = await supabase.storage.from(BUCKET).remove([attachment.file_path]);
          if (storageError) {
            console.warn("[entity attachments] The file could not be removed from storage.", storageError);
          }
        }

        setRows((prev) => prev.filter((r) => r.id !== attachmentId));
        void mirrorAttachmentActivity("attachment_removed", "delete_attachment", {
          id: attachment.id,
          file_name: attachment.file_name,
          file_path: attachment.file_path,
        });
        toast({ title: "Attachment deleted" });
        return true;
      } catch (e: any) {
        console.error("Remove attachment failed:", e);
        toast({ title: "Delete failed", description: e.message, variant: "destructive" });
        return false;
      }
    },
    [rows, toast, user, profile?.full_name, entityId, entityType]
  );

  return {
    bucket: BUCKET,
    loading,
    uploading,
    attachments,
    refetch: fetchAttachments,
    uploadFiles,
    removeAttachment,
    getSignedUrl,
    downloadFileBlob,
  };
}
