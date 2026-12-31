import { useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { isCollaboratorExpired } from "@/lib/crmShare";
import {
  appendLeadMaterialInterests,
  fillLeadSitePlusCodeIfEmpty,
  manageLeadCollaborators,
  requestLeadCollaboration,
  respondLeadCollaborationRequest,
  type CollaborationRoleTag,
  type LeadCollaborationRequestRecord,
  type LeadCollaboratorRecord,
} from "@/lib/leadCollaboration";

type QueryResult = { data: unknown; error: { message: string } | null };
interface CollaborationQueryBuilder extends PromiseLike<QueryResult> {
  select(columns: string): CollaborationQueryBuilder;
  eq(column: string, value: string): CollaborationQueryBuilder;
  order(column: string, options: { ascending: boolean }): CollaborationQueryBuilder;
}
interface CollaborationQueryClient {
  from(table: string): CollaborationQueryBuilder;
}
const collaborationDb = supabase as unknown as CollaborationQueryClient;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function stringField(row: Record<string, unknown>, key: string): string {
  return typeof row[key] === "string" ? row[key] as string : "";
}
function nullableStringField(row: Record<string, unknown>, key: string): string | null {
  return typeof row[key] === "string" ? row[key] as string : null;
}
function parseCollaborators(value: unknown): LeadCollaboratorRecord[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): LeadCollaboratorRecord[] => {
    if (!isRecord(item)) return [];
    const roleTag = item.role_tag;
    if (roleTag !== "collaborator" && roleTag !== "field_support" && roleTag !== "showroom_assist") return [];
    const id = stringField(item, "id");
    const leadId = stringField(item, "lead_id");
    const userId = stringField(item, "user_id");
    const addedByName = stringField(item, "added_by_name");
    const createdAt = stringField(item, "created_at");
    if (!id || !leadId || !userId || !addedByName || !createdAt) return [];
    return [{
      id, lead_id: leadId, user_id: userId,
      role_tag: roleTag as CollaborationRoleTag,
      added_by_user_id: nullableStringField(item, "added_by_user_id"),
      added_by_name: addedByName, created_at: createdAt,
      expires_at: nullableStringField(item, "expires_at"),
    }];
  });
}
function parseRequests(value: unknown): LeadCollaborationRequestRecord[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): LeadCollaborationRequestRecord[] => {
    if (!isRecord(item)) return [];
    const status = item.status;
    if (status !== "pending" && status !== "approved" && status !== "denied" && status !== "cancelled") return [];
    const id = stringField(item, "id");
    const leadId = stringField(item, "lead_id");
    const requesterUserId = stringField(item, "requester_user_id");
    const requesterName = stringField(item, "requester_name");
    const createdAt = stringField(item, "created_at");
    const updatedAt = stringField(item, "updated_at");
    if (!id || !leadId || !requesterUserId || !requesterName || !createdAt || !updatedAt) return [];
    return [{
      id, lead_id: leadId, requester_user_id: requesterUserId,
      requester_name: requesterName, message: nullableStringField(item, "message"),
      status, reviewed_by_user_id: nullableStringField(item, "reviewed_by_user_id"),
      reviewed_by_name: nullableStringField(item, "reviewed_by_name"),
      reviewed_at: nullableStringField(item, "reviewed_at"), created_at: createdAt, updated_at: updatedAt,
    }];
  });
}

