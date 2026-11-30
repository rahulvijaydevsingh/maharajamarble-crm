import React, { useState, useEffect } from "react";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useToast } from "@/hooks/use-toast";
import { useActiveStaff } from "@/hooks/useActiveStaff";
import { useControlPanelSettings } from "@/hooks/useControlPanelSettings";
import { format } from "date-fns";
import { Calendar as CalendarIcon, CheckCircle, ArrowRightLeft, Link as LinkIcon, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useCustomers } from "@/hooks/useCustomers";
import { useLogActivity } from "@/hooks/useActivityLog";
import { logToStaffActivity } from "@/lib/staffActivityLogger";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { extractReferredBy } from "@/lib/referredBy";
import { importLeadFiles } from "@/lib/customerAttachmentsApi";
import { resolveToFullName } from "@/lib/staffIdentity";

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
    assigned_to?: string;
    source?: string;
    notes?: string;
    site_plus_code?: string;
    additional_contacts?: unknown;
    referred_by?: unknown;
  };
  onConvert: (conversionData: any) => void;
}

type ConversionOption = 'convert_and_remove' | 'convert_and_keep';

/**
 * W5 (NEW-14): match a raw source value against the active Control Panel
 * options by value OR label (case-insensitively) so display labels such as
 * "Field Visit" / "Walk-in" map onto the canonical option value
 * ("field_visit" / "walk_in") instead of creating vocabulary splits.
 * Returns null when the raw value matches nothing (caller applies fallback).
 */
function normalizeSourceAgainstOptions(
  raw: string | null | undefined,
  options: Array<{ value: string; label: string }>,
): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  const byValue = options.find(
    (option) => option.value.trim().toLowerCase() === lower,
  );
  if (byValue) return byValue.value;

  const byLabel = options.find(
    (option) => option.label.trim().toLowerCase() === lower,
  );
  if (byLabel) return byLabel.value;

  return null;
}

