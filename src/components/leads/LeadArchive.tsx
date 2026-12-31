import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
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
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from "@/components/ui/tooltip";
import { Label } from "@/components/ui/label";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Loader2, Search, Eye, RefreshCw, CalendarIcon, Archive, Clock } from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { useSearchParams } from "react-router-dom";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { fetchAllPages } from "@/lib/supabasePagination";
import { buildDynamicFilterOptions, matchesDynamicOptionFilter } from "@/lib/filterOptions";
import {
  canManageLostLeadArchive,
  cleanLostLeadDeepLinkSearch,
  resolveLostLeadDeepLinkState,
} from "@/lib/lostLeadDeepLink";
import {
  DESKTOP_MIN_LAYOUT_WIDTH,
  useDesktopWindow,
} from "@/contexts/DesktopWindowContext";
import { openProfileWindowOrFallback } from "@/components/desktop-windows/profileWindowFallback";
import { useAuth } from "@/contexts/AuthContext";

interface ArchivedLead {
  id: string;
  name: string;
  phone: string;
  lost_reason: string | null;
  lost_reason_notes: string | null;
  lost_at: string | null;
  lost_approved_by: string | null;
  assigned_to: string;
  cooling_off_due_date: string | null;
  created_at: string;
  updated_at: string;
  email: string | null;
  address: string | null;
  firm_name: string | null;
}

const LOST_REASON_LABELS: Record<string, string> = {
  price_too_high: "Price Too High",
  chose_competitor: "Chose Competitor",
  project_cancelled: "Project Cancelled",
  not_responding: "Not Responding",
  not_interested: "Not Interested",
  budget_constraint: "Budget Constraint",
  duplicate: "Duplicate Lead",
  other: "Other",
};

// All archive timestamps are rendered in IST (Asia/Kolkata) regardless of host TZ.
const istDateFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  year: "numeric",
});
const istDateTimeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: true,
});
const formatIstDate = (value: string | null | undefined): string =>
  value ? istDateFormat.format(new Date(value)) : "-";
const formatIstDateTime = (value: string | null | undefined): string =>
  value ? istDateTimeFormat.format(new Date(value)) : "-";

