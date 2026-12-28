import React, { useState, useMemo, useEffect } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Plus,
  Edit,
  Search,
  Users,
  MoreVertical,
  UserX,
  UserCheck,
  Key,
  Loader2,
  Filter,
  X,
  Info,
  Trash2,
  Briefcase,
} from "lucide-react";
import { useStaffManagement, StaffMember, CreateStaffData } from "@/hooks/useStaffManagement";
import { useAuth } from "@/contexts/AuthContext";
import { ScrollArea } from "@/components/ui/scroll-area";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useHRModule } from "@/contexts/HRModuleContext";
import { StaffHRSettingsPanel } from "./StaffHRSettingsPanel";
import { resolveSafeStaffName } from "@/lib/staffAttribution";

type AppRole = "super_admin" | "admin" | "manager" | "sales_user" | "sales_viewer" | "field_agent";

// Password validation helpers
const PASSWORD_REQUIREMENTS = [
  { label: 'At least 8 characters', test: (p: string) => p.length >= 8 },
  { label: 'At least 1 uppercase letter', test: (p: string) => /[A-Z]/.test(p) },
  { label: 'At least 1 lowercase letter', test: (p: string) => /[a-z]/.test(p) },
  { label: 'At least 1 number', test: (p: string) => /\d/.test(p) },
  { label: 'At least 1 special character (!@#$%^&*)', test: (p: string) => /[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(p) },
];

const COMMON_PASSWORDS = ['password', '12345678', 'qwerty123', 'password1', 'admin123', 'letmein', 'welcome1', 'abc12345'];

function isPasswordValid(password: string): boolean {
  if (!password) return false;
  return PASSWORD_REQUIREMENTS.every(r => r.test(password)) && !COMMON_PASSWORDS.includes(password.toLowerCase());
}

function PasswordRequirements({ password }: { password: string }) {
  if (!password) return <p className="text-xs text-muted-foreground">Min 8 chars, uppercase, lowercase, number, special character</p>;

  const isCommon = COMMON_PASSWORDS.includes(password.toLowerCase());

  return (
    <div className="space-y-1 mt-1">
      {PASSWORD_REQUIREMENTS.map((req, i) => {
        const met = req.test(password);
        return (
          <div key={i} className={`flex items-center gap-1.5 text-xs ${met ? 'text-green-600' : 'text-muted-foreground'}`}>
            <span>{met ? '✅' : '⬜'}</span>
            <span>{req.label}</span>
          </div>
        );
      })}
      <div className={`flex items-center gap-1.5 text-xs ${!isCommon ? 'text-green-600' : 'text-destructive'}`}>
        <span>{!isCommon ? '✅' : '❌'}</span>
        <span>{isCommon ? 'This password is too common' : 'Not a commonly used password'}</span>
      </div>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-1">
        <span>ℹ️</span>
        <span>Password must not appear in known data breach databases (HIBP check)</span>
      </div>
    </div>
  );
}

interface RoleOption {
  value: AppRole;
  label: string;
  description: string;
  badgeVariant: "destructive" | "default" | "secondary" | "outline";
}

const ROLES: RoleOption[] = [
  { value: "super_admin", label: "Super Admin", description: "Full system access with all permissions", badgeVariant: "destructive" },
  { value: "admin", label: "Admin", description: "Administrative access with full control", badgeVariant: "default" },
  { value: "manager", label: "Manager", description: "Team management and operational access", badgeVariant: "secondary" },
  { value: "sales_user", label: "Sales User", description: "Standard sales operations access", badgeVariant: "outline" },
  { value: "sales_viewer", label: "Sales Viewer", description: "Read-only access with export capability", badgeVariant: "outline" },
  { value: "field_agent", label: "Field Agent", description: "Limited field operations access", badgeVariant: "outline" },
];

const STATUS_OPTIONS = [
  { value: "all", label: "All Status" },
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
];

export function StaffManagementPanel() {
  const { user } = useAuth();
  const { toast } = useToast();
  const { hrEnabled } = useHRModule();
  const {
    staffMembers,
    loading,
    createStaff,
    updateStaff,
    deactivateStaff,
    activateStaff,
    resetPassword,
    fetchStaffMembers,
  } = useStaffManagement();

  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<AppRole | "all">("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [resetPasswordDialogOpen, setResetPasswordDialogOpen] = useState(false);
  const [deactivateConfirmOpen, setDeactivateConfirmOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [selectedStaff, setSelectedStaff] = useState<StaffMember | null>(null);
  const [hrSettingsDialogOpen, setHrSettingsDialogOpen] = useState(false);
  const [hrSettingsStaff, setHrSettingsStaff] = useState<StaffMember | null>(null);

  // Separate submitting states per dialog
  const [isAddSubmitting, setIsAddSubmitting] = useState(false);
  const [isEditSubmitting, setIsEditSubmitting] = useState(false);
  const [isResetSubmitting, setIsResetSubmitting] = useState(false);
  const [isDeactivateSubmitting, setIsDeactivateSubmitting] = useState(false);
  const [isDeleteSubmitting, setIsDeleteSubmitting] = useState(false);

  // Delete dialog state
  const [deleteStep, setDeleteStep] = useState<1 | 2>(1);
  const [transferTarget, setTransferTarget] = useState("");
  const [responsibilities, setResponsibilities] = useState<Record<string, number>>({});
  const [loadingResponsibilities, setLoadingResponsibilities] = useState(false);
  const [responsibilityError, setResponsibilityError] = useState<string | null>(null);

  // Add form state
  const [addForm, setAddForm] = useState({
    email: "",
    password: "",
    full_name: "",
    phone: "",
    role: "sales_user" as AppRole,
  });

  // Edit form state
  const [editForm, setEditForm] = useState({
    full_name: "",
    phone: "",
    role: "sales_user" as AppRole,
  });

  // Reset password form state
  const [newPassword, setNewPassword] = useState("");

  const hasActiveFilters = roleFilter !== "all" || statusFilter !== "all";

  const clearFilters = () => {
    setRoleFilter("all");
    setStatusFilter("all");
    setSearchQuery("");
  };

  const filteredStaff = useMemo(() => {
    let result = staffMembers;
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      result = result.filter(
        (s) =>
          s.full_name?.toLowerCase().includes(query) ||
          s.email?.toLowerCase().includes(query) ||
          s.role?.toLowerCase().includes(query)
      );
    }
    if (roleFilter !== "all") result = result.filter((s) => s.role === roleFilter);
    if (statusFilter !== "all") result = result.filter((s) => statusFilter === "active" ? s.is_active : !s.is_active);
    return result;
  }, [staffMembers, searchQuery, roleFilter, statusFilter]);

  const handleAddStaff = async () => {
    if (!addForm.email || !addForm.password || !addForm.full_name) return;
    setIsAddSubmitting(true);
    try {
      const result = await createStaff(addForm as CreateStaffData);
      if (result.success) {
        setAddDialogOpen(false);
        setAddForm({ email: "", password: "", full_name: "", phone: "", role: "sales_user" });
      }
    } finally {
      setIsAddSubmitting(false);
    }
  };

  const openEditDialog = (staff: StaffMember) => {
    setSelectedStaff(staff);
    setEditForm({
      full_name: staff.full_name || "",
      phone: staff.phone || "",
      role: staff.role || "sales_user",
    });
    setEditDialogOpen(true);
  };

  const handleEditStaff = async () => {
    if (!selectedStaff) return;
    setIsEditSubmitting(true);
    try {
      const result = await updateStaff(selectedStaff.id, editForm);
      if (result.success) {
        setEditDialogOpen(false);
        setSelectedStaff(null);
      }
    } finally {
      setIsEditSubmitting(false);
    }
  };

  const handleDeactivate = async () => {
    if (!selectedStaff) return;
    setIsDeactivateSubmitting(true);
    try {
      const result = selectedStaff.is_active
        ? await deactivateStaff(selectedStaff.id)
        : await activateStaff(selectedStaff.id);
      if (result.success) {
        setDeactivateConfirmOpen(false);
        setSelectedStaff(null);
      }
    } finally {
      setIsDeactivateSubmitting(false);
    }
  };

  const openResetPasswordDialog = (staff: StaffMember) => {
    setSelectedStaff(staff);
    setNewPassword("");
    setResetPasswordDialogOpen(true);
  };

  const handleResetPassword = async () => {
    if (!selectedStaff || !newPassword) return;
    setIsResetSubmitting(true);
    try {
      const result = await resetPassword(selectedStaff.id, newPassword);
      if (result.success) {
        setResetPasswordDialogOpen(false);
        setSelectedStaff(null);
        setNewPassword("");
      }
    } finally {
      setIsResetSubmitting(false);
    }
  };

  // Delete staff workflow
  const openDeleteDialog = async (staff: StaffMember) => {
    setSelectedStaff(staff);
    setDeleteStep(1);
    setTransferTarget("");
    setDeleteDialogOpen(true);
    setLoadingResponsibilities(true);
    setResponsibilityError(null);
    try {
      const canonicalName = resolveSafeStaffName(staff.full_name ?? null, null);
      const lookupValues = Array.from(new Set(
        [canonicalName, staff.email?.trim() || null].filter((value): value is string => Boolean(value)),
      ));
      if (lookupValues.length === 0) throw new Error("The selected staff member has no searchable identity.");
      const tables = ["leads", "customers", "professionals", "tasks", "kit_subscriptions", "kit_touches", "reminders"];
      const counts: Record<string, number> = {};
      for (const table of tables) {
        const { count, error } = await supabase.from(table as any)
          .select("id", { count: "exact", head: true })
          .in("assigned_to", lookupValues);
        if (error) throw error;
        counts[table] = count ?? 0;
      }
      const { count: collaboratorCount, error: collaboratorCountError } = await supabase
        .from("lead_collaborators")
        .select("id", { count: "exact", head: true })
        .eq("user_id", staff.id);
      if (collaboratorCountError) throw collaboratorCountError;
      counts.lead_collaborators = collaboratorCount ?? 0;
      setResponsibilities(counts);
    } catch (error) {
      setResponsibilities({});
      setResponsibilityError(error instanceof Error ? error.message : "Could not verify staff responsibilities.");
    } finally {
      setLoadingResponsibilities(false);
    }
  };

  const handleDeleteStaff = async () => {
    if (!selectedStaff || !transferTarget) return;
    const transferStaff = staffMembers.find((staff) => staff.id === transferTarget && staff.is_active && staff.id !== selectedStaff.id);
    const targetFullName = resolveSafeStaffName(transferStaff?.full_name ?? null, null);
    if (!transferStaff || !targetFullName) {
      toast({
        title: "Unable to verify reassignment target",
        description: "Choose an active staff member with a valid profile full name.",
        variant: "destructive",
      });
      return;
    }
    setIsDeleteSubmitting(true);
    try {
      const { data: result, error } = await supabase.functions.invoke("delete-staff-user", {
        body: {
          user_id: selectedStaff.id,
          reassign_to_user_id: transferStaff.id,
          reassign_to_name: targetFullName,
        },
      });
      if (error) {
        let msg = error.message;
        try { const body = await (error as any).context?.json(); if (body?.error) msg = body.error; } catch {}
        throw new Error(msg);
      }
      if (result?.error) throw new Error(result.error);

      toast({ title: "Staff deleted", description: `Responsibilities transferred to ${targetFullName}` });
      setDeleteDialogOpen(false);
      setSelectedStaff(null);
      await fetchStaffMembers();
    } catch (err: any) {
      toast({ title: "Error", description: err.message || "Failed to delete staff", variant: "destructive" });
    } finally {
      setIsDeleteSubmitting(false);
    }
  };

  const totalResponsibilities = Object.entries(responsibilities)
    .filter(([table]) => table !== "lead_collaborators")
    .reduce((sum, [, count]) => sum + count, 0);
  const collaboratorCount = responsibilities.lead_collaborators ?? 0;
  const activeStaffForTransfer = staffMembers
    .filter((staff) => staff.is_active && staff.id !== selectedStaff?.id)
    .map((staff) => ({ ...staff, canonicalFullName: resolveSafeStaffName(staff.full_name ?? null, null) }))
    .filter((staff) => Boolean(staff.canonicalFullName));

  const getRoleOption = (role: AppRole | null) => ROLES.find((r) => r.value === role);

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Users className="h-5 w-5" />
              Staff Management
            </CardTitle>
            <CardDescription>
              Manage staff members, assign roles, and control access permissions
            </CardDescription>
          </div>
          <Button onClick={() => setAddDialogOpen(true)}>
            <Plus className="mr-2 h-4 w-4" />
            Add Staff
          </Button>
        </div>

        {/* Search and Filters */}
        <div className="flex flex-col gap-3 mt-4">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search staff by name, email, or role..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-8"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Filter className="h-4 w-4 text-muted-foreground" />

            <Select value={roleFilter} onValueChange={(v) => setRoleFilter(v as AppRole | "all")}>
              <SelectTrigger className="w-[160px] h-9">
                <SelectValue placeholder="Role" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Roles</SelectItem>
                {ROLES.map((role) => (
                  <SelectItem key={role.value} value={role.value}>{role.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as "all" | "active" | "inactive")}>
              <SelectTrigger className="w-[140px] h-9">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map((status) => (
                  <SelectItem key={status.value} value={status.value}>{status.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>

            {hasActiveFilters && (
              <Button variant="ghost" size="sm" onClick={clearFilters} className="h-9">
                <X className="mr-1 h-4 w-4" />Clear Filters
              </Button>
            )}

            <div className="ml-auto text-sm text-muted-foreground">
              Showing {filteredStaff.length} of {staffMembers.length} staff
            </div>
          </div>
        </div>
      </CardHeader>

      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-[80px]">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredStaff.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground py-8">
                    {hasActiveFilters ? "No staff members match your filters" : "No staff members found"}
                  </TableCell>
                </TableRow>
              ) : (
                filteredStaff.map((staff) => {
                  const roleOption = getRoleOption(staff.role);
                  return (
                    <TableRow key={staff.id} className={!staff.is_active ? "opacity-50" : ""}>
                      <TableCell className="font-medium">{staff.full_name || "—"}</TableCell>
                      <TableCell className="text-muted-foreground">{staff.email || "—"}</TableCell>
                      <TableCell className="text-muted-foreground">{staff.phone || "—"}</TableCell>
                      <TableCell>
                        <Badge variant={roleOption?.badgeVariant || "outline"}>
                          {roleOption?.label || staff.role || "No Role"}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant={staff.is_active ? "default" : "secondary"}>
                          {staff.is_active ? "Active" : "Inactive"}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" className="h-8 w-8">
                              <MoreVertical className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={() => openEditDialog(staff)}>
                              <Edit className="mr-2 h-4 w-4" />Edit Staff
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => openResetPasswordDialog(staff)}>
                              <Key className="mr-2 h-4 w-4" />Reset Password
                            </DropdownMenuItem>
                            {hrEnabled && (
                              <DropdownMenuItem onClick={() => { setHrSettingsStaff(staff); setHrSettingsDialogOpen(true); }}>
                                <Briefcase className="mr-2 h-4 w-4" />HR Settings
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            {staff.id !== user?.id && (
                              <>
                                <DropdownMenuItem
                                  onClick={() => { setSelectedStaff(staff); setDeactivateConfirmOpen(true); }}
                                  className={staff.is_active ? "text-destructive" : "text-green-600"}
                                >
                                  {staff.is_active ? (<><UserX className="mr-2 h-4 w-4" />Deactivate</>) : (<><UserCheck className="mr-2 h-4 w-4" />Activate</>)}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onClick={() => openDeleteDialog(staff)}
                                  className="text-destructive"
                                >
                                  <Trash2 className="mr-2 h-4 w-4" />Delete Staff
                                </DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        )}
      </CardContent>

      {/* Add Staff Dialog */}
      <Dialog open={addDialogOpen} onOpenChange={(o) => { setAddDialogOpen(o); if (!o) setIsAddSubmitting(false); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add New Staff Member</DialogTitle>
            <DialogDescription>Create a new staff account with login credentials and assign a role</DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[60vh]">
            <div className="space-y-4 p-1">
              <Separator />
              <div className="text-sm font-medium text-muted-foreground">Personal Information</div>
              <div className="space-y-2">
                <Label htmlFor="add-name">Full Name *</Label>
                <Input id="add-name" value={addForm.full_name} onChange={(e) => setAddForm((prev) => ({ ...prev, full_name: e.target.value }))} placeholder="John Doe" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="add-email">Email *</Label>
                <Input id="add-email" type="email" value={addForm.email} onChange={(e) => setAddForm((prev) => ({ ...prev, email: e.target.value }))} placeholder="john@company.com" />
                <p className="text-xs text-muted-foreground">Used for login - must be unique</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="add-phone">Phone</Label>
                <Input id="add-phone" value={addForm.phone} onChange={(e) => setAddForm((prev) => ({ ...prev, phone: e.target.value }))} placeholder="+91 1234567890" />
              </div>
              <Separator />
              <div className="text-sm font-medium text-muted-foreground">Role & Permissions</div>
              <div className="space-y-2">
                <Label htmlFor="add-role">Assign Role *</Label>
                <Select value={addForm.role} onValueChange={(value: AppRole) => setAddForm((prev) => ({ ...prev, role: value }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ROLES.map((role) => (<SelectItem key={role.value} value={role.value}>{role.label}</SelectItem>))}
                  </SelectContent>
                </Select>
                {addForm.role && (
                  <div className="flex items-start gap-2 p-2 rounded bg-muted/50">
                    <Info className="h-4 w-4 mt-0.5 text-muted-foreground flex-shrink-0" />
                    <p className="text-xs text-muted-foreground">{ROLES.find(r => r.value === addForm.role)?.description}</p>
                  </div>
                )}
              </div>
              <Separator />
              <div className="text-sm font-medium text-muted-foreground">Account Settings</div>
              <div className="space-y-2">
                <Label htmlFor="add-password">Password *</Label>
                <Input id="add-password" type="password" value={addForm.password} onChange={(e) => setAddForm((prev) => ({ ...prev, password: e.target.value }))} placeholder="••••••••" />
                <PasswordRequirements password={addForm.password} />
              </div>
            </div>
          </ScrollArea>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleAddStaff} disabled={isAddSubmitting || !addForm.email || !isPasswordValid(addForm.password) || !addForm.full_name}>
              {isAddSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Add Staff
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Staff Dialog */}
      <Dialog open={editDialogOpen} onOpenChange={(o) => { setEditDialogOpen(o); if (!o) { setIsEditSubmitting(false); setSelectedStaff(null); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit Staff Member</DialogTitle>
            <DialogDescription>Update staff information and role assignment</DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[60vh]">
            <div className="space-y-4 p-1">
              <div className="p-3 rounded-md bg-muted/50">
                <p className="text-sm font-medium">{selectedStaff?.full_name}</p>
                <p className="text-xs text-muted-foreground">{selectedStaff?.email}</p>
              </div>
              <Separator />
              <div className="text-sm font-medium text-muted-foreground">Personal Information</div>
              <div className="space-y-2">
                <Label htmlFor="edit-name">Full Name</Label>
                <Input id="edit-name" value={editForm.full_name} onChange={(e) => setEditForm((prev) => ({ ...prev, full_name: e.target.value }))} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-phone">Phone</Label>
                <Input id="edit-phone" value={editForm.phone} onChange={(e) => setEditForm((prev) => ({ ...prev, phone: e.target.value }))} />
              </div>
              <Separator />
              <div className="text-sm font-medium text-muted-foreground">Role Assignment</div>
              <div className="space-y-2">
                <Label htmlFor="edit-role">Role</Label>
                <Select value={editForm.role} onValueChange={(value: AppRole) => setEditForm((prev) => ({ ...prev, role: value }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ROLES.map((role) => (<SelectItem key={role.value} value={role.value}>{role.label}</SelectItem>))}
                  </SelectContent>
                </Select>
                {editForm.role && (
                  <div className="flex items-start gap-2 p-2 rounded bg-muted/50">
                    <Info className="h-4 w-4 mt-0.5 text-muted-foreground flex-shrink-0" />
                    <p className="text-xs text-muted-foreground">{ROLES.find(r => r.value === editForm.role)?.description}</p>
                  </div>
                )}
              </div>
            </div>
          </ScrollArea>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleEditStaff} disabled={isEditSubmitting}>
              {isEditSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reset Password Dialog */}
      <Dialog open={resetPasswordDialogOpen} onOpenChange={(o) => { setResetPasswordDialogOpen(o); if (!o) { setIsResetSubmitting(false); setSelectedStaff(null); setNewPassword(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reset Password</DialogTitle>
            <DialogDescription>Set a new password for {selectedStaff?.full_name || selectedStaff?.email}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="new-password">New Password *</Label>
              <Input id="new-password" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="••••••••" />
              <PasswordRequirements password={newPassword} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetPasswordDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleResetPassword} disabled={isResetSubmitting || !isPasswordValid(newPassword)}>
              {isResetSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Reset Password
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Deactivate/Activate Confirmation */}
      <AlertDialog open={deactivateConfirmOpen} onOpenChange={(o) => { setDeactivateConfirmOpen(o); if (!o) { setIsDeactivateSubmitting(false); setSelectedStaff(null); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {selectedStaff?.is_active ? "Deactivate" : "Activate"} Staff Member?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {selectedStaff?.is_active
                ? `"${selectedStaff?.full_name || selectedStaff?.email}" will no longer be able to access the system. You can reactivate them later.`
                : `"${selectedStaff?.full_name || selectedStaff?.email}" will regain access to the system with their assigned role.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeactivate}
              className={selectedStaff?.is_active ? "bg-destructive text-destructive-foreground" : ""}
            >
              {isDeactivateSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {selectedStaff?.is_active ? "Deactivate" : "Activate"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Staff Dialog */}
      <Dialog open={deleteDialogOpen} onOpenChange={(o) => { setDeleteDialogOpen(o); if (!o) { setIsDeleteSubmitting(false); setSelectedStaff(null); setDeleteStep(1); setTransferTarget(""); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-destructive">Delete Staff Member</DialogTitle>
            <DialogDescription>
              This permanently removes {selectedStaff?.full_name || selectedStaff?.email}'s access while preserving historical records
            </DialogDescription>
          </DialogHeader>

          {deleteStep === 1 && (
            <div className="space-y-4">
              <div className="p-3 rounded-md bg-muted/50">
                <p className="text-sm font-medium">{selectedStaff?.full_name}</p>
                <p className="text-xs text-muted-foreground">{selectedStaff?.email}</p>
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium">Current Responsibilities:</p>
                {loadingResponsibilities ? (
                  <div className="flex items-center gap-2 py-2"><Loader2 className="h-4 w-4 animate-spin" /><span className="text-sm text-muted-foreground">Loading...</span></div>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    {Object.entries(responsibilities).map(([table, count]) => (
                      <div key={table} className="flex justify-between p-2 border rounded text-sm">
                        <span className="capitalize">{table === "lead_collaborators" ? "Lead Collaborators" : table}</span>
                        <Badge variant="secondary">{count}</Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {responsibilityError && (
                <p className="text-sm text-destructive" role="alert">
                  Unable to verify responsibilities: {responsibilityError}. Deletion is blocked until the counts can be verified.
                </p>
              )}
              {totalResponsibilities > 0 && (
                <p className="text-sm text-amber-600">
                  ⚠️ {totalResponsibilities} assigned records must be transferred before deletion.
                </p>
              )}

              <DialogFooter>
                <Button variant="outline" onClick={() => setDeleteDialogOpen(false)}>Cancel</Button>
                <Button variant="destructive" onClick={() => setDeleteStep(2)} disabled={loadingResponsibilities || Boolean(responsibilityError)}>
                  Continue to Transfer
                </Button>
              </DialogFooter>
            </div>
          )}

          {deleteStep === 2 && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Transfer all responsibilities to:</Label>
                <Select value={transferTarget} onValueChange={setTransferTarget}>
                  <SelectTrigger><SelectValue placeholder="Select staff member" /></SelectTrigger>
                  <SelectContent>
                    {activeStaffForTransfer.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.canonicalFullName} — {ROLES.find(r => r.value === s.role)?.label || s.role}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {transferTarget && (
                <div className="p-3 rounded-md bg-destructive/10 border border-destructive/20 text-sm">
                  <p className="font-medium text-destructive">Confirm Deletion</p>
                  <p className="text-muted-foreground mt-1">
                    Assigned records across the 7 tables will be transferred to <strong>{activeStaffForTransfer.find((staff) => staff.id === transferTarget)?.canonicalFullName}</strong>. Collaborator memberships ({collaboratorCount}) will be removed. The account will be deactivated and login permanently banned. Historical created_by attribution, activity history, and attendance records will be preserved.
                  </p>
                </div>
              )}

              <DialogFooter>
                <Button variant="outline" onClick={() => setDeleteStep(1)}>Back</Button>
                <Button variant="destructive" onClick={handleDeleteStaff} disabled={isDeleteSubmitting || !transferTarget}>
                  {isDeleteSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Delete & Transfer
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* HR Settings Dialog */}
      <Dialog open={hrSettingsDialogOpen} onOpenChange={(o) => { setHrSettingsDialogOpen(o); if (!o) setHrSettingsStaff(null); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Briefcase className="h-5 w-5" />
              HR Settings — {hrSettingsStaff?.full_name || hrSettingsStaff?.email}
            </DialogTitle>
            <DialogDescription>
              Configure salary, schedule, attendance, and leave allocation
            </DialogDescription>
          </DialogHeader>
          {hrSettingsStaff && (
            <StaffHRSettingsPanel
              staffId={hrSettingsStaff.id}
              staffRole={hrSettingsStaff.role}
              staffName={hrSettingsStaff.full_name || hrSettingsStaff.email || ""}
            />
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
