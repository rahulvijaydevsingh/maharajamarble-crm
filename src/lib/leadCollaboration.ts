import { supabase } from "@/integrations/supabase/client";

export type CollaborationRoleTag = "collaborator" | "field_support" | "showroom_assist";

export type CollaborationStatus =
  | "owner"
  | "collaborator"
  | "task_access"
  | "pending"
  | "denied_cooldown"
  | "none";

export interface CrossOwnerActivityAttachment {
  id: string;
  file_path: string;
  file_name: string;
  mime_type: string;
  file_size: number;
}

export interface LogCrossOwnerActivityInput {
  leadId: string;
  activityType:
    | "phone_call"
    | "meeting"
    | "site_visit"
    | "email_sent"
    | "custom_note"
    | "showroom_visit";
  title: string;
  description?: string | null;
  metadata?: Record<string, unknown>;
  attachments?: CrossOwnerActivityAttachment[];
  requestCollab?: boolean;
  requestMessage?: string | null;
  sitePlusCode?: string | null;
  activityTimestamp?: string | null;
}

export interface LogCrossOwnerActivityResult {
  activityId: string;
  attachmentCount: number;
  plusCodeUpdated: boolean;
  requestId: string | null;
  requestStatus: string | null;
}

export interface RequestCollaborationResult {
  requestId: string;
  status: string;
  alreadyPending: boolean;
}

export interface RespondCollaborationResult {
  requestId: string;
  leadId: string;
  status: "approved" | "denied";
  requesterUserId: string;
}

export interface ManageCollaboratorsResult {
  affectedLeads: number;
  affectedLeadIds: string[];
  addedCount: number;
  removedCount: number;
  skippedLeadIds: string[];
}

export interface AppendMaterialInterestsResult {
  updated: boolean;
  materialInterests: string[];
}

export interface FillSitePlusCodeResult {
  updated: boolean;
}

export interface NotifyTaskReassignmentResult {
  notified: boolean;
}

export interface LeadCollaboratorRecord {
  id: string;
  lead_id: string;
  user_id: string;
  role_tag: CollaborationRoleTag;
  added_by_user_id: string | null;
  added_by_name: string;
  created_at: string;
  expires_at: string | null;
}

export interface LeadCollaborationRequestRecord {
  id: string;
  lead_id: string;
  requester_user_id: string;
  requester_name: string;
  message: string | null;
  status: "pending" | "approved" | "denied" | "cancelled";
  reviewed_by_user_id: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RpcErrorLike {
  message: string;
  code?: string;
}

interface UntypedRpcClient {
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: RpcErrorLike | null }>;
}

const defaultRpcClient = supabase as unknown as UntypedRpcClient;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

export function buildCrossOwnerAttachmentPath(
  leadId: string,
  userId: string,
  safeFileName: string,
): string {
  const cleanLeadId = String(leadId || "").trim();
  const cleanUserId = String(userId || "").trim();
  const cleanFileName = String(safeFileName || "").trim();

  if (!UUID_REGEX.test(cleanLeadId)) {
    throw new Error("Invalid lead ID for cross-owner attachment path.");
  }
  if (!UUID_REGEX.test(cleanUserId)) {
    throw new Error("Invalid user ID for cross-owner attachment path.");
  }
  if (
    !cleanFileName ||
    cleanFileName.includes("..") ||
    cleanFileName.includes("/") ||
    cleanFileName.includes("\\") ||
    cleanFileName.includes("\0")
  ) {
    throw new Error("Invalid file name for cross-owner attachment path.");
  }

  return `lead/${cleanLeadId}/cross-owner/${cleanUserId}/${cleanFileName}`;
}

export async function logCrossOwnerLeadActivity(
  input: LogCrossOwnerActivityInput,
  client: UntypedRpcClient = defaultRpcClient,
): Promise<LogCrossOwnerActivityResult> {
  const { data, error } = await client.rpc("log_cross_owner_lead_activity", {
    p_lead_id: input.leadId,
    p_activity_type: input.activityType,
    p_title: input.title,
    p_description: input.description ?? null,
    p_metadata: input.metadata ?? {},
    p_attachments: input.attachments ?? [],
    p_request_collab: Boolean(input.requestCollab),
    p_request_message: input.requestMessage ?? null,
    p_site_plus_code: input.sitePlusCode ?? null,
    p_activity_timestamp: input.activityTimestamp ?? null,
  });

  if (error) {
    throw new Error(error.message || "Failed to log activity on existing lead.");
  }
  if (!isRecord(data)) {
    throw new Error("Unexpected response from log_cross_owner_lead_activity.");
  }

  const activityId = asString(data.activity_id);
  if (!activityId) {
    throw new Error("Missing activity_id from log_cross_owner_lead_activity.");
  }

  return {
    activityId,
    attachmentCount: asNumber(data.attachment_count, 0),
    plusCodeUpdated: asBoolean(data.plus_code_updated),
    requestId: asString(data.request_id),
    requestStatus: asString(data.request_status),
  };
}

