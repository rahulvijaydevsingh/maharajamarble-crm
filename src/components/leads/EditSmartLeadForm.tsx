import React, { useState, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { Loader2, CheckCircle, ArrowLeft, Sliders } from "lucide-react";
import { addDays, format } from "date-fns";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";

import { ContactDetailsSection, ContactPerson } from "./smart-form/ContactDetailsSection";
import { SiteDetailsSection } from "./smart-form/SiteDetailsSection";
import { SourceRelationshipSection } from "./smart-form/SourceRelationshipSection";
import { ActionTriggerSection } from "./smart-form/ActionTriggerSection";

import {
  LeadSource,
  ConstructionStage,
  FollowUpPriority,
  ProfessionalRef,
} from "@/types/lead";
import { isProfessionalDesignation, mapDesignationToProfessionalType, normalizePhone } from "@/lib/professionalResolver";
import { normalizePhone10 } from "@/lib/phone";
import { buildReferralLinkInsert, getPreservedProfessionalIds } from "@/lib/professionalLeadAssociations";
import { useActiveStaff } from "@/hooks/useActiveStaff";
import { resolveToFullName } from "@/lib/staffIdentity";
import { useAuth } from "@/contexts/AuthContext";
import { Lead } from "@/hooks/useLeads";
import {
  checkActiveLeadPhoneDuplicate,
  formatDuplicateLeadBlockMessage,
  formatDuplicateLeadInfoMessage,
  isDuplicateLeadDbError,
} from "@/lib/leadDuplicateCheck";

// Priority levels for manual override
const PRIORITY_LEVELS = [
  { value: 1, label: "Very High", color: "bg-red-500" },
  { value: 2, label: "High", color: "bg-orange-500" },
  { value: 3, label: "Medium", color: "bg-yellow-500" },
  { value: 4, label: "Low", color: "bg-blue-500" },
  { value: 5, label: "Very Low", color: "bg-gray-500" },
];

interface EditSmartLeadFormProps {
  lead: Lead;
  onSave: (leadId: string, updatedData: Partial<Lead>) => Promise<void>;
  onCancel: () => void;
  onSaved?: () => void;
}

export function EditSmartLeadForm({ lead, onSave, onCancel, onSaved }: EditSmartLeadFormProps) {
  const { toast } = useToast();
  const { staffMembers } = useActiveStaff();
  const { profile } = useAuth();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [remoteDuplicateState, setRemoteDuplicateState] = useState<"idle" | "checking" | "blocked" | "allowed_pro" | "error">("idle");
  const [remoteDuplicateMessage, setRemoteDuplicateMessage] = useState("");
  const [duplicateCheckRetry, setDuplicateCheckRetry] = useState(0);
  const dupCheckRequestIdRef = useRef(0);
  const isSubmittingRef = useRef(false);

  // Derive initial priority mode from lead data
  const standardPriorities = [1, 3, 5];
  const initialUseManual = !standardPriorities.includes(lead.priority);
  const initialFollowUpPriority: FollowUpPriority = initialUseManual
    ? "normal"
    : lead.priority === 1 ? "urgent" : lead.priority <= 3 ? "normal" : "low";

  // Parse referred_by from lead
  const initialReferredBy = (() => {
    if (lead.referred_by && typeof lead.referred_by === 'object' && !Array.isArray(lead.referred_by)) {
      const ref = lead.referred_by as Record<string, unknown>;
      if (typeof ref.id === "string" && ref.id.trim() && typeof ref.name === "string" && ref.name.trim()) {
        return {
          id: ref.id,
          name: ref.name,
          firmName: typeof ref.firmName === "string"
            ? ref.firmName
            : typeof ref.firm_name === "string" ? ref.firm_name : "",
          type: (typeof ref.type === "string" ? ref.type : "contractor") as ProfessionalRef["type"],
          phone: typeof ref.phone === "string" && ref.phone ? ref.phone : undefined,
          email: typeof ref.email === "string" && ref.email ? ref.email : undefined,
        };
      }
    }
    return null;
  })();

  // Form state - Group 1: Contacts. Load primary + any additional_contacts persisted on the lead
  const initialContacts: ContactPerson[] = (() => {
    const primary: ContactPerson = {
      id: `contact_${Date.now()}_0`,
      designation: lead.designation || "owner",
      name: lead.name,
      email: lead.email || "",
      phone: lead.phone,
      alternatePhone: lead.alternate_phone || "",
      firmName: lead.firm_name || "",
      professional_id: (lead as any).professional_id || null,
    };
    const extras: ContactPerson[] = Array.isArray(lead.additional_contacts)
      ? (lead.additional_contacts as any[]).map((c, i) => ({
          id: `contact_${Date.now()}_${i + 1}`,
          designation: c?.designation || "owner",
          name: c?.name || "",
          email: c?.email || "",
          phone: c?.phone || "",
          alternatePhone: c?.alternatePhone || c?.alternate_contact || "",
          firmName: c?.firmName || c?.firm_name || "",
          professional_id: c?.professional_id || null,
        }))
      : [];
    return [primary, ...extras];
  })();
  const [contacts, setContacts] = useState<ContactPerson[]>(initialContacts);

  const primaryPhone10 = normalizePhone10(contacts[0]?.phone || "") || "";
  const primaryDesignation = contacts[0]?.designation || lead.designation || "owner";

  useEffect(() => {
    const requestId = ++dupCheckRequestIdRef.current;
    if (primaryPhone10.length !== 10) {
      setRemoteDuplicateState("idle");
      setRemoteDuplicateMessage("");
      return;
    }
    const timer = window.setTimeout(async () => {
      setRemoteDuplicateState("checking");
      const outcome = await checkActiveLeadPhoneDuplicate(primaryPhone10, primaryDesignation, lead.id);
      if (requestId !== dupCheckRequestIdRef.current) return;
      if (outcome.ok === false) {
        setRemoteDuplicateState("error");
        setRemoteDuplicateMessage(outcome.error);
      } else if (outcome.result.blocked) {
        setRemoteDuplicateState("blocked");
        setRemoteDuplicateMessage(formatDuplicateLeadBlockMessage(outcome.result));
      } else if (outcome.result.reason === "professional_multi_site_allowed") {
        setRemoteDuplicateState("allowed_pro");
        setRemoteDuplicateMessage(formatDuplicateLeadInfoMessage(outcome.result));
      } else {
        setRemoteDuplicateState("idle");
        setRemoteDuplicateMessage("");
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      if (dupCheckRequestIdRef.current === requestId) dupCheckRequestIdRef.current += 1;
    };
  }, [primaryPhone10, primaryDesignation, lead.id, duplicateCheckRetry]);

  // Group 2: Site Details
  const [siteLocation, setSiteLocation] = useState(lead.site_location || lead.address || "");
  const [sitePhotoUrl, setSitePhotoUrl] = useState<string | null>(lead.site_photo_url || null);
  const [sitePlusCode, setSitePlusCode] = useState<string | null>(lead.site_plus_code || null);
  const [constructionStage, setConstructionStage] = useState<ConstructionStage | null>(lead.construction_stage as ConstructionStage || null);
  const [estimatedQuantity, setEstimatedQuantity] = useState<number | null>(lead.estimated_quantity || null);
  const [materialInterests, setMaterialInterests] = useState<string[]>((lead.material_interests as string[]) || []);
  const [otherMaterial, setOtherMaterial] = useState("");

  // Group 3: Source & Relationship
  const [leadSource, setLeadSource] = useState<LeadSource | null>(lead.source as LeadSource || null);
  const [assignedTo, setAssignedTo] = useState("");
  const [referredBy, setReferredBy] = useState<ProfessionalRef | null>(initialReferredBy);

  // Group 4: Action Trigger
  const [followUpPriority, setFollowUpPriority] = useState<FollowUpPriority>(initialFollowUpPriority);
  const [nextActionDate, setNextActionDate] = useState(lead.next_follow_up ? new Date(lead.next_follow_up) : addDays(new Date(), 2));
  const [nextActionTime, setNextActionTime] = useState("10:00");
  const [initialNote, setInitialNote] = useState(lead.notes || "");
  const [reminderEnabled, setReminderEnabled] = useState(false);
  const [reminderTime, setReminderTime] = useState("30");

  // Priority override
  const [useManualPriority, setUseManualPriority] = useState(initialUseManual);
  const [manualPriority, setManualPriority] = useState<number>(lead.priority ?? 3);

  const [validationErrors, setValidationErrors] = useState<{ [key: string]: string }>({});

  // Resolve assignedTo: map stored name → staff UUID when staff list loads
  useEffect(() => {
    if (staffMembers.length > 0 && !assignedTo) {
      const match = staffMembers.find(m => m.name === lead.assigned_to || m.email === lead.assigned_to);
      setAssignedTo(match?.id || lead.assigned_to || "");
    }
  }, [staffMembers.length]);

  // Hydrate primary contact professional_id from lead_professionals if not already set
  useEffect(() => {
    let cancelled = false;
    supabase
      .from("lead_professionals")
      .select("professional_id, is_primary_contact")
      .eq("lead_id", lead.id)
      .then(({ data }) => {
        if (cancelled || !data || data.length === 0) return;
        const primaryLink = data.find((r) => r.is_primary_contact);
        if (primaryLink?.professional_id) {
          setContacts((prev) => {
            if (!prev.length || prev[0].professional_id === primaryLink.professional_id) return prev;
            const next = [...prev];
            next[0] = { ...next[0], professional_id: primaryLink.professional_id };
            return next;
          });
        }
      });
    return () => { cancelled = true; };
  }, [lead.id]);

  // Seed Next Action Date/Time/Reminder from pending task
  useEffect(() => {
    let cancelled = false;
    supabase
      .from("tasks")
      .select("due_date, due_time, reminder, reminder_time")
      .eq("lead_id", lead.id)
      .eq("status", "Pending")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled || !data) return;
        if (data.due_date) setNextActionDate(new Date(data.due_date));
        if (data.due_time) setNextActionTime(data.due_time);
        setReminderEnabled(!!data.reminder);
        if (data.reminder_time) setReminderTime(data.reminder_time);
      });
    return () => { cancelled = true; };
  }, [lead.id]);

  const handleSitePhotoChange = (photoUrl: string | null, plusCode: string | null) => {
    setSitePhotoUrl(photoUrl);
    setSitePlusCode(plusCode);
  };

  // Validation
  const validateForm = (): boolean => {
    const errors: { [key: string]: string } = {};

    contacts.forEach((contact, index) => {
      if (!contact.name.trim()) {
        errors[`contacts.${index}.name`] = "Name is required";
      }
      if (!contact.phone || contact.phone.length !== 10) {
        errors[`contacts.${index}.phone`] = "Valid 10-digit phone number is required";
      }
      if (contact.alternatePhone && contact.alternatePhone.length !== 10) {
        errors[`contacts.${index}.alternatePhone`] = "Invalid phone number (must be 10 digits)";
      }
      if (contact.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email)) {
        errors[`contacts.${index}.email`] = "Invalid email format";
      }
    });

    if (!siteLocation.trim()) {
      errors.siteLocation = "Site location is required";
    }
    if (!constructionStage) {
      errors.constructionStage = "Construction stage is required";
    }
    if (materialInterests.length === 0) {
      errors.materialInterests = "At least one material interest is required";
    }
    if (!leadSource) {
      errors.leadSource = "Lead source is required";
    }

    setValidationErrors(errors);
    return Object.keys(errors).length === 0;
  };

  // Submit handler
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {

    if (!validateForm()) {
      toast({
        title: "Validation Error",
        description: "Please fix the highlighted errors before submitting.",
        variant: "destructive",
      });
      return;
    }

    const primaryContact = contacts[0];
    const duplicateCheck = await checkActiveLeadPhoneDuplicate(
      normalizePhone10(primaryContact?.phone) || "",
      primaryContact?.designation || lead.designation || "owner",
      lead.id,
    );
    if (duplicateCheck.ok === false) {
      setRemoteDuplicateState("error");
      setRemoteDuplicateMessage(duplicateCheck.error);
      toast({ title: "Duplicate check unavailable", description: "Retry the phone verification before saving.", variant: "destructive" });
      return;
    }
    if (duplicateCheck.result.blocked) {
      const message = formatDuplicateLeadBlockMessage(duplicateCheck.result);
      setRemoteDuplicateState("blocked");
      setRemoteDuplicateMessage(message);
      toast({ title: "Duplicate lead blocked", description: message, variant: "destructive" });
      return;
    }
    if (duplicateCheck.result.reason === "professional_multi_site_allowed") {
      setRemoteDuplicateState("allowed_pro");
      setRemoteDuplicateMessage(formatDuplicateLeadInfoMessage(duplicateCheck.result));
    } else {
      setRemoteDuplicateState("idle");
      setRemoteDuplicateMessage("");
    }

      const assignedMember = staffMembers.find(m => m.id === assignedTo);
      const assignedToName = assignedMember?.name || "";
      if (!assignedToName) throw new Error("Choose an active staff member before saving.");
      // W8 (NEW-15): INVARIANT-04 — created_by stores the signed-in staff's
      // full_name (or the "Staff" sentinel); never the user's email address.
      const staffFullName = resolveToFullName(profile?.full_name, staffMembers, "");
      if (!staffFullName) throw new Error("Your staff profile needs a valid full name before saving.");

      // Calculate priority
      const finalPriority = useManualPriority
        ? manualPriority
        : (followUpPriority === "urgent" ? 1 : followUpPriority === "normal" ? 3 : 5);

      // 1. Resolve professional IDs first, but stage every junction row until the lead save succeeds.
      const primaryPhoneNorm = normalizePhone(primaryContact.phone);
      let primaryProfessionalId: string | null = primaryContact.professional_id || null;
      const createdPhones = new Set<string>();
      const linkedProfessionalIds = new Set<string>();
      const failedPhones = new Set<string>();
      const pendingGroup1Links = new Map<string, {
        lead_id: string;
        professional_id: string;
        is_primary_contact: boolean;
        contact_designation: string;
      }>();

      for (const c of contacts) {
        if (!isProfessionalDesignation(c.designation) && !c.professional_id) continue;
        const phone = normalizePhone(c.phone);
        const isPrimaryContact = c === primaryContact || (phone.length === 10 && phone === primaryPhoneNorm);

        try {
          let professionalId: string | null = c.professional_id || null;

          if (!professionalId) {
            if (phone.length !== 10) continue;
            if (createdPhones.has(phone)) continue;
            createdPhones.add(phone);

            const { data: existing, error: professionalLookupError } = await supabase
              .from("professionals")
              .select("id, name")
              .or(`phone.eq.${phone},alternate_phone.eq.${phone}`)
              .limit(1);

            if (professionalLookupError) {
              toast({
                title: "Professional link needs attention — continuing lead save",
                description: `Could not look up the professional: ${professionalLookupError.message}. The lead edit will continue.`,
                variant: "destructive",
              });
              failedPhones.add(phone);
              continue;
            }

            if (existing && existing.length > 0) {
              professionalId = existing[0].id;
            } else {
              const { data: insertedProfessional, error: insertError } = await supabase
                .from("professionals")
                .insert([{
                  name: c.name,
                  phone,
                  alternate_phone: c.alternatePhone ? normalizePhone(c.alternatePhone) : null,
                  email: c.email || null,
                  firm_name: c.firmName || null,
                  address: siteLocation || null,
                  professional_type: mapDesignationToProfessionalType(c.designation),
                  status: "active",
                  priority: 3,
                  assigned_to: assignedToName,
                  created_by: staffFullName,
                  site_plus_code: sitePlusCode || null,
                  added_via_lead_id: lead.id,
                }])
                .select("id")
                .single();

              if (insertError) {
                const duplicatePhone = insertError.code === "23505";
                toast({
                  title: "Professional link needs attention — continuing lead save",
                  description: duplicatePhone
                    ? "A professional with this phone already exists. Ask an admin to link them to this lead."
                    : `The lead edit will continue, but the professional link needs attention: ${insertError.message}`,
                  variant: "destructive",
                });
                throw insertError;
              }

              if (insertedProfessional?.id) {
                professionalId = insertedProfessional.id;
              }
            }
          }

          if (professionalId) {
            c.professional_id = professionalId;
            if (isPrimaryContact) primaryProfessionalId = professionalId;
            linkedProfessionalIds.add(professionalId);
            const previous = pendingGroup1Links.get(professionalId);
            pendingGroup1Links.set(professionalId, {
              lead_id: lead.id,
              professional_id: professionalId,
              is_primary_contact: isPrimaryContact || previous?.is_primary_contact === true,
              contact_designation: isPrimaryContact || !previous
                ? c.designation
                : previous.contact_designation,
            });
          }
        } catch (err: any) {
          console.error("Failed to link professional contact:", err);
          if (phone.length === 10) failedPhones.add(phone);
        }
      }

      // Group 3 link details are staged here; no junction write occurs before onSave.
      const referralLink = buildReferralLinkInsert(lead.id, referredBy);
      const referralPhone = normalizePhone(referredBy?.phone);
      const referralWasNotPartOfGroup1 =
        !!referralLink && !linkedProfessionalIds.has(referralLink.professional_id);
      const referralPhoneDidNotFailGroup1 =
        !referralPhone || !failedPhones.has(referralPhone);

      // 2. Construct updatedData AFTER professional IDs are resolved on contacts
      const updatedData: Partial<Lead> = {
        name: primaryContact.name,
        phone: primaryContact.phone,
        alternate_phone: primaryContact.alternatePhone || null,
        email: primaryContact.email || null,
        designation: primaryContact.designation,
        firm_name: primaryContact.firmName || null,
        site_location: siteLocation,
        address: siteLocation,
        site_photo_url: sitePhotoUrl,
        site_plus_code: sitePlusCode,
        construction_stage: constructionStage || null,
        estimated_quantity: estimatedQuantity,
        material_interests: materialInterests.includes("other") && otherMaterial
          ? [...materialInterests.filter(m => m !== "other"), otherMaterial]
          : materialInterests,
        source: leadSource || lead.source,
        referred_by: referredBy as any,
        assigned_to: assignedToName,
        priority: finalPriority,
        notes: initialNote || null,
        next_follow_up: format(nextActionDate, "yyyy-MM-dd"),
        additional_contacts: contacts.slice(1).map((c) => ({
          designation: c.designation,
          name: c.name,
          email: c.email,
          phone: c.phone,
          alternatePhone: c.alternatePhone,
          firmName: c.firmName,
          firm_name: c.firmName,
          professional_id: c.professional_id || null,
          isProfessional: isProfessionalDesignation(c.designation),
        })),
      };

      // Persist the lead before any junction-table or task mutation.
      await onSave(lead.id, updatedData);

      let linkMutationFailed = false;
      let hadLinkWarning = false;
      if (pendingGroup1Links.size > 0) {
        const { error: group1LinkError } = await supabase
          .from("lead_professionals")
          .upsert(Array.from(pendingGroup1Links.values()), {
            onConflict: "lead_id,professional_id",
          });
        if (group1LinkError) {
          linkMutationFailed = true;
          hadLinkWarning = true;
          toast({
            title: "Lead saved; professional link needs attention",
            description: `One or more professional associations could not be saved: ${group1LinkError.message}. Retry from the lead profile.`,
            variant: "destructive",
          });
        }
      }

      if (referralLink && referralWasNotPartOfGroup1 && referralPhoneDidNotFailGroup1) {
        const { error: referralLinkError } = await supabase
          .from("lead_professionals")
          .upsert([referralLink], {
            onConflict: "lead_id,professional_id",
          });
        if (referralLinkError) {
          linkMutationFailed = true;
          hadLinkWarning = true;
          toast({
            title: "Lead saved; referral link needs attention",
            description: `The referral association could not be saved: ${referralLinkError.message}. Retry from the lead profile.`,
            variant: "destructive",
          });
        }
      }

      if (failedPhones.size > 0 || linkMutationFailed) {
        hadLinkWarning = true;
        toast({
          title: "Lead saved; existing professional links were preserved",
          description: "A professional lookup, creation, or link operation failed. Stale-link cleanup was skipped so existing associations remain intact. Retry from the lead profile.",
          variant: "destructive",
        });
      } else {
        const preservedProfessionalIds = getPreservedProfessionalIds(
          linkedProfessionalIds,
          referredBy?.id ?? null,
        );
        const { data: existingLinks, error: existingLinksError } = await supabase
          .from("lead_professionals")
          .select("professional_id")
          .eq("lead_id", lead.id);
        if (existingLinksError) {
          hadLinkWarning = true;
          toast({
            title: "Lead saved; professional links could not be refreshed",
            description: `Existing links could not be read, so stale-link cleanup was skipped: ${existingLinksError.message}`,
            variant: "destructive",
          });
        } else {
          const staleProfessionalIds = (existingLinks || [])
            .map((row) => row.professional_id)
            .filter((id) => !preservedProfessionalIds.has(id));
          if (staleProfessionalIds.length > 0) {
            const { error: staleCleanupError } = await supabase
              .from("lead_professionals")
              .delete()
              .eq("lead_id", lead.id)
              .in("professional_id", staleProfessionalIds);
            if (staleCleanupError) {
              hadLinkWarning = true;
              toast({
                title: "Lead edit saved; stale professional links remain",
                description: `Some removed professional associations could not be cleaned up: ${staleCleanupError.message}`,
                variant: "destructive",
              });
            }
          }
        }
      }

      // Link the pending task only after the lead save has completed.
      if (primaryProfessionalId) {
        await supabase
          .from("tasks")
          .update({ related_entity_type: "professional", related_entity_id: primaryProfessionalId })
          .eq("lead_id", lead.id)
          .is("related_entity_type", null);
      }

      if (!hadLinkWarning) {
        toast({
          title: "Lead Updated",
          description: `${primaryContact.name}'s information has been updated.`,
        });
      }
      onSaved?.();
    } catch (error) {
      console.error("Failed to update lead and professional links:", error);
      const duplicateError = isDuplicateLeadDbError(error);
      // useLeads.updateLead already owns the duplicate toast. A second one
      // here would stack two error messages on top of each other.
      if (!duplicateError) {
        toast({
          title: "Error updating lead",
          description: error instanceof Error ? error.message : "Failed to update lead. Please try again.",
          variant: "destructive",
        });
      }
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-3 pb-4 border-b">
        <Button variant="ghost" size="icon" onClick={onCancel}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div>
          <h2 className="text-lg font-semibold">Edit Lead Details</h2>
          <p className="text-sm text-muted-foreground">
            Update information for {lead.name}
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-hidden">
        <ScrollArea className="flex-1 pr-4">
          <div className="space-y-6 py-4">
            {/* Group 1: Contact Details */}
            <ContactDetailsSection
              contacts={contacts}
              onContactsChange={setContacts}
              onDuplicateFound={() => {}}
              validationErrors={validationErrors}
              duplicateResults={{}}
            />
            {remoteDuplicateState === "checking" && <p className="text-xs text-muted-foreground">Checking active leads…</p>}
            {remoteDuplicateState === "blocked" && <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-2 text-xs font-semibold text-red-700">{remoteDuplicateMessage}</p>}
            {remoteDuplicateState === "allowed_pro" && <p className="rounded-md border border-blue-200 bg-blue-50 p-2 text-xs font-semibold text-blue-700">{remoteDuplicateMessage}</p>}
            {remoteDuplicateState === "error" && (
              <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-700">
                <p>{remoteDuplicateMessage || "Duplicate verification failed. Saving is blocked."}</p>
                <Button type="button" size="sm" variant="outline" onClick={() => setDuplicateCheckRetry((value) => value + 1)}>Retry duplicate check</Button>
              </div>
            )}

            <Separator />

            {/* Group 2: Site Details */}
            <SiteDetailsSection
              siteLocation={siteLocation}
              sitePhotoUrl={sitePhotoUrl}
              sitePlusCode={sitePlusCode}
              constructionStage={constructionStage || "plastering"}
              estimatedQuantity={estimatedQuantity}
              materialInterests={materialInterests}
              otherMaterial={otherMaterial}
              onSiteLocationChange={setSiteLocation}
              onSitePhotoChange={handleSitePhotoChange}
              onConstructionStageChange={(stage) => setConstructionStage(stage)}
              onEstimatedQuantityChange={setEstimatedQuantity}
              onMaterialInterestsChange={setMaterialInterests}
              onOtherMaterialChange={setOtherMaterial}
              validationErrors={validationErrors}
            />

            <Separator />

            {/* Group 3: Source & Relationship */}
            <SourceRelationshipSection
              leadSource={leadSource || "walk_in"}
              referredBy={referredBy}
              assignedTo={assignedTo}
              onSourceChange={(source) => setLeadSource(source)}
              onReferredByChange={setReferredBy}
              onAssignedToChange={setAssignedTo}
              validationErrors={validationErrors}
            />

            <Separator />

            {/* Group 4: Action Trigger */}
            <ActionTriggerSection
              followUpPriority={followUpPriority}
              nextActionDate={nextActionDate}
              nextActionTime={nextActionTime || "10:00"}
              initialNote={initialNote}
              leadSource={leadSource || "walk_in"}
              constructionStage={constructionStage || "plastering"}
              onFollowUpPriorityChange={(priority) => {
                setFollowUpPriority(priority);
                if (!useManualPriority) {
                  setManualPriority(priority === "urgent" ? 1 : priority === "normal" ? 3 : 5);
                }
              }}
              onNextActionDateChange={setNextActionDate}
              onNextActionTimeChange={setNextActionTime}
              onInitialNoteChange={setInitialNote}
              reminderEnabled={reminderEnabled}
              reminderTime={reminderTime}
              onReminderEnabledChange={setReminderEnabled}
              onReminderTimeChange={setReminderTime}
              validationErrors={validationErrors}
            />

            <Separator />

            {/* Priority Override Section */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <Sliders className="h-4 w-4" />
                  Priority Override
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <Label htmlFor="manual-priority">Manual Priority Control</Label>
                    <p className="text-xs text-muted-foreground">
                      Override the auto-calculated priority with a specific value
                    </p>
                  </div>
                  <Switch
                    id="manual-priority"
                    checked={useManualPriority}
                    onCheckedChange={setUseManualPriority}
                  />
                </div>

                {useManualPriority && (
                  <div className="space-y-2">
                    <Label>Select Priority Level</Label>
                    <Select
                      value={(manualPriority ?? 3).toString()}
                      onValueChange={(val) => setManualPriority(parseInt(val))}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Select priority" />
                      </SelectTrigger>
                      <SelectContent>
                        {PRIORITY_LEVELS.map((priority) => (
                          <SelectItem key={priority.value} value={priority.value.toString()}>
                            <div className="flex items-center gap-2">
                              <span className={cn("w-2 h-2 rounded-full", priority.color)} />
                              {priority.label} (Level {priority.value})
                            </div>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      Current priority will be set to: <strong>{PRIORITY_LEVELS.find(p => p.value === manualPriority)?.label}</strong>
                    </p>
                  </div>
                )}

                {!useManualPriority && (
                  <p className="text-xs text-muted-foreground">
                    Priority is calculated from Follow-Up Priority above. Current: <strong>
                      {followUpPriority === "urgent" ? "Very High (1)" : followUpPriority === "normal" ? "Medium (3)" : "Very Low (5)"}
                    </strong>
                  </p>
                )}
              </CardContent>
            </Card>
          </div>
        </ScrollArea>

        {/* Footer */}
        <div className="flex items-center justify-between pt-4 border-t mt-auto">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <CheckCircle className="h-4 w-4" />
            <span>Changes will be saved immediately</span>
          </div>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={onCancel}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting || remoteDuplicateState === "checking" || remoteDuplicateState === "blocked" || remoteDuplicateState === "error"}
              className="min-w-[120px]"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Saving...
                </>
              ) : (
                "Save Changes"
              )}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
