import React, { useEffect, useRef, useState } from "react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { EnhancedLeadTable } from "@/components/leads/EnhancedLeadTable";
import { SmartLeadForm } from "@/components/leads/SmartLeadForm";
import { BulkUploadDialog } from "@/components/leads/BulkUploadDialog";
import { LeadRecycleBin } from "@/components/leads/LeadRecycleBin";
import { LeadArchive } from "@/components/leads/LeadArchive";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Plus, Upload, Trash2, Archive } from "lucide-react";
import { useLeads, LeadInsert } from "@/hooks/useLeads";
import { useTasks } from "@/hooks/useTasks";
import { useReminders } from "@/hooks/useReminders";
import { useToast } from "@/hooks/use-toast";
import { useActiveStaff } from "@/hooks/useActiveStaff";
import { format } from "date-fns";
import { usePermissions } from "@/hooks/usePermissions";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { useStaffActivityLog } from "@/hooks/useStaffActivityLog";
import { isProfessionalDesignation, mapDesignationToProfessionalType, normalizePhone } from "@/lib/professionalResolver";
import { buildReferralLinkInsert } from "@/lib/professionalLeadAssociations";
import { isDuplicateLeadDbError } from "@/lib/leadDuplicateCheck";
import { notifyAssignedStaff } from "@/lib/assigneeNotification";
import { useSearchParams } from "react-router-dom";
import {
  cleanLostLeadDeepLinkSearch,
  resolveLostLeadDeepLinkState,
} from "@/lib/lostLeadDeepLink";

const isStaffFullName = (value: string): boolean => {
  const candidate = value.trim();
  if (!candidate) return false;
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate);
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate);
  return !isEmail && !isUuid;
};