export async function requestLeadCollaboration(
  leadId: string,
  message?: string | null,
  client: UntypedRpcClient = defaultRpcClient,
): Promise<RequestCollaborationResult> {
  const { data, error } = await client.rpc("request_lead_collaboration", {
    p_lead_id: leadId,
    p_message: message ?? null,
  });

  if (error) {
    throw new Error(error.message || "Failed to request lead collaboration.");
  }
  if (!isRecord(data)) {
    throw new Error("Unexpected response from request_lead_collaboration.");
  }

  const requestId = asString(data.request_id);
  if (!requestId) {
    throw new Error("Missing request_id from request_lead_collaboration.");
  }

  return {
    requestId,
    status: asString(data.status) || "pending",
    alreadyPending:
      typeof data.already_pending === "boolean"
        ? data.already_pending
        : data.created === false,
  };
}

export async function respondLeadCollaborationRequest(
  requestId: string,
  decision: "approved" | "denied",
  client: UntypedRpcClient = defaultRpcClient,
): Promise<RespondCollaborationResult> {
  const { data, error } = await client.rpc("respond_lead_collaboration_request", {
    p_request_id: requestId,
    p_decision: decision,
  });

  if (error) {
    throw new Error(error.message || "Failed to respond to collaboration request.");
  }
  if (!isRecord(data)) {
    throw new Error("Unexpected response from respond_lead_collaboration_request.");
  }

  const resolvedRequestId = asString(data.request_id) || requestId;
  const resolvedLeadId = asString(data.lead_id) || "";
  const resolvedStatus = data.status === "approved" ? "approved" : "denied";

  return {
    requestId: resolvedRequestId,
    leadId: resolvedLeadId,
    status: resolvedStatus,
    requesterUserId: asString(data.requester_user_id) || "",
  };
}

export async function manageLeadCollaborators(
  leadIds: string[],
  userIds: string[],
  action: "add" | "remove",
  roleTag: CollaborationRoleTag = "collaborator",
  client: UntypedRpcClient = defaultRpcClient,
): Promise<ManageCollaboratorsResult> {
  const { data, error } = await client.rpc("manage_lead_collaborators", {
    p_lead_ids: leadIds,
    p_user_ids: userIds,
    p_action: action,
    p_role_tag: roleTag,
  });

  if (error) {
    throw new Error(error.message || "Failed to update lead collaborators.");
  }
  if (!isRecord(data)) {
    throw new Error("Unexpected response from manage_lead_collaborators.");
  }

  return {
    affectedLeads: Array.isArray(data.affected_leads)
      ? data.affected_leads.length
      : asNumber(data.affected_leads, 0),
    affectedLeadIds: asStringArray(data.affected_lead_ids ?? data.affected_leads),
    addedCount: asNumber(data.added_count, 0),
    removedCount: asNumber(data.removed_count, 0),
    skippedLeadIds: asStringArray(data.skipped_lead_ids),
  };
}

export async function appendLeadMaterialInterests(
  leadId: string,
  materials: string[],
  client: UntypedRpcClient = defaultRpcClient,
): Promise<AppendMaterialInterestsResult> {
  const { data, error } = await client.rpc("append_lead_material_interests", {
    p_lead_id: leadId,
    p_materials: materials,
  });

  if (error) {
    throw new Error(error.message || "Failed to append material interests.");
  }
  if (!isRecord(data)) {
    throw new Error("Unexpected response from append_lead_material_interests.");
  }

  return {
    updated: asBoolean(data.updated),
    materialInterests: asStringArray(data.material_interests),
  };
}

export async function fillLeadSitePlusCodeIfEmpty(
  leadId: string,
  plusCode: string,
  client: UntypedRpcClient = defaultRpcClient,
): Promise<FillSitePlusCodeResult> {
  const { data, error } = await client.rpc("fill_lead_site_plus_code_if_empty", {
    p_lead_id: leadId,
    p_plus_code: plusCode,
  });

  if (error) {
    throw new Error(error.message || "Could not fill the lead site Plus Code.");
  }
  if (!isRecord(data)) {
    return { updated: false };
  }

  return {
    updated: asBoolean(data.updated),
  };
}

export async function notifyTaskReassignmentBatch(
  taskIds: string[],
  newAssigneeName: string,
  client: UntypedRpcClient = defaultRpcClient,
): Promise<NotifyTaskReassignmentResult> {
  const cleanIds = taskIds.map((id) => String(id || "").trim()).filter(Boolean);
  const cleanName = String(newAssigneeName || "").trim();
  if (
    cleanIds.length === 0 ||
    !cleanName ||
    cleanName.toLowerCase() === "unassigned" ||
    cleanName === "__unassigned__"
  ) {
    return { notified: false };
  }

  try {
    const { data, error } = await client.rpc("notify_task_reassignment_batch", {
      p_task_ids: cleanIds,
      p_new_assignee_name: cleanName,
    });
    if (error || !isRecord(data)) {
      return { notified: false };
    }
    return { notified: asBoolean(data.notified) };
  } catch {
    return { notified: false };
  }
}
