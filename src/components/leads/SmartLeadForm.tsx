
import React, { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";
import { Loader2, CheckCircle, AlertTriangle, X } from "lucide-react";
import { addDays, format } from "date-fns";

import { ContactDetailsSection, ContactPerson } from "./smart-form/ContactDetailsSection";
import { SiteDetailsSection } from "./smart-form/SiteDetailsSection";
import { SourceRelationshipSection } from "./smart-form/SourceRelationshipSection";
import { ActionTriggerSection } from "./smart-form/ActionTriggerSection";

import {
  SmartLeadFormData,
  LeadSource,
  ConstructionStage,
  FollowUpPriority,
  ProfessionalRef,
  DuplicateCheckResult,
} from "@/types/lead";
import { useActiveStaff } from "@/hooks/useActiveStaff";
import { useAuth } from "@/contexts/AuthContext";
import { useDesktopWindow } from "@/contexts/DesktopWindowContext";
import { useControlPanelSettings } from "@/hooks/useControlPanelSettings";
import { useSystemSettings } from "@/hooks/useSystemSettings";
import {
  checkActiveLeadPhoneDuplicate,
  formatDuplicateLeadBlockMessage,
  formatDuplicateLeadInfoMessage,
  isDuplicateLeadDbError,
} from "@/lib/leadDuplicateCheck";
import { normalizePhone10 } from "@/lib/phone";
import { DuplicateLeadActionDialog } from "@/components/leads/DuplicateLeadActionDialog";

interface SmartLeadFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (formData: SmartLeadFormData, generatedTask: any) => void | Promise<void>;
}

