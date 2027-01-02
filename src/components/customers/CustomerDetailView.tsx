import React, { useState, useEffect } from 'react';
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  User,
  FileText,
  CheckSquare,
  Paperclip,
  Bell,
  StickyNote,
  Activity,
  Printer,
  X,
  MoreHorizontal,
  UserPlus,
  Copy,
  Trash2,
  Mail,
  Download,
  Edit,
  Loader2,
} from 'lucide-react';
 import { HeartHandshake } from 'lucide-react';
import { Customer, useCustomers } from '@/hooks/useCustomers';
import { useLeads } from '@/hooks/useLeads';
import { supabase } from '@/integrations/supabase/client';
import { isDuplicateLeadDbError } from '@/lib/leadDuplicateCheck';
import { CustomerProfileTab } from './detail-tabs/CustomerProfileTab';
import { CustomerQuotationsTab } from './detail-tabs/CustomerQuotationsTab';
import { CustomerTasksTab } from './detail-tabs/CustomerTasksTab';
import { CustomerAttachmentsTab } from './detail-tabs/CustomerAttachmentsTab';
import { CustomerRemindersTab } from './detail-tabs/CustomerRemindersTab';
import { CustomerNotesTab } from './detail-tabs/CustomerNotesTab';
import { CustomerActivityTab } from './detail-tabs/CustomerActivityTab';
import { EditSmartCustomerForm } from './EditSmartCustomerForm';
 import { KitProfileTab } from '@/components/kit/KitProfileTab';
import { AddQuotationDialog } from '@/components/quotations/AddQuotationDialog';
import { AddReminderDialog } from '@/components/leads/detail-tabs/AddReminderDialog';
import { AddTaskDialog } from '@/components/tasks/AddTaskDialog';
import { CUSTOMER_STATUSES } from '@/constants/customerConstants';
import { useToast } from '@/hooks/use-toast';
import { useControlPanelSettings } from '@/hooks/useControlPanelSettings';
import { QUOTATION_UNITS } from '@/types/quotation';
import { extractReferredBy, normalizeProfessionalRefType } from '@/lib/referredBy';
import type { ProfessionalRef } from '@/types/lead';
import { useReminders } from '@/hooks/useReminders';
import { useZLayer } from '@/contexts/ZLayerContext';

interface CustomerDetailViewProps {
  customer: Customer | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEdit?: (customer: Customer) => void;
  onCreateLead?: (customer: Customer) => void;
  onDelete?: (id: string) => void;
  initialEditMode?: boolean;
  initialMode?: 'view' | 'edit';
  initialTab?: string;
  renderMode?: 'dialog' | 'window';
  onCloseWindow?: () => void;
  contentClassName?: string;
  overlayClassName?: string;
  onDirtyChange?: (dirty: boolean) => void;
}

