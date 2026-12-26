import {
  uploadMobileEntityAttachmentFile,
  type UploadMobileEntityAttachmentFileParams,
} from "@/mobile/lib/entityAttachments";

export interface SerializedOfflineLeadAttachment {
  name?: unknown;
  type?: unknown;
  data_url?: unknown;
}
export interface DecodedOfflineLeadAttachment { name: string; type: string; blob: Blob; }
type UploadFile = (params: UploadMobileEntityAttachmentFileParams) => Promise<void>;
type CreateFile = (blob: Blob, name: string, type: string) => File;

/** Decodes the FileReader data URL serialized by MobileLeadForm while offline. */
export function decodeOfflineLeadAttachment(value: SerializedOfflineLeadAttachment): DecodedOfflineLeadAttachment {
  if (typeof value.name !== "string" || !value.name.trim()) throw new Error("Offline attachment name is missing.");
  if (typeof value.data_url !== "string" || !value.data_url.startsWith("data:")) throw new Error("Offline attachment data is invalid.");
  const comma = value.data_url.indexOf(",");
  if (comma < 0) throw new Error("Offline attachment data URL is malformed.");

  const header = value.data_url.slice(5, comma);
  const content = value.data_url.slice(comma + 1);
  const dataUrlType = header.split(";")[0]?.trim() ?? "";
  const type = typeof value.type === "string" && value.type.trim()
    ? value.type.trim()
    : dataUrlType || "application/octet-stream";

  let bytes: Uint8Array;
  if (/(?:^|;)base64(?:;|$)/i.test(header)) {
    const binary = atob(content);
    bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(content));
  }
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return { name: value.name.trim(), type, blob: new Blob([buffer], { type }) };
}

/** Best-effort upload after lead creation; per-file failures never fail/retry create_lead. */
export async function uploadOfflineLeadAttachments(input: {
  attachments: unknown;
  leadId: string;
  uploadedBy: string;
  uploadFile?: UploadFile;
  createFile?: CreateFile;
}): Promise<{ attempted: number; uploaded: number; failed: number }> {
  const attachments = Array.isArray(input.attachments) ? input.attachments : [];
  const result = { attempted: attachments.length, uploaded: 0, failed: 0 };
  if (!input.leadId.trim() || attachments.length === 0) return result;
  const uploadFile = input.uploadFile ?? uploadMobileEntityAttachmentFile;
  const createFile: CreateFile = input.createFile ?? ((blob, name, type) => new File([blob], name, { type }));

  for (const attachment of attachments) {
    try {
      if (!attachment || typeof attachment !== "object" || Array.isArray(attachment)) throw new Error("Offline attachment is invalid.");
      const decoded = decodeOfflineLeadAttachment(attachment as SerializedOfflineLeadAttachment);
      const file = createFile(decoded.blob, decoded.name, decoded.type);
      await uploadFile({ entityType: "lead", entityId: input.leadId, file, uploadedBy: input.uploadedBy });
      result.uploaded += 1;
    } catch (error) {
      result.failed += 1;
      console.warn("[mobile outbox] Offline lead attachment upload failed.", error);
    }
  }
  return result;
}
