import React, { useRef, useState } from "react";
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
import { useActivityLog } from "@/hooks/useActivityLog";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { resolveSafeStaffName } from "@/lib/staffAttribution";
import { AttachmentEntityType } from "@/hooks/useEntityAttachments";
import {
  isRejectedAttachment,
  normalizeCanonicalMimeType,
  prepareAttachmentFile,
} from "@/lib/attachmentPreparation";

const ATTACHMENT_BUCKET = "crm-attachments";

/** The maximum size of one activity attachment (5 MiB). */
const ACTIVITY_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;

/** The canonical MIME types an activity attachment may use. */
const ACTIVITY_ATTACHMENT_ALLOWED_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
] as const;

/** The document/image extensions an activity attachment may use. */
const ACTIVITY_ATTACHMENT_ALLOWED_EXTENSIONS = [
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
] as const;

function buildActivityFilePath(entityType: AttachmentEntityType, entityId: string, file: File) {
  const safeName = (file.name.replace(/\s+/g, "-").replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 120)) || "file";
  return `${entityType}/${entityId}/${crypto.randomUUID()}-${safeName}`;
}

interface AddManualActivityDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  leadId?: string;
  customerId?: string;
  professionalId?: string;
}

export function AddManualActivityDialog({ open, onOpenChange, leadId, customerId, professionalId }: AddManualActivityDialogProps) {
  const entityId = leadId || customerId || professionalId || '';
  const [activityType, setActivityType] = useState<string>('');
  const [activityDate, setActivityDate] = useState<Date>(new Date());
  const [activityTime, setActivityTime] = useState<string>(
    format(new Date(), 'HH:mm')
  );
  const [description, setDescription] = useState<string>('');
  const [attachments, setAttachments] = useState<File[]>([]);
  const attachmentsRef = useRef<File[]>([]);
  const [isPreparingAttachments, setIsPreparingAttachments] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const { profile } = useAuth();
  
  const { toast } = useToast();
  const { createActivity } = useActivityLog(leadId, customerId, professionalId);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;

    setIsPreparingAttachments(true);
    try {
      const validFiles: File[] = [];
      for (const file of files) {
        const prepared = await prepareAttachmentFile(file, {
          allowedMimes: ACTIVITY_ATTACHMENT_ALLOWED_MIMES,
          allowedExtensions: ACTIVITY_ATTACHMENT_ALLOWED_EXTENSIONS,
          maxBytes: ACTIVITY_ATTACHMENT_MAX_BYTES,
          compressionPreset: "standard",
          verifyPdfMagicBytes: true,
        });
        if (isRejectedAttachment(prepared)) {
          toast({
            title: "File skipped",
            description: `${file.name}: ${prepared.message}`,
            variant: "destructive",
          });
          continue;
        }
        validFiles.push(prepared.file);
      }

      if (attachmentsRef.current.length + validFiles.length > 10) {
        toast({
          title: "Too many files",
          description: "Maximum 10 files allowed.",
          variant: "destructive",
        });
        return;
      }

      setAttachments((prev) => {
        const next = [...prev, ...validFiles];
        attachmentsRef.current = next;
        return next;
      });
    } catch (error) {
      toast({
        title: "File preparation failed",
        description: error instanceof Error ? error.message : "The selected files could not be prepared.",
        variant: "destructive",
      });
    } finally {
      setIsPreparingAttachments(false);
    }
  };

  const removeAttachment = (index: number) => {
    setAttachments((prev) => {
      const next = prev.filter((_, i) => i !== index);
      attachmentsRef.current = next;
      return next;
    });
  };

  const handleSubmit = async () => {
    // Validation
    if (!activityType) {
      toast({
        title: "Error",
        description: "Please select an activity type.",
        variant: "destructive",
      });
      return;
    }

    if (!description || description.trim().length < 10) {
      toast({
        title: "Error",
        description: "Description must be at least 10 characters.",
        variant: "destructive",
      });
      return;
    }

    // Check if date is not in the future
    const selectedDateTime = new Date(activityDate);
    const [hours, minutes] = activityTime.split(':');
    selectedDateTime.setHours(parseInt(hours), parseInt(minutes));
    
    if (selectedDateTime > new Date()) {
      toast({
        title: "Error",
        description: "Activity date/time cannot be in the future.",
        variant: "destructive",
      });
      return;
    }

    const uploadedBy = resolveSafeStaffName(profile?.full_name ?? null, profile?.full_name ?? null);
    if (attachmentsRef.current.length > 0 && !uploadedBy) {
      toast({
        title: "Upload failed",
        description: "Your staff profile needs a valid full name before files can be uploaded.",
        variant: "destructive",
      });
      return;
    }

    setIsSubmitting(true);

    try {
      const activityLabel = MANUAL_ACTIVITY_TYPES.find(t => t.value === activityType)?.label || activityType;
      const activityId = crypto.randomUUID();
      const entityType: AttachmentEntityType = leadId ? "lead" : customerId ? "customer" : "professional";
      const uploaded: { id: string; file_path: string; file_name: string; mime_type: string | null; file_size: number }[] = [];

      try {
        for (const file of attachmentsRef.current) {
          const filePath = buildActivityFilePath(entityType, entityId, file);
          const canonicalMime = normalizeCanonicalMimeType(file.type, file.name);
          const { error: uploadError } = await supabase.storage.from(ATTACHMENT_BUCKET).upload(filePath, file, {
            contentType: canonicalMime || undefined,
            upsert: false,
          });
          if (uploadError) throw uploadError;

          const { data: attachmentRow, error: attachmentError } = await supabase
            .from("entity_attachments")
            .insert({
              entity_type: entityType,
              entity_id: entityId,
              file_name: file.name,
              file_path: filePath,
              mime_type: canonicalMime || null,
              file_size: file.size,
              source_type: "activity",
              source_id: activityId,
              source_label: `Via activity: ${activityLabel}`,
              uploaded_by: uploadedBy as string,
              storage_missing: false,
            })
            .select("id, file_path, file_name, mime_type, file_size")
            .single();
          if (attachmentError) {
            await supabase.storage.from(ATTACHMENT_BUCKET).remove([filePath]);
            throw attachmentError;
          }
          uploaded.push(attachmentRow);
        }

        await createActivity({
          id: activityId,
        lead_id: leadId || null,
        customer_id: customerId || null,
        activity_type: activityType as any,
        activity_category: 'manual',
        title: activityLabel,
        description: description.trim(),
        metadata: {
          manual_entry: true,
        },
        attachments: uploaded,
        is_manual: true,
        activity_timestamp: selectedDateTime.toISOString(),
        ...(professionalId ? { related_entity_type: 'professional', related_entity_id: professionalId } : {})
        });
      } catch (error) {
        if (uploaded.length) {
          await Promise.all([
            supabase.storage.from(ATTACHMENT_BUCKET).remove(uploaded.map((file) => file.file_path)),
            supabase.from("entity_attachments").delete().in("id", uploaded.map((file) => file.id)),
          ]);
        }
        throw error;
      }

      toast({
        title: "Activity Added",
        description: "Manual activity entry has been recorded.",
      });

      // Reset form
      setActivityType('');
      setActivityDate(new Date());
      setActivityTime(format(new Date(), 'HH:mm'));
      setDescription('');
      attachmentsRef.current = [];
      setAttachments([]);
      onOpenChange(false);
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to add activity entry.",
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
                disabled={isPreparingAttachments || isSubmitting}
                onChange={(event) => {
                  void handleFileChange(event);
                }}
                className="hidden"
                accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png,.gif,.webp,.heic,.heif,image/heic,image/heif"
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
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={isSubmitting || isPreparingAttachments}>
            {isSubmitting ? "Adding..." : "Add Activity"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
