import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isStaffRole, normalizeSafePhone, resolveCanonicalStaffName } from "../_shared/staffSecurity.ts";
import { readJson } from "../_shared/http.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return jsonResponse({ error: "Missing authorization" }, 401);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;

    // First authenticate the caller without a service-role client.
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: authData, error: authError } = await userClient.auth.getUser();
    const user = authData?.user;
    if (authError || !user) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    // Resolve the caller's role through their authenticated client. The RPC
    // mirrors AuthContext; the self-row query is the same safe fallback.
    const { data: rpcRole, error: rpcRoleError } = await userClient.rpc(
      "get_user_role",
      { _user_id: user.id },
    );
    let role = !rpcRoleError && typeof rpcRole === "string" ? rpcRole : null;
    if (!role) {
      const { data: roleRow, error: roleLookupError } = await userClient
        .from("user_roles")
        .select("role")
        .eq("user_id", user.id)
        .maybeSingle();
      if (roleLookupError) {
        console.error("Staff role lookup error:", roleLookupError);
        return jsonResponse({ error: "Staff authorization lookup failed" }, 500);
      }
      role = roleRow?.role ?? null;
    }

    if (!isStaffRole(role)) {
      return jsonResponse({ error: "Only authenticated staff can check professionals" }, 403);
    }

    // Resolve the canonical profile name before any privileged lookup or write.
    const { data: profile, error: profileError } = await userClient
      .from("profiles")
      .select("email, full_name, is_active")
      .eq("id", user.id)
      .maybeSingle();
    if (profileError) {
      console.error("Profile lookup error:", profileError);
      return jsonResponse({ error: "Staff profile lookup failed" }, 500);
    }
    if (profile?.is_active !== true) {
      return jsonResponse({ error: "Inactive staff cannot check professionals" }, 403);
    }

    const staffName = resolveCanonicalStaffName(profile?.full_name);
    if (!staffName) {
      return jsonResponse({ error: "A valid profiles.full_name is required for staff attribution" }, 403);
    }
    const staffEmail = profile?.email || user.email || "";

    let body: {
      phone?: unknown;
      name?: string;
      lead_id?: string;
      firm_name?: string;
      professional_type?: string;
    };
    try {
      body = await readJson<typeof body>(req);
    } catch (error) {
      console.error("Invalid check-professional request JSON:", error);
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }

    const normalizedPhone = normalizeSafePhone(body.phone);
    if (!normalizedPhone) {
      return jsonResponse({ error: "Valid phone number is required" }, 400);
    }

    // The privileged client is created only after auth, staff-role, and
    // canonical profile-name checks have all passed.
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const professionalSelect = "id, name, phone, firm_name, professional_type, email, verified, assigned_to";
    const { data: phoneMatch, error: phoneLookupError } = await adminClient
      .from("professionals")
      .select("id")
      .eq("phone", normalizedPhone)
      .limit(1)
      .maybeSingle();

    if (phoneLookupError) {
      console.error("Primary professional lookup error:", phoneLookupError);
      return jsonResponse({ error: "Database lookup failed" }, 500);
    }

    let existingProfessionalId = phoneMatch?.id ?? null;
    if (!existingProfessionalId) {
      const { data: alternateMatch, error: alternateLookupError } = await adminClient
        .from("professionals")
        .select("id")
        .eq("alternate_phone", normalizedPhone)
        .limit(1)
        .maybeSingle();

      if (alternateLookupError) {
        console.error("Alternate professional lookup error:", alternateLookupError);
        return jsonResponse({ error: "Database lookup failed" }, 500);
      }
      existingProfessionalId = alternateMatch?.id ?? null;
    }

    if (existingProfessionalId) {
      const { data: visibleExisting, error: visibilityError } = await userClient
        .from("professionals")
        .select(professionalSelect)
        .eq("id", existingProfessionalId)
        .maybeSingle();

      if (visibilityError) {
        console.error("Existing professional visibility lookup error:", visibilityError);
        return jsonResponse({ error: "Database lookup failed" }, 500);
      }
      if (visibleExisting) {
        return jsonResponse({ status: "existing", professional: visibleExisting });
      }
      return jsonResponse({ status: "existing", professional: null, accessible: false });
    }

    const newProfessional = {
      name: body.name || "Unknown Professional",
      phone: normalizedPhone,
      firm_name: body.firm_name || null,
      professional_type: body.professional_type || "contractor",
      assigned_to: staffName,
      created_by: staffName,
      verified: false,
      added_by: user.id,
      added_via_lead_id: body.lead_id || null,
      status: "active",
    };

    const { data: inserted, error: insertError } = await adminClient
      .from("professionals")
      .insert(newProfessional)
      .select("id, name, phone, firm_name, professional_type, email, verified, assigned_to")
      .single();

    if (insertError) {
      console.error("Insert error:", insertError);
      return jsonResponse({ error: "Failed to add professional" }, 500);
    }

    const { data: adminRoles } = await adminClient
      .from("user_roles")
      .select("user_id")
      .in("role", ["super_admin", "admin"]);

    if (adminRoles && adminRoles.length > 0) {
      const adminIds = adminRoles.map((r: { user_id: string }) => r.user_id);
      const { data: adminProfiles } = await adminClient
        .from("profiles")
        .select("email")
        .in("id", adminIds);

      if (adminProfiles) {
        const notifications = adminProfiles
          .filter((adminProfile: { email: string | null }) => !!adminProfile.email)
          .map((adminProfile: { email: string }) => ({
            user_id: adminProfile.email,
            title: "New Professional Needs Verification",
            message: `${staffName} added "${inserted.name}" (${normalizedPhone}) as a professional. Please verify.`,
            type: "info",
            is_read: false,
            is_dismissed: false,
          }));

        if (notifications.length > 0) {
          const { error: notificationError } = await adminClient
            .from("notifications")
            .insert(notifications);
          if (notificationError) {
            console.error("Professional verification notification insert error:", { error: notificationError });
          }
        }
      }
    }

    const { error: activityLogError } = await adminClient.from("staff_activity_log").insert({
      user_email: staffEmail,
      user_id: user.id,
      action_type: "create_professional",
      action_description: `Auto-added professional: ${inserted.name} (${normalizedPhone})`,
      entity_type: "professional",
      entity_id: inserted.id,
      metadata: { auto_added: true, lead_id: body.lead_id || null },
    });
    if (activityLogError) {
      console.error("Professional activity log insert error:", { error: activityLogError });
    }

    return jsonResponse({ status: "new_added", professional: inserted });
  } catch (err) {
    console.error("Unexpected error:", err);
    return jsonResponse({ error: "Internal server error" }, 500);
  }
});