export function LeadArchive() {
  const { openProfileWindow, viewport } = useDesktopWindow();
  const isDesktopLayout = viewport.width >= DESKTOP_MIN_LAYOUT_WIDTH;
  const { role, isAdmin } = useAuth();
  const canManageArchive = canManageLostLeadArchive(role, isAdmin());
  const { toast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const deepLinkRequestIdRef = useRef(0);
  const [leads, setLeads] = useState<ArchivedLead[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [reasonFilter, setReasonFilter] = useState("all");
  const [reengageDateDialogOpen, setReengageDateDialogOpen] = useState(false);
  const [viewingLead, setViewingLead] = useState<ArchivedLead | null>(null);
  const [activityLog, setActivityLog] = useState<any[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [reengageLead, setReengageLead] = useState<ArchivedLead | null>(null);
  const [isReengaging, setIsReengaging] = useState(false);
  const [selectedLead, setSelectedLead] = useState<ArchivedLead | null>(null);
  const [newReengageDate, setNewReengageDate] = useState<Date | undefined>();

  const handleOpenArchivedLead = useCallback(
    (lead: ArchivedLead) => {
      const result = openProfileWindowOrFallback(
        openProfileWindow,
        {
          entityType: "lead",
          entityId: lead.id,
          title: lead.name,
          subtitle: lead.phone || undefined,
          isArchived: true,
          mode: "view",
        },
        isDesktopLayout ? "" : "#archived-lead",
        () => setViewingLead(lead),
      );
      if (result.status === "invalid" && !isDesktopLayout) {
        setViewingLead(lead);
      }
    },
    [isDesktopLayout, openProfileWindow],
  );

  const closeViewingLead = () => {
    setViewingLead(null);
    const cleaned = cleanLostLeadDeepLinkSearch(searchParams.toString(), "dialog-close");
    setSearchParams(new URLSearchParams(cleaned), { replace: true });
  };

  const fetchArchivedLeads = async () => {
    setLoading(true);
    try {
      // Paginate beyond the PostgREST page size so large archives never silently truncate.
      const { data, error } = await fetchAllPages<ArchivedLead>(async (from, to) => {
        const result = await supabase
          .from("leads")
          .select("*")
          .eq("status", "lost")
          .is("deleted_at", null)
          .order("lost_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to);
        return { data: result.data, error: result.error };
      });

      if (error) throw error;
      setLeads((data || []) as unknown as ArchivedLead[]);
    } catch (err) {
      console.error("Error fetching archived leads:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchArchivedLeads();
  }, []);

  useEffect(() => {
    const deepLink = resolveLostLeadDeepLinkState(searchParams.toString(), true);
    if (!deepLink.archiveRequested || !deepLink.leadId) return;

    const requestId = deepLinkRequestIdRef.current + 1;
    deepLinkRequestIdRef.current = requestId;
    let cancelled = false;

    const clearLeadIdFromUrl = () => {
      const cleaned = cleanLostLeadDeepLinkSearch(searchParams.toString(), "dialog-close");
      setSearchParams(new URLSearchParams(cleaned), { replace: true });
    };
    const localLead = leads.find((lead) => lead.id === deepLink.leadId);
    if (localLead) {
      handleOpenArchivedLead(localLead);
      clearLeadIdFromUrl();
      return () => {
        cancelled = true;
        if (deepLinkRequestIdRef.current === requestId) {
          deepLinkRequestIdRef.current += 1;
        }
      };
    }

    // Resolve the one requested row immediately; never wait for fetchAllPages().
    void (async () => {
      try {
        const { data, error } = await supabase
          .from("leads")
          .select("*")
          .eq("id", deepLink.leadId)
          .eq("status", "lost")
          .is("deleted_at", null)
          .maybeSingle();

        if (cancelled || deepLinkRequestIdRef.current !== requestId) return;
        if (error || !data) {
          toast({
            title: "Lead not found or you do not have access.",
            variant: "destructive",
          });
          clearLeadIdFromUrl();
          return;
        }
        handleOpenArchivedLead(data as unknown as ArchivedLead);
        clearLeadIdFromUrl();
      } catch {
        if (cancelled || deepLinkRequestIdRef.current !== requestId) return;
        toast({
          title: "Lead not found or you do not have access.",
          variant: "destructive",
        });
        clearLeadIdFromUrl();
      }
    })();

    return () => {
      cancelled = true;
      if (deepLinkRequestIdRef.current === requestId) {
        deepLinkRequestIdRef.current += 1;
      }
    };
  }, [searchParams, leads, setSearchParams, toast, handleOpenArchivedLead]);

  useEffect(() => {
    if (!viewingLead) {
      setActivityLog([]);
      return;
    }
    let isMounted = true;
    setActivityLoading(true);
    supabase
      .from("activity_log")
      .select("*")
      .eq("lead_id", viewingLead.id)
      .order("activity_timestamp", { ascending: false })
      .then(({ data, error }) => {
        if (!isMounted) return;
        if (error) {
          console.error("Error fetching activity log:", error);
        } else {
          setActivityLog(data || []);
        }
        setActivityLoading(false);
      });
    return () => {
      isMounted = false;
    };
  }, [viewingLead?.id]);

  // Dynamic lost-reason options: canonical tokens plus observed values (with
  // "Unspecified" whenever blank reasons exist in the archive).
  const lostReasonOptions = useMemo(
    () =>
      buildDynamicFilterOptions(
        Object.entries(LOST_REASON_LABELS).map(([value, label]) => ({ value, label })),
        leads.map((lead) => lead.lost_reason ?? ""),
        { includeUnspecified: true },
      ),
    [leads],
  );

  const filteredLeads = useMemo(() => {
    let result = leads;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter(
        (l) =>
          l.name.toLowerCase().includes(q) ||
          l.phone.includes(q) ||
          (l.email && l.email.toLowerCase().includes(q))
      );
    }
    if (reasonFilter !== "all") {
      result = result.filter((l) => matchesDynamicOptionFilter(l.lost_reason, [reasonFilter]));
    }
    return result;
  }, [leads, searchQuery, reasonFilter]);

  const handleReengage = async (lead: ArchivedLead) => {
    if (!canManageArchive) {
      toast({ title: "Only admins and managers can re-engage lost leads.", variant: "destructive" });
      return;
    }
    setIsReengaging(true);
    try {
      const { error } = await supabase
        .from('leads')
        .update({
          status: 'new',
          lost_at: null,
          lost_reason: null,
          lost_reason_notes: null,
          pending_lost_since: null,
          previous_status: null,
          cooling_off_due_date: null,
        })
        .eq('id', lead.id);

      if (error) throw error;
      toast({ title: 'Lead Re-engaged', description: `${lead.name} moved back to active leads.` });
      setReengageLead(null);
      fetchArchivedLeads();
    } catch (err: any) {
      toast({ title: 'Failed to re-engage', description: err.message, variant: 'destructive' });
    } finally {
      setIsReengaging(false);
    }
  };

  const handleSetReengageDate = (lead: ArchivedLead) => {
    setSelectedLead(lead);
    setNewReengageDate(lead.cooling_off_due_date ? new Date(lead.cooling_off_due_date) : undefined);
    setReengageDateDialogOpen(true);
  };

  const handleSaveReengageDate = async () => {
    if (!selectedLead || !newReengageDate) return;
    try {
      const { error } = await supabase
        .from("leads")
        .update({ cooling_off_due_date: format(newReengageDate, "yyyy-MM-dd") })
        .eq("id", selectedLead.id);

      if (error) throw error;
      toast({ title: "Re-engagement date updated" });
      setReengageDateDialogOpen(false);
      fetchArchivedLeads();
    } catch (err) {
      console.error("Error updating re-engagement date:", err);
      toast({ title: "Failed to update", variant: "destructive" });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search by name or phone..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-8"
          />
        </div>
        <Select value={reasonFilter} onValueChange={setReasonFilter}>
          <SelectTrigger className="w-48">
            <SelectValue placeholder="Filter by reason" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Reasons</SelectItem>
            {lostReasonOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin" />
        </div>
      ) : filteredLeads.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <Archive className="h-12 w-12 mx-auto mb-4 opacity-50" />
          <p>No archived leads found.</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/50">
                <TableHead className="min-w-[150px]">Lead Name</TableHead>
                <TableHead className="min-w-[100px]">Phone</TableHead>
                <TableHead className="min-w-[120px]">Lost Reason</TableHead>
                <TableHead className="min-w-[100px]">Lost Date</TableHead>
                <TableHead className="min-w-[100px]">Assigned To</TableHead>
                <TableHead className="min-w-[120px]">Re-engagement Due</TableHead>
                <TableHead className="min-w-[150px] text-center">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredLeads.map((lead) => (
                <TableRow
                  key={lead.id}
                  className="cursor-pointer hover:bg-muted/50"
                  onClick={() => handleOpenArchivedLead(lead)}
                >
                  <TableCell className="font-medium">{lead.name}</TableCell>
                  <TableCell>{lead.phone}</TableCell>
                  <TableCell>
                    <Badge variant="secondary" className="bg-red-100 text-red-700">
                      {LOST_REASON_LABELS[lead.lost_reason || ""] || lead.lost_reason || "-"}
                    </Badge>
                    {lead.lost_reason_notes && (
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="ml-1 text-xs text-muted-foreground cursor-help">ℹ️</span>
                          </TooltipTrigger>
                          <TooltipContent className="max-w-xs">
                            <p>{lead.lost_reason_notes}</p>
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatIstDate(lead.lost_at)}
                  </TableCell>
                  <TableCell className="text-sm">{lead.assigned_to}</TableCell>
                  <TableCell>
                    {lead.cooling_off_due_date ? (
                      <span
                        className={cn(
                          "text-sm",
                          new Date(lead.cooling_off_due_date) <= new Date()
                            ? "text-green-600 font-medium"
                            : "text-muted-foreground"
                        )}
                      >
                        {formatIstDate(lead.cooling_off_due_date)}
                        {new Date(lead.cooling_off_due_date) <= new Date() && " ✓ Due"}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-center gap-1">
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenArchivedLead(lead);
                              }}
                            >
                              <Eye className="h-4 w-4" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>View Lead</TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                      {canManageArchive && (
                        <>
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setReengageLead(lead);
                                  }}
                                >
                                  <RefreshCw className="h-4 w-4" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>Re-engage</TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleSetReengageDate(lead);
                                  }}
                                >
                                  <CalendarIcon className="h-4 w-4" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>Set Re-engagement Date</TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        </>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {/* View Lead Details Dialog */}
      <Dialog open={!!viewingLead} onOpenChange={(open) => !open && closeViewingLead()}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Archived Lead Details</DialogTitle>
          </DialogHeader>
          {viewingLead && (
            <Tabs defaultValue="info" className="mt-2">
              <TabsList className="w-full">
                <TabsTrigger value="info" className="flex-1">Contact Info</TabsTrigger>
                <TabsTrigger value="activity" className="flex-1">Activity History</TabsTrigger>
              </TabsList>

              <TabsContent value="info">
                <div className="grid grid-cols-2 gap-6 py-4">
                  <div className="space-y-4">
                    <div>
                      <Label className="text-muted-foreground text-xs uppercase tracking-wider">Lead Name</Label>
                      <p className="text-sm font-medium">{viewingLead.name}</p>
                    </div>
                    <div>
                      <Label className="text-muted-foreground text-xs uppercase tracking-wider">Phone</Label>
                      <p className="text-sm font-medium">{viewingLead.phone}</p>
                    </div>
                    <div>
                      <Label className="text-muted-foreground text-xs uppercase tracking-wider">Email</Label>
                      <p className="text-sm font-medium">{viewingLead.email || "-"}</p>
                    </div>
                    <div>
                      <Label className="text-muted-foreground text-xs uppercase tracking-wider">Address</Label>
                      <p className="text-sm font-medium">{viewingLead.address || "-"}</p>
                    </div>
                    <div>
                      <Label className="text-muted-foreground text-xs uppercase tracking-wider">Assigned To</Label>
                      <p className="text-sm font-medium">{viewingLead.assigned_to}</p>
                    </div>
                  </div>
                  <div className="space-y-4">
                    <div>
                      <Label className="text-muted-foreground text-xs uppercase tracking-wider">Lost Reason</Label>
                      <div>
                        <Badge variant="secondary" className="bg-red-100 text-red-700">
                          {LOST_REASON_LABELS[viewingLead.lost_reason || ""] || viewingLead.lost_reason || "-"}
                        </Badge>
                      </div>
                    </div>
                    <div>
                      <Label className="text-muted-foreground text-xs uppercase tracking-wider">Lost Date</Label>
                      <p className="text-sm font-medium">
                        {formatIstDateTime(viewingLead.lost_at)}
                      </p>
                    </div>
                    <div>
                      <Label className="text-muted-foreground text-xs uppercase tracking-wider">Re-engagement Due</Label>
                      <p className="text-sm font-medium">
                        {formatIstDate(viewingLead.cooling_off_due_date)}
                      </p>
                    </div>
                    {viewingLead.lost_reason_notes && (
                      <div>
                        <Label className="text-muted-foreground text-xs uppercase tracking-wider">Lost Reason Notes</Label>
                        <p className="text-sm text-muted-foreground mt-1 bg-muted p-2 rounded">{viewingLead.lost_reason_notes}</p>
                      </div>
                    )}
                  </div>
                </div>
              </TabsContent>

              <TabsContent value="activity" className="mt-4">
                {activityLoading ? (
                  <div className="flex justify-center py-8">
                    <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                  </div>
                ) : activityLog.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground text-sm">
                    No activity recorded for this lead.
                  </div>
                ) : (
                  <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
                    {activityLog.map((entry) => (
                      <div key={entry.id} className="flex gap-3 p-3 rounded-md bg-muted/40 border">
                        <div className="mt-0.5 shrink-0">
                          <Clock className="h-4 w-4 text-muted-foreground" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{entry.title}</p>
                          {entry.description && (
                            <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                              {entry.description}
                            </p>
                          )}
                          <p className="text-xs text-muted-foreground mt-1">
                            {entry.user_name} · {formatDistanceToNow(new Date(entry.activity_timestamp), { addSuffix: true })}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </TabsContent>
            </Tabs>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={closeViewingLead}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Re-engage Confirmation */}
      <AlertDialog open={!!reengageLead} onOpenChange={(open) => !open && setReengageLead(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Re-engage Lead?</AlertDialogTitle>
            <AlertDialogDescription>
              This will restore <strong>{reengageLead?.name}</strong> to the active leads list with status <strong>New</strong>.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => reengageLead && handleReengage(reengageLead)}
              disabled={isReengaging}
            >
              {isReengaging ? 'Re-engaging...' : 'Confirm Re-engage'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Re-engagement Date Dialog */}
      <Dialog open={reengageDateDialogOpen} onOpenChange={setReengageDateDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Set Re-engagement Date</DialogTitle>
          </DialogHeader>
          <div className="py-4">
            <p className="text-sm text-muted-foreground mb-4">
              Set a date to be reminded about re-engaging with{" "}
              <strong>{selectedLead?.name}</strong>.
            </p>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  className={cn(
                    "w-full justify-start text-left font-normal",
                    !newReengageDate && "text-muted-foreground"
                  )}
                >
                  <CalendarIcon className="mr-2 h-4 w-4" />
                  {newReengageDate ? format(newReengageDate, "PPP") : "Pick a date"}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={newReengageDate}
                  onSelect={setNewReengageDate}
                  initialFocus
                />
              </PopoverContent>
            </Popover>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReengageDateDialogOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleSaveReengageDate} disabled={!newReengageDate}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
