import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  CalendarDays,
  CheckCircle,
  ChevronDown,
  ChevronUp,
  Link as LinkIcon,
  LockKeyhole,
  UserRoundPlus,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import {
  formatConversionToastSummary,
  type ConversionOption,
  type ConversionFollowUpInput,
  type DuplicateCustomerMatch,
  type LeadConversionSource,
  getIstDateString,
  getIstOffsetDateString,
} from '@/lib/leadConversionPipeline';
import { useLeadConversion } from '@/hooks/useLeadConversion';
import { cn } from '@/lib/utils';

interface AddToCustomerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  leadData: {
    id: string;
    name: string;
    phone?: string;
    alternate_phone?: string;
    email?: string;
    address?: string;
    site_location?: string;
    firm_name?: string | null;
    company_name?: string | null;
    city?: string | null;
    assigned_to?: string;
    source?: string;
    lead_source?: string;
    notes?: string;
    site_plus_code?: string;
    additional_contacts?: unknown;
    material_interests?: string[] | null;
    referred_by?: unknown;
  };
  onConvert: (conversionData: any) => void;
}

type DuplicateChoice = 'link_existing' | 'create_new';

export function AddToCustomerDialog({
  open,
  onOpenChange,
  leadData,
}: AddToCustomerDialogProps) {
  const {
    checkDuplicate,
    convertLead,
    isConverting,
    defaultRemindersEnabled,
    activeStaffOptions,
    actorName,
    isActorReady,
  } = useLeadConversion();
  const { toast } = useToast();

  const [conversionOption, setConversionOption] = useState<ConversionOption>('convert_and_remove');
  const [existingCustomer, setExistingCustomer] = useState<DuplicateCustomerMatch | null>(null);
  const [dupChoice, setDupChoice] = useState<DuplicateChoice | null>(null);
  const [dupCheckDone, setDupCheckDone] = useState(false);
  const [dupCheckFailed, setDupCheckFailed] = useState(false);
  const [dupCheckRetryCount, setDupCheckRetryCount] = useState(0);
  const assigneeTouchedRef = useRef(false);
  const reminderTouchedRef = useRef(false);
  const [copyLeadFiles, setCopyLeadFiles] = useState(true);
  const [followUpExpanded, setFollowUpExpanded] = useState(false);
  const [followUpEnabled, setFollowUpEnabled] = useState(false);
  const [followUpTitle, setFollowUpTitle] = useState(`Collect feedback from ${leadData.name}`);
  const [followUpType, setFollowUpType] = useState('Feedback Collection');
  const [followUpPriority, setFollowUpPriority] = useState('Medium');
  const [followUpDueDate, setFollowUpDueDate] = useState(() => getIstOffsetDateString(7));
  const [followUpDueTime, setFollowUpDueTime] = useState('');
  const [followUpAssignedTo, setFollowUpAssignedTo] = useState(actorName);
  const [followUpDescription, setFollowUpDescription] = useState('');
  const [reminderEnabled, setReminderEnabled] = useState(defaultRemindersEnabled);

  useEffect(() => {
    if (!open) return;
    setConversionOption('convert_and_remove');
    setExistingCustomer(null);
    setDupChoice(null);
    setDupCheckDone(false);
    setDupCheckFailed(false);
    setCopyLeadFiles(true);
    setFollowUpExpanded(false);
    setFollowUpEnabled(false);
    setFollowUpTitle(`Collect feedback from ${leadData.name}`);
    setFollowUpType('Feedback Collection');
    setFollowUpPriority('Medium');
    setFollowUpDueDate(getIstOffsetDateString(7));
    setFollowUpDueTime('');
    setFollowUpAssignedTo('');
    setFollowUpDescription('');
    setReminderEnabled(defaultRemindersEnabled);
    assigneeTouchedRef.current = false;
    reminderTouchedRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, leadData.id]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setExistingCustomer(null);
    setDupCheckFailed(false);
    setDupCheckDone(false);
    void checkDuplicate(leadData.phone || '')
      .then((match) => {
        if (active) setExistingCustomer(match);
      })
      .catch((error) => {
        if (active) {
          setDupCheckFailed(true);
          toast({
            title: 'Duplicate check unavailable',
            description: error instanceof Error ? error.message : 'The customer phone lookup failed.',
            variant: 'destructive',
          });
        }
      })
      .finally(() => {
        if (active) setDupCheckDone(true);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, leadData.id, leadData.phone, checkDuplicate, dupCheckRetryCount]);

  useEffect(() => {
    if (!open || assigneeTouchedRef.current) return;
    const matchedStaff = activeStaffOptions.find(
      (member) =>
        member.id === leadData.assigned_to ||
        member.name === leadData.assigned_to ||
        member.email === leadData.assigned_to,
    );
    setFollowUpAssignedTo(matchedStaff?.name || actorName);
  }, [open, leadData.id, leadData.assigned_to, activeStaffOptions, actorName]);

  useEffect(() => {
    if (!open || reminderTouchedRef.current) return;
    setReminderEnabled(defaultRemindersEnabled);
  }, [open, leadData.id, defaultRemindersEnabled]);

  const handleConvert = async () => {
    if (!isActorReady) {
      toast({
        title: 'Staff profile is still loading',
        description: 'Please wait until your canonical staff name is available, then try again.',
        variant: 'destructive',
      });
      return;
    }
    if (!dupCheckDone) return;
    if (followUpEnabled && !followUpDueDate.trim()) {
      toast({
        title: 'Follow-up due date required',
        description: 'Please select a valid due date for the follow-up task.',
        variant: 'destructive',
      });
      return;
    }
    if (existingCustomer && !dupChoice) {
      toast({
        title: 'Choose how to handle the duplicate',
        description: 'Link the existing customer or explicitly create a new customer record.',
        variant: 'destructive',
      });
      return;
    }

    const followUp: ConversionFollowUpInput = {
      enabled: followUpEnabled,
      title: followUpTitle,
      type: followUpType,
      priority: followUpPriority,
      dueDate: followUpDueDate,
      dueTime: followUpDueTime || null,
      assignedTo: followUpAssignedTo,
      description: followUpDescription,
      reminderEnabled,
    };

    try {
      const result = await convertLead({
        lead: {
          id: leadData.id,
          name: leadData.name,
          phone: leadData.phone || '',
          alternate_phone: leadData.alternate_phone,
          email: leadData.email,
          address: leadData.address,
          site_location: leadData.site_location,
          firm_name: leadData.firm_name,
          company_name: leadData.company_name,
          city: leadData.city,
          site_plus_code: leadData.site_plus_code,
          notes: leadData.notes,
          additional_contacts: leadData.additional_contacts,
          material_interests: leadData.material_interests,
          referred_by: leadData.referred_by,
          source: leadData.source,
          lead_source: leadData.lead_source,
          assigned_to: leadData.assigned_to,
        } satisfies LeadConversionSource,
        conversionOption,
        duplicateResolution: dupChoice || 'create_new',
        existingCustomerId: dupChoice === 'link_existing' ? existingCustomer?.id : null,
        existingCustomerName: dupChoice === 'link_existing' ? existingCustomer?.name : null,
        copyLeadFiles,
        followUp,
      });

      const completionMessages = [
        ...result.warnings,
        ...result.extensionErrors.map((failure) => `Extension ${failure.name} failed: ${failure.message}`),
      ];
      const warningText = completionMessages.length > 0
        ? ` ${completionMessages.join(' ')}`
        : '';
      toast({
        title: result.wasLinkedExisting ? 'Lead linked to customer' : 'Lead converted successfully',
        description: `${formatConversionToastSummary(result)}${warningText}`,
      });
      onOpenChange(false);
    } catch (error) {
      toast({
        title: 'Conversion failed',
        description: error instanceof Error ? error.message : 'The lead could not be converted. Please try again.',
        variant: 'destructive',
      });
    }
  };

  const duplicateNeedsChoice = existingCustomer !== null && dupChoice === null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[620px] max-h-[90vh] overflow-y-auto z-[100]" overlayClassName="z-[100]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowRightLeft className="h-5 w-5" />
            Convert Lead to Customer
          </DialogTitle>
          <DialogDescription>
            Converting lead #{leadData.id.slice(0, 8)} — {leadData.name}. The lead-to-customer link is saved before any secure attachment import begins.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-2">
          {existingCustomer && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-4">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-amber-900">Existing customer found</p>
                  <p className="mt-1 text-sm text-amber-800">
                    {existingCustomer.name} ({existingCustomer.phone}) already uses this phone number.
                  </p>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={dupChoice === 'link_existing' ? 'default' : 'outline'}
                  onClick={() => setDupChoice('link_existing')}
                >
                  <LinkIcon className="mr-2 h-4 w-4" />
                  Link to Existing Customer
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={dupChoice === 'create_new' ? 'default' : 'outline'}
                  onClick={() => setDupChoice('create_new')}
                >
                  <UserRoundPlus className="mr-2 h-4 w-4" />
                  Create New Anyway
                </Button>
              </div>
            </div>
          )}
          {!dupCheckDone && (
            <p className="text-sm text-muted-foreground">Checking the live customer database for a matching phone number…</p>
          )}
          {dupCheckFailed && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-4">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-amber-900">Couldn't check for duplicates.</p>
                  <p className="mt-1 text-sm text-amber-800">
                    Conversion stays blocked until the duplicate check succeeds, so a duplicate customer record cannot be created by accident.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-3"
                    onClick={() => {
                      setDupCheckFailed(false);
                      setDupCheckDone(false);
                      setDupCheckRetryCount((count) => count + 1);
                    }}
                  >
                    Retry
                  </Button>
                </div>
              </div>
            </div>
          )}
          {!isActorReady && (
            <p className="text-sm text-muted-foreground">Loading your staff profile. Conversion will be available when your full name is ready.</p>
          )}

          <section className="space-y-3">
            <div>
              <h3 className="text-sm font-semibold">Conversion Mode</h3>
              <p className="text-xs text-muted-foreground">Choose whether the source lead remains visible after conversion.</p>
            </div>
            <RadioGroup
              value={conversionOption}
              onValueChange={(value) => setConversionOption(value as ConversionOption)}
              className="space-y-3"
            >
              <label
                htmlFor="convert_remove"
                className={cn(
                  'flex cursor-pointer items-start gap-3 rounded-lg border-2 p-4 transition-colors',
                  conversionOption === 'convert_and_remove' ? 'border-primary bg-primary/5' : 'border-border',
                )}
              >
                <RadioGroupItem value="convert_and_remove" id="convert_remove" className="mt-1" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">Convert & Remove from Leads</span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    Mark the lead as converted, set its status to Won, and move it out of the active Leads list.
                  </span>
                </span>
              </label>
              <label
                htmlFor="convert_keep"
                className={cn(
                  'flex cursor-pointer items-start gap-3 rounded-lg border-2 p-4 transition-colors',
                  conversionOption === 'convert_and_keep' ? 'border-primary bg-primary/5' : 'border-border',
                )}
              >
                <RadioGroupItem value="convert_and_keep" id="convert_keep" className="mt-1" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">Convert & Keep in Leads</span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    Create or link the customer while keeping the lead active and changing only its customer link and updated-by attribution.
                  </span>
                </span>
              </label>
            </RadioGroup>
          </section>

          <section className="rounded-lg border p-4">
            <div className="flex items-start gap-3">
              <Checkbox
                id="copy-lead-files"
                checked={copyLeadFiles}
                onCheckedChange={(checked) => setCopyLeadFiles(checked === true)}
                className="mt-0.5"
              />
              <div className="min-w-0">
                <Label htmlFor="copy-lead-files" className="cursor-pointer text-sm font-semibold">
                  Copy & encrypt lead files to customer
                </Label>
                <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <LockKeyhole className="h-3.5 w-3.5" />
                  Files are copied into Customer Secure Attachments; originals stay on the lead.
                </p>
              </div>
            </div>
          </section>

          <section className="rounded-lg border">
            <button
              type="button"
              onClick={() => setFollowUpExpanded((value) => !value)}
              aria-expanded={followUpExpanded}
              className="flex w-full items-center justify-between gap-3 p-4 text-left"
            >
              <span>
                <span className="block text-sm font-semibold">Create Follow-up Task</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  Optionally schedule a task for the new or linked customer.
                </span>
              </span>
              {followUpExpanded
                ? <ChevronUp className="h-4 w-4 shrink-0" />
                : <ChevronDown className="h-4 w-4 shrink-0" />}
            </button>
            {followUpExpanded && (
              <div className="space-y-4 border-t p-4">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="create-follow-up"
                    checked={followUpEnabled}
                    onCheckedChange={(checked) => setFollowUpEnabled(checked === true)}
                  />
                  <Label htmlFor="create-follow-up" className="text-sm font-medium">
                    Create this follow-up task
                  </Label>
                </div>
                {followUpEnabled && (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2 sm:col-span-2">
                      <Label htmlFor="follow-up-title">Task Title</Label>
                      <input
                        id="follow-up-title"
                        value={followUpTitle}
                        onChange={(event) => setFollowUpTitle(event.target.value)}
                        className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="follow-up-type">Task Type</Label>
                      <Select value={followUpType} onValueChange={setFollowUpType}>
                        <SelectTrigger id="follow-up-type">
                          <SelectValue placeholder="Select task type" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="Feedback Collection">Feedback Collection</SelectItem>
                          <SelectItem value="Follow-up Call">Follow-up Call</SelectItem>
                          <SelectItem value="Follow-up Meeting">Follow-up Meeting</SelectItem>
                          <SelectItem value="Site Visit">Site Visit</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="follow-up-priority">Priority</Label>
                      <Select value={followUpPriority} onValueChange={setFollowUpPriority}>
                        <SelectTrigger id="follow-up-priority">
                          <SelectValue placeholder="Select priority" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="Low">Low</SelectItem>
                          <SelectItem value="Medium">Medium</SelectItem>
                          <SelectItem value="High">High</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="follow-up-date">Due Date</Label>
                      <div className="relative">
                        <CalendarDays className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                        <input
                          id="follow-up-date"
                          type="date"
                          min={getIstDateString()}
                          value={followUpDueDate}
                          onChange={(event) => setFollowUpDueDate(event.target.value)}
                          className="h-10 w-full rounded-md border border-input bg-background pl-9 pr-3 text-sm"
                        />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="follow-up-time">Due Time (Optional)</Label>
                      <input
                        id="follow-up-time"
                        type="time"
                        value={followUpDueTime}
                        onChange={(event) => setFollowUpDueTime(event.target.value)}
                        className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                      />
                    </div>
                    <div className="space-y-2 sm:col-span-2">
                      <Label htmlFor="follow-up-assignee">Assigned To</Label>
                      <Select
                        value={followUpAssignedTo}
                        onValueChange={(value) => {
                          assigneeTouchedRef.current = true;
                          setFollowUpAssignedTo(value);
                        }}
                      >
                        <SelectTrigger id="follow-up-assignee">
                          <SelectValue placeholder="Select team member" />
                        </SelectTrigger>
                        <SelectContent>
                          {activeStaffOptions.map((member) => (
                            <SelectItem key={member.id} value={member.name}>{member.label}</SelectItem>
                          ))}
                          {actorName && !activeStaffOptions.some((member) => member.name === actorName) && (
                            <SelectItem value={actorName}>{actorName} (current user)</SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2 sm:col-span-2">
                      <Label htmlFor="follow-up-description">Description (Optional)</Label>
                      <Textarea
                        id="follow-up-description"
                        value={followUpDescription}
                        onChange={(event) => setFollowUpDescription(event.target.value)}
                        rows={2}
                        placeholder="Add context for the person completing this task."
                      />
                    </div>
                    <div className="flex items-start gap-2 rounded-md bg-muted/50 p-3 sm:col-span-2">
                      <Checkbox
                        id="follow-up-reminder"
                        checked={reminderEnabled}
                        onCheckedChange={(checked) => {
                          reminderTouchedRef.current = true;
                          setReminderEnabled(checked === true);
                        }}
                      />
                      <div>
                        <Label htmlFor="follow-up-reminder" className="cursor-pointer text-sm font-medium">
                          CRM Reminder
                        </Label>
                        <p className="text-xs text-muted-foreground">
                          Starts {defaultRemindersEnabled ? 'enabled' : 'disabled'} from the system default. The task reminder trigger manages reminder rows.
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          <div className="flex items-start gap-2 rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
            <CheckCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {conversionOption === 'convert_and_keep'
                ? 'Existing lead tasks remain active on this lead.'
                : 'Existing lead tasks will be relinked to the customer and open sales tasks routed automatically.'}
            </span>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isConverting}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void handleConvert()}
            disabled={isConverting || !isActorReady || !dupCheckDone || dupCheckFailed || duplicateNeedsChoice}
          >
            {isConverting ? 'Converting…' : existingCustomer && dupChoice === 'link_existing' ? 'Link & Convert' : 'Convert to Customer'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
