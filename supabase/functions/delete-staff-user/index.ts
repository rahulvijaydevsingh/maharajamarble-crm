import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { validateUUID } from "../_shared/validation.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};
const RESERVED_STAFF_NAMES = new Set(["system", "staff", "unknown", "__unassigned__", "automation"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isCanonicalStaffFullName(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const name = value.trim();
  return Boolean(name && !name.includes("@") && !UUID_PATTERN.test(name) && !RESERVED_STAFF_NAMES.has(name.toLowerCase()));
}
function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    headers: { ...corsHeaders, "Content-Type": "application/json" }, status,
  });
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Keep the existing admin / super_admin authorization boundary.
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return jsonError("No authorization header", 401);
    const token = authHeader.replace("Bearer ", "");
    const { data: { user: requestingUser }, error: authError } = await supabase.auth.getUser(token);
    if (authError || !requestingUser) return jsonError("Invalid authorization", 401);
    const { data: roleRow, error: roleError } = await supabase
      .from("user_roles").select("role").eq("user_id", requestingUser.id).single();
    if (roleError || (roleRow?.role !== "super_admin" && roleRow?.role !== "admin")) {
      return jsonError("Only admins can delete staff", 403);
    }
    const { data: adminProfile, error: adminProfileError } = await supabase
      .from("profiles").select("is_active").eq("id", requestingUser.id).maybeSingle();
    if (adminProfileError) throw adminProfileError;
    if (adminProfile?.is_active !== true) return jsonError("Inactive admin account", 403);

    const body = await req.json();
    const userIdResult = validateUUID(body.user_id, "user_id");
    if (!userIdResult.success) return jsonError(userIdResult.error, 400);
    const targetUserId = userIdResult.data!;
    const reassignmentIdResult = validateUUID(body.reassign_to_user_id, "reassign_to_user_id");
    if (!reassignmentIdResult.success) return jsonError(reassignmentIdResult.error, 400);
    const reassignToUserId = reassignmentIdResult.data!;
    if (targetUserId === requestingUser.id) return jsonError("Cannot delete your own account", 400);
    if (reassignToUserId === targetUserId) return jsonError("Choose a different reassignment target", 400);

    const { data: deletedProfile, error: deletedProfileError } = await supabase
      .from("profiles").select("full_name, email").eq("id", targetUserId).maybeSingle();
    if (deletedProfileError) throw deletedProfileError;
    if (!deletedProfile) return jsonError("Staff user not found", 404);
    const { data: reassignProfile, error: reassignProfileError } = await supabase
      .from("profiles").select("full_name, email, is_active").eq("id", reassignToUserId).maybeSingle();
    if (reassignProfileError) throw reassignProfileError;
    if (!reassignProfile) return jsonError("Reassignment target not found", 404);
    const targetFullName = typeof reassignProfile.full_name === "string" ? reassignProfile.full_name.trim() : "";
    if (!isCanonicalStaffFullName(targetFullName)) {
      return jsonError("Reassignment target must have a valid canonical profiles.full_name", 400);
    }
    if (reassignProfile.is_active !== true) return jsonError("Reassignment target must be an active staff member", 400);

    const deletedFullName = typeof deletedProfile.full_name === "string" ? deletedProfile.full_name.trim() : "";
    const deletedEmail = typeof deletedProfile.email === "string" ? deletedProfile.email.trim() : "";
    const deletedLookupValues = Array.from(new Set([deletedFullName, deletedEmail].filter((value) => value.length > 0)));
    if (deletedLookupValues.length === 0) return jsonError("Deleted staff profile has no searchable identity", 400);

    if (deletedFullName.length > 0) {
      const normalizedDeletedName = deletedFullName.toLowerCase();
      const { data: otherActiveProfiles, error: otherActiveProfilesError } = await supabase
        .from("profiles").select("id, full_name").eq("is_active", true).neq("id", targetUserId);
      if (otherActiveProfilesError) throw otherActiveProfilesError;
      const nameCollision = (otherActiveProfiles ?? []).some((profile: { full_name: string | null }) =>
        typeof profile.full_name === "string" && profile.full_name.trim().toLowerCase() === normalizedDeletedName
      );
      if (nameCollision) {
        return jsonError("Another active staff member shares this full name; rename one profile before deleting.", 409);
      }
    }

    const transferLog: string[] = [];
    const assignmentTables = ["leads", "customers", "professionals", "tasks", "kit_subscriptions", "kit_touches", "reminders"];
    for (const table of assignmentTables) {
      const { error: updateError } = await supabase.from(table)
        .update({ assigned_to: targetFullName }).in("assigned_to", deletedLookupValues);
      if (updateError) {
        transferLog.push(`Failed to transfer ${table}: ${updateError.message}`);
        throw new Error(`Could not safely transfer assigned records in ${table}: ${updateError.message}`);
      }
      transferLog.push(`Transferred matching assigned_to records in ${table} to ${targetFullName}`);
    }

    // Preserve historical creator attribution; remove all collaboration access first.
    const { data: removedCollaborators, count: collaboratorDeleteCount, error: collaboratorsError } =
      await supabase.from("lead_collaborators")
        .delete({ count: "exact" })
        .eq("user_id", targetUserId)
        .select("id");
    if (collaboratorsError) throw new Error(`Could not safely remove lead collaborator access: ${collaboratorsError.message}`);
    const collaboratorsRemoved = collaboratorDeleteCount ?? removedCollaborators?.length ?? 0;

    const { data: cancelledRequests, count: cancelledRequestCount, error: requestsError } =
      await supabase.from("lead_collaboration_requests")
        .update({ status: "cancelled", updated_at: new Date().toISOString() }, { count: "exact" })
        .eq("requester_user_id", targetUserId)
        .eq("status", "pending")
        .select("id");
    if (requestsError) throw new Error(`Could not safely cancel pending collaboration requests: ${requestsError.message}`);
    const collaborationRequestsCancelled = cancelledRequestCount ?? cancelledRequests?.length ?? 0;

    const { error: roleDeleteError } = await supabase.from("user_roles").delete().eq("user_id", targetUserId);
    if (roleDeleteError) throw roleDeleteError;
    const { error: deactivateError } = await supabase.from("profiles").update({ is_active: false }).eq("id", targetUserId);
    if (deactivateError) throw deactivateError;
    const { error: banError } = await supabase.auth.admin.updateUserById(
      targetUserId,
      { ban_duration: "876000h" },
    );
    if (banError) throw new Error(`Could not permanently ban the offboarded Auth account: ${banError.message}`);

    const { error: activityError } = await supabase.from("staff_activity_log" as any).insert({
      user_id: requestingUser.id,
      user_email: requestingUser.email || "admin",
      action_type: "delete_staff",
      action_description: `Offboarded staff ${deletedEmail || deletedFullName}, transferred responsibilities to ${targetFullName}`,
      metadata: {
        target_user_id: targetUserId, target_email: deletedEmail || null, target_full_name: deletedFullName || null,
        reassign_to_user_id: reassignToUserId, reassign_to_name: targetFullName,
        lookup_values: deletedLookupValues, log: transferLog,
        collaborators_removed: collaboratorsRemoved,
        collaboration_requests_cancelled: collaborationRequestsCancelled,
        auth_banned: true,
        created_by_preserved: true,
      },
    });
    if (activityError) throw activityError;

    console.log(`Staff ${deletedEmail || deletedFullName} offboarded by ${requestingUser.email}, transferred to ${targetFullName}`);
    return new Response(JSON.stringify({
      success: true,
      reassign_to_name: targetFullName,
      transfer_log: transferLog,
      collaborators_removed: collaboratorsRemoved,
      collaboration_requests_cancelled: collaborationRequestsCancelled,
      auth_banned: true,
      created_by_preserved: true,
    }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 200,
    });
  } catch (error: unknown) {
    console.error("Error:", error);
    return jsonError(error instanceof Error ? error.message : "Unknown error", 500);
  }
});
