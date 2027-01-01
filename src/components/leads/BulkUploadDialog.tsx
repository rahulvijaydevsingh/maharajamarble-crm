import React, { useState, useRef, useCallback, useEffect } from "react";
import { format, addDays } from "date-fns";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Upload,
  FileSpreadsheet,
  Camera,
  Download,
  AlertTriangle,
  CheckCircle,
  XCircle,
  Loader2,
  Trash2,
  ChevronRight,
  ChevronLeft,
  SkipForward,
  Save,
  X,
  Keyboard,
  Clock,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { useTasks } from "@/hooks/useTasks";
import { 
  CONSTRUCTION_STAGES, 
  MATERIAL_INTERESTS, 
  LEAD_SOURCES,
  FOLLOW_UP_PRIORITIES,
  DESIGNATIONS,
  isProfessionalDesignation,
} from "@/constants/leadConstants";
import { useControlPanelSettings } from "@/hooks/useControlPanelSettings";
import { useSystemSettings } from "@/hooks/useSystemSettings";
import { extractGPSFromExif, coordinatesToPlusCode } from "@/lib/plusCode";
import { isRejectedAttachment, prepareAttachmentFile } from "@/lib/attachmentPreparation";
import { fetchAllPages } from "@/lib/supabasePagination";
import { ConstructionStage, LeadSource, FollowUpPriority } from "@/types/lead";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useActiveStaff } from "@/hooks/useActiveStaff";
import { PhotoLeadForm } from "./bulk-upload/PhotoLeadForm";
import { ColumnMappingStep } from "./bulk-upload/ColumnMappingStep";
import {
  detectBulkLeadColumns,
  mappedInitialNote,
  mappedValue,
  mappingScore,
  type BulkLeadField,
  type ColumnMapping,
} from "@/lib/bulkUploadColumnDetector";
import { normalizeDropdownValue, normalizeEmail, normalizeIdentityText, normalizePhone, normalizePriorityValue, toSnakeCase } from "@/lib/bulkUploadResolvers";
import { resolveToFullName } from "@/lib/staffIdentity";
import { normalizePhone10 } from "@/lib/phone";
import { isProfessionalDesignation as isCanonicalProfessionalDesignation } from "@/lib/professionalResolver";
import {
  checkActiveLeadPhoneDuplicate,
  formatDuplicateLeadBlockMessage,
  isDuplicateLeadDbError,
} from "@/lib/leadDuplicateCheck";

interface BulkUploadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLeadsCreated: () => void;
}

interface ParsedLead {
  name: string;
  phone: string;
  alternate_phone: string;
  email: string;
  source: string;
  address: string;
  status: string;
  priority: number;
  assigned_to: string;
  materials: string[];
  notes: string;
  construction_stage: string;
  estimated_quantity: string;
  referred_by: string;
  next_action_date: string;
  next_action_time: string;
  site_plus_code: string;
  designation: string;
  rowNumber: number;
  errors: string[];
  warnings: string[];
  isDuplicate: boolean;
  duplicateInfo?: string;
  excluded: boolean;
  professionalMatch: ProfessionalMatch;
  professionalDecision: ProfessionalDecision;
}

interface ProfessionalRecord {
  id: string;
  name: string;
  phone: string;
  alternate_phone: string | null;
  email: string | null;
  firm_name: string | null;
  professional_type: string;
}

type ProfessionalMatch =
  | { kind: "existing"; professional: ProfessionalRecord; matchedBy: "phone" | "email" }
  | { kind: "review"; candidates: ProfessionalRecord[] }
  | { kind: "new"; batchKey: string }
  | { kind: "none" };

type ProfessionalDecision = "auto" | "link-existing" | "create-new" | "no-link";

interface PhotoLeadData {
  id: string;
  file: File;
  previewUrl: string;
  // Contact Details
  designation: string;
  name: string;
  phone: string;
  alternatePhone: string;
  email: string;
  firmName: string;
  // Site Details
  siteLocation: string;
  sitePlusCode: string | null;
  constructionStage: ConstructionStage;
  estimatedQuantity: number | null;
  materialInterests: string[];
  otherMaterial: string;
  // Source & Assignment
  leadSource: LeadSource;
  assignedTo: string;
  referredBy: string;
  // Action Trigger
  followUpPriority: FollowUpPriority;
  nextActionDate: Date;
  nextActionTime: string;
  initialNote: string;
  // Status
  status: "pending" | "saved" | "skipped" | "duplicate";
  duplicateInfo?: string;
}

const STATUS_OPTIONS = ["new", "in-progress", "quoted", "deal_ready", "pending_lost", "lost"];
const BULK_BLOCKED_IMPORT_STATUSES = ["won", "deleted"];
const PRIORITY_OPTIONS = [
  { value: "1", label: "1 - Very High" },
  { value: "2", label: "2 - High" },
  { value: "3", label: "3 - Medium" },
  { value: "4", label: "4 - Low" },
  { value: "5", label: "5 - Very Low" },
];
const SOURCE_OPTIONS_FALLBACK = LEAD_SOURCES.map(s => s.label);

/** The maximum number of photos one bulk batch may contain. */
const MAX_BULK_PHOTOS = 50;

/** The maximum size of one photo (10 MiB), as advertised by the picker. */
const BULK_PHOTO_MAX_BYTES = 10 * 1024 * 1024;

/** The canonical MIME types a bulk site photo may use. */
const BULK_PHOTO_ALLOWED_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;