export function CustomerDetailView({
  customer,
  open,
  onOpenChange,
  onEdit,
  onCreateLead,
  onDelete,
  initialEditMode = false,
  initialMode,
  initialTab,
  renderMode = 'dialog',
  onCloseWindow,
  contentClassName,
  overlayClassName,
  onDirtyChange,
}: CustomerDetailViewProps) {
  const resolvedInitialEditMode = initialEditMode || initialMode === 'edit';
  const { zIndex } = useZLayer(
    customer ? `customer-${customer.id}` : '',
    'entity_panel',
    !!open && renderMode === 'dialog'
  );
  const [activeTab, setActiveTab] = useState(initialTab || 'profile');
  const [isEditing, setIsEditing] = useState(resolvedInitialEditMode);

  useEffect(() => {
    onDirtyChange?.(isEditing);
    return () => {
      onDirtyChange?.(false);
    };
  }, [isEditing, onDirtyChange]);

  const [convertingToLead, setConvertingToLead] = useState(false);
  const { updateCustomer, refetch } = useCustomers();
  const { addLead } = useLeads();
  const { toast } = useToast();
  const { getOptionLabel } = useControlPanelSettings();

  // Lifted sibling dialog states
  const [addQuotationOpen, setAddQuotationOpen] = useState(false);
  const [addReminderOpen, setAddReminderOpen] = useState(false);
  const [addTaskOpen, setAddTaskOpen] = useState(false);

  // Reminder save handler for sibling dialog
  const { addReminder } = useReminders('customer', customer?.id || '');
  const [savingReminder, setSavingReminder] = useState(false);

  const handleAddReminderSave = async (data: {
    title: string;
    description: string;
    reminder_datetime: string;
    is_recurring: boolean;
    recurrence_pattern: string | null;
    recurrence_end_date: string | null;
    assigned_to: string;
  }) => {
    if (!customer || savingReminder) return;
    setSavingReminder(true);
    try {
      await addReminder({
        title: data.title,
        description: data.description,
        reminder_datetime: data.reminder_datetime,
        is_recurring: data.is_recurring,
        recurrence_pattern: data.recurrence_pattern as "daily" | "weekly" | "monthly" | "yearly" | null,
        recurrence_end_date: data.recurrence_end_date,
        entity_type: 'customer',
        entity_id: customer.id,
        // created_by handled by DB default get_current_user_email()
        assigned_to: data.assigned_to,
      });
      setAddReminderOpen(false);
    } catch {
      // Error handled in addReminder
    } finally {
      setSavingReminder(false);
    }
  };

  // Reset tab when customer changes
  useEffect(() => {
    if (customer) {
      setActiveTab(initialTab || 'profile');
    }
  }, [customer?.id, initialTab]);

  const handleConvertToLead = async () => {
    if (!customer) return;
    
    setConvertingToLead(true);
    try {
      const storedReferredBy = extractReferredBy(customer.referred_by);
      // Falls back to the stored referral name when the linked professional cannot be loaded below.
      let referredByForLead: ProfessionalRef | null = storedReferredBy.name
        ? {
            id: storedReferredBy.id || "",
            name: storedReferredBy.name,
            firmName: "",
            type: "contractor",
          }
        : null;

      if (customer.referred_by_professional_id) {
        const { data: professional, error: professionalError } = await supabase
          .from("professionals")
          .select(
            "id, name, phone, email, firm_name, professional_type",
          )
          .eq("id", customer.referred_by_professional_id)
          .maybeSingle();

        if (!professionalError && professional) {
          referredByForLead = {
            id: professional.id,
            name: professional.name,
            firmName: professional.firm_name || "",
            type: normalizeProfessionalRefType(professional.professional_type),
            phone: professional.phone || undefined,
            email: professional.email || undefined,
          };
        }
      }

      const purchaseLines: string[] = [];

      if (customer.materials_purchased?.length) {
        purchaseLines.push(
          "Materials: " +
            customer.materials_purchased
              .map((value) => getOptionLabel("materials", "materials", value))
              .join(", "),
        );
      }

      if (
        customer.quantity_purchased !== null &&
        customer.quantity_purchased !== undefined
      ) {
        const unitLabel =
          QUOTATION_UNITS.find((unit) => unit.value === customer.quantity_unit)?.label ||
          customer.quantity_unit;
        purchaseLines.push(
          "Quantity: " + customer.quantity_purchased + " " + unitLabel,
        );
      }

      if (customer.bill_number) {
        purchaseLines.push("Bill number: " + customer.bill_number);
      }

      if (customer.profession) {
        purchaseLines.push("Profession: " + customer.profession);
      }

      if (customer.pending_followups?.length) {
        purchaseLines.push(
          "Pending follow-ups: " +
            customer.pending_followups
              .map((value) =>
                getOptionLabel("customers", "pending_followup", value),
              )
              .join(", "),
        );
      }

      const previousPurchaseBlock =
        purchaseLines.length > 0
          ? "\n\nPrevious purchase\n" +
            purchaseLines.map((line) => "- " + line).join("\n")
          : "";

      const newLead = await addLead({
        name: customer.name,
        phone: customer.phone,
        alternate_phone: customer.alternate_phone,
        email: customer.email,
        firm_name: customer.company_name,
        additional_contacts: Array.isArray(customer.additional_contacts)
          ? customer.additional_contacts
          : [],
        address: customer.address,
        site_plus_code: customer.site_plus_code || null,
        source: 'customer_conversion',
        assigned_to: customer.assigned_to,
        priority: customer.priority,
        referred_by: referredByForLead,
        material_interests: customer.materials_purchased || [],
        notes:
          "Converted from customer: " +
          customer.name +
          (customer.notes ? "\n\nOriginal notes: " + customer.notes : "") +
          previousPurchaseBlock +
          "\n\nSecured customer attachments (if any) remain on the customer record and were not copied.",
        created_from_customer_id: customer.id,
      });
      // Copy history: activities, tasks, reminders
      if (newLead?.id) {
        // 1) Copy activity log
        try {
          const { data: activities } = await supabase
            .from('activity_log')
            .select('*')
            .eq('customer_id', customer.id)
            .order('activity_timestamp', { ascending: true });

          if (activities && activities.length > 0) {
            const copied = activities.map((a: any) => {
              const { id, created_at, updated_at, ...rest } = a;
              return {
                ...rest,
                lead_id: newLead.id,
                customer_id: customer.id,
                metadata: {
                  ...(a.metadata || {}),
                  copied_from_customer_id: customer.id,
                },
              };
            });
            await supabase.from('activity_log').insert(copied);
          }
        } catch (e) {
          console.error('Failed copying activity log to new lead:', e);
        }

        // 2) Copy tasks
        try {
          const { data: tasks } = await supabase
            .from('tasks')
            .select('*')
            .eq('related_entity_type', 'customer')
            .eq('related_entity_id', customer.id);

          if (tasks && tasks.length > 0) {
            const copiedTasks = tasks.map((t: any) => {
              const { id, created_at, updated_at, ...rest } = t;
              return {
                ...rest,
                lead_id: newLead.id,
                related_entity_type: 'lead',
                related_entity_id: newLead.id,
              };
            });
            await supabase.from('tasks').insert(copiedTasks);
          }
        } catch (e) {
          console.error('Failed copying tasks to new lead:', e);
        }

        // 3) Copy reminders
        try {
          const { data: reminders } = await supabase
            .from('reminders')
            .select('*')
            .eq('entity_type', 'customer')
            .eq('entity_id', customer.id);

          if (reminders && reminders.length > 0) {
            const copiedReminders = reminders.map((r: any) => {
              const { id, created_at, updated_at, ...rest } = r;
              return {
                ...rest,
                entity_type: 'lead',
                entity_id: newLead.id,
              };
            });
            await supabase.from('reminders').insert(copiedReminders);
          }
        } catch (e) {
          console.error('Failed copying reminders to new lead:', e);
        }
      }
      
      toast({
        title: "Lead Created",
        description: `Successfully created lead from customer "${customer.name}"`,
      });
      
      onOpenChange(false);
    } catch (error: any) {
      if (!isDuplicateLeadDbError(error)) {
        toast({
          title: "Error",
          description: error.message || "Failed to convert customer to lead",
          variant: "destructive",
        });
      }
    } finally {
      setConvertingToLead(false);
    }
  };

  useEffect(() => {
    if (customer) {
      setActiveTab(initialTab || 'profile');
      setIsEditing(resolvedInitialEditMode);
    }
  }, [customer?.id, initialTab, resolvedInitialEditMode]);

  useEffect(() => {
    const handleTriggerEdit = (e: CustomEvent) => {
      if (e.detail?.customerId === customer?.id && open) {
        setIsEditing(true);
      }
    };
    
    window.addEventListener('triggerCustomerEdit', handleTriggerEdit as EventListener);
    return () => {
      window.removeEventListener('triggerCustomerEdit', handleTriggerEdit as EventListener);
    };
  }, [customer?.id, open]);

  const handleEditClick = () => {
    setIsEditing(true);
  };

  const handleClose = () => {
    onCloseWindow?.();
    onOpenChange(false);
  };

  const handleSaveEdit = async (customerId: string, updatedData: Partial<Customer>) => {
    await updateCustomer(customerId, updatedData as any);
    await refetch();
    setIsEditing(false);
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
  };

  if (!customer) return null;

  const statusConfig = CUSTOMER_STATUSES[customer.status] || { label: customer.status, className: 'bg-gray-100 text-gray-700' };

  const editBody = (
    <>
      {renderMode === 'dialog' ? (
        <VisuallyHidden>
          <DialogTitle>Edit Customer: {customer.name}</DialogTitle>
        </VisuallyHidden>
      ) : (
        <h2 className="sr-only">Edit Customer: {customer.name}</h2>
      )}
      <div className="flex-1 overflow-y-auto p-6">
        <EditSmartCustomerForm
          customer={customer}
          onSave={handleSaveEdit}
          onCancel={handleCancelEdit}
        />
      </div>
    </>
  );

  const detailBody = (
    <>
      {renderMode === 'dialog' ? (
        <VisuallyHidden>
          <DialogTitle>Customer Details: {customer.name}</DialogTitle>
        </VisuallyHidden>
      ) : (
        <h2 className="sr-only">Customer Details: {customer.name}</h2>
      )}
          {/* Header */}
          {renderMode === 'window' ? (
            <div className="min-h-[44px] px-4 py-1.5 bg-muted/40 border-b border-border flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Badge variant="secondary" className={statusConfig.className}>
                  {statusConfig.label}
                </Badge>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <Button variant="outline" size="sm" className="h-7" onClick={handleEditClick}>
                  <Edit className="h-4 w-4 mr-1" />
                  Edit
                </Button>

                <Button variant="outline" size="sm" className="h-7" onClick={() => window.print()}>
                  <Printer className="h-4 w-4 mr-1" />
                  Print
                </Button>

                <Button
                  size="sm"
                  onClick={handleConvertToLead}
                  disabled={convertingToLead}
                  className="h-7 bg-primary hover:bg-primary/90"
                >
                  {convertingToLead ? (
                    <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                  ) : (
                    <UserPlus className="h-4 w-4 mr-1" />
                  )}
                  Convert to Lead
                </Button>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" className="h-7">
                      More
                      <MoreHorizontal className="h-4 w-4 ml-1" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="z-[130]">
                    <DropdownMenuItem onClick={handleEditClick}>
                      <Edit className="h-4 w-4 mr-2" />
                      Edit Customer
                    </DropdownMenuItem>
                    <DropdownMenuItem>
                      <Copy className="h-4 w-4 mr-2" />
                      Duplicate
                    </DropdownMenuItem>
                    <DropdownMenuItem>
                      <Mail className="h-4 w-4 mr-2" />
                      Send Email
                    </DropdownMenuItem>
                    <DropdownMenuItem>
                      <Download className="h-4 w-4 mr-2" />
                      Export
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {onDelete && (
                      <DropdownMenuItem
                        className="text-destructive"
                        onClick={() => onDelete(customer.id)}
                      >
                        <Trash2 className="h-4 w-4 mr-2" />
                        Delete Customer
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          ) : (
          <div className="flex items-center justify-between px-6 py-4 border-b">
            <div className="flex items-center gap-3">
              <h2 className="text-xl font-semibold">
                #{customer.id.slice(0, 8)} - {customer.name}
              </h2>
              <Badge variant="secondary" className={statusConfig.className}>
                {statusConfig.label}
              </Badge>
            </div>
            
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={handleEditClick}>
                <Edit className="h-4 w-4 mr-1" />
                Edit
              </Button>
              
              <Button variant="outline" size="sm" onClick={() => window.print()}>
                <Printer className="h-4 w-4 mr-1" />
                Print
              </Button>
              
              <Button 
                size="sm" 
                onClick={handleConvertToLead}
                disabled={convertingToLead}
                className="bg-blue-600 hover:bg-blue-700"
              >
                {convertingToLead ? (
                  <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                ) : (
                  <UserPlus className="h-4 w-4 mr-1" />
                )}
                Convert to Lead
              </Button>
              
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm">
                    More
                    <MoreHorizontal className="h-4 w-4 ml-1" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="z-[130]">
                  <DropdownMenuItem onClick={handleEditClick}>
                    <Edit className="h-4 w-4 mr-2" />
                    Edit Customer
                  </DropdownMenuItem>
                  <DropdownMenuItem>
                    <Copy className="h-4 w-4 mr-2" />
                    Duplicate
                  </DropdownMenuItem>
                  <DropdownMenuItem>
                    <Mail className="h-4 w-4 mr-2" />
                    Send Email
                  </DropdownMenuItem>
                  <DropdownMenuItem>
                    <Download className="h-4 w-4 mr-2" />
                    Export
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {onDelete && (
                    <DropdownMenuItem 
                      className="text-destructive"
                      onClick={() => onDelete(customer.id)}
                    >
                      <Trash2 className="h-4 w-4 mr-2" />
                      Delete Customer
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
              
              <Button variant="ghost" size="icon" onClick={handleClose}>
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>
          )}

          {/* Tabs */}
          <Tabs value={activeTab} onValueChange={setActiveTab} className="flex-1 flex flex-col overflow-x-hidden">
            <div className="border-b overflow-x-auto shrink-0">
              <TabsList className={`h-auto py-1 bg-transparent gap-2 w-max ${renderMode === 'window' ? 'px-4' : 'px-6'}`}>
                <TabsTrigger value="profile" className="gap-1.5 data-[state=active]:bg-muted">
                  <User className="h-4 w-4" />
                  Profile
                </TabsTrigger>
                <TabsTrigger value="quotations" className="gap-1.5 data-[state=active]:bg-muted">
                  <FileText className="h-4 w-4" />
                  Quotations
                </TabsTrigger>
                <TabsTrigger value="tasks" className="gap-1.5 data-[state=active]:bg-muted">
                  <CheckSquare className="h-4 w-4" />
                  Tasks
                </TabsTrigger>
                <TabsTrigger value="attachments" className="gap-1.5 data-[state=active]:bg-muted">
                  <Paperclip className="h-4 w-4" />
                  Attachments
                </TabsTrigger>
                <TabsTrigger value="reminders" className="gap-1.5 data-[state=active]:bg-muted">
                  <Bell className="h-4 w-4" />
                  Reminders
                </TabsTrigger>
                <TabsTrigger value="notes" className="gap-1.5 data-[state=active]:bg-muted">
                  <StickyNote className="h-4 w-4" />
                  Notes
                </TabsTrigger>
                <TabsTrigger value="activity" className="gap-1.5 data-[state=active]:bg-muted">
                  <Activity className="h-4 w-4" />
                  Activity Log
                </TabsTrigger>
                 <TabsTrigger value="kit" className="gap-1.5 data-[state=active]:bg-muted">
                   <HeartHandshake className="h-4 w-4" />
                   Keep in Touch
                 </TabsTrigger>
              </TabsList>
            </div>

            <div className="flex-1 overflow-y-auto p-6">
              <TabsContent value="profile" className="m-0 h-full">
                <CustomerProfileTab 
                  customer={customer} 
                  onEdit={handleEditClick} 
                  onViewActivityLog={() => setActiveTab('activity')}
                />
              </TabsContent>
              
              <TabsContent value="quotations" className="m-0 h-full">
                <CustomerQuotationsTab customer={customer} onOpenAddQuotation={() => setAddQuotationOpen(true)} />
              </TabsContent>
              
              <TabsContent value="tasks" className="m-0 h-full">
                <CustomerTasksTab customer={customer} onOpenAddTask={() => setAddTaskOpen(true)} />
              </TabsContent>
              
              <TabsContent value="attachments" className="m-0 h-full">
                <CustomerAttachmentsTab customer={customer} />
              </TabsContent>
              
              <TabsContent value="reminders" className="m-0 h-full">
                <CustomerRemindersTab customer={customer} onOpenAddReminder={() => setAddReminderOpen(true)} />
              </TabsContent>
              
              <TabsContent value="notes" className="m-0 h-full">
                <CustomerNotesTab customer={customer} />
              </TabsContent>
              
              <TabsContent value="activity" className="m-0 h-full">
                <CustomerActivityTab customer={customer} />
              </TabsContent>
               
               <TabsContent value="kit" className="m-0 h-full">
                 <KitProfileTab
                   entityType="customer"
                   entityId={customer.id}
                   entityName={customer.name}
                   defaultAssignee={customer.assigned_to}
                   entityPhone={customer.phone || undefined}
                   entityLocation={customer.site_plus_code || undefined}
                   entityAddress={customer.address || undefined}
                 />
               </TabsContent>
            </div>
          </Tabs>
    </>
  );

  const childDialogs = (
    <>
      {/* Sibling dialogs rendered OUTSIDE parent Dialog to avoid z-index/focus-trap conflicts */}
      <AddQuotationDialog
        open={addQuotationOpen}
        onOpenChange={setAddQuotationOpen}
        prefillData={{
          client_id: customer.id,
          client_name: customer.name,
          client_phone: customer.phone,
          client_email: customer.email || undefined,
          client_address: customer.address || undefined,
          client_type: 'customer' as const,
        }}
        contentClassName="z-[100]"
        overlayClassName="z-[79] bg-transparent"
      />

      <AddReminderDialog
        open={addReminderOpen}
        onOpenChange={setAddReminderOpen}
        onSave={handleAddReminderSave}
        entityName={customer.name}
        contentClassName="z-[100]"
        overlayClassName="z-[79] bg-transparent"
      />

      <AddTaskDialog
        contentClassName="z-[100]"
        overlayClassName="z-[100] bg-transparent"
        open={addTaskOpen}
        onOpenChange={setAddTaskOpen}
        onTaskCreate={() => setAddTaskOpen(false)}
        prefilledData={{
          relatedTo: {
            id: customer.id,
            name: customer.name,
            phone: customer.phone,
            type: 'customer' as const,
          },
        }}
      />
    </>
  );

  const body = isEditing ? editBody : detailBody;

  if (renderMode === 'window') {
    return (
      <>
        <div className="flex h-full min-h-0 flex-col">{body}</div>
        {childDialogs}
      </>
    );
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className={
            isEditing
              ? "max-w-5xl h-[90vh] p-0 flex flex-col overflow-hidden"
              : "max-w-5xl max-h-[90vh] overflow-hidden flex flex-col p-0 [&>button]:hidden"
          }
          overlayClassName={overlayClassName}
          style={{ zIndex }}
        >
          {body}
        </DialogContent>
      </Dialog>
      {childDialogs}
    </>
  );
}