export function useLeadCollaboration(leadId: string | null | undefined) {
  const queryClient = useQueryClient();
  const cleanLeadId = typeof leadId === "string" && leadId.trim() ? leadId.trim() : null;
  const collaboratorsQuery = useQuery({
    queryKey: ["lead_collaborators", cleanLeadId],
    enabled: Boolean(cleanLeadId),
    queryFn: async () => {
      if (!cleanLeadId) return [];
      const { data, error } = await collaborationDb.from("lead_collaborators")
        .select("id,lead_id,user_id,role_tag,added_by_user_id,added_by_name,created_at,expires_at")
        .eq("lead_id", cleanLeadId).order("created_at", { ascending: true });
      if (error) throw new Error(error.message || "Could not load lead collaborators.");
      return parseCollaborators(data).filter((collaborator) => !isCollaboratorExpired(collaborator.expires_at));
    },
  });
  const requestsQuery = useQuery({
    queryKey: ["lead_collaboration_requests", cleanLeadId],
    enabled: Boolean(cleanLeadId),
    queryFn: async () => {
      if (!cleanLeadId) return [];
      const { data, error } = await collaborationDb.from("lead_collaboration_requests")
        .select("id,lead_id,requester_user_id,requester_name,message,status,reviewed_by_user_id,reviewed_by_name,reviewed_at,created_at,updated_at")
        .eq("lead_id", cleanLeadId).order("created_at", { ascending: false });
      if (error) throw new Error(error.message || "Could not load collaboration requests.");
      return parseRequests(data);
    },
  });
  const invalidateCollaboration = useCallback(async (changedLeadId?: string) => {
    const ids = ["leads", "lead_collaborators", "lead_collaboration_requests", "activity_log", "notifications", "notifications-unread-count"];
    await Promise.all(ids.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
    if (changedLeadId) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["lead_collaborators", changedLeadId] }),
        queryClient.invalidateQueries({ queryKey: ["lead_collaboration_requests", changedLeadId] }),
      ]);
    }
  }, [queryClient]);
  const requestMutation = useMutation({
    mutationFn: ({ id, message }: { id: string; message?: string | null }) => requestLeadCollaboration(id, message),
    onSuccess: (_result, variables) => invalidateCollaboration(variables.id),
  });
  const respondMutation = useMutation({
    mutationFn: ({ requestId, decision }: { requestId: string; decision: "approved" | "denied" }) =>
      respondLeadCollaborationRequest(requestId, decision),
    onSuccess: (result) => invalidateCollaboration(result.leadId),
  });
  const manageMutation = useMutation({
    mutationFn: (input: { leadIds: string[]; userIds: string[]; action: "add" | "remove"; roleTag?: CollaborationRoleTag }) =>
      manageLeadCollaborators(input.leadIds, input.userIds, input.action, input.roleTag),
    onSuccess: (_result, input) => invalidateCollaboration(input.leadIds[0]),
  });
  const appendMaterialsMutation = useMutation({
    mutationFn: ({ id, materials }: { id: string; materials: string[] }) => appendLeadMaterialInterests(id, materials),
    onSuccess: (_result, input) => invalidateCollaboration(input.id),
  });
  const fillPlusCodeMutation = useMutation({
    mutationFn: ({ id, plusCode }: { id: string; plusCode: string }) => fillLeadSitePlusCodeIfEmpty(id, plusCode),
    onSuccess: (_result, input) => invalidateCollaboration(input.id),
  });
  const refetch = useCallback(async () => {
    await Promise.all([collaboratorsQuery.refetch(), requestsQuery.refetch()]);
  }, [collaboratorsQuery.refetch, requestsQuery.refetch]);
  return {
    collaborators: collaboratorsQuery.data ?? [],
    requests: requestsQuery.data ?? [],
    isLoading: collaboratorsQuery.isLoading || requestsQuery.isLoading,
    isError: collaboratorsQuery.isError || requestsQuery.isError,
    error: collaboratorsQuery.error ?? requestsQuery.error,
    refetch,
    requestCollaboration: requestMutation.mutateAsync,
    respondToRequest: respondMutation.mutateAsync,
    manageCollaborators: manageMutation.mutateAsync,
    appendMaterials: appendMaterialsMutation.mutateAsync,
    fillPlusCode: fillPlusCodeMutation.mutateAsync,
    isMutating: requestMutation.isPending || respondMutation.isPending || manageMutation.isPending || appendMaterialsMutation.isPending || fillPlusCodeMutation.isPending,
  };
}