export function BulkUploadDialog({
  open,
  onOpenChange,
  onLeadsCreated,
}: BulkUploadDialogProps) {
  const { toast } = useToast();
  const { user, profile } = useAuth();
  const { staffMembers, loading: staffLoading } = useActiveStaff();
  const { addTask } = useTasks();
  const { getFieldOptions } = useControlPanelSettings();
  const { defaultRemindersEnabled } = useSystemSettings();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const [isPreparingPhotos, setIsPreparingPhotos] = useState(false);
  const isPreparingPhotosRef = useRef(false);
  const photoBatchTokenRef = useRef(0);

  const [activeTab, setActiveTab] = useState<"excel" | "photo">("excel");
  const [step, setStep] = useState<"upload" | "select-photos" | "mapping" | "validate" | "import" | "complete">("upload");

  // Excel upload state
  const [excelFile, setExcelFile] = useState<File | null>(null);
  const [rawExcelRows, setRawExcelRows] = useState<Record<string, unknown>[]>([]);
  const [excelHeaders, setExcelHeaders] = useState<string[]>([]);
  const [columnMapping, setColumnMapping] = useState<ColumnMapping>({});
  const uploadToAttachmentsBucket = async (file: File, path: string) => {
    const { error } = await supabase.storage.from('crm-attachments').upload(path, file, {
      contentType: file.type || undefined,
      upsert: false,
    });
    if (error) throw error;
  };

  const createAttachmentRecord = async (entityType: 'lead' | 'customer', entityId: string, file: { name: string; path: string; type?: string | null; size?: number | null; }) => {
    const { error } = await supabase.from('entity_attachments').insert({
      entity_type: entityType,
      entity_id: entityId,
      file_name: file.name,
      file_path: file.path,
      mime_type: file.type || null,
      file_size: file.size || null,
    });
    if (error) throw error;
  };

  const [parsedLeads, setParsedLeads] = useState<ParsedLead[]>([]);
  const [isValidating, setIsValidating] = useState(false);
  const [importProgress, setImportProgress] = useState(0);
  const [isImporting, setIsImporting] = useState(false);
  const [skipDuplicates, setSkipDuplicates] = useState(true);

  // Photo upload state
  const [photoLeads, setPhotoLeads] = useState<PhotoLeadData[]>([]);
  const photoPreviewUrlsRef = useRef<Set<string>>(new Set());
  const revokePhotoPreviewUrl = useCallback((url: string) => {
    URL.revokeObjectURL(url);
    photoPreviewUrlsRef.current.delete(url);
  }, []);
  const revokeAllPhotoPreviewUrls = useCallback(() => {
    photoPreviewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    photoPreviewUrlsRef.current.clear();
  }, []);
  const [currentPhotoIndex, setCurrentPhotoIndex] = useState(0);
  const [isExtractingGPS, setIsExtractingGPS] = useState(false);
  const [extractGPSEnabled, setExtractGPSEnabled] = useState(true);
  
  // Apply to remaining state
  const [applyToRemaining, setApplyToRemaining] = useState({
    enabled: false,
    leadSource: false,
    assignedTo: false,
    constructionStage: false,
    followUpPriority: false,
    materialInterests: false,
  });

  // Draft state
  const [lastSavedTime, setLastSavedTime] = useState<Date | null>(null);

  // Stats
  const [importedCount, setImportedCount] = useState(0);
  const [skippedCount, setSkippedCount] = useState(0);
  const [errorCount, setErrorCount] = useState(0);
  const [professionalsCreatedCount, setProfessionalsCreatedCount] = useState(0);
  const [professionalsLinkedCount, setProfessionalsLinkedCount] = useState(0);
  const [duplicateAttachedCount, setDuplicateAttachedCount] = useState(0);
  const [importResults, setImportResults] = useState<{
    imported: number;
    skipped: number;
    errors: number;
    verificationFailed: number;
  } | null>(null);

  // Keyboard shortcuts
  useEffect(() => {
    if (!open || step !== "validate" || activeTab !== "photo") return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        navigatePrevious();
      } else if (e.altKey && e.key === "ArrowRight" || (e.ctrlKey && e.key === "Enter")) {
        e.preventDefault();
        saveCurrentPhotoLead();
      } else if (e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        skipCurrentPhoto();
      } else if (e.ctrlKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        saveDraft();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, step, activeTab, currentPhotoIndex]);

  useEffect(() => () => {
    photoBatchTokenRef.current += 1;
    isPreparingPhotosRef.current = false;
    revokeAllPhotoPreviewUrls();
  }, [revokeAllPhotoPreviewUrls]);

  // Auto-save every 30 seconds
  useEffect(() => {
    if (step !== "validate" || activeTab !== "photo" || photoLeads.length === 0) return;

    const interval = setInterval(() => {
      saveDraft(true);
    }, 30000);

    return () => clearInterval(interval);
  }, [step, activeTab, photoLeads]);

  const resetState = () => {
    photoBatchTokenRef.current += 1;
    isPreparingPhotosRef.current = false;
    setIsPreparingPhotos(false);
    revokeAllPhotoPreviewUrls();
    setStep("upload");
    setExcelFile(null);
    setRawExcelRows([]);
    setExcelHeaders([]);
    setColumnMapping({});
    setParsedLeads([]);
    setPhotoLeads([]);
    setCurrentPhotoIndex(0);
    setImportProgress(0);
    setImportedCount(0);
    setSkippedCount(0);
    setErrorCount(0);
    setDuplicateAttachedCount(0);
    setImportResults(null);
    setIsValidating(false);
    setIsImporting(false);
    setApplyToRemaining({
      enabled: false,
      leadSource: false,
      assignedTo: false,
      constructionStage: false,
      followUpPriority: false,
      materialInterests: false,
    });
    setLastSavedTime(null);
  };

  // Enhanced template download with multiple sheets
  const downloadTemplate = async () => {
    try {
      // exceljs exposes named exports in Vite's browser bundle; using `.default`
      // makes Workbook undefined and prevents the template from being generated.
      const { Workbook } = await import("exceljs");
      const workbook = new Workbook();
      const sheet = workbook.addWorksheet("Lead Template");

      const cpSourceOptions = getFieldOptions("leads", "source");
      const cpStageOptions = getFieldOptions("leads", "construction_stage");
      const cpMaterialOptions = getFieldOptions("materials", "materials");

      const sourceLabels = (cpSourceOptions.length > 0 ? cpSourceOptions : LEAD_SOURCES).map((s: any) => s.label);
      const stageLabels = (cpStageOptions.length > 0 ? cpStageOptions : CONSTRUCTION_STAGES).map((s: any) => s.label);
      const materialLabels = (cpMaterialOptions.length > 0 ? cpMaterialOptions : MATERIAL_INTERESTS).map((m: any) => m.label);
      const staffNames = staffMembers.map(m => m.name);
      const statusLabels = [...STATUS_OPTIONS];
      const priorityLabels = PRIORITY_OPTIONS.map(p => p.label);
      const designationLabels = DESIGNATIONS.map(d => d.label);

      const columns = [
        { key: "name", header: "Name*", width: 22, list: null as string[] | null },
        { key: "phone", header: "Phone*", width: 16, list: null },
        { key: "alternate_phone", header: "Alternate Phone", width: 16, list: null },
        { key: "email", header: "Email", width: 26, list: null },
        { key: "designation", header: "Designation", width: 18, list: designationLabels },
        { key: "source", header: "Source*", width: 18, list: sourceLabels },
        { key: "address", header: "Address", width: 36, list: null },
        { key: "site_plus_code", header: "Site Plus Code", width: 20, list: null },
        { key: "priority", header: "Priority", width: 16, list: priorityLabels },
        { key: "assigned_to", header: "Assigned To", width: 20, list: staffNames },
        { key: "materials", header: "Materials", width: 26, list: null },
        { key: "status", header: "Status", width: 14, list: statusLabels },
        { key: "construction_stage", header: "Construction Stage", width: 20, list: stageLabels },
        { key: "estimated_quantity", header: "Estimated Quantity", width: 18, list: null },
        { key: "referred_by", header: "Referred By", width: 22, list: null },
        { key: "next_action_date", header: "Next Action Date", width: 16, list: null },
        { key: "next_action_time", header: "Next Action Time", width: 16, list: null },
        { key: "initial_note", header: "Initial Note", width: 40, list: null },
      ];

      sheet.columns = columns.map(c => ({ key: c.key, header: c.header, width: c.width }));
      const headerRow = sheet.getRow(1);
      headerRow.font = { bold: true, color: { argb: "FF1A1A2E" } };
      headerRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFC9A84C" } };
      headerRow.alignment = { vertical: "middle", horizontal: "center" };
      headerRow.height = 20;

      const exampleRow = sheet.addRow({
        name: "Rajesh Kumar",
        phone: "9876543210",
        alternate_phone: "9812345678",
        email: "rajesh@example.com",
        designation: "Owner",
        source: sourceLabels[0] || "Walk-in",
        address: "123 Main Street, Mohali",
        site_plus_code: "",
        priority: "3 - Medium",
        assigned_to: staffNames[0] || "Staff Member",
        materials: materialLabels.slice(0, 2).join(", "),
        status: "new",
        construction_stage: stageLabels[0] || "",
        estimated_quantity: "500 sq ft",
        referred_by: "",
        next_action_date: format(addDays(new Date(), 7), "dd-MM-yyyy"),
        next_action_time: "10:00",
        initial_note: "Initial contact made at showroom",
      });
      exampleRow.font = { color: { argb: "FF666666" }, italic: true };

      columns.forEach((col, idx) => {
        if (!col.list || col.list.length === 0) return;
        const colLetter = sheet.getColumn(idx + 1).letter;
        const formula = `"${col.list.slice(0, 50).join(",")}"`;
        for (let row = 3; row <= 1001; row++) {
          sheet.getCell(`${colLetter}${row}`).dataValidation = {
            type: "list",
            allowBlank: true,
            formulae: [formula],
            showErrorMessage: true,
            errorTitle: "Invalid value",
            error: "Please select a value from the dropdown list",
          };
        }
      });

      // Options Reference sheet
      const optSheet = workbook.addWorksheet("Options Reference");
      const optData: string[][] = [
        ["FIELD OPTIONS REFERENCE - Do not edit this sheet"], [""],
        ["Status Options"], ...statusLabels.map(s => [s]), [""],
        ["Priority Options"], ...priorityLabels.map(p => [p]), [""],
        ["Source Options"], ...sourceLabels.map(s => [s]), [""],
        ["Construction Stage Options"], ...stageLabels.map(s => [s]), [""],
        ["Materials Options"], ...materialLabels.map(m => [m]), [""],
        ["Assigned To Options"], ...staffNames.map(n => [n]),
      ];
      optData.forEach(r => optSheet.addRow(r));
      optSheet.getColumn(1).width = 35;

      // Instructions sheet
      const instrSheet = workbook.addWorksheet("Instructions");
      [
        ["LEAD IMPORT TEMPLATE - INSTRUCTIONS"], [""],
        ["REQUIRED FIELDS (marked with *):"],
        ["  Name*, Phone* (10 digits, unique), Source*"],
        [""],
        ["OPTIONAL FIELDS:"],
        ["  Site Plus Code: Google Maps Plus Code (e.g. 7JWF+XC Mohali)"],
        ["  Priority, Assigned To, Status, Materials (comma-separated),"],
        ["  Construction Stage, Next Action Date (DD-MM-YYYY)"],
        [""],
        ["NOTES:"],
        ["  1. Data starts from Row 3 (Row 2 is an example - delete it)"],
        ["  2. Dropdowns pre-filled from live CRM settings"],
        ["  3. Max 1000 leads, 5MB file size"],
      ].forEach(r => instrSheet.addRow(r));
      instrSheet.getColumn(1).width = 80;

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "lead_import_template.xlsx";
      a.click();
      URL.revokeObjectURL(url);

      toast({ title: "Template Downloaded", description: "Dropdowns are pre-filled with your live CRM staff and settings." });
    } catch (err) {
      console.error("Template generation failed:", err);
      toast({ title: "Failed to generate template", variant: "destructive" });
    }
  };

  // Helper function used by the photo flow and legacy templates.
  const getColumnValue = (row: Record<string, any>, possibleHeaders: string[]): string => {
    // First try exact match
    for (const header of possibleHeaders) {
      if (row[header] !== undefined && row[header] !== null && row[header] !== "") {
        return row[header].toString().trim();
      }
    }
    // Then try case-insensitive match (strip *, spaces)
    const rowKeys = Object.keys(row);
    for (const header of possibleHeaders) {
      const headerNorm = header.toLowerCase().replace(/[*\s]/g, '');
      const match = rowKeys.find(k => k.toLowerCase().replace(/[*\s]/g, '') === headerNorm);
      if (match && row[match] !== undefined && row[match] !== null && row[match] !== "") {
        return row[match].toString().trim();
      }
    }
    return "";
  };

  const updateColumnMapping = (header: string, field: BulkLeadField | null) => {
    setColumnMapping((current) => ({ ...current, [header]: field }));
  };

  const handleExcelUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // File size validation (5MB max)
    if (file.size > 5 * 1024 * 1024) {
      toast({ title: "File too large", description: "Maximum file size is 5MB", variant: "destructive" });
      return;
    }

    // File extension validation
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (!ext || !['xlsx', 'xls', 'csv'].includes(ext)) {
      toast({ title: "Invalid file type", description: "Only .xlsx, .xls, and .csv files are allowed", variant: "destructive" });
      return;
    }

    setExcelFile(file);
    setIsValidating(true);
    setStep("validate");

    try {
      const XLSX = await import("xlsx");
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data);
      const sheetName = workbook.SheetNames[0];
      const sheet = workbook.Sheets[sheetName];
      
      // Parse sheet with headers from first row - data starts from second row
      const jsonData = XLSX.utils.sheet_to_json(sheet, { 
        header: 0,  // Use first row as headers
        defval: "", // Default empty values
      }) as Record<string, any>[];

      const headers = Object.keys(jsonData[0] ?? {});
      if (headers.length === 0) {
        toast({ title: "No columns found", description: "The first row must contain column headers.", variant: "destructive" });
        setStep("upload");
        return;
      }

      const detectedMapping = detectBulkLeadColumns(headers);
      setRawExcelRows(jsonData);
      setExcelHeaders(headers);
      setColumnMapping(detectedMapping);

      if (mappingScore(detectedMapping) >= 0.7) {
        toast({ title: "Standard file detected", description: `${Object.values(detectedMapping).filter(Boolean).length} columns mapped automatically.` });
        await validateExcelRows(jsonData, detectedMapping);
      } else {
        setStep("mapping");
      }
    } catch (error) {
      console.error("Error parsing Excel:", error);
      toast({
        title: "Error parsing file",
        description: error instanceof Error
          ? error.message
          : "Could not load spreadsheet tools. Please check your connection and try again.",
        variant: "destructive",
      });
      setStep("upload");
    } finally {
      setIsValidating(false);
    }
  };

  const validateExcelRows = async (uploadedRows: Record<string, unknown>[], mapping: ColumnMapping) => {
    setIsValidating(true);
    setStep("validate");
    try {
      const dataRows = uploadedRows.filter((row, idx) => {
        if (idx !== 0) return true;
        return normalizeIdentityText(mappedValue(row, mapping, "name")) !== "john doe";
      });
      const parsed: ParsedLead[] = [];
      const existingRecords = await fetchExistingRecords();
      const newProfessionalKeys = new Map<string, string>();
      const seenBatchOwnerPhones = new Set<string>();
      const seenBatchAnyPhones = new Set<string>();

      for (let i = 0; i < dataRows.length; i++) {
        const row = dataRows[i];
        const errors: string[] = [];
        const warnings: string[] = [];

        const name = mappedValue(row, mapping, "name");
        const phoneRaw = mappedValue(row, mapping, "phone");
        const altPhoneRaw = mappedValue(row, mapping, "alternate_phone");
        const sourceLabel = mappedValue(row, mapping, "source");
        const stageLabel = mappedValue(row, mapping, "construction_stage");
        const designationLabel = mappedValue(row, mapping, "designation");

        const cpSourceOptions = getFieldOptions("leads", "source");
        const sourceMaster = cpSourceOptions.length > 0 ? cpSourceOptions : LEAD_SOURCES;
        const source = normalizeDropdownValue(sourceLabel, sourceMaster);
        if (sourceLabel && !source) warnings.push(`Unrecognized source "${sourceLabel}" — defaulted to Other`);

        const cpStageOptions = getFieldOptions("leads", "construction_stage");
        const stageMaster = cpStageOptions.length > 0 ? cpStageOptions : CONSTRUCTION_STAGES;
        const construction_stage = normalizeDropdownValue(stageLabel, stageMaster);
        if (stageLabel && !construction_stage) warnings.push(`Unrecognized construction stage "${stageLabel}" — saved as ${toSnakeCase(stageLabel)}`);

        const cpStatusOptions = getFieldOptions("leads", "status");
        const parsedStatus = normalizeDropdownValue(mappedValue(row, mapping, "status"), cpStatusOptions) || "new";
        const status = BULK_BLOCKED_IMPORT_STATUSES.includes(parsedStatus.trim().toLowerCase())
          ? "new"
          : parsedStatus;
        const cpPriorityOptions = getFieldOptions("leads", "priority");
        const priorityInput = mappedValue(row, mapping, "priority");
        const priorityValue = normalizeDropdownValue(priorityInput, cpPriorityOptions);
        const priority = priorityValue && /^\d+$/.test(priorityValue)
          ? Number(priorityValue)
          : normalizePriorityValue(priorityInput, construction_stage || stageLabel);

        const cpDesignationOptions = getFieldOptions("leads", "designation");
        const designationMaster = cpDesignationOptions.length > 0 ? cpDesignationOptions : DESIGNATIONS;
        const designation = normalizeDropdownValue(designationLabel, designationMaster) || "owner";
        if (designationLabel && !designation) warnings.push(`Unrecognized designation "${designationLabel}" — defaulted to Owner`);

        const cpMaterialOptions = getFieldOptions("materials", "materials");
        const materialMaster = cpMaterialOptions.length > 0 ? cpMaterialOptions : MATERIAL_INTERESTS;
        const materialsRaw = mappedValue(row, mapping, "materials");
        const materials = materialsRaw
          ? materialsRaw.split(",").map((material) => normalizeDropdownValue(material, materialMaster) || toSnakeCase(material)).filter(Boolean)
          : [];

        // Check required fields
        if (!name) {
          errors.push("Name is required");
        }

        const phone = normalizePhone(phoneRaw);
        if (!phone) {
          errors.push("Phone is required");
        } else if (phone.length !== 10) {
          errors.push("Phone must be 10 digits");
        }

        const alternate_phone = normalizePhone(altPhoneRaw);
        if (alternate_phone && alternate_phone.length !== 10) {
          warnings.push("Alternate Phone must be 10 digits — dropped");
        }

        const leadOrCustomerMatch = existingRecords.nonProfessionalByPhone.get(phone) ?? existingRecords.nonProfessionalByPhone.get(alternate_phone);
        let isDuplicate = !!leadOrCustomerMatch;
        const duplicateInfo = leadOrCustomerMatch?.label ?? "";
        if (leadOrCustomerMatch) warnings.push(`Duplicate: ${leadOrCustomerMatch.label}`);

        const phone10 = normalizePhone10(phoneRaw) || "";
        const isProfessionalRow = isCanonicalProfessionalDesignation(designation);
        if (phone10.length === 10) {
          const duplicateOutcome = await checkActiveLeadPhoneDuplicate(phone10, designation);
          if (duplicateOutcome.ok === false) {
            errors.push("Active lead duplicate verification failed. Retry validation before importing this row.");
          } else if (duplicateOutcome.result.blocked) {
            isDuplicate = true;
            errors.push(formatDuplicateLeadBlockMessage(duplicateOutcome.result));
          } else if (isProfessionalRow && seenBatchOwnerPhones.has(phone10)) {
            isDuplicate = true;
            errors.push("An owner lead with this phone already appears in this import batch.");
          } else if (!isProfessionalRow && seenBatchAnyPhones.has(phone10)) {
            isDuplicate = true;
            errors.push("This phone already appears in another active lead row in this import batch.");
          }
          if (!isDuplicate && errors.length === 0) {
            seenBatchAnyPhones.add(phone10);
            if (!isProfessionalRow) seenBatchOwnerPhones.add(phone10);
          }
        }

        // Validate email
        const email = mappedValue(row, mapping, "email");
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          warnings.push("Invalid email format");
        }

        // W6 (NEW-13): resolve the imported assignee through the shared
        // identity resolver per INVARIANT-04 — spreadsheet emails/UUIDs are
        // mapped to a real active staff full_name or safely defaulted, never
        // written raw into assigned_to. Imported source values are already
        // canonicalized case-insensitively against the active Control Panel
        // options (value or label) by normalizeDropdownValue above.
        const assignedToRaw = mappedValue(row, mapping, "assigned_to");
        const assignedToName = resolveToFullName(
          assignedToRaw,
          staffMembers,
          staffMembers[0]?.name || "",
        );
        if (!assignedToName) errors.push("An active staff assignee is required for this lead.");

        const notes = mappedInitialNote(row, mapping);

        // Calculate actual row number in Excel (header is row 1, data starts row 2)
        const actualRowNumber = i + 2; // +2 because we skip example row "John Doe" if present

        const professionalMatch = resolveProfessionalMatch({
          name,
          firmName: mappedValue(row, mapping, "firm_name"),
          phone,
          alternatePhone: alternate_phone,
          email,
          designation,
          records: existingRecords.professionals,
          newProfessionalKeys,
        });
        if (professionalMatch.kind === "existing") warnings.push(`Will link to existing professional: ${professionalMatch.professional.name} (${professionalMatch.matchedBy})`);
        if (professionalMatch.kind === "review") warnings.push("Possible professional match requires a decision before import");
        if (professionalMatch.kind === "new") warnings.push("A new professional will be created and shared with matching rows in this file");

        parsed.push({
          name,
          phone,
          alternate_phone,
          email,
          source: source || "other",
          address: mappedValue(row, mapping, "address"),
          status,
          priority,
          assigned_to: assignedToName,
          materials,
          notes,
          construction_stage: construction_stage || null,
          estimated_quantity: mappedValue(row, mapping, "estimated_quantity"),
          referred_by: mappedValue(row, mapping, "referred_by"),
          next_action_date: mappedValue(row, mapping, "next_action_date"),
          next_action_time: mappedValue(row, mapping, "next_action_time"),
          site_plus_code: mappedValue(row, mapping, "site_plus_code"),
          designation,
          rowNumber: actualRowNumber,
          errors,
          warnings,
          isDuplicate,
          duplicateInfo,
          excluded: false,
          professionalMatch,
          professionalDecision: "auto",
        });
      }

      // Flag phones that repeat within this same file (DB snapshot above
      // only catches numbers that already existed before this upload).
      const phoneOccurrences = new Map<string, number>();
      parsed.forEach(p => {
        if (p.phone) phoneOccurrences.set(p.phone, (phoneOccurrences.get(p.phone) || 0) + 1);
      });
      parsed.forEach(p => {
        if (p.phone && (phoneOccurrences.get(p.phone) || 0) > 1) {
          p.warnings.push("Same phone appears more than once in this file");
        }
      });

      setParsedLeads(parsed);
    } catch (error) {
      console.error("Error parsing Excel:", error);
      toast({ title: "Error parsing file", variant: "destructive" });
      setStep("upload");
    } finally {
      setIsValidating(false);
    }
  };

  const fetchExistingRecords = async (): Promise<{
    nonProfessionalByPhone: Map<string, { label: string }>;
    professionals: ProfessionalRecord[];
  }> => {
    const [leadsRes, professionalsRes, customersRes] = await Promise.all([
      // Active leads only, paged deterministically: a single unbounded select
      // silently stops at PostgREST's 1000-row default, so duplicates beyond
      // the first page would slip through the pre-import check. Converted
      // leads are customers now and must not count as duplicate leads.
      fetchAllPages<{ id: string; phone: string | null; alternate_phone: string | null; name: string }>(async (from, to) =>
        await supabase
          .from("leads")
          .select("id, phone, alternate_phone, name")
          .or("is_converted.is.null,is_converted.eq.false")
          .is("deleted_at", null)
          .neq("status", "deleted")
          .order("id", { ascending: true })
          .range(from, to),
      ),
      fetchAllPages<ProfessionalRecord>(async (from, to) =>
        await supabase
          .from("professionals")
          .select("id, phone, alternate_phone, name, email, firm_name, professional_type")
          .order("id", { ascending: true })
          .range(from, to),
      ),
      fetchAllPages<{ id: string; phone: string | null; alternate_phone: string | null; name: string }>(async (from, to) =>
        await supabase
          .from("customers")
          .select("id, phone, alternate_phone, name")
          .order("id", { ascending: true })
          .range(from, to),
      ),
    ]);
    if (leadsRes.error) {
      // Fail closed: without a complete phone snapshot the validation step
      // cannot be trusted to flag duplicates.
      throw leadsRes.error;
    }
    if (professionalsRes.error) throw professionalsRes.error;
    if (customersRes.error) throw customersRes.error;
    const nonProfessionalByPhone = new Map<string, { label: string }>();
    leadsRes.data.forEach((lead) => {
      if (lead.phone) nonProfessionalByPhone.set(normalizePhone(lead.phone), { label: `Lead: ${lead.name}` });
      if (lead.alternate_phone) nonProfessionalByPhone.set(normalizePhone(lead.alternate_phone), { label: `Lead: ${lead.name}` });
    });
    customersRes.data?.forEach((c: any) => {
      if (c.phone) nonProfessionalByPhone.set(normalizePhone(c.phone), { label: `Customer: ${c.name}` });
      if (c.alternate_phone) nonProfessionalByPhone.set(normalizePhone(c.alternate_phone), { label: `Customer: ${c.name}` });
    });
    return { nonProfessionalByPhone, professionals: (professionalsRes.data ?? []) as ProfessionalRecord[] };
  };

  const fetchExistingPhones = async (): Promise<Map<string, { label: string; isProfessionalMatch: boolean }>> => {
    const { nonProfessionalByPhone, professionals } = await fetchExistingRecords();
    const map = new Map<string, { label: string; isProfessionalMatch: boolean }>();
    professionals.forEach((professional) => {
      [professional.phone, professional.alternate_phone].forEach((value) => {
        const phone = normalizePhone(value || "");
        if (phone) map.set(phone, { label: `Professional: ${professional.name} (${professional.professional_type})`, isProfessionalMatch: true });
      });
    });
    nonProfessionalByPhone.forEach((match, phone) => map.set(phone, { ...match, isProfessionalMatch: false }));
    return map;
  };

  const resolveProfessionalMatch = ({
    name,
    firmName,
    phone,
    alternatePhone,
    email,
    designation,
    records,
    newProfessionalKeys,
  }: {
    name: string;
    firmName: string;
    phone: string;
    alternatePhone: string;
    email: string;
    designation: string;
    records: ProfessionalRecord[];
    newProfessionalKeys: Map<string, string>;
  }): ProfessionalMatch => {
    const identifierPhones = new Set([phone, alternatePhone].filter(Boolean));
    const normalizedEmail = normalizeEmail(email);
    const identifierMatch = records.find((professional) =>
      identifierPhones.has(normalizePhone(professional.phone)) ||
      identifierPhones.has(normalizePhone(professional.alternate_phone || "")) ||
      (normalizedEmail.length > 0 && normalizeEmail(professional.email || "") === normalizedEmail),
    );
    if (identifierMatch) {
      const matchedBy = normalizedEmail.length > 0 && normalizeEmail(identifierMatch.email || "") === normalizedEmail &&
        !identifierPhones.has(normalizePhone(identifierMatch.phone)) &&
        !identifierPhones.has(normalizePhone(identifierMatch.alternate_phone || ""))
        ? "email"
        : "phone";
      return { kind: "existing", professional: identifierMatch, matchedBy };
    }

    const normalizedName = normalizeIdentityText(name);
    const normalizedFirm = normalizeIdentityText(firmName);
    const candidates = records.filter((professional) => {
      const sameName = normalizedName.length > 2 && normalizeIdentityText(professional.name) === normalizedName;
      const sameFirm = normalizedFirm.length > 2 && normalizeIdentityText(professional.firm_name || "") === normalizedFirm;
      return sameName || (sameFirm && normalizedName.length > 2);
    });
    if (candidates.length > 0) return { kind: "review", candidates };
    if (!isProfessionalDesignation(designation)) return { kind: "none" };

    const batchKey = normalizeEmail(email) || phone || `${normalizedName}|${normalizedFirm}`;
    if (!newProfessionalKeys.has(batchKey)) newProfessionalKeys.set(batchKey, batchKey);
    return { kind: "new", batchKey };
  };

  const handleImport = async () => {
    const creatorName = profile?.full_name?.trim();
    if (!creatorName) {
      toast({ title: "Import unavailable", description: "Your staff profile needs a valid full name before importing leads.", variant: "destructive" });
      return;
    }
    setIsImporting(true);
    setStep("import");
    setImportProgress(0);

    const unresolvedRows = parsedLeads.filter((lead) =>
      !lead.excluded && lead.errors.length === 0 && lead.professionalMatch.kind === "review" && lead.professionalDecision === "auto",
    );
    if (unresolvedRows.length > 0) {
      toast({ title: "Professional matches need review", description: `${unresolvedRows.length} selected row${unresolvedRows.length === 1 ? "" : "s"} need a link or keep-separate decision.`, variant: "destructive" });
      return;
    }

    const validLeads = parsedLeads.filter(
      (lead) => lead.errors.length === 0 && (!skipDuplicates || !lead.isDuplicate) && !lead.excluded
    );

    // Upload the Excel file once and attach it to every created lead
    let excelAttachmentPath: string | null = null;
    if (excelFile) {
      try {
        const safeName = excelFile.name.replace(/\s+/g, "-").replace(/[^a-zA-Z0-9._-]/g, "");
        excelAttachmentPath = `imports/${crypto.randomUUID()}-${safeName}`;
        await uploadToAttachmentsBucket(excelFile, excelAttachmentPath);
      } catch (e) {
        console.error('Excel upload failed:', e);
        excelAttachmentPath = null;
      }
    }

    let imported = 0;
    let errors = 0;
    let professionalsCreated = 0;
    let professionalsLinked = 0;
    const importProfessionalCache = new Map<string, string>();
    const importBatchId = crypto.randomUUID();
    const seenBatchOwnerPhones = new Set<string>();
    const seenBatchAnyPhones = new Set<string>();
    let duplicateRowsSkipped = 0;
    /**
     * Rows the authoritative duplicate check could NOT answer. They are not
     * duplicates — they are unverified, and they are reported separately.
     */
    let verificationFailedCount = 0;
    let professionalDuplicateWarnings = 0;
    let professionalLinkWarnings = 0;

    for (let i = 0; i < validLeads.length; i++) {
      const lead = validLeads[i];

      try {
        const dueDate = lead.next_action_date || format(addDays(new Date(), 2), "yyyy-MM-dd");
        const dueTime = lead.next_action_time || "10:00";
        const phone10 = normalizePhone10(lead.phone) || "";
        const isProfessionalRow = isCanonicalProfessionalDesignation(lead.designation);
        const batchConflict = phone10.length === 10 && (
          (isProfessionalRow && seenBatchOwnerPhones.has(phone10)) ||
          (!isProfessionalRow && seenBatchAnyPhones.has(phone10))
        );
        if (phone10.length === 10) {
          const duplicateOutcome = await checkActiveLeadPhoneDuplicate(phone10, lead.designation);
          if (duplicateOutcome.ok === false) {
            // The authoritative check did not answer. The row is UNVERIFIED,
            // not a duplicate, and it must be reported as such: it is counted
            // ONLY as a verification failure (which flows into the Skipped
            // tile) — incrementing `errors` here as well double-counted every
            // verification failure in both the Errors and Skipped tiles.
            verificationFailedCount += 1;
            continue;
          }
          if (duplicateOutcome.result.blocked || batchConflict) {
            duplicateRowsSkipped += 1;
            continue;
          }
        }

        const { data: insertedLead, error } = await supabase
          .from("leads")
          .insert({
          name: lead.name,
          phone: lead.phone,
          alternate_phone: lead.alternate_phone && lead.alternate_phone.length === 10 ? lead.alternate_phone : null,
          email: lead.email || null,
          designation: lead.designation,
          source: lead.source,
          address: lead.address || null,
           site_location: lead.address || null,
          status: lead.status,
          priority: lead.priority,
          assigned_to: lead.assigned_to,
          created_by: creatorName,
          material_interests: lead.materials.length > 0 ? lead.materials : null,
          notes: lead.notes || null,
          construction_stage: lead.construction_stage || null,
          estimated_quantity: lead.estimated_quantity ? parseInt(lead.estimated_quantity) : null,
          site_plus_code: lead.site_plus_code || null,
          next_follow_up: dueDate,
           import_batch_id: importBatchId,
           import_method: "bulk_upload",
        })
        .select('id')
        .single();

        if (error) {
          if (isDuplicateLeadDbError(error)) {
            // A duplicate is a skip, not an error — counting it twice inflated
            // both the "Skipped" and the "Errors" tile.
            duplicateRowsSkipped += 1;
          } else {
            errors++;
            console.error("Insert error:", error);
          }
        } else {
          imported++;
          if (phone10.length === 10) {
            seenBatchAnyPhones.add(phone10);
            if (!isProfessionalRow) seenBatchOwnerPhones.add(phone10);
          }

          // Resolve the reviewed deterministic match before any professional is created.
          let primaryProfessionalId: string | null = null;
          if (lead.professionalDecision !== "no-link" && lead.professionalMatch.kind !== "none") {
            const forcedProfessional = lead.professionalDecision === "link-existing" && lead.professionalMatch.kind === "review"
              ? lead.professionalMatch.candidates[0]
              : lead.professionalMatch.kind === "existing"
                ? lead.professionalMatch.professional
                : null;
            const newProfessionalKey = lead.professionalMatch.kind === "new" ? lead.professionalMatch.batchKey : "";

            if (forcedProfessional) {
              primaryProfessionalId = forcedProfessional.id;
              professionalsLinked++;
            } else if (newProfessionalKey && importProfessionalCache.has(newProfessionalKey)) {
              primaryProfessionalId = importProfessionalCache.get(newProfessionalKey) || null;
              if (primaryProfessionalId) professionalsLinked++;
            } else if (newProfessionalKey) {
              const { data: insertedProfessional, error: insertError } = await supabase
                .from("professionals")
                .insert([{
                  name: lead.name,
                  phone: lead.phone,
                  alternate_phone: lead.alternate_phone && lead.alternate_phone.length === 10 ? lead.alternate_phone : null,
                  email: lead.email || null,
                  firm_name: null,
                  address: lead.address || null,
                  professional_type: lead.designation,
                  status: "active",
                  priority: 3,
                  assigned_to: lead.assigned_to,
                  site_plus_code: lead.site_plus_code || null,
                  added_via_lead_id: insertedLead?.id || null,
                  import_batch_id: importBatchId,
                }])
                .select("id")
                .single();

              if (insertError) {
                console.error("BulkUpload: Failed to insert professional:", insertError);
                if (insertError.code === "23505") professionalDuplicateWarnings++;
                else professionalLinkWarnings++;
              }
              if (insertedProfessional) {
                primaryProfessionalId = insertedProfessional.id;
                importProfessionalCache.set(newProfessionalKey, insertedProfessional.id);
                professionalsCreated++;
              }
            }

            if (primaryProfessionalId && insertedLead?.id) {
              const { error: upsertError } = await supabase
                .from("lead_professionals")
                .upsert(
                  {
                    lead_id: insertedLead.id,
                    professional_id: primaryProfessionalId,
                    is_primary_contact: true,
                    contact_designation: lead.designation,
                  },
                  { onConflict: "lead_id,professional_id" }
                );

              if (upsertError) {
                console.error("BulkUpload: Failed to upsert lead_professionals relation:", upsertError);
                professionalLinkWarnings++;
              }
            }
          }

          if (insertedLead?.id) {
            try {
              await addTask({
                title: `Follow-up: ${lead.name}`,
                description: lead.notes || "Initial follow-up for imported lead",
                type: "Follow-up Call",
                priority: lead.priority === 1 ? "High" : lead.priority === 2 ? "High" : lead.priority === 3 ? "Medium" : "Low",
                status: "Pending",
                assigned_to: lead.assigned_to,
                due_date: dueDate,
                due_time: dueTime,
                reminder: defaultRemindersEnabled,
                reminder_time: defaultRemindersEnabled ? "30" : null,
                lead_id: insertedLead.id,
                created_by: creatorName,
                ...(primaryProfessionalId
                  ? { related_entity_type: "professional", related_entity_id: primaryProfessionalId }
                  : {}),
              });
            } catch (taskError) {
              console.error("Auto-task creation failed for imported lead:", taskError);
            }
          }

          if (excelAttachmentPath && insertedLead?.id) {
            try {
              await createAttachmentRecord('lead', insertedLead.id, {
                name: excelFile?.name || 'lead_import.xlsx',
                path: excelAttachmentPath,
                type: excelFile?.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                size: excelFile?.size || null,
              });
            } catch (e) {
              console.error('Failed attaching import file to lead:', e);
            }
          }
        }
      } catch (err) {
        errors++;
        console.error("Import error:", err);
      }

      setImportProgress(Math.round(((i + 1) / validLeads.length) * 100));
    }

    if (professionalDuplicateWarnings + professionalLinkWarnings > 0) {
      toast({
        title: "Professional links need attention",
        description: `Professional duplicate warnings: ${professionalDuplicateWarnings}. Professional link/creation warnings: ${professionalLinkWarnings}.${professionalDuplicateWarnings > 0 ? " A professional with this phone already exists. Ask an admin to link them to this lead." : ""}`,
        variant: "destructive",
      });
    }

    if (duplicateRowsSkipped > 0) {
      toast({
        title: "Duplicate rows skipped",
        description: `${duplicateRowsSkipped} duplicate active lead row(s) skipped`,
        variant: "destructive",
      });
    }
    if (verificationFailedCount > 0) {
      toast({
        title: "Duplicate verification failed",
        description: `${verificationFailedCount} row(s) could not be verified and were not imported`,
        variant: "destructive",
      });
    }

    const skipped = parsedLeads.filter(
      (lead) => lead.errors.length > 0 || (skipDuplicates && lead.isDuplicate) || lead.excluded
    ).length + duplicateRowsSkipped + verificationFailedCount;

    setImportedCount(imported);
    setSkippedCount(skipped);
    setErrorCount(errors);
    setImportResults({ imported, skipped, errors, verificationFailed: verificationFailedCount });
    setProfessionalsCreatedCount(professionalsCreated);
    setProfessionalsLinkedCount(professionalsLinked);
    setIsImporting(false);
    setStep("complete");
    onLeadsCreated();
  };

  // Photo Upload Handlers
  const handlePhotoSelection = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isPreparingPhotosRef.current) {
      e.target.value = "";
      return;
    }
    const files = e.target.files;
    if (!files || files.length === 0) {
      e.target.value = "";
      return;
    }
    // Copy the FileList before clearing the input so the same files can be selected again.
    const selectedFiles = Array.from(files);
    e.target.value = "";

    isPreparingPhotosRef.current = true;
    setIsPreparingPhotos(true);
    const batchToken = ++photoBatchTokenRef.current;
    const newPhotoLeads: PhotoLeadData[] = [];

    try {
      // Replacing a batch revokes every earlier preview before staging the new one.
      revokeAllPhotoPreviewUrls();
      setPhotoLeads([]);
      setCurrentPhotoIndex(0);

      const cappedFiles = selectedFiles.slice(0, MAX_BULK_PHOTOS);
      const skipped: string[] = [];

      for (let i = 0; i < cappedFiles.length; i++) {
        const originalFile = cappedFiles[i];
        let sitePlusCode: string | null = null;

        if (extractGPSEnabled) {
          try {
            const gpsData = await extractGPSFromExif(originalFile);
            if (photoBatchTokenRef.current !== batchToken) {
              newPhotoLeads.forEach((lead) => {
                if (photoPreviewUrlsRef.current.has(lead.previewUrl)) revokePhotoPreviewUrl(lead.previewUrl);
              });
              return;
            }
            if (gpsData) {
              sitePlusCode = coordinatesToPlusCode(gpsData.latitude, gpsData.longitude);
            }
          } catch (error) {
            if (photoBatchTokenRef.current !== batchToken) {
              newPhotoLeads.forEach((lead) => {
                if (photoPreviewUrlsRef.current.has(lead.previewUrl)) revokePhotoPreviewUrl(lead.previewUrl);
              });
              return;
            }
            console.error("GPS extraction failed for", originalFile.name);
          }
        }

        const prepared = await prepareAttachmentFile(originalFile, {
          allowedMimes: BULK_PHOTO_ALLOWED_MIMES,
          maxBytes: BULK_PHOTO_MAX_BYTES,
          compressionPreset: "standard",
          verifyPdfMagicBytes: false,
        });
        if (photoBatchTokenRef.current !== batchToken) {
          newPhotoLeads.forEach((lead) => {
            if (photoPreviewUrlsRef.current.has(lead.previewUrl)) revokePhotoPreviewUrl(lead.previewUrl);
          });
          return;
        }
        if (isRejectedAttachment(prepared)) {
          skipped.push(`${originalFile.name} — ${prepared.message}`);
          continue;
        }

        const file = prepared.file;
        const previewUrl = URL.createObjectURL(file);
        photoPreviewUrlsRef.current.add(previewUrl);
        newPhotoLeads.push({
          id: `photo_${Date.now()}_${i}_${Math.random().toString(36).substr(2, 9)}`,
          file,
          previewUrl,
          designation: "owner",
          name: "",
          phone: "",
          alternatePhone: "",
          email: "",
          firmName: "",
          siteLocation: "",
          sitePlusCode,
          constructionStage: "plastering",
          estimatedQuantity: null,
          materialInterests: [],
          otherMaterial: "",
          leadSource: "field_visit",
          assignedTo: staffMembers[0]?.id || "",
          referredBy: "",
          followUpPriority: "normal",
          nextActionDate: addDays(new Date(), 2),
          nextActionTime: "10:00",
          initialNote: `Photo uploaded on ${format(new Date(), "PPP")}`,
          status: "pending",
        });
      }

      if (photoBatchTokenRef.current !== batchToken) {
        newPhotoLeads.forEach((lead) => {
          if (photoPreviewUrlsRef.current.has(lead.previewUrl)) revokePhotoPreviewUrl(lead.previewUrl);
        });
        return;
      }

      if (selectedFiles.length > MAX_BULK_PHOTOS) {
        toast({
          title: "Photo limit reached",
          description: `Only the first ${MAX_BULK_PHOTOS} photos were added — the limit is ${MAX_BULK_PHOTOS} photos per batch.`,
          variant: "destructive",
        });
      }
      if (skipped.length > 0) {
        toast({
          title: skipped.length === 1 ? "A photo was skipped" : `${skipped.length} photos were skipped`,
          description: skipped.slice(0, 3).join(" · ") + (skipped.length > 3 ? ` · +${skipped.length - 3} more` : ""),
          variant: "destructive",
        });
      }
      if (newPhotoLeads.length === 0) return;

      if (photoBatchTokenRef.current !== batchToken) {
        newPhotoLeads.forEach((lead) => {
          if (photoPreviewUrlsRef.current.has(lead.previewUrl)) revokePhotoPreviewUrl(lead.previewUrl);
        });
        return;
      }
      setPhotoLeads(newPhotoLeads);
      setStep("select-photos");
    } finally {
      if (photoBatchTokenRef.current === batchToken) {
        isPreparingPhotosRef.current = false;
        setIsPreparingPhotos(false);
      }
    }
  };

  const removePhotoFromBatch = (index: number) => {
    const removed = photoLeads[index];
    if (removed) revokePhotoPreviewUrl(removed.previewUrl);
    const updated = photoLeads.filter((_, i) => i !== index);
    setPhotoLeads(updated);
    if (updated.length === 0) {
      setStep("upload");
    }
  };

  const startPhotoProcessing = async () => {
    if (extractGPSEnabled) {
      setIsExtractingGPS(true);
      
      // Extract GPS from all photos
      const updatedLeads = await Promise.all(
        photoLeads.map(async (lead) => {
          try {
            const gpsData = await extractGPSFromExif(lead.file);
            if (gpsData) {
              const plusCode = coordinatesToPlusCode(gpsData.latitude, gpsData.longitude);
              return { ...lead, sitePlusCode: plusCode };
            }
          } catch (error) {
            console.error("GPS extraction failed for", lead.file.name);
          }
          return lead;
        })
      );
      
      setPhotoLeads(updatedLeads);
      setIsExtractingGPS(false);
    }
    
    setStep("validate");
  };

  const updateCurrentPhotoLead = <K extends keyof PhotoLeadData>(field: K, value: PhotoLeadData[K]) => {
    setPhotoLeads(prev => {
      const updated = [...prev];
      updated[currentPhotoIndex] = { ...updated[currentPhotoIndex], [field]: value };
      return updated;
    });
  };

  const navigatePrevious = () => {
    if (currentPhotoIndex > 0) {
      setCurrentPhotoIndex(prev => prev - 1);
    }
  };

  const scrollPhotoFormToTop = () => {
    const viewport = document.querySelector(
      "#photo-lead-form [data-radix-scroll-area-viewport]"
    ) as HTMLElement | null;
    viewport?.scrollTo({ top: 0, behavior: "smooth" });

    // Focus first input after the scroll animation starts
    window.setTimeout(() => {
      const firstInput = document.querySelector(
        "#photo-lead-form input:not([disabled])"
      ) as HTMLInputElement | null;
      firstInput?.focus();
    }, 250);
  };

  const skipCurrentPhoto = () => {
    setPhotoLeads(prev => {
      const updated = [...prev];
      updated[currentPhotoIndex] = { ...updated[currentPhotoIndex], status: "skipped" };
      return updated;
    });
    setSkippedCount(prev => prev + 1);

    if (currentPhotoIndex < photoLeads.length - 1) {
      setCurrentPhotoIndex(prev => prev + 1);
    } else {
      checkBatchComplete();
    }
  };

  const saveCurrentPhotoLead = async () => {
    const lead = photoLeads[currentPhotoIndex];
    
    // Validate required fields
    if (!lead.name.trim()) {
      toast({ title: "Name is required", variant: "destructive" });
      return;
    }
    if (!lead.phone || lead.phone.length !== 10) {
      toast({ title: "Valid 10-digit phone number is required", variant: "destructive" });
      return;
    }

    // Recheck against every active lead across staff before uploading or saving.
    const duplicateOutcome = await checkActiveLeadPhoneDuplicate(lead.phone, lead.designation);
    if (duplicateOutcome.ok === false) {
      toast({ title: "Duplicate check unavailable", description: "The phone could not be verified. Retry before saving.", variant: "destructive" });
      return;
    }
    if (duplicateOutcome.result.blocked) {
      setPhotoLeads((prev) => prev.map((item, index) => index === currentPhotoIndex
        ? { ...item, status: "duplicate", duplicateInfo: duplicateOutcome.result.reason || "Active lead exists" }
        : item));
      toast({ title: "Duplicate lead blocked", description: formatDuplicateLeadBlockMessage(duplicateOutcome.result), variant: "destructive" });
      return;
    }

    // Local list remains a supplemental visible-record warning.
    const existingPhones = await fetchExistingPhones();
    if (!isCanonicalProfessionalDesignation(lead.designation) && existingPhones.has(lead.phone)) {
      setPhotoLeads(prev => {
        const updated = [...prev];
        updated[currentPhotoIndex] = { 
          ...updated[currentPhotoIndex], 
          status: "duplicate",
          duplicateInfo: existingPhones.get(lead.phone)?.label
        };
        return updated;
      });
      toast({ 
        title: "Duplicate Phone Found", 
        description: `This phone belongs to: ${existingPhones.get(lead.phone)?.label ?? "an existing record"}`,
        variant: "destructive" 
      });
      return;
    }

    try {
      const assignedMember = staffMembers.find(m => m.id === lead.assignedTo) || staffMembers[0];
      const createdBy = profile?.full_name?.trim();
      if (!createdBy || !assignedMember?.name?.trim()) {
        toast({ title: "Lead not saved", description: "A valid staff profile and assigned staff name are required before saving.", variant: "destructive" });
        return;
      }

      // Upload photo first (so attachment tab can show it immediately)
      let photoPath: string | null = null;
      try {
        const safeName = lead.file.name.replace(/\s+/g, "-").replace(/[^a-zA-Z0-9._-]/g, "");
        photoPath = `lead-photos/${crypto.randomUUID()}-${safeName}`;
        await uploadToAttachmentsBucket(lead.file, photoPath);
      } catch (e) {
        console.error('Photo upload failed:', e);
        photoPath = null;
      }

      const { data: insertedLead, error } = await supabase
        .from("leads")
        .insert({
        name: lead.name,
        phone: lead.phone,
        alternate_phone: lead.alternatePhone || null,
        email: lead.email || null,
        designation: lead.designation,
        firm_name: lead.firmName || null,
        source: LEAD_SOURCES.find(s => s.value === lead.leadSource)?.label || lead.leadSource,
        address: lead.siteLocation || null,
        site_location: lead.siteLocation || null,
        site_plus_code: lead.sitePlusCode,
        site_photo_url: photoPath,
        construction_stage: lead.constructionStage,
        estimated_quantity: lead.estimatedQuantity,
        material_interests: lead.materialInterests.length > 0 
          ? (lead.otherMaterial ? [...lead.materialInterests, lead.otherMaterial] : lead.materialInterests)
          : (lead.otherMaterial ? [lead.otherMaterial] : null),
        status: "new",
        priority: lead.followUpPriority === "urgent" ? 1 : lead.followUpPriority === "normal" ? 3 : 5,
        assigned_to: assignedMember.name,
        created_by: createdBy,
        notes: lead.initialNote ? `${lead.initialNote}${lead.referredBy ? ` | Referred by: ${lead.referredBy}` : ''}` : (lead.referredBy ? `Referred by: ${lead.referredBy}` : null),
        next_follow_up: `${format(lead.nextActionDate, "yyyy-MM-dd")}T${lead.nextActionTime || '10:00'}:00`,
        // created_by is the canonical staff full name resolved for this import
        // (INVARIANT-04). The database default is never used for it.
        })
        .select("id")
        .single();

      if (error) throw error;

      if (insertedLead?.id && photoPath) {
        try {
          await createAttachmentRecord('lead', insertedLead.id, {
            name: lead.file.name,
            path: photoPath,
            type: lead.file.type || 'image/*',
            size: lead.file.size,
          });
        } catch (e) {
          console.error('Failed creating attachment record for photo:', e);
        }
      }

      // Auto-create follow-up task (non-blocking; must not fail lead save)
      if (insertedLead?.id) {
        try {
          await addTask({
            title: `First Follow-up: ${lead.name}`,
            description: lead.initialNote || "Initial follow-up for new lead",
            type: "Follow-up Call",
            priority:
              lead.followUpPriority === "urgent"
                ? "High"
                : lead.followUpPriority === "normal"
                ? "Medium"
                : "Low",
            status: "Pending",
            assigned_to: assignedMember?.name || staffMembers[0]?.name || "Unassigned",
            due_date: format(lead.nextActionDate, "yyyy-MM-dd"),
            due_time: lead.nextActionTime || "10:00",
            lead_id: insertedLead.id,
            created_by: createdBy,
          });
        } catch (taskError) {
          console.error("Task creation failed for photo lead:", taskError);
          toast({
            title: "Lead saved, but task creation failed",
            description: "You can create the follow-up task manually from Tasks.",
            variant: "destructive",
          });
        }
      }

      setPhotoLeads(prev => {
        const updated = [...prev];
        updated[currentPhotoIndex] = { ...updated[currentPhotoIndex], status: "saved" };
        return updated;
      });
      setImportedCount(prev => prev + 1);

      scrollPhotoFormToTop();

      // Apply values to remaining if enabled
      if (applyToRemaining.enabled && currentPhotoIndex < photoLeads.length - 1) {
        applyValuesToRemaining();
      }

      if (currentPhotoIndex < photoLeads.length - 1) {
        setCurrentPhotoIndex(prev => prev + 1);
      } else {
        checkBatchComplete();
      }
    } catch (error) {
      console.error("Error saving photo lead:", error);
      toast({
        title: isDuplicateLeadDbError(error) ? "Duplicate lead blocked" : "Error saving lead",
        description: isDuplicateLeadDbError(error)
          ? "An active lead already uses this phone number. This photo lead was not saved."
          : error instanceof Error ? error.message : "Please retry.",
        variant: "destructive",
      });
    }
  };

  const applyValuesToRemaining = () => {
    const currentLead = photoLeads[currentPhotoIndex];
    
    setPhotoLeads(prev => {
      return prev.map((lead, index) => {
        if (index <= currentPhotoIndex || lead.status !== "pending") return lead;
        
        return {
          ...lead,
          ...(applyToRemaining.leadSource && { leadSource: currentLead.leadSource }),
          ...(applyToRemaining.assignedTo && { assignedTo: currentLead.assignedTo }),
          ...(applyToRemaining.constructionStage && { constructionStage: currentLead.constructionStage }),
          ...(applyToRemaining.followUpPriority && { followUpPriority: currentLead.followUpPriority }),
          ...(applyToRemaining.materialInterests && { materialInterests: currentLead.materialInterests }),
        };
      });
    });
  };

  const checkBatchComplete = () => {
    const hasSkipped = photoLeads.some(l => l.status === "skipped");
    setStep("complete");
    onLeadsCreated();
  };

  const saveDraft = (silent = false) => {
    // In a real app, this would save to localStorage or server
    setLastSavedTime(new Date());
    if (!silent) {
      toast({ title: "Draft Saved", description: "You can continue later." });
    }
  };

  const processSkippedPhotos = () => {
    const firstSkippedIndex = photoLeads.findIndex(l => l.status === "skipped");
    if (firstSkippedIndex !== -1) {
      // Reset skipped photos to pending
      setPhotoLeads(prev => prev.map(l => l.status === "skipped" ? { ...l, status: "pending" } : l));
      setCurrentPhotoIndex(firstSkippedIndex);
      setStep("validate");
    }
  };

  const currentLead = photoLeads[currentPhotoIndex];
  const validLeadsCount = parsedLeads.filter((l) => l.errors.length === 0 && !l.excluded).length;
  const errorLeadsCount = parsedLeads.filter((l) => l.errors.length > 0).length;
  const duplicateLeadsCount = parsedLeads.filter((l) => l.isDuplicate && !l.excluded).length;
  const pendingProfessionalReviewCount = parsedLeads.filter((l) => !l.excluded && l.errors.length === 0 && l.professionalMatch.kind === "review" && l.professionalDecision === "auto").length;
  const importCount = skipDuplicates ? validLeadsCount - duplicateLeadsCount : validLeadsCount;

  const toggleRowExcluded = (idx: number, checked: boolean) => {
    setParsedLeads((prev) => prev.map((l, i) => (i === idx ? { ...l, excluded: !checked } : l)));
  };

  const toggleAllExcluded = (checked: boolean) => {
    setParsedLeads((prev) => prev.map((l) => (l.errors.length > 0 ? l : { ...l, excluded: !checked })));
  };

  const updateProfessionalDecision = (index: number, decision: ProfessionalDecision, professionalId?: string) => {
    setParsedLeads((current) => current.map((lead, idx) => {
      if (idx !== index || lead.professionalMatch.kind !== "review") return lead;
      const selected = professionalId
        ? lead.professionalMatch.candidates.find((candidate) => candidate.id === professionalId)
        : lead.professionalMatch.candidates[0];
      const newProfessionalKey = normalizeEmail(lead.email) || lead.phone || `${normalizeIdentityText(lead.name)}|${normalizeIdentityText(lead.address)}`;
      return {
        ...lead,
        professionalDecision: decision,
        professionalMatch: decision === "link-existing" && selected
          ? { kind: "existing", professional: selected, matchedBy: "phone" }
          : decision === "create-new"
            ? { kind: "new", batchKey: newProfessionalKey }
          : lead.professionalMatch,
      };
    }));
  };
  const completedCount = photoLeads.filter(l => l.status === "saved").length;
  const pendingCount = photoLeads.filter(l => l.status === "pending").length;
  const skippedPhotoCount = photoLeads.filter(l => l.status === "skipped").length;

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) resetState();
        onOpenChange(isOpen);
      }}
    >
      <DialogContent className="sm:max-w-[900px] max-h-[90vh] flex flex-col overflow-hidden">
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <Upload className="h-5 w-5" />
            Bulk Lead Upload
          </DialogTitle>
          <DialogDescription>
            Import multiple leads from Excel/CSV or upload site photos to create leads.
          </DialogDescription>
        </DialogHeader>

        {/* Upload Selection Step */}
        {step === "upload" && (
          <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as "excel" | "photo")} className="flex-1">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="excel" className="gap-2">
                <FileSpreadsheet className="h-4 w-4" />
                Excel/CSV Upload
              </TabsTrigger>
              <TabsTrigger value="photo" className="gap-2">
                <Camera className="h-4 w-4" />
                Photo Upload
              </TabsTrigger>
            </TabsList>

            <TabsContent value="excel" className="mt-4 space-y-4">
              <div className="flex justify-between items-center">
                <p className="text-sm text-muted-foreground">
                  Download our template with multiple sheets for options reference.
                </p>
                <Button variant="outline" size="sm" onClick={downloadTemplate}>
                  <Download className="mr-2 h-4 w-4" />
                  Download Template
                </Button>
              </div>

              <div
                className="border-2 border-dashed rounded-lg p-8 text-center cursor-pointer hover:border-primary transition-colors"
                onClick={() => fileInputRef.current?.click()}
              >
                <FileSpreadsheet className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
                <p className="text-lg font-medium">Click to upload or drag and drop</p>
                <p className="text-sm text-muted-foreground mt-1">
                  Accepts .xlsx, .xls, .csv (Max 5MB, up to 1000 leads)
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  onChange={handleExcelUpload}
                />
              </div>
            </TabsContent>

            <TabsContent value="photo" className="mt-4 space-y-4">
              <p className="text-sm text-muted-foreground">
                Upload site photos to create leads using the Smart Lead Entry form. GPS coordinates will be extracted automatically.
              </p>

              <div
                className="border-2 border-dashed rounded-lg p-8 text-center cursor-pointer hover:border-primary transition-colors"
                onClick={() => !isPreparingPhotos && photoInputRef.current?.click()}
                aria-disabled={isPreparingPhotos}
              >
                <Camera className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
                <p className="text-lg font-medium">{isPreparingPhotos ? "Preparing photos…" : "📷 Select Photos to Create Leads"}</p>
                <p className="text-sm text-muted-foreground mt-1">
                  Accepts .jpg, .jpeg, .png, .heic (Max 10MB per photo, up to 50 photos)
                </p>
                <input
                  ref={photoInputRef}
                  type="file"
                  disabled={isPreparingPhotos}
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={handlePhotoSelection}
                />
              </div>
            </TabsContent>
          </Tabs>
        )}

        {step === "mapping" && activeTab === "excel" && (
          <ColumnMappingStep
            headers={excelHeaders}
            mapping={columnMapping}
            onChange={updateColumnMapping}
            onBack={() => setStep("upload")}
            onContinue={() => { void validateExcelRows(rawExcelRows, columnMapping); }}
          />
        )}

        {/* Photo Selection Preview Step */}
        {step === "select-photos" && activeTab === "photo" && (
          <div className="flex-1 flex flex-col overflow-hidden">
            <div className="flex items-center justify-between mb-4">
              <span className="font-medium">Selected: {photoLeads.length} photos</span>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="extractGPS"
                  checked={extractGPSEnabled}
                  onCheckedChange={(checked) => setExtractGPSEnabled(checked === true)}
                />
                <Label htmlFor="extractGPS" className="text-sm">
                  ☑️ Extract GPS coordinates from all photos
                </Label>
              </div>
            </div>

            <ScrollArea className="flex-1 border rounded-lg p-4">
              <div className="grid grid-cols-4 md:grid-cols-6 gap-3">
                {photoLeads.map((photo, index) => (
                  <div key={photo.id} className="relative group">
                    <img
                      src={photo.previewUrl}
                      alt={`Photo ${index + 1}`}
                      className="w-full aspect-square object-cover rounded-lg border"
                    />
                    <Button
                      type="button"
                      variant="destructive"
                      size="icon"
                      onClick={() => removePhotoFromBatch(index)}
                      className="absolute -top-2 -right-2 h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity"
                    >
                      <X className="h-3 w-3" />
                    </Button>
                    <span className="absolute bottom-1 left-1 bg-black/60 text-white text-xs px-1.5 py-0.5 rounded">
                      {index + 1}
                    </span>
                  </div>
                ))}
              </div>
            </ScrollArea>

            <div className="flex justify-between items-center mt-4 pt-4 border-t">
              <Button variant="outline" onClick={() => setStep("upload")}>
                Cancel
              </Button>
              <Button onClick={startPhotoProcessing} disabled={isExtractingGPS}>
                {isExtractingGPS ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Extracting GPS...
                  </>
                ) : (
                  <>
                    Start Processing →
                    <ChevronRight className="ml-2 h-4 w-4" />
                  </>
                )}
              </Button>
            </div>
          </div>
        )}

        {/* Excel Validation Step */}
        {step === "validate" && activeTab === "excel" && (
          <div className="flex-1 overflow-hidden flex flex-col">
            {isValidating ? (
              <div className="flex-1 flex items-center justify-center">
                <Loader2 className="h-8 w-8 animate-spin" />
                <span className="ml-2">Validating data...</span>
              </div>
            ) : (
              <>
                <div className="flex gap-4 mb-4">
                  <Badge variant="outline" className="gap-1">
                    <CheckCircle className="h-3 w-3 text-green-500" />
                    Valid: {validLeadsCount}
                  </Badge>
                  <Badge variant="outline" className="gap-1">
                    <XCircle className="h-3 w-3 text-red-500" />
                    Errors: {errorLeadsCount}
                  </Badge>
                  <Badge variant="outline" className="gap-1">
                    <AlertTriangle className="h-3 w-3 text-amber-500" />
                    Duplicates: {duplicateLeadsCount}
                  </Badge>
                  {pendingProfessionalReviewCount > 0 && (
                    <Badge variant="outline" className="gap-1">
                      <AlertTriangle className="h-3 w-3 text-amber-500" />
                      Professional review: {pendingProfessionalReviewCount}
                    </Badge>
                  )}
                </div>

                <div className="flex items-center gap-2 mb-4">
                  <Checkbox
                    id="skipDuplicates"
                    checked={skipDuplicates}
                    onCheckedChange={(checked) => setSkipDuplicates(checked === true)}
                  />
                  <Label htmlFor="skipDuplicates">Skip duplicate phone numbers</Label>
                </div>

                <div className="flex-1 min-h-0 border rounded-md overflow-auto" style={{ maxHeight: 'calc(90vh - 280px)' }}>
                  <div style={{ minWidth: '1400px' }}>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-10">
                            <Checkbox
                              checked={parsedLeads.length > 0 && parsedLeads.filter(l => l.errors.length === 0).every(l => !l.excluded) && parsedLeads.some(l => l.errors.length === 0)}
                              onCheckedChange={(checked) => toggleAllExcluded(checked === true)}
                              aria-label="Select all"
                            />
                          </TableHead>
                          <TableHead className="w-12">Row</TableHead>
                          <TableHead className="min-w-[120px]">Name</TableHead>
                          <TableHead className="min-w-[120px]">Phone</TableHead>
                          <TableHead className="min-w-[120px]">Designation</TableHead>
                          <TableHead className="min-w-[100px]">Source</TableHead>
                          <TableHead className="min-w-[100px]">Status</TableHead>
                          <TableHead className="min-w-[150px]">Email</TableHead>
                          <TableHead className="min-w-[80px]">Priority</TableHead>
                          <TableHead className="min-w-[120px]">Assigned To</TableHead>
                          <TableHead className="min-w-[150px]">Materials</TableHead>
                          <TableHead className="min-w-[120px]">Construction</TableHead>
                          <TableHead className="min-w-[150px]">Address</TableHead>
                          <TableHead className="min-w-[100px]">Qty</TableHead>
                           <TableHead className="min-w-[240px]">Professional relationship</TableHead>
                          <TableHead className="min-w-[200px]">Issues</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {parsedLeads.map((lead, idx) => (
                          <TableRow
                            key={idx}
                            className={[
                              lead.excluded && "opacity-40",
                              lead.errors.length > 0 ? "bg-destructive/10" : lead.isDuplicate ? "bg-amber-500/10" : "",
                            ].filter(Boolean).join(" ")}
                          >
                            <TableCell>
                              <Checkbox
                                checked={!lead.excluded && lead.errors.length === 0}
                                disabled={lead.errors.length > 0}
                                onCheckedChange={(checked) => toggleRowExcluded(idx, checked === true)}
                                aria-label={`Import row ${lead.rowNumber}`}
                              />
                            </TableCell>
                            <TableCell>{lead.rowNumber}</TableCell>
                            <TableCell>{lead.name || "-"}</TableCell>
                            <TableCell>{lead.phone || "-"}</TableCell>
                            <TableCell>{DESIGNATIONS.find(d => d.value === lead.designation)?.label || lead.designation}</TableCell>
                            <TableCell>{lead.source || "-"}</TableCell>
                            <TableCell>{lead.status}</TableCell>
                            <TableCell>{lead.email || "-"}</TableCell>
                            <TableCell>{lead.priority || "-"}</TableCell>
                            <TableCell>{lead.assigned_to || "-"}</TableCell>
                            <TableCell className="text-xs">{lead.materials?.join(", ") || "-"}</TableCell>
                            <TableCell>{lead.construction_stage || "-"}</TableCell>
                            <TableCell className="text-xs max-w-[150px] truncate">{lead.address || "-"}</TableCell>
                            <TableCell>{lead.estimated_quantity || "-"}</TableCell>
                             <TableCell className="text-xs">
                               {lead.professionalMatch.kind === "existing" && (
                                 <Badge variant="secondary">Link: {lead.professionalMatch.professional.name}</Badge>
                               )}
                               {lead.professionalMatch.kind === "new" && (
                                 <Badge variant="outline">Create new professional</Badge>
                               )}
                               {lead.professionalMatch.kind === "none" && "No professional relationship"}
                               {lead.professionalMatch.kind === "review" && (
                                 <div className="space-y-2">
                                   <Select onValueChange={(value) => updateProfessionalDecision(idx, "link-existing", value)}>
                                     <SelectTrigger className="h-8"><SelectValue placeholder="Select possible match" /></SelectTrigger>
                                     <SelectContent>
                                       {lead.professionalMatch.candidates.map((candidate) => (
                                         <SelectItem key={candidate.id} value={candidate.id}>{candidate.name}{candidate.firm_name ? ` — ${candidate.firm_name}` : ""}</SelectItem>
                                       ))}
                                     </SelectContent>
                                   </Select>
                                   <div className="flex gap-2">
                                     <Button size="sm" variant="outline" onClick={() => updateProfessionalDecision(idx, "create-new")}>Keep separate</Button>
                                     <Button size="sm" variant="ghost" onClick={() => updateProfessionalDecision(idx, "no-link")}>No relationship</Button>
                                   </div>
                                 </div>
                               )}
                             </TableCell>
                            <TableCell>
                              {lead.errors.length > 0 && (
                                <div className="text-xs text-destructive">{lead.errors.join(", ")}</div>
                              )}
                              {lead.warnings.length > 0 && (
                                <div className="text-xs text-amber-600">{lead.warnings.join(", ")}</div>
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>

                <div className="flex justify-between mt-4 pt-4 border-t">
                  <Button variant="outline" onClick={() => setStep("upload")}>
                    Back
                  </Button>
                  <Button onClick={handleImport} disabled={importCount === 0 || pendingProfessionalReviewCount > 0}>
                    Import {importCount} Leads
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {/* Photo Lead Entry Step - Smart Form Integration */}
        {step === "validate" && activeTab === "photo" && photoLeads.length > 0 && currentLead && (
          <div className="flex-1 flex flex-col overflow-hidden min-h-0">
            {/* Batch Navigation Header */}
            <div className="flex items-center justify-between py-2 px-3 bg-muted rounded-lg mb-4">
              <div className="flex items-center gap-3">
                <Camera className="h-5 w-5 text-primary" />
                <span className="font-medium">
                  Lead {currentPhotoIndex + 1} of {photoLeads.length}
                </span>
                <Progress value={((currentPhotoIndex + 1) / photoLeads.length) * 100} className="w-24 h-2" />
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="text-xs gap-1">
                  <CheckCircle className="h-3 w-3 text-green-500" />
                  {completedCount}
                </Badge>
                <Badge variant="outline" className="text-xs gap-1">
                  <SkipForward className="h-3 w-3 text-amber-500" />
                  {skippedPhotoCount}
                </Badge>
                <Badge variant="outline" className="text-xs gap-1">
                  <Clock className="h-3 w-3" />
                  {pendingCount}
                </Badge>
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-7 w-7">
                        <Keyboard className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="text-xs">
                      <p>Alt+← Previous | Alt+→/Ctrl+Enter Save & Next</p>
                      <p>Alt+S Skip | Ctrl+D Save Draft</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>
            </div>

            {/* Main Content - Photo + Form */}
            <div className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-4 overflow-hidden min-h-0">
              {/* Photo Preview */}
              <div className="flex flex-col gap-3 min-h-0">
                <div className="relative aspect-[4/3] bg-muted rounded-lg overflow-hidden border">
                  <img
                    src={currentLead.previewUrl}
                    alt={`Photo ${currentPhotoIndex + 1}`}
                    className="w-full h-full object-contain"
                  />
                  {currentLead.sitePlusCode && (
                    <Badge className="absolute bottom-2 left-2 bg-green-600">
                      📍 {currentLead.sitePlusCode}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground text-center">
                  Photo {currentPhotoIndex + 1} of {photoLeads.length}: {currentLead.file.name}
                </p>
              </div>

              {/* Lead Entry Form */}
              <div className="min-h-0">
                <PhotoLeadForm
                  currentLead={currentLead}
                  onUpdateLead={updateCurrentPhotoLead}
                  applyToRemaining={applyToRemaining}
                  onApplyToRemainingChange={setApplyToRemaining}
                />
              </div>
            </div>

            {/* Navigation Footer */}
            <div className="flex justify-between items-center mt-4 pt-4 border-t">
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={navigatePrevious}
                  disabled={currentPhotoIndex === 0}
                >
                  <ChevronLeft className="h-4 w-4 mr-1" />
                  Previous
                </Button>
                {lastSavedTime && (
                  <span className="text-xs text-muted-foreground">
                    💾 Last saved: {format(lastSavedTime, "h:mm a")}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => saveDraft()}>
                  <Save className="h-4 w-4 mr-1" />
                  Save Draft
                </Button>
                <Button variant="secondary" size="sm" onClick={skipCurrentPhoto}>
                  <SkipForward className="h-4 w-4 mr-1" />
                  Skip Photo
                </Button>
                <Button size="sm" onClick={saveCurrentPhotoLead}>
                  💾 Save & Next
                  <ChevronRight className="h-4 w-4 ml-1" />
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Import Progress */}
        {step === "import" && (
          <div className="flex-1 flex flex-col items-center justify-center py-8">
            <Loader2 className="h-12 w-12 animate-spin text-primary mb-4" />
            <p className="text-lg font-medium">Importing leads...</p>
            <Progress value={importProgress} className="w-64 mt-4" />
            <p className="text-sm text-muted-foreground mt-2">{importProgress}% complete</p>
          </div>
        )}

        {/* Completion Screen */}
        {step === "complete" && (
          <div className="flex-1 flex flex-col items-center justify-center py-8 text-center">
            <CheckCircle className="h-16 w-16 text-green-500 mb-4" />
            <h3 className="text-xl font-semibold">
              {activeTab === "photo" ? "Batch Upload Complete!" : "Import Complete!"}
            </h3>
            
            <div className="grid grid-cols-2 md:grid-cols-4 gap-6 mt-6">
              <div className="text-center">
                <p className="text-3xl font-bold text-green-600">{importResults?.imported ?? importedCount}</p>
                <p className="text-sm text-muted-foreground">Leads Created</p>
              </div>
              <div className="text-center">
                <p className="text-3xl font-bold text-amber-600">{importResults?.skipped ?? skippedCount}</p>
                <p className="text-sm text-muted-foreground">Skipped</p>
              </div>
              {duplicateAttachedCount > 0 && (
                <div className="text-center">
                  <p className="text-3xl font-bold text-blue-600">{duplicateAttachedCount}</p>
                  <p className="text-sm text-muted-foreground">Photos Attached</p>
                </div>
              )}
              <div className="text-center">
                <p className="text-3xl font-bold text-red-600">{importResults?.errors ?? errorCount}</p>
                <p className="text-sm text-muted-foreground">Errors</p>
              </div>
            </div>

            {(importResults?.verificationFailed ?? 0) > 0 && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                <strong>{importResults?.verificationFailed ?? 0}</strong> row(s) could not be verified for duplicates and were <strong>NOT imported</strong>. Please retry those rows once connectivity is stable.
              </div>
            )}

            {(professionalsCreatedCount > 0 || professionalsLinkedCount > 0) && (
              <div className="mt-4 text-sm text-muted-foreground">
                {professionalsCreatedCount > 0 && `${professionalsCreatedCount} new professional record${professionalsCreatedCount === 1 ? "" : "s"} created`}
                {professionalsCreatedCount > 0 && professionalsLinkedCount > 0 && " · "}
                {professionalsLinkedCount > 0 && `${professionalsLinkedCount} lead${professionalsLinkedCount === 1 ? "" : "s"} linked to an existing professional`}
              </div>
            )}


            <div className="flex flex-wrap justify-center gap-3 mt-8">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                📋 View Created Leads
              </Button>
              {skippedPhotoCount > 0 && activeTab === "photo" && (
                <Button variant="secondary" onClick={processSkippedPhotos}>
                  ⏭️ Process Skipped Photos ({skippedPhotoCount})
                </Button>
              )}
              <Button onClick={resetState}>
                ✨ Start New Batch
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
