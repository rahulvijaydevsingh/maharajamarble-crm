import React, { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useToast } from "@/hooks/use-toast";
import { format } from "date-fns";
import { Calendar as CalendarIcon, Clock, Paperclip, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { MANUAL_ACTIVITY_TYPES } from "@/constants/activityLogConstants";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { submitManualActivity, validateManualActivityInput } from "@/lib/manualActivityService";
import { buildCrossOwnerAttachmentPath, logCrossOwnerLeadActivity, type CrossOwnerActivityAttachment } from "@/lib/leadCollaboration";
import { supabase } from "@/integrations/supabase/client";
import { createAttemptKey, flushQueuedLeadActionAttempts, recordLeadActionAttempt, sanitizeAttemptError, type LeadAttemptEntrySource, type LeadAttemptOutcome } from "@/lib/leadActionAttempts";

interface AddManualActivityDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  leadId?: string;
  customerId?: string;
  professionalId?: string;
  blindDrop?: boolean;
  collaborationStatus?: import("@/lib/leadCollaboration").CollaborationStatus | null;
  entrySource?: LeadAttemptEntrySource;
  onLogged?: () => void;
}

export function AddManualActivityDialog({ open, onOpenChange, leadId, customerId, professionalId, blindDrop = false, collaborationStatus = null, entrySource = "desktop_activity", onLogged }: AddManualActivityDialogProps) {
  const entityId = leadId || customerId || professionalId || '';
  const [activityType, setActivityType] = useState<string>('');
  const [activityDate, setActivityDate] = useState<Date>(new Date());
  const [activityTime, setActivityTime] = useState<string>(
    format(new Date(), 'HH:mm')
  );
  const [description, setDescription] = useState<string>('');
  const [attachments, setAttachments] = useState<File[]>([]);
  const attachmentsRef = useRef<File[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [requestCollaboration, setRequestCollaboration] = useState(false);
  const [requestMessage, setRequestMessage] = useState("");

  const { user, profile } = useAuth();

  const { toast } = useToast();

  useEffect(() => {
    if (!user?.id || typeof window === "undefined") return;
    const flushQueue = () => {
      if (typeof navigator === "undefined" || navigator.onLine) {
        void flushQueuedLeadActionAttempts(user.id);
      }
    };
    flushQueue();
    window.addEventListener("online", flushQueue);
    return () => window.removeEventListener("online", flushQueue);
  }, [user?.id]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;

    if (attachmentsRef.current.length + files.length > 10) {
      toast({
        title: "Too many files",
        description: "Maximum 10 files allowed.",
        variant: "destructive",
      });
      return;
    }

    const next = [...attachmentsRef.current, ...files];
    attachmentsRef.current = next;
    setAttachments(next);
  };

  const removeAttachment = (index: number) => {
    setAttachments((prev) => {
      const next = prev.filter((_, i) => i !== index);
      attachmentsRef.current = next;
      return next;
    });
  };

  const handleSubmit = async () => {
    const selectedDateTime = new Date(activityDate);
    const [hours, minutes] = activityTime.split(':');
    selectedDateTime.setHours(parseInt(hours, 10), parseInt(minutes, 10), 0, 0);
    const entityType = leadId ? "lead" : customerId ? "customer" : "professional";
    const attemptKey = entityType === "lead" && user?.id ? createAttemptKey() : null;
    const recordAttempt = (
      outcome: LeadAttemptOutcome,
      details: { activityId?: string | null; failureCode?: string | null; failureMessage?: string | null } = {},
    ) => {
      if (!attemptKey || entityType !== "lead" || !user?.id) return;
      void recordLeadActionAttempt({
        userId: user.id,
        leadId: entityId,
        attemptKey,
        attemptType: "manual_activity",
        entrySource,
        outcome,
        activityType,
        blindDrop,
        clientTimestamp: Number.isFinite(selectedDateTime.getTime()) ? selectedDateTime.toISOString() : new Date().toISOString(),
        ...details,
      });
    };

    const validation = validateManualActivityInput({
      activityType,
      description,
      activityTimestamp: selectedDateTime.toISOString(),
      attachments,
    });
    if (!validation.valid) {
      recordAttempt("submit_failed", sanitizeAttemptError(new Error(validation.message || "Activity details are invalid.")));
      toast({
        title: "Cannot add activity",
        description: validation.message || "Check the activity details and try again.",
        variant: "destructive",
      });
      return;
    }

    setIsSubmitting(true);
    try {
      let activityId: string | null = null;
      const activityLabel = MANUAL_ACTIVITY_TYPES.find((type) => type.value === activityType)?.label || activityType;
      if (blindDrop) {
        if (!leadId || !user?.id) throw new Error("Sign in with an active staff profile before logging activity on this lead.");
        const uploaded: CrossOwnerActivityAttachment[] = [];
        try {
          for (const file of attachments) {
            const safeName = `${crypto.randomUUID()}-${file.name.replace(/[^A-Za-z0-9._-]/g, "_")}`;
            const filePath = buildCrossOwnerAttachmentPath(leadId, user.id, safeName);
            const { error: uploadError } = await supabase.storage.from("crm-attachments").upload(filePath, file, { upsert: false, contentType: file.type || "application/octet-stream" });
            if (uploadError) throw uploadError;
            uploaded.push({ id: crypto.randomUUID(), file_path: filePath, file_name: file.name, mime_type: file.type || "application/octet-stream", file_size: file.size });
          }
          const blindResult = await logCrossOwnerLeadActivity({
            leadId,
            activityType: activityType as "phone_call" | "meeting" | "site_visit" | "email_sent" | "custom_note" | "showroom_visit",
            title: activityLabel,
            description: description.trim(),
            metadata: { manual_entry: true, cross_owner_drop: true, activity_timestamp: selectedDateTime.toISOString() },
            attachments: uploaded,
            requestCollab: requestCollaboration,
            requestMessage: requestCollaboration ? requestMessage.trim() || null : null,
            activityTimestamp: selectedDateTime.toISOString(),
          });
          activityId = blindResult.activityId;
        } catch (error) {
          if (uploaded.length) await supabase.storage.from("crm-attachments").remove(uploaded.map((attachment) => attachment.file_path));
          throw error;
        }
      } else {
        const manualActivity = await submitManualActivity({
        entityType,
        entityId,
        entityName: "",
        activityType,
        description: description.trim(),
        activityTimestamp: selectedDateTime.toISOString(),
        attachments,
        userId: user?.id ?? null,
        userEmail: user?.email ?? null,
        profileFullName: profile?.full_name ?? null,
        metadata: { manual_entry: true },
        // The desktop may file a site visit without a live GPS audit; the row
        // is tagged `visit_source: 'desktop_manual'` so the timeline never
        // presents it as an audited visit.
        allowUnverifiedSiteVisit: activityType === "site_visit",
        });
        activityId = typeof manualActivity?.id === "string" ? manualActivity.id : null;
      }
      recordAttempt("succeeded", { activityId });

      toast({
        title: "Activity Added",
        description: "Manual activity entry has been recorded.",
      });
      setActivityType('');
      setActivityDate(new Date());
      setActivityTime(format(new Date(), 'HH:mm'));
      setDescription('');
      attachmentsRef.current = [];
      setAttachments([]);
      setRequestCollaboration(false);
      setRequestMessage("");
      onLogged?.();
      onOpenChange(false);
    } catch (error) {
      recordAttempt("submit_failed", sanitizeAttemptError(error));
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to add activity entry.",
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px] z-[120]">
        <DialogHeader>
          <DialogTitle>Add Activity Entry</DialogTitle>
          <DialogDescription>
            Record a manual activity for this lead.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-4">
          {/* Activity Type */}
          <div className="space-y-2">
            <Label>Activity Type *</Label>
            <Select value={activityType} onValueChange={setActivityType}>
              <SelectTrigger>
                <SelectValue placeholder="Select activity type..." />
              </SelectTrigger>
              <SelectContent>
                {MANUAL_ACTIVITY_TYPES.map((type) => {
                  const Icon = type.icon;
                  return (
                    <SelectItem key={type.value} value={type.value}>
                      <div className="flex items-center gap-2">
                        <Icon className="h-4 w-4" />
                        {type.label}
                      </div>
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>

          {/* Date & Time */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Date *</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={cn(
                      "w-full justify-start text-left font-normal",
                      !activityDate && "text-muted-foreground"
                    )}
                  >
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {activityDate ? format(activityDate, "PPP") : "Select date"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={activityDate}
                    onSelect={(date) => date && setActivityDate(date)}
                    disabled={(date) => date > new Date()}
                    initialFocus
                    className="pointer-events-auto"
                  />
                </PopoverContent>
              </Popover>
            </div>
            <div className="space-y-2">
              <Label>Time *</Label>
              <div className="relative">
                <Clock className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  type="time"
                  value={activityTime}
                  onChange={(e) => setActivityTime(e.target.value)}
                  className="pl-10"
                />
              </div>
            </div>
          </div>

          {/* Description */}
          <div className="space-y-2">
            <Label>Description/Notes *</Label>
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Enter activity details (minimum 10 characters)..."
              rows={4}
            />
            <p className="text-xs text-muted-foreground">
              {description.length} / 10 minimum characters
            </p>
          </div>

          {/* Attachments */}
          <div className="space-y-2">
            <Label>Related Documents/Attachments</Label>
            <div className="border-2 border-dashed rounded-lg p-4 text-center">
              <input
                type="file"
                id="file-upload"
                multiple
                disabled={isSubmitting}
                onChange={(event) => {
                  void handleFileChange(event);
                }}
                className="hidden"
                accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,application/pdf,image/*"
              />
              <label
                htmlFor="file-upload"
                className="cursor-pointer flex flex-col items-center gap-2"
              >
                <Paperclip className="h-8 w-8 text-muted-foreground" />
                <span className="text-sm text-muted-foreground">
                  Drag & drop files or click to browse
                </span>
                <span className="text-xs text-muted-foreground">
                  Max 10 files, 5MB each
                </span>
              </label>
            </div>

            {attachments.length > 0 && (
              <div className="space-y-2 mt-2">
                <Label className="text-sm">Uploaded Files:</Label>
                {attachments.map((file, index) => (
                  <div
                    key={index}
                    className="flex items-center justify-between bg-muted/50 rounded px-3 py-2"
                  >
                    <span className="text-sm truncate flex-1">
                      {file.name} ({(file.size / 1024).toFixed(1)} KB)
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      onClick={() => removeAttachment(index)}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
          {blindDrop && collaborationStatus !== "pending" && collaborationStatus !== "denied_cooldown" && <div className="space-y-2 rounded-md border p-3">
            <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={requestCollaboration} onChange={(event) => setRequestCollaboration(event.target.checked)} />Also request collaboration</label>
            {requestCollaboration && <Textarea value={requestMessage} onChange={(event) => setRequestMessage(event.target.value)} placeholder="Optional message to the lead owner" rows={2} />}
          </div>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={isSubmitting}>
            {isSubmitting ? "Adding..." : "Add Activity"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