const Leads = () => {
  const [addLeadDialogOpen, setAddLeadDialogOpen] = useState(false);
  const [bulkUploadDialogOpen, setBulkUploadDialogOpen] = useState(false);
  const { addLead, refetch } = useLeads();
  const { addTask } = useTasks();
  const { addReminder } = useReminders();
  const { toast } = useToast();
  const { canCreate } = usePermissions();
  const { staffMembers } = useActiveStaff();
  const { logStaffAction } = useStaffActivityLog();
  const { role, roleResolved, isAdmin, user, profile } = useAuth();
  const canSeeRecycleBin = isAdmin() || role === "manager";
  // Lost-lead archive is visible to working staff roles once the role has
  // resolved; RLS scopes the rows to leads they own, created, or collaborate
  // on. Restore/Delete/Reassign stay gated to Admin/Manager inside LeadArchive.
  // sales_viewer is excluded from Archive access.
  const canSeeArchive = roleResolved && (isAdmin() || role === "manager" || role === "sales_user" || role === "field_agent");
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<"active" | "archive" | "recycle-bin">(
    searchParams.get("archive") === "true" ? "archive" : "active"
  );
  const [readOnlyLostLead, setReadOnlyLostLead] = useState<any | null>(null);
  const [readOnlyLostLeadActivity, setReadOnlyLostLeadActivity] = useState<any[]>([]);
  const [readOnlyLostLeadLoading, setReadOnlyLostLeadLoading] = useState(false);
  const lostLeadRequestIdRef = useRef(0);
  const currentSearch = searchParams.toString();

  useEffect(() => {
    if (!roleResolved) return;
    const deepLink = resolveLostLeadDeepLinkState(currentSearch, canSeeArchive);
    if (deepLink.archiveRequested && canSeeArchive) {
      setActiveTab("archive");
    }

    if (!deepLink.shouldLookupReadOnlyLostLead || !deepLink.leadId) {
      if (!canSeeArchive && deepLink.archiveRequested && !deepLink.leadId) {
        const cleaned = cleanLostLeadDeepLinkSearch(currentSearch, "manual-tab-switch");
        setSearchParams(new URLSearchParams(cleaned), { replace: true });
      }
      if (canSeeArchive || !deepLink.archiveRequested) {
        setReadOnlyLostLead(null);
        setReadOnlyLostLeadActivity([]);
        setReadOnlyLostLeadLoading(false);
      }
      return;
    }

    const requestId = lostLeadRequestIdRef.current + 1;
    lostLeadRequestIdRef.current = requestId;
    let cancelled = false;
    setReadOnlyLostLead(null);
    setReadOnlyLostLeadActivity([]);
    setReadOnlyLostLeadLoading(true);

    const clearInvalidDeepLink = () => {
      const cleaned = cleanLostLeadDeepLinkSearch(currentSearch, "manual-tab-switch");
      setSearchParams(new URLSearchParams(cleaned), { replace: true });
    };

    void (async () => {
      try {
        const { data, error } = await supabase
          .from("leads")
          .select("*")
          .eq("id", deepLink.leadId)
          .eq("status", "lost")
          .is("deleted_at", null)
          .maybeSingle();

        if (cancelled || lostLeadRequestIdRef.current !== requestId) return;
        if (error || !data) {
          setReadOnlyLostLeadLoading(false);
          clearInvalidDeepLink();
          toast({
            title: "Lead not found or you do not have access.",
            variant: "destructive",
          });
          return;
        }

        const { data: activityRows, error: activityError } = await supabase
          .from("activity_log")
          .select("id, title, description, user_name, activity_timestamp")
          .eq("lead_id", deepLink.leadId)
          .order("activity_timestamp", { ascending: false });

        if (cancelled || lostLeadRequestIdRef.current !== requestId) return;
        if (activityError) {
          console.warn("[leads] Read-only lost-lead activity lookup failed.", activityError);
        }
        setReadOnlyLostLeadActivity(activityRows || []);
        setReadOnlyLostLead(data);
        setReadOnlyLostLeadLoading(false);
      } catch {
        if (cancelled || lostLeadRequestIdRef.current !== requestId) return;
        setReadOnlyLostLeadLoading(false);
        clearInvalidDeepLink();
        toast({ title: "Lead not found or you do not have access.", variant: "destructive" });
      }
    })();

    return () => {
      cancelled = true;
      if (lostLeadRequestIdRef.current === requestId) {
        lostLeadRequestIdRef.current += 1;
      }
    };
  }, [currentSearch, canSeeArchive, roleResolved, setSearchParams, toast]);

  const handleLeadsTabChange = (value: string) => {
    setActiveTab(value as "active" | "archive" | "recycle-bin");
    const cleaned = cleanLostLeadDeepLinkSearch(currentSearch, "manual-tab-switch");
    if (cleaned !== currentSearch) {
      setSearchParams(new URLSearchParams(cleaned), { replace: true });
    }
  };

  const closeReadOnlyLostLead = () => {
    setReadOnlyLostLead(null);
    setReadOnlyLostLeadActivity([]);
    setReadOnlyLostLeadLoading(false);
    const cleaned = cleanLostLeadDeepLinkSearch(currentSearch, "manual-tab-switch");
    setSearchParams(new URLSearchParams(cleaned), { replace: true });
  };

  const handleAddLead = async (formData: any, generatedTask: any) => {
    try {
      // INVARIANT-04: audit columns and assigned_to are staff full_name strings,
      // never auth emails or UUIDs. Resolve the authenticated profile explicitly.
      let staffFullName = profile?.full_name?.trim() || "";
      if (!staffFullName && user?.id) {
        const { data: staffProfile, error: staffProfileError } = await supabase
          .from("profiles")
          .select("full_name")
          .eq("id", user.id)
          .maybeSingle();
        if (staffProfileError) throw staffProfileError;
        staffFullName = staffProfile?.full_name?.trim() || "";
      }

      const assignedMember = staffMembers.find(m => m.id === formData.assignedTo);
      const assignedToName = assignedMember?.name?.trim() || "";
      const generatedTaskMember = generatedTask
        ? staffMembers.find(m =>
            m.id === generatedTask.assignedTo ||
            m.name === generatedTask.assignedTo ||
            m.email === generatedTask.assignedTo
          )
        : null;
      const generatedTaskAssignedToName = generatedTaskMember?.name?.trim() || "";

      if (!staffFullName) {
        toast({
          title: "Cannot create lead",
          description: "Your staff profile does not have a full name. Ask an administrator to complete your profile before creating a lead.",
          variant: "destructive",
        });
        return;
      }
      if (!isStaffFullName(assignedToName)) {
        toast({
          title: "Cannot create lead",
          description: "The selected assignee must resolve to a staff full name, not an email address or account UUID. Please select a valid team member.",
          variant: "destructive",
        });
        return;
      }
      if (generatedTask && !isStaffFullName(generatedTaskAssignedToName)) {
        toast({
          title: "Cannot create lead",
          description: "The follow-up assignee must resolve to a staff full name, not an email address or account UUID. Please select a valid team member.",
          variant: "destructive",
        });
        return;
      }

      // Create lead in database
      const leadData: LeadInsert = {
        name: formData.fullName,
        phone: formData.primaryPhone,
        alternate_phone: formData?.contacts?.[0]?.alternatePhone
          ? normalizePhone(formData.contacts[0].alternatePhone)
          : null,
        email: formData.email || null,
        designation: formData?.contacts?.[0]?.designation || (formData.leadCategory === "professional" ? "architect" : "owner"),
        firm_name: formData.firmName || formData?.contacts?.[0]?.firmName || null,
        site_location: formData.siteLocation,
        address: formData.siteLocation,
        site_plus_code: formData.sitePlusCode || null,
        site_photo_url: formData.sitePhotoUrl || null,
        construction_stage: formData.constructionStage,
        estimated_quantity: formData.estimatedQuantity,
        material_interests: formData.materialInterests,
        source: formData.leadSource,
        referred_by: formData.referredBy,
        assigned_to: assignedToName,
        status: "new",
        priority: formData.followUpPriority === "urgent" ? 1 : formData.followUpPriority === "normal" ? 3 : 5,
        notes: formData.initialNote || null,
        created_by: staffFullName,
        additional_contacts: Array.isArray(formData?.contacts)
          ? formData.contacts.slice(1).map((c: any) => ({
              designation: c.designation,
              name: c.name,
              email: c.email,
              phone: c.phone,
              alternatePhone: c.alternatePhone,
              firmName: c.firmName,
              firm_name: c.firmName,
              professional_id: c.professional_id || null,
              isProfessional: !!c.isProfessional || isProfessionalDesignation(c.designation),
            }))
          : [],
      };

      const newLead = await addLead(leadData);
      if (newLead) {
        logStaffAction('create_lead', `Created lead: ${formData.fullName}`, 'leads', newLead.id);

        // Desktop lead creation also appears on the entity activity timeline.
        void (async () => {
          try {
            const { error: activityError } = await supabase.from("activity_log" as any).insert({
              lead_id: newLead.id,
              activity_type: "lead_created",
              activity_category: "lifecycle",
              title: "Lead Created",
              description: `${newLead.name} was added as a lead.`,
              user_id: user?.id ?? null,
              user_name: staffFullName,
            });
            if (activityError) throw activityError;
          } catch (activityError) {
            console.warn("[leads] Lead-created activity mirror failed.", activityError);
          }
        })();

        const assignedStaff = staffMembers.find(m => m.id === formData.assignedTo);
        if (assignedStaff && user?.id && formData.assignedTo !== user.id) {
          const recipientIdentifier = assignedStaff.id || assignedStaff.email || assignedStaff.name || "";
          if (recipientIdentifier) {
            const { error: notifyError } = await notifyAssignedStaff({
              entityType: "lead",
              entityId: newLead.id,
              recipientIdentifier,
              title: formData.followUpPriority === "urgent" ? "Hot Lead Assigned" : "New Lead Assigned",
              message: `${formData.fullName || formData.primaryPhone} — visit at ${formData.siteLocation || "site location not set"}.`,
              type: "info",
              priority: "normal",
            });
            if (notifyError) {
              console.error("Failed to notify assigned staff:", notifyError);
            }
          }
        }
      }

      // Auto-create Professionals for professional-designation contacts.
      let primaryProfessionalId: string | null = null;
      if (Array.isArray(formData?.contacts) && formData.contacts.length > 0) {
        const primaryPhone = normalizePhone(formData.primaryPhone || formData.contacts[0]?.phone || "");

        const createdPhones = new Set<string>();
        const professionalContacts = formData.contacts.filter(
          (c: any) => c?.isProfessional || isProfessionalDesignation(c?.designation) || c?.professional_id
        );
        let additionalContactsUpdated = false;

        for (const c of professionalContacts) {
          const phone = normalizePhone(c.phone);
          const isPrimaryContact = c === formData.contacts[0] || (phone.length === 10 && phone === primaryPhone);

          let professionalId: string | null = c.professional_id || null;

          if (!professionalId) {
            if (phone.length !== 10) continue;
            if (createdPhones.has(phone)) continue;
            createdPhones.add(phone);

            const { data: existing, error: professionalLookupError } = await supabase
              .from("professionals")
              .select("id")
              .or(`phone.eq.${phone},alternate_phone.eq.${phone}`)
              .limit(1);

            if (professionalLookupError) {
              console.warn("Lead created but professional lookup failed:", professionalLookupError);
              toast({
                title: "Lead created; professional link needs attention",
                description: `Professional lookup failed: ${professionalLookupError.message}. Retry the link from the lead profile.`,
                variant: "destructive",
              });
              continue;
            }

            if (existing && existing.length > 0) {
              professionalId = existing[0].id;
            } else {
              const { data: insertedProfessional, error: professionalInsertError } = await supabase
                .from("professionals")
                .insert([
                  {
                    name: c.name,
                    phone,
                    alternate_phone: c.alternatePhone ? normalizePhone(c.alternatePhone) : null,
                    email: c.email || null,
                    firm_name: c.firmName || c.firm_name || null,
                    address: formData.siteLocation || null,
                    professional_type: mapDesignationToProfessionalType(c.designation),
                    status: "active",
                    priority: 3,
                    assigned_to: assignedToName,
                    created_by: staffFullName,
                    site_plus_code: formData.sitePlusCode || null,
                    added_via_lead_id: newLead?.id || null,
                  },
                ])
                .select("id")
                .single();

              if (professionalInsertError) {
                console.warn("Lead created but professional insert failed:", professionalInsertError);
                const duplicatePhone = professionalInsertError.code === "23505";
                toast({
                  title: duplicatePhone ? "Lead created; professional phone already exists" : "Lead created; professional link needs attention",
                  description: duplicatePhone
                    ? "A professional with this phone already exists. Ask an admin to link them to this lead."
                    : `Professional creation failed: ${professionalInsertError.message}. The lead was saved.`,
                  variant: "destructive",
                });
                continue;
              }

              if (insertedProfessional?.id) {
                professionalId = insertedProfessional.id;
              }
            }

            if (professionalId && !isPrimaryContact) {
              c.professional_id = professionalId;
              additionalContactsUpdated = true;
            }
          }

          if (professionalId) {
            c.professional_id = professionalId;
            if (isPrimaryContact) primaryProfessionalId = professionalId;
          }

          if (professionalId && newLead?.id) {
            const { error: group1LinkError } = await supabase
              .from("lead_professionals")
              .upsert(
                {
                  lead_id: newLead.id,
                  professional_id: professionalId,
                  is_primary_contact: isPrimaryContact,
                  contact_designation: c.designation,
                },
                { onConflict: "lead_id,professional_id" }
              );
            if (group1LinkError) {
              console.warn("Lead created but its professional link failed:", group1LinkError);
              toast({
                title: "Lead created; professional link needs attention",
                description: `The professional was found, but its lead association failed: ${group1LinkError.message}. Retry from the lead profile.`,
                variant: "destructive",
              });
            }
          }
        }

        if (additionalContactsUpdated && newLead?.id && Array.isArray(formData?.contacts)) {
          await supabase
            .from("leads")
            .update({
              additional_contacts: formData.contacts.slice(1).map((c: any) => ({
                designation: c.designation,
                name: c.name,
                email: c.email,
                phone: c.phone,
                alternatePhone: c.alternatePhone,
                firmName: c.firmName,
                firm_name: c.firmName,
                professional_id: c.professional_id || null,
                isProfessional: !!c.isProfessional || isProfessionalDesignation(c.designation),
              })),
            })
            .eq("id", newLead.id);
        }
      }

      // Group 3: add the selected referrer only after every Group 1 upsert.
      // ignoreDuplicates emits ON CONFLICT DO NOTHING and preserves Group 1 flags.
      const referralLink = newLead
        ? buildReferralLinkInsert(newLead.id, formData.referredBy)
        : null;
      if (referralLink) {
        const { error: referralLinkError } = await supabase
          .from("lead_professionals")
          .upsert([referralLink], {
            onConflict: "lead_id,professional_id",
            ignoreDuplicates: true,
          });
        if (referralLinkError) {
          console.error("Lead was created but its Group 3 referral link failed:", referralLinkError);
          toast({
            title: "Lead created; referral link not saved",
            description: `The lead was created, but its referral association failed: ${referralLinkError.message}. Follow-up task creation will continue; edit the lead later to retry the referral link.`,
            variant: "destructive",
          });
        }
      }

      // How many minutes before the follow-up the reminder fires.
      const parsedReminderOffset = parseInt(formData.reminderTime || "30", 10);
      const reminderOffsetMinutes = Number.isFinite(parsedReminderOffset)
        ? Math.max(0, parsedReminderOffset)
        : 30;

      // SmartLeadForm can supply either a YYYY-MM-DD string or a Date.
      // Never call date-fns format on an invalid Date object.
      const nextActionDateValue = formData.nextActionDate;
      const nextActionDateString =
        typeof nextActionDateValue === "string"
          ? nextActionDateValue
          : nextActionDateValue instanceof Date && !Number.isNaN(nextActionDateValue.getTime())
            ? format(nextActionDateValue, "yyyy-MM-dd")
            : "";

      // Create associated task
      let followUpTaskCreated = false;
      if (generatedTask && newLead && nextActionDateString) {
        const createdTask = await addTask({
          title: generatedTask.title,
          description: generatedTask.description,
          type: "Follow-up Call",
          priority: generatedTask.priority === "high" ? "High" : generatedTask.priority === "medium" ? "Medium" : "Low",
          status: "Pending",
          assigned_to: generatedTaskAssignedToName,
          due_date: nextActionDateString,
          due_time: formData.nextActionTime,
          lead_id: newLead.id,
          created_by: staffFullName,
          // The follow-up task is the SINGLE writer of the follow-up reminder:
          // the Postgres trigger turns these two fields into exactly one
          // "Reminder: <task title>" row.
          reminder: Boolean(formData.reminderEnabled),
          reminder_time: String(reminderOffsetMinutes),
          ...(primaryProfessionalId
            ? { related_entity_type: "professional", related_entity_id: primaryProfessionalId }
            : {}),
        });
        followUpTaskCreated = Boolean(createdTask?.id);
      } else if (generatedTask && newLead && !nextActionDateString) {
        toast({
          title: "Follow-up task skipped",
          description: "The follow-up date is invalid, so the task was not created.",
          variant: "destructive",
        });
      }

      // Create a standalone reminder ONLY when no follow-up task was created.
      // When the task exists, trg_sync_task_reminders_on_task_change owns the
      // reminder row — a second, hand-written entity_type "task" reminder
      // would show up twice in the bell.
      if (formData.reminderEnabled && newLead && !followUpTaskCreated) {
        try {
          const [rHours, rMinutes] = (formData.nextActionTime || "09:00").split(":").map(Number);
          const isoDate = nextActionDateString;
          const isoBase = `${isoDate}T${String(rHours).padStart(2, "0")}:${String(rMinutes).padStart(2, "0")}:00+05:30`;
          const actionMs = Date.parse(isoBase);
          if (!Number.isFinite(actionMs)) {
            toast({
              title: "Reminder skipped",
              description: "The follow-up date or time is invalid, so no standalone reminder was created.",
            });
          } else {
            const reminderDatetime = new Date(actionMs - reminderOffsetMinutes * 60 * 1000);
            await addReminder({
              title: `Follow-up: ${formData.fullName || formData.primaryPhone}`,
              description: `Lead: ${formData.fullName || formData.primaryPhone}`,
              reminder_datetime: reminderDatetime.toISOString(),
              entity_type: "lead",
              entity_id: newLead.id,
              assigned_to: assignedToName,
            });
          }
        } catch (reminderErr) {
          toast({
            title: "Reminder creation failed",
            description: reminderErr instanceof Error ? reminderErr.message : "The standalone follow-up reminder could not be created.",
            variant: "destructive",
          });
        }
      }

      setAddLeadDialogOpen(false);
    } catch (error) {
      console.error("Failed to add lead:", error);
      if (isDuplicateLeadDbError(error)) {
        throw error;
      }
      toast({
        title: "Unable to create lead",
        description: error instanceof Error ? error.message : "The lead could not be saved. Please try again.",
        variant: "destructive",
      });
    }
  };

  const handleEditLead = (lead: any) => {
    console.log("Edit lead:", lead);
  };

  const handleBulkUploadComplete = () => {
    refetch();
    toast({ title: "Leads imported successfully" });
  };

  return (
    <DashboardLayout>
      <div className="flex flex-col gap-6">
        <div className="flex flex-col md:flex-row justify-between md:items-center gap-4">
          <div>
            <h1 className="text-3xl font-bold text-marble-primary mb-1">Leads</h1>
            <p className="text-muted-foreground">
              Manage and track all your sales leads
            </p>
          </div>
          {canCreate("leads") && (
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setBulkUploadDialogOpen(true)}>
                <Upload className="mr-2 h-4 w-4" />
                Bulk Upload
              </Button>
              <Button onClick={() => setAddLeadDialogOpen(true)}>
                <Plus className="mr-2 h-4 w-4" />
                Add New Lead
              </Button>
            </div>
          )}
        </div>

        <Tabs value={activeTab} onValueChange={handleLeadsTabChange}>
          <TabsList className="w-full justify-start overflow-x-auto">
            <TabsTrigger value="active">Active Leads</TabsTrigger>
            {canSeeArchive && (
              <TabsTrigger value="archive" className="gap-1.5">
                <Archive className="h-3.5 w-3.5" />
                Archive
              </TabsTrigger>
            )}
            {canSeeRecycleBin && (
              <TabsTrigger value="recycle-bin" className="gap-1.5">
                <Trash2 className="h-3.5 w-3.5" />
                Recycle Bin
              </TabsTrigger>
            )}
          </TabsList>

          <TabsContent value="active">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle>Lead Management</CardTitle>
                <CardDescription>
                  View, filter, and manage all leads with advanced filtering and export capabilities
                </CardDescription>
              </CardHeader>
              <CardContent>
                <EnhancedLeadTable onEditLead={handleEditLead} />
              </CardContent>
            </Card>
          </TabsContent>

          {canSeeArchive && (
            <TabsContent value="archive">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle>Lost Lead Archive</CardTitle>
                  <CardDescription>
                    View lost leads, track re-engagement opportunities, and manage cooling-off periods
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <LeadArchive />
                </CardContent>
              </Card>
            </TabsContent>
          )}

          {canSeeRecycleBin && (
            <TabsContent value="recycle-bin">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle>Recycle Bin</CardTitle>
                  <CardDescription>
                    View, restore, or permanently delete leads that have been removed
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <LeadRecycleBin />
                </CardContent>
              </Card>
            </TabsContent>
          )}
        </Tabs>

        <SmartLeadForm
          open={addLeadDialogOpen}
          onOpenChange={setAddLeadDialogOpen}
          onSave={handleAddLead}
        />

        <BulkUploadDialog
          open={bulkUploadDialogOpen}
          onOpenChange={setBulkUploadDialogOpen}
          onLeadsCreated={handleBulkUploadComplete}
        />

        <Dialog
          open={readOnlyLostLeadLoading || Boolean(readOnlyLostLead)}
          onOpenChange={(open) => {
            if (!open) closeReadOnlyLostLead();
          }}
        >
          <DialogContent className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>Archived Lead Details — Read Only</DialogTitle>
            </DialogHeader>
            {readOnlyLostLeadLoading ? (
              <div className="py-10 text-center text-sm text-muted-foreground">
                Loading archived lead details…
              </div>
            ) : readOnlyLostLead ? (
              <div className="max-h-[70vh] space-y-5 overflow-y-auto">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <p className="text-xs font-medium uppercase text-muted-foreground">Lead Name</p>
                    <p className="text-sm font-medium">{readOnlyLostLead.name || "—"}</p>
                  </div>
                  <div>
                    <p className="text-xs font-medium uppercase text-muted-foreground">Phone</p>
                    <p className="text-sm">{readOnlyLostLead.phone || "—"}</p>
                  </div>
                  <div>
                    <p className="text-xs font-medium uppercase text-muted-foreground">Email</p>
                    <p className="text-sm">{readOnlyLostLead.email || "—"}</p>
                  </div>
                  <div>
                    <p className="text-xs font-medium uppercase text-muted-foreground">Firm</p>
                    <p className="text-sm">{readOnlyLostLead.firm_name || "—"}</p>
                  </div>
                  <div className="sm:col-span-2">
                    <p className="text-xs font-medium uppercase text-muted-foreground">Address / Site</p>
                    <p className="text-sm">{readOnlyLostLead.address || readOnlyLostLead.site_location || "—"}</p>
                  </div>
                  <div>
                    <p className="text-xs font-medium uppercase text-muted-foreground">Lost Reason</p>
                    <p className="text-sm">{readOnlyLostLead.lost_reason || "—"}</p>
                  </div>
                  <div>
                    <p className="text-xs font-medium uppercase text-muted-foreground">Lost Date</p>
                    <p className="text-sm">
                      {readOnlyLostLead.lost_at
                        ? new Date(readOnlyLostLead.lost_at).toLocaleString("en-IN", {
                            timeZone: "Asia/Kolkata",
                          })
                        : "—"}
                    </p>
                  </div>
                  {readOnlyLostLead.lost_reason_notes ? (
                    <div className="sm:col-span-2">
                      <p className="text-xs font-medium uppercase text-muted-foreground">Lost Notes</p>
                      <p className="mt-1 whitespace-pre-wrap text-sm">{readOnlyLostLead.lost_reason_notes}</p>
                    </div>
                  ) : null}
                </div>
                <section className="space-y-2 border-t pt-4">
                  <h3 className="text-sm font-semibold">Lead Notes</h3>
                  <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                    {readOnlyLostLead.notes || "No lead notes recorded."}
                  </p>
                </section>
                <section className="space-y-2 border-t pt-4">
                  <h3 className="text-sm font-semibold">Activity History</h3>
                  {readOnlyLostLeadActivity.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No activity recorded for this lead.</p>
                  ) : (
                    <div className="space-y-3">
                      {readOnlyLostLeadActivity.map((entry) => (
                        <div key={entry.id} className="rounded-md border p-3">
                          <p className="text-sm font-medium">{entry.title || "Activity"}</p>
                          {entry.description ? (
                            <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{entry.description}</p>
                          ) : null}
                          <p className="mt-1 text-xs text-muted-foreground">
                            {entry.user_name || "—"}
                            {entry.activity_timestamp
                              ? " · " + new Date(entry.activity_timestamp).toLocaleString("en-IN", {
                                  timeZone: "Asia/Kolkata",
                                })
                              : ""}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : null}
            <DialogFooter>
              <Button variant="outline" onClick={closeReadOnlyLostLead}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </DashboardLayout>
  );
};

export default Leads;