export function AddToCustomerDialog({ open, onOpenChange, leadData }: AddToCustomerDialogProps) {
  const { staffMembers } = useActiveStaff();
  const { getFieldOptions } = useControlPanelSettings();
  const [step, setStep] = useState(1); // 1: Conversion Options, 2: Feedback Reminder Setup
  const [conversionOption, setConversionOption] = useState<ConversionOption>('convert_and_remove');
  const [dupCheckDone, setDupCheckDone] = useState(false);
  const [existingCustomer, setExistingCustomer] = useState<{
    id: string;
    name: string;
    phone: string;
  } | null>(null);
  const [dupChoice, setDupChoice] = useState<'link' | 'create_new' | null>(null);

  const [reminderData, setReminderData] = useState({
    reminderDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    reminderTypes: {
      email: true,
      task: true,
      sms: false
    },
    assignedTo: leadData.assigned_to || "",
    notes: ""
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  
  const { toast } = useToast();
  const { addCustomer } = useCustomers();
  const { logActivity } = useLogActivity();
  const { user } = useAuth();

  useEffect(() => {
    if (!open) {
      // reset on close
      setDupCheckDone(false);
      setExistingCustomer(null);
      setDupChoice(null);
      setStep(1);
      setConversionOption('convert_and_remove');
      return;
    }
    const phone = leadData.phone?.replace(/\D/g, '');
    if (!phone || phone.length < 10) { setDupCheckDone(true); return; }

    (async () => {
      try {
        const { data } = await supabase
          .from('customers')
          .select('id, name, phone')
          .ilike('phone', `%${phone.slice(-10)}`)
          .limit(1)
          .single();
        if (data) setExistingCustomer(data);
      } catch {
        // non-blocking: if check fails, proceed normally
      } finally {
        setDupCheckDone(true);
      }
    })();
  }, [open, leadData.phone]);

  const handleConfirmConversion = () => {
    setStep(2);
  };

  const performConversion = async (withReminder: boolean) => {
    setIsSubmitting(true);
    
    try {
      // --- DEDUP: link to existing customer instead of creating new ---
      let resolvedCustomerId: string;

      if (existingCustomer && dupChoice === 'link') {
        resolvedCustomerId = existingCustomer.id;

        // Update lead based on conversion option
        if (conversionOption === 'convert_and_remove') {
          // Mark lead as converted and archived
          await supabase
            .from('leads')
            .update({
              is_converted: true,
              converted_at: new Date().toISOString(),
              converted_to_customer_id: existingCustomer.id,
              status: 'won',
            })
            .eq('id', leadData.id);

          await logActivity({
            lead_id: leadData.id,
            customer_id: existingCustomer.id,
            activity_type: 'lead_converted',
            activity_category: 'conversion',
            title: 'Lead Linked to Existing Customer',
            description: `Lead #${leadData.id.slice(0, 8)} - ${leadData.name} linked to existing customer record ${existingCustomer.id.slice(0, 8)} instead of creating a duplicate.`,
            metadata: {
              customer_id: existingCustomer.id,
              conversion_type: 'link_to_existing',
            },
          });
        } else {
          // Keep lead active but link to customer
          await supabase
            .from('leads')
            .update({
              converted_to_customer_id: existingCustomer.id,
            })
            .eq('id', leadData.id);

          await logActivity({
            lead_id: leadData.id,
            customer_id: existingCustomer.id,
            activity_type: 'lead_converted',
            activity_category: 'conversion',
            title: 'Lead Linked to Existing Customer',
            description: `Lead linked to existing customer record. Lead remains active.`,
            metadata: {
              customer_id: existingCustomer.id,
              conversion_type: 'link_to_existing',
            },
          });
        }

        // --- FIX 3: Log activity on the customer side ---
        await logActivity({
          customer_id: existingCustomer.id,
          lead_id: leadData.id,
          activity_type: 'lead_converted',
          activity_category: 'conversion',
          title: 'Lead Linked to This Customer',
          description: `Lead #${leadData.id.slice(0, 8)} - ${leadData.name} was linked to this customer record on conversion.`,
          metadata: {
            lead_id: leadData.id,
            conversion_type: 'link_to_existing',
          },
        });
      } else {
        // Normal path: create new customer
        const referredByValue = extractReferredBy(leadData.referred_by);

        // W4 (NEW-14): canonicalize the customer's assigned_to per
        // INVARIANT-04 — emails/UUIDs become the staff full_name, and blank
        // or sentinel ('System') values store "Unassigned" instead of
        // perpetuating drift.
        const rawLeadAssignedTo = (leadData.assigned_to ?? "").trim();
        const attributionInput = /^(system|unassigned)?$/i.test(rawLeadAssignedTo)
          ? ""
          : rawLeadAssignedTo;
        const resolvedAssignedTo = resolveToFullName(
          attributionInput,
          staffMembers,
          "Unassigned",
        );

        // W5 (NEW-14): normalize the carried-over source against the active
        // Control Panel source options (value or label, case-insensitive)
        // before falling back to the lead's raw source / lead_conversion.
        const normalizedSource = normalizeSourceAgainstOptions(
          leadData.source,
          getFieldOptions("leads", "source"),
        );

        // Normal path: create new customer
        const customerData = {
          name: leadData.name,
          phone: leadData.phone || '',
          alternate_phone: leadData.alternate_phone || null,
          email: leadData.email || null,
          address: leadData.address || null,
          assigned_to: resolvedAssignedTo,
          source: normalizedSource || leadData.source || 'lead_conversion',
          notes: leadData.notes || null,
          site_plus_code: leadData.site_plus_code || null,
          additional_contacts: Array.isArray(leadData.additional_contacts)
            ? leadData.additional_contacts
            : [],
          referred_by: referredByValue.name,
          referred_by_professional_id: referredByValue.id,
          created_from_lead_id: leadData.id,
          status: 'active',
          customer_type: 'individual',
          priority: 3,
        };

        const newCustomer = await addCustomer(customerData);

        if (!newCustomer) {
          throw new Error('Failed to create customer');
        }

        resolvedCustomerId = newCustomer.id;

        // Update lead based on conversion option
        if (conversionOption === 'convert_and_remove') {
          // Mark lead as converted and archived
          await supabase
            .from('leads')
            .update({
              is_converted: true,
              converted_at: new Date().toISOString(),
              converted_to_customer_id: resolvedCustomerId,
              status: 'won',
            })
            .eq('id', leadData.id);

          // Log activity in lead
          await logActivity({
            lead_id: leadData.id,
            activity_type: 'lead_converted',
            activity_category: 'conversion',
            title: 'Lead Converted to Customer',
            description: `Lead #${leadData.id.slice(0, 8)} - ${leadData.name} converted to customer by user. Lead data transferred successfully.`,
            metadata: {
              customer_id: resolvedCustomerId,
              conversion_type: 'convert_and_remove',
            },
          });
        } else {
          // Keep lead active but link to customer
          await supabase
            .from('leads')
            .update({
              converted_to_customer_id: resolvedCustomerId,
            })
            .eq('id', leadData.id);

          // Log activity in lead
          await logActivity({
            lead_id: leadData.id,
            activity_type: 'customer_created',
            activity_category: 'conversion',
            title: 'Customer Created from Lead',
            description: `Customer record created from lead. Lead remains active.`,
            metadata: {
              customer_id: resolvedCustomerId,
              conversion_type: 'convert_and_keep',
            },
          });
        }

        // Log activity in customer record
        await logActivity({
          customer_id: resolvedCustomerId,
          activity_type: 'customer_created',
          activity_category: 'system',
          title: 'Customer Created from Lead',
          description: `Created from lead #${leadData.id.slice(0, 8)} - ${leadData.name}`,
          metadata: {
            lead_id: leadData.id,
            conversion_type: conversionOption,
          },
        });
      }

      // Log to staff_activity_log for performance metrics
      if (user) {
        await logToStaffActivity(
          'convert_lead',
          user.email || '',
          user.id,
          `Converted lead: ${leadData.name}`,
          'lead',
          leadData.id,
          { lead_name: leadData.name, customer_id: resolvedCustomerId, converted_at: new Date().toISOString() }
        );
      }

      // --- TASK RELINKING (dual sweep) + INTENT-BASED ROUTING ---
      try {
        const SALES_TASK_TYPES = [
          'Follow-up Call',
          'Follow-up Meeting',
          'Site Visit',
          'Quotation Preparation',
          'Sample Delivery',
          'KIT Call',
          'KIT WhatsApp',
          'KIT Visit',
          'KIT Email',
          'KIT Meeting',
        ];
        const FEEDBACK_TASK_TYPES = ['Feedback Collection'];

        // Sweep 1: tasks linked only via lead_id (no related_entity_id set)
        const { data: sweep1 } = await supabase
          .from('tasks')
          .update({ related_entity_type: 'customer', related_entity_id: resolvedCustomerId })
          .eq('lead_id', leadData.id)
          .is('related_entity_id', null)
          .select('id, type, status');

        // Sweep 2: tasks linked via related_entity_id = lead (automation-created tasks)
        const { data: sweep2 } = await supabase
          .from('tasks')
          .update({ related_entity_type: 'customer', related_entity_id: resolvedCustomerId })
          .eq('related_entity_type', 'lead')
          .eq('related_entity_id', leadData.id)
          .select('id, type, status');

        // Combine and deduplicate by id
        const seenIds = new Set<string>();
        const allRelinkedTasks = [...(sweep1 || []), ...(sweep2 || [])].filter(t => {
          if (seenIds.has(t.id)) return false;
          seenIds.add(t.id);
          return true;
        });

        // Log the relink
        if (allRelinkedTasks.length > 0) {
          await logActivity({
            lead_id: leadData.id,
            customer_id: resolvedCustomerId,
            activity_type: 'task_updated',
            activity_category: 'task',
            title: 'Tasks Linked to Customer',
            description: `Linked ${allRelinkedTasks.length} task(s) from lead to customer on conversion.`,
            metadata: { task_ids: allRelinkedTasks.map(t => t.id) },
          });
        }

        // Intent-based routing: classify and update each open task
        for (const task of allRelinkedTasks) {
          const isOpen = !['Completed', 'Cancelled'].includes(task.status);
          if (!isOpen) continue;

          if (FEEDBACK_TASK_TYPES.includes(task.type)) {
            // Keep as-is: feedback tasks survive conversion
            continue;
          }

          if (SALES_TASK_TYPES.includes(task.type)) {
            const newStatus = task.status === 'Overdue' ? 'Cancelled' : 'Completed';
            const note = task.status === 'Overdue'
              ? 'Auto-cancelled: sales task superseded by lead conversion'
              : 'Auto-completed: lead converted to customer';

            await supabase.from('tasks').update({
              status: newStatus,
              ...(newStatus === 'Completed' ? { completed_at: new Date().toISOString() } : {}),
            }).eq('id', task.id);

            await logActivity({
              activity_type: 'task_updated',
              activity_category: 'automation',
              title: note,
              related_entity_type: 'task',
              related_entity_id: task.id,
              lead_id: leadData.id,
              customer_id: resolvedCustomerId,
            });
          }
          // 'Other' and unknown types: no status change (conservative)
        }

        // Follow-up date sync: set customer.next_follow_up to earliest open task
        const { data: openTasks } = await supabase
          .from('tasks')
          .select('due_date')
          .eq('related_entity_type', 'customer')
          .eq('related_entity_id', resolvedCustomerId)
          .in('status', ['Pending', 'In Progress'])
          .not('due_date', 'is', null)
          .order('due_date', { ascending: true })
          .limit(1);

        await supabase
          .from('customers')
          .update({ next_follow_up: openTasks?.[0]?.due_date ?? null })
          .eq('id', resolvedCustomerId);

      } catch (e) {
        console.error('[conversion] task routing failed:', e);
        // Non-blocking: conversion itself succeeds even if routing fails
      }

      try {
        const importResult = await importLeadFiles(leadData.id, resolvedCustomerId);
        if (importResult.failed) {
          toast({
            title: "Lead files not copied",
            description:
              "The customer was saved, but the lead's files could not be copied to the customer's secure storage. They are still on the lead.",
            variant: "destructive",
          });
        } else if (importResult.imported > 0 && importResult.skipped.length === 0) {
          toast({
            title: "Files Copied",
            description: `${importResult.imported} file(s) from the lead were added securely to the customer.`,
          });
        } else if (importResult.skipped.length > 0) {
          toast({
            title: "Files Partially Copied",
            description: `${importResult.imported} file(s) were copied securely; ${importResult.skipped.length} could not be copied (too large or unsupported type). They remain on the lead.`,
          });
        }
      } catch (e) {
        console.error('Failed to copy lead attachments to customer:', e);
      }

      // Create reminder if requested
      if (withReminder) {
        const selectedTypes = Object.entries(reminderData.reminderTypes)
          .filter(([_, selected]) => selected)
          .map(([type]) => type);

        // Create a task for feedback collection
        if (reminderData.reminderTypes.task) {
          await supabase.from('tasks').insert({
            title: `Collect feedback from ${leadData.name}`,
            description: reminderData.notes || `Follow up to collect feedback from converted customer.`,
            type: 'Feedback Collection',
            priority: 'Medium',
            status: 'Pending',
            due_date: format(reminderData.reminderDate, 'yyyy-MM-dd'),
            // W4 (NEW-14): INVARIANT-04-safe attribution — never 'System',
            // an email, or a UUID.
            assigned_to: resolveToFullName(
              reminderData.assignedTo,
              staffMembers,
              "Unassigned",
            ),
            related_entity_type: 'customer',
            related_entity_id: resolvedCustomerId,
          });
        }

        toast({
          title: "Conversion Successful!",
          description: `${leadData.name} converted to customer. Feedback reminder scheduled for ${format(reminderData.reminderDate, "PPP")}.`,
        });
      } else {
        toast({
          title: "Conversion Successful!",
          description: conversionOption === 'convert_and_remove' 
            ? `${leadData.name} has been converted and moved to customers.`
            : `${leadData.name} has been added to customers. Lead remains active.`,
        });
      }

      onOpenChange(false);
      setStep(1);
      setConversionOption('convert_and_remove');
    } catch (error) {
      console.error('Conversion error:', error);
      toast({
        title: "Error",
        description: "Failed to convert lead to customer. Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSkipReminder = () => {
    performConversion(false);
  };

  const handleScheduleReminder = () => {
    const selectedTypes = Object.entries(reminderData.reminderTypes)
      .filter(([_, selected]) => selected)
      .map(([type]) => type);

    if (selectedTypes.length === 0) {
      toast({
        title: "Error",
        description: "Please select at least one reminder type.",
        variant: "destructive",
      });
      return;
    }

    if (!reminderData.assignedTo) {
      toast({
        title: "Error", 
        description: "Please assign the reminder to a team member.",
        variant: "destructive",
      });
      return;
    }

    performConversion(true);
  };

  const handleReminderTypeChange = (type: string, checked: boolean) => {
    setReminderData(prev => ({
      ...prev,
      reminderTypes: {
        ...prev.reminderTypes,
        [type]: checked
      }
    }));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[550px]">
        {step === 1 ? (
          <>
            <DialogHeader>
              <DialogTitle>Convert Lead to Customer</DialogTitle>
              <DialogDescription className="flex items-center gap-2 mt-2">
                <ArrowRightLeft className="h-4 w-4" />
                You are converting lead "#{leadData.id.slice(0, 8)} - {leadData.name}" to a customer.
              </DialogDescription>
            </DialogHeader>
            
            <div className="py-4 space-y-4">
              {dupCheckDone && existingCustomer && (
                <div className="border-l-4 border-amber-400 bg-amber-50 rounded-lg p-4 mb-4">
                  <p className="text-sm font-medium text-amber-800">
                    Existing customer found
                  </p>
                  <p className="text-sm text-amber-700 mt-1">
                    {existingCustomer.name} ({existingCustomer.phone}) is already in customers.
                  </p>
                  <div className="flex gap-3 mt-3">
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-amber-500 text-amber-800"
                      onClick={() => setDupChoice('link')}
                    >
                      {dupChoice === 'link' ? '✓ Link to existing' : 'Link to existing customer'}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setDupChoice('create_new')}
                    >
                      {dupChoice === 'create_new' ? '✓ Create new anyway' : 'Create new anyway'}
                    </Button>
                  </div>
                </div>
              )}

              <p className="text-sm text-muted-foreground">Please choose how to proceed:</p>
              
              <RadioGroup 
                value={conversionOption} 
                onValueChange={(value) => setConversionOption(value as ConversionOption)}
                className="space-y-4"
              >
                {/* Option 1: Convert and Remove */}
                <div className={cn(
                  "relative flex items-start gap-4 p-4 rounded-lg border-2 cursor-pointer transition-colors",
                  conversionOption === 'convert_and_remove' 
                    ? "border-primary bg-primary/5" 
                    : "border-border hover:border-muted-foreground/50"
                )}>
                  <RadioGroupItem value="convert_and_remove" id="convert_remove" className="mt-1" />
                  <div className="flex-1">
                    <Label htmlFor="convert_remove" className="font-medium cursor-pointer">
                      Convert to Customer and Remove from Leads
                    </Label>
                    <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
                      <li className="flex items-center gap-2">
                        <CheckCircle className="h-3 w-3 text-green-500" />
                        Lead will be moved to Customers
                      </li>
                      <li className="flex items-center gap-2">
                        <CheckCircle className="h-3 w-3 text-green-500" />
                        Removed from Leads list
                      </li>
                      <li className="flex items-center gap-2">
                        <CheckCircle className="h-3 w-3 text-green-500" />
                        All history transferred to customer
                      </li>
                      <li className="flex items-center gap-2">
                        <CheckCircle className="h-3 w-3 text-green-500" />
                        Lead ID will be archived
                      </li>
                    </ul>
                  </div>
                </div>

                {/* Option 2: Convert and Keep */}
                <div className={cn(
                  "relative flex items-start gap-4 p-4 rounded-lg border-2 cursor-pointer transition-colors",
                  conversionOption === 'convert_and_keep' 
                    ? "border-primary bg-primary/5" 
                    : "border-border hover:border-muted-foreground/50"
                )}>
                  <RadioGroupItem value="convert_and_keep" id="convert_keep" className="mt-1" />
                  <div className="flex-1">
                    <Label htmlFor="convert_keep" className="font-medium cursor-pointer">
                      Convert to Customer and Keep as Lead
                    </Label>
                    <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
                      <li className="flex items-center gap-2">
                        <CheckCircle className="h-3 w-3 text-green-500" />
                        Customer record will be created
                      </li>
                      <li className="flex items-center gap-2">
                        <CheckCircle className="h-3 w-3 text-green-500" />
                        Lead remains active in Leads list
                      </li>
                      <li className="flex items-center gap-2">
                        <LinkIcon className="h-3 w-3 text-blue-500" />
                        Link maintained between lead & customer
                      </li>
                      <li className="flex items-center gap-2">
                        <CheckCircle className="h-3 w-3 text-green-500" />
                        History copied to customer record
                      </li>
                    </ul>
                  </div>
                </div>
              </RadioGroup>

              <div className="flex items-start gap-2 p-3 bg-muted/50 rounded-lg text-sm">
                <AlertCircle className="h-4 w-4 text-muted-foreground mt-0.5" />
                <span className="text-muted-foreground">
                  Lead information (name, contact, address, history) will be copied to the customer record.
                </span>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                onClick={handleConfirmConversion}
                disabled={existingCustomer !== null && dupChoice === null}
              >
                Convert
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <CheckCircle className="h-5 w-5 text-green-500" />
                Set Up Feedback Reminder
              </DialogTitle>
              <DialogDescription>
                Schedule a feedback collection reminder for {leadData.name}
              </DialogDescription>
            </DialogHeader>
            
            <div className="grid gap-4 py-4">
              <div className="space-y-2">
                <Label>Reminder Date</Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      className={cn(
                        "w-full justify-start text-left font-normal",
                        !reminderData.reminderDate && "text-muted-foreground"
                      )}
                    >
                      <CalendarIcon className="mr-2 h-4 w-4" />
                      {reminderData.reminderDate ? format(reminderData.reminderDate, "PPP") : "Select date"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0">
                    <Calendar
                      mode="single"
                      selected={reminderData.reminderDate}
                      onSelect={(date) => date && setReminderData(prev => ({ ...prev, reminderDate: date }))}
                      disabled={(date) => date < new Date()}
                      initialFocus
                      className="pointer-events-auto"
                    />
                  </PopoverContent>
                </Popover>
              </div>

              <div className="space-y-2">
                <Label>Reminder Type</Label>
                <div className="space-y-2">
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id="email"
                      checked={reminderData.reminderTypes.email}
                      onCheckedChange={(checked) => handleReminderTypeChange("email", checked === true)}
                    />
                    <Label htmlFor="email" className="text-sm font-normal">Email</Label>
                  </div>
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id="task"
                      checked={reminderData.reminderTypes.task}
                      onCheckedChange={(checked) => handleReminderTypeChange("task", checked === true)}
                    />
                    <Label htmlFor="task" className="text-sm font-normal">Task</Label>
                  </div>
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id="sms"
                      checked={reminderData.reminderTypes.sms}
                      onCheckedChange={(checked) => handleReminderTypeChange("sms", checked === true)}
                    />
                    <Label htmlFor="sms" className="text-sm font-normal">SMS</Label>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="assignedTo">Assigned To *</Label>
                <Select 
                  value={reminderData.assignedTo} 
                  onValueChange={(value) => setReminderData(prev => ({ ...prev, assignedTo: value }))}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select team member" />
                  </SelectTrigger>
                  <SelectContent>
                    {staffMembers.map((member) => (
                      <SelectItem key={member.id} value={member.name}>{member.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="notes">Additional Notes</Label>
                <Textarea
                  id="notes"
                  value={reminderData.notes}
                  onChange={(e) => setReminderData(prev => ({ ...prev, notes: e.target.value }))}
                  placeholder="Any special instructions for feedback collection..."
                  rows={3}
                />
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={handleSkipReminder} disabled={isSubmitting}>
                Skip Reminder
              </Button>
              <Button onClick={handleScheduleReminder} disabled={isSubmitting}>
                {isSubmitting ? "Processing..." : "Schedule Reminder"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