export function SmartLeadForm({ open, onOpenChange, onSave }: SmartLeadFormProps) {
  const { hasOpenFloatingWindows, windowOpenSeq } = useDesktopWindow();
  const { toast } = useToast();
  const { user } = useAuth();
  const { staffMembers } = useActiveStaff();
  const { getFieldOptions } = useControlPanelSettings();
  const { defaultRemindersEnabled } = useSystemSettings();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [duplicateResults, setDuplicateResults] = useState<{ [key: string]: DuplicateCheckResult }>({});
  const [remoteDuplicateState, setRemoteDuplicateState] = useState<"idle" | "checking" | "blocked" | "allowed_pro" | "error">("idle");
  const [remoteDuplicateMessage, setRemoteDuplicateMessage] = useState("");
  const [remoteDuplicateResult, setRemoteDuplicateResult] = useState<import("@/lib/leadDuplicateCheck").LeadPhoneDuplicateResult | null>(null);
  const [duplicateActionOpen, setDuplicateActionOpen] = useState(false);
  const [duplicateCheckRetry, setDuplicateCheckRetry] = useState(0);
  const dupCheckRequestIdRef = useRef(0);
  const isSubmittingRef = useRef(false);
  // Sequence number of open/focus events captured when this form opened. Any
  // later window event means the user asked for a profile window on top of us.
  // Derived synchronously from `open` so a render is triggered when the value
  // changes (mutating a ref would leave Render 1 trapped behind windows).
  const [prevOpen, setPrevOpen] = useState(open);
  const [openedAtSeq, setOpenedAtSeq] = useState(windowOpenSeq);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setOpenedAtSeq(windowOpenSeq);
  }

  const yieldToFloatingWindows =
    hasOpenFloatingWindows && windowOpenSeq > openedAtSeq;

  const professionalTypeValues = useMemo(() => {
    const values = getFieldOptions("professionals", "professional_type").map(o => o.value);
    return new Set(values);
  }, [getFieldOptions]);

  const isProfessionalDesignation = useCallback(
    (designation: string) => professionalTypeValues.has(designation),
    [professionalTypeValues]
  );

  // Only active lead/customer duplicates should block lead creation.
  // Professional, lost_lead, and deleted_lead duplicates should NOT block.
  const hasDuplicateBlocking = Object.values(duplicateResults).some(
    (r) => r.found && r.type !== "professional" && r.type !== "lost_lead" && r.type !== "deleted_lead"
  );

  // Form state - Group 1: Contacts
  const [contacts, setContacts] = useState<ContactPerson[]>([
    {
      id: `contact_${Date.now()}`,
      designation: "owner",
      name: "",
      email: "",
      phone: "",
      alternatePhone: "",
      firmName: "",
    },
  ]);

  const primaryPhone10 = normalizePhone10(contacts[0]?.phone || "") || "";
  const primaryDesignation = contacts[0]?.designation || "owner";

  useEffect(() => {
    const requestId = ++dupCheckRequestIdRef.current;
    if (!primaryPhone10 || primaryPhone10.length !== 10) {
      setRemoteDuplicateState("idle");
      setRemoteDuplicateMessage("");
      setRemoteDuplicateResult(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      setRemoteDuplicateState("checking");
      const outcome = await checkActiveLeadPhoneDuplicate(primaryPhone10, primaryDesignation);
      if (requestId !== dupCheckRequestIdRef.current) return;
      if (outcome.ok === false) {
        setRemoteDuplicateState("error");
        setRemoteDuplicateMessage(outcome.error);
        setRemoteDuplicateResult(null);
      } else if (outcome.result.blocked) {
        setRemoteDuplicateResult(outcome.result);
        setRemoteDuplicateState("blocked");
        setRemoteDuplicateMessage(formatDuplicateLeadBlockMessage(outcome.result));
      } else if (outcome.result.reason === "professional_multi_site_allowed") {
        setRemoteDuplicateResult(outcome.result);
        setRemoteDuplicateState("allowed_pro");
        setRemoteDuplicateMessage(formatDuplicateLeadInfoMessage(outcome.result));
      } else {
        setRemoteDuplicateResult(outcome.result);
        setRemoteDuplicateState("idle");
        setRemoteDuplicateMessage("");
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      if (dupCheckRequestIdRef.current === requestId) dupCheckRequestIdRef.current += 1;
    };
  }, [primaryPhone10, primaryDesignation, duplicateCheckRetry]);

  // Form state - Group 2: Site Details
  const [siteLocation, setSiteLocation] = useState("");
  const [sitePhotoUrl, setSitePhotoUrl] = useState<string | null>(null);
  const [sitePlusCode, setSitePlusCode] = useState<string | null>(null);
  const [constructionStage, setConstructionStage] = useState<ConstructionStage>("plastering");
  const [estimatedQuantity, setEstimatedQuantity] = useState<number | null>(null);
  const [materialInterests, setMaterialInterests] = useState<string[]>([]);
  const [otherMaterial, setOtherMaterial] = useState("");

  // Form state - Group 3: Source & Relationship
  const [leadSource, setLeadSource] = useState<LeadSource>("walk_in");
  const [assignedTo, setAssignedTo] = useState("");
  const [referredBy, setReferredBy] = useState<ProfessionalRef | null>(null);

  // Default assignment: current logged-in user (fallback to first active staff)
  useEffect(() => {
    if (!open) return;

    // Don't overwrite if user already picked something
    if (assignedTo) return;

    const currentUserId = user?.id;
    if (currentUserId && staffMembers.some(m => m.id === currentUserId)) {
      setAssignedTo(currentUserId);
      return;
    }

    if (staffMembers.length > 0) {
      setAssignedTo(staffMembers[0].id);
    }
  }, [open, assignedTo, staffMembers, user?.id]);

  // Form state - Group 4: Action Trigger
  const [followUpPriority, setFollowUpPriority] = useState<FollowUpPriority>("normal");
  const [nextActionDate, setNextActionDate] = useState(addDays(new Date(), 2));
  const [nextActionTime, setNextActionTime] = useState("10:00");
  const [initialNote, setInitialNote] = useState("");
  const [reminderEnabled, setReminderEnabled] = useState(defaultRemindersEnabled ?? false);
  const [reminderTime, setReminderTime] = useState("30");

  const [validationErrors, setValidationErrors] = useState<{ [key: string]: string }>({});

  // Keep the form default aligned with global settings while the dialog is closed.
  // Once opened, the user can still override the checkbox for this lead.
  useEffect(() => {
    if (!open) {
      setReminderEnabled(defaultRemindersEnabled ?? false);
    }
  }, [defaultRemindersEnabled, open]);

  // Handle duplicate found for any phone field
  const handleDuplicateFound = useCallback((result: DuplicateCheckResult, contactKey: string) => {
    setDuplicateResults(prev => ({ ...prev, [contactKey]: result }));
  }, []);

  const handleSitePhotoChange = (photoUrl: string | null, plusCode: string | null) => {
    setSitePhotoUrl(photoUrl);
    setSitePlusCode(plusCode);
  };

  // Validation
  const validateForm = (): boolean => {
    const errors: { [key: string]: string } = {};

    // Validate contacts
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

    // Validate site details
    if (!siteLocation.trim()) {
      errors.siteLocation = "Site location is required";
    }
    if (!constructionStage) {
      errors.constructionStage = "Construction stage is required";
    }
    if (materialInterests.length === 0) {
      errors.materialInterests = "At least one material interest is required";
    }
    if (materialInterests.includes("other") && !otherMaterial.trim()) {
      errors.otherMaterial = "Please specify the other material";
    }

    // Validate source & relationship
    if (!leadSource) {
      errors.leadSource = "Lead source is required";
    }
    if (leadSource === "professional_referral" && !referredBy) {
      errors.referredBy = "Referring professional is required for professional referrals";
    }
    if (!assignedTo) {
      errors.assignedTo = "Assignment is required";
    }

    // Validate action trigger
    if (!nextActionDate) {
      errors.nextActionDate = "Next action date is required";
    }
    if (!nextActionTime) {
      errors.nextActionTime = "Next action time is required";
    } else {
      const hour = parseInt(nextActionTime.split(":")[0]);
      if (hour < 9 || hour >= 19) {
        errors.nextActionTime = "Time must be during business hours (9 AM - 7 PM)";
      }
    }

    setValidationErrors(errors);
    return Object.keys(errors).length === 0;
  };

  // Generate task from lead data
  const generateTask = () => {
    const assignedMember = staffMembers.find(m => m.id === assignedTo);
    const primaryContact = contacts[0];

    return {
      id: `task_${Date.now()}`,
      title: `First Follow-up: ${primaryContact.name}`,
      description: initialNote || "Initial follow-up for new lead",
      dueDate: nextActionDate,
      dueTime: nextActionTime,
      assignedTo: assignedMember?.name || assignedTo,
      priority: followUpPriority === "urgent" ? "high" : followUpPriority === "normal" ? "medium" : "low",
      status: "pending",
      linkedLeadId: null,
      createdAt: new Date(),
    };
  };

  // Build form data for save
  const buildFormData = (): SmartLeadFormData => {
    const primaryContact = contacts[0];
    return {
      primaryPhone: primaryContact.phone,
      leadCategory: isProfessionalDesignation(primaryContact.designation) ? "professional" : "customer",
      leadSource,
      referredBy,
      assignedTo,
      fullName: primaryContact.name,
      email: primaryContact.email,
      siteLocation,
      sitePlusCode,
      sitePhotoUrl,
      constructionStage,
      materialInterests: materialInterests.includes("other") && otherMaterial
        ? [...materialInterests.filter(m => m !== "other"), otherMaterial]
        : materialInterests,
      estimatedQuantity,
      contacts: contacts.map((c) => ({
        ...c,
        isProfessional: isProfessionalDesignation(c.designation),
      })),
      firmName: primaryContact.firmName,
      gstNumber: "",
      followUpPriority,
      nextActionDate,
      nextActionTime,
      initialNote,
      reminderEnabled,
      reminderTime,
    };
  };

  // Submit handler
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {

    if (hasDuplicateBlocking) {
      toast({
        title: "Duplicate Record",
        description: "Please resolve the duplicate before creating a new lead.",
        variant: "destructive",
      });
      return;
    }

    if (!validateForm()) {
      toast({
        title: "Validation Error",
        description: "Please fix the highlighted errors before submitting.",
        variant: "destructive",
      });
      return;
    }

    const duplicateCheck = await checkActiveLeadPhoneDuplicate(primaryPhone10, primaryDesignation);
    if (duplicateCheck.ok === false) {
      setRemoteDuplicateResult(null);
      setRemoteDuplicateState("error");
      setRemoteDuplicateMessage(duplicateCheck.error);
      toast({ title: "Duplicate check unavailable", description: "Retry the phone verification before saving.", variant: "destructive" });
      return;
    }
    if (duplicateCheck.result.blocked) {
      setRemoteDuplicateResult(duplicateCheck.result);
      const message = formatDuplicateLeadBlockMessage(duplicateCheck.result);
      setRemoteDuplicateState("blocked");
      setRemoteDuplicateMessage(message);
      toast({ title: "Duplicate lead blocked", description: message, variant: "destructive" });
      return;
    }
    if (duplicateCheck.result.reason === "professional_multi_site_allowed") {
      setRemoteDuplicateResult(duplicateCheck.result);
      setRemoteDuplicateState("allowed_pro");
      setRemoteDuplicateMessage(formatDuplicateLeadInfoMessage(duplicateCheck.result));
    } else {
      setRemoteDuplicateResult(duplicateCheck.result);
      setRemoteDuplicateState("idle");
      setRemoteDuplicateMessage("");
    }

      await new Promise(resolve => setTimeout(resolve, 1000));

      const generatedTask = generateTask();
      const formData = buildFormData();

      await onSave(formData, generatedTask);

      toast({
        title: "Lead Created Successfully",
        description: (
          <div className="flex flex-col gap-1">
            <span>Lead for {contacts[0].name} has been created.</span>
            <span className="text-xs text-muted-foreground">
              Task scheduled for {format(nextActionDate, "PPP")} at {nextActionTime}
            </span>
          </div>
        ),
      });

      onOpenChange(false);
      resetForm();
    } catch (error) {
      const duplicateError = isDuplicateLeadDbError(error);
      if (!duplicateError) {
        toast({
          title: "Error",
          description: error instanceof Error ? error.message : "Failed to create lead. Please try again.",
          variant: "destructive",
        });
      }
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  useEffect(() => {
    if (!open) {
      resetForm();
    }
  }, [open]);

  const resetForm = () => {
    setDuplicateActionOpen(false);
    setRemoteDuplicateState("idle");
    setRemoteDuplicateMessage("");
    setRemoteDuplicateResult(null);
    setContacts([
      {
        id: `contact_${Date.now()}`,
        designation: "owner",
        name: "",
        email: "",
        phone: "",
        alternatePhone: "",
        firmName: "",
        professional_id: null,
      },
    ]);
    setSiteLocation("");
    setSitePhotoUrl(null);
    setSitePlusCode(null);
    setConstructionStage("plastering");
    setEstimatedQuantity(null);
    setMaterialInterests([]);
    setOtherMaterial("");
    setLeadSource("walk_in");
    setAssignedTo("");
    setReferredBy(null);
    setFollowUpPriority("normal");
    setNextActionDate(addDays(new Date(), 2));
    setNextActionTime("10:00");
    setInitialNote("");
    setReminderEnabled(defaultRemindersEnabled ?? false);
    setReminderTime("30");
    setValidationErrors({});
    setDuplicateResults({});
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} modal={!yieldToFloatingWindows}>
      <DialogContent
        className={`sm:max-w-[1060px] h-[90vh] max-h-[90vh] flex flex-col p-0 overflow-hidden rounded-[10px] [&>button]:hidden${yieldToFloatingWindows ? " z-50" : " z-[85]"}`}
        overlayClassName={yieldToFloatingWindows ? "z-50" : "z-[85]"}
        onInteractOutside={(e) => {
          if (hasOpenFloatingWindows) e.preventDefault();
        }}
        onPointerDownOutside={(e) => {
          if (hasOpenFloatingWindows) e.preventDefault();
        }}
      >
        <form onSubmit={handleSubmit} className="flex flex-col h-full overflow-hidden">
          <div className="min-h-[40px] shrink-0 bg-primary text-primary-foreground border-t-2 border-t-accent px-3.5 py-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="inline-flex items-center rounded-full bg-accent/20 text-accent px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider">
                NEW LEAD
              </span>
              <DialogTitle className="text-sm font-semibold text-primary-foreground truncate">Smart Lead Entry</DialogTitle>
            </div>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label="Close new lead form"
              className="min-w-[28px] min-h-[28px] inline-flex items-center justify-center rounded-md hover:bg-primary-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-primary"
            >
              <X className="h-4 w-4 pointer-events-none" />
            </button>
          </div>
          <DialogDescription className="sr-only">
            Create a new lead with intelligent workflow automation. The system will auto-generate tasks and set follow-up priorities.
          </DialogDescription>

          <div className="flex-1 overflow-y-auto px-6">
            <div className="space-y-6 py-4 pb-6">
              {/* Group 1: Contact Details */}
              <ContactDetailsSection
                contacts={contacts}
                onContactsChange={setContacts}
                onDuplicateFound={handleDuplicateFound}
                validationErrors={validationErrors}
                duplicateResults={duplicateResults}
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
              {remoteDuplicateResult?.matchedLeadId && (
                <div className="rounded-md border bg-muted/20 p-3 text-sm">
                  <p className="font-medium">Exists — Assigned to {remoteDuplicateResult.assignedTo || "an existing owner"}</p>
                  <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => setDuplicateActionOpen(true)}>
                    Log Activity / Collaboration
                  </Button>
                </div>
              )}

              <Separator />

              {/* Group 2: Site Details */}
              <SiteDetailsSection
                siteLocation={siteLocation}
                sitePhotoUrl={sitePhotoUrl}
                sitePlusCode={sitePlusCode}
                constructionStage={constructionStage}
                estimatedQuantity={estimatedQuantity}
                materialInterests={materialInterests}
                otherMaterial={otherMaterial}
                onSiteLocationChange={setSiteLocation}
                onSitePhotoChange={handleSitePhotoChange}
                onConstructionStageChange={setConstructionStage}
                onEstimatedQuantityChange={setEstimatedQuantity}
                onMaterialInterestsChange={setMaterialInterests}
                onOtherMaterialChange={setOtherMaterial}
                validationErrors={validationErrors}
              />

              <Separator />

              {/* Group 3: Source & Relationship */}
              <SourceRelationshipSection
                leadSource={leadSource}
                referredBy={referredBy}
                assignedTo={assignedTo}
                onSourceChange={setLeadSource}
                onReferredByChange={setReferredBy}
                onAssignedToChange={setAssignedTo}
                validationErrors={validationErrors}
              />

              <Separator />

              {/* Group 4: Action Trigger */}
              <ActionTriggerSection
                followUpPriority={followUpPriority}
                nextActionDate={nextActionDate}
                nextActionTime={nextActionTime}
                initialNote={initialNote}
                leadSource={leadSource}
                constructionStage={constructionStage}
                onFollowUpPriorityChange={setFollowUpPriority}
                onNextActionDateChange={setNextActionDate}
                onNextActionTimeChange={setNextActionTime}
                onInitialNoteChange={setInitialNote}
                reminderEnabled={reminderEnabled}
                reminderTime={reminderTime}
                onReminderEnabledChange={setReminderEnabled}
                onReminderTimeChange={setReminderTime}
                validationErrors={validationErrors}
              />
            </div>
          </div>

          <DialogFooter className="px-6 py-4 border-t shrink-0">
            <div className="flex items-center gap-2 text-xs text-muted-foreground mr-auto">
              <CheckCircle className="h-4 w-4" />
              <span>Status will be set to "New" automatically</span>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting || hasDuplicateBlocking || remoteDuplicateState === "checking" || remoteDuplicateState === "blocked" || remoteDuplicateState === "error"}
              className="min-w-[120px]"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Creating...
                </>
              ) : hasDuplicateBlocking ? (
                <>
                  <AlertTriangle className="mr-2 h-4 w-4" />
                  Duplicate Found
                </>
              ) : (
                "Create Lead"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      <DuplicateLeadActionDialog open={duplicateActionOpen} onOpenChange={setDuplicateActionOpen} match={remoteDuplicateResult} />
    </Dialog>
  );
}
