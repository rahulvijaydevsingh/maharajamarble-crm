import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

const ROOT = process.cwd();

function readSource(relativePath: string): string {
  return readFileSync(resolve(ROOT, relativePath), "utf8");
}

describe("PR #190 floating window wiring contracts", () => {
  it("raises all four Radix portal primitives to z-[220]", () => {
    const portals = [
      "src/components/ui/select.tsx",
      "src/components/ui/popover.tsx",
      "src/components/ui/dropdown-menu.tsx",
      "src/components/ui/tooltip.tsx",
    ];

    for (const file of portals) {
      const source = readSource(file);
      expect(source, file).toContain("z-[220]");
    }
  });

  it("nests DesktopWindowProvider outside TaskDetailModalProvider in App", () => {
    const app = readSource("src/App.tsx");
    const desktopOpen = app.indexOf("<DesktopWindowProvider>");
    const taskOpen = app.indexOf("<TaskDetailModalProvider>");
    const taskClose = app.indexOf("</TaskDetailModalProvider>");
    const desktopClose = app.indexOf("</DesktopWindowProvider>");

    expect(desktopOpen).toBeGreaterThan(-1);
    expect(taskOpen).toBeGreaterThan(desktopOpen);
    expect(taskClose).toBeGreaterThan(taskOpen);
    expect(desktopClose).toBeGreaterThan(taskClose);
  });

  it("converts all seven internal profile links to openProfileWindow", () => {
    const expectations: Array<[string, number]> = [
      ["src/components/leads/detail-tabs/LeadProfileTab.tsx", 1],
      ["src/components/professionals/ProfessionalDetailView.tsx", 1],
      ["src/components/leads/smart-form/ContactDetailsSection.tsx", 3],
      ["src/components/leads/smart-form/SourceRelationshipSection.tsx", 2],
    ];

    let totalCalls = 0;
    for (const [file, expectedCalls] of expectations) {
      const source = readSource(file);
      const calls = source.match(/openProfileWindowOrFallback\(/g) ?? [];
      expect(calls.length, file).toBeGreaterThanOrEqual(expectedCalls);
      totalCalls += expectedCalls;

      expect(source, file).not.toContain("window.open('/leads");
      expect(source, file).not.toContain('window.open("/leads');
      expect(source, file).not.toContain("window.open('/professionals");
      expect(source, file).not.toContain('window.open("/professionals');
      expect(source, file).not.toContain('href="/professionals?view=');
    }

    expect(totalCalls).toBe(7);
  });

  it("relieves SmartLeadForm focus trapping and yields to newer floating windows", () => {
    const source = readSource("src/components/leads/SmartLeadForm.tsx");

    expect(source).toContain("useDesktopWindow");
    expect(source).toContain("hasOpenFloatingWindows");
    expect(source).toContain("windowOpenSeq");
    expect(source).toContain("setOpenedAtSeq");
    expect(source).toContain("yieldToFloatingWindows");
    expect(source).toContain("modal={!yieldToFloatingWindows}");
    expect(source).toContain("z-[85]");
    expect(source).toContain("onInteractOutside");
    expect(source).toContain("onPointerDownOutside");
  });

  it("hydrates floating profiles without duplicate realtime channels", () => {
    const host = readSource(
      "src/components/desktop-windows/DesktopProfileWindowBody.tsx",
    );

    expect(host).not.toContain("supabase.channel(");
    expect(host).not.toContain("whatsapp_opt_out");
    expect(host).not.toContain("normalize_phone_10");
    expect(host).toContain(".maybeSingle()");
    expect(host).toContain("Record not found or access restricted");
    expect(host).toContain("requestIdRef");
    expect(host).toContain('renderMode="window"');
  });

  it("wires DesktopProfileWindowBody as the default window content", () => {
    const layer = readSource(
      "src/components/desktop-windows/DesktopWindowLayer.tsx",
    );

    expect(layer).toContain("DesktopProfileWindowBody");
    expect(layer).toContain("renderWindowContent ??");
  });

  it("opens desktop task details as floating windows", () => {
    const context = readSource("src/contexts/TaskDetailModalContext.tsx");

    expect(context).toContain("useDesktopWindow");
    expect(context).toContain("DESKTOP_MIN_LAYOUT_WIDTH");
    expect(context).toContain('entityType: "task"');
  });
});

describe("PR #190 window-mode closing fixes", () => {
  it("gates every detail-view DialogTitle behind renderMode", () => {
    const expectations: Array<[string, number]> = [
      ["src/components/leads/LeadDetailView.tsx", 2],
      ["src/components/customers/CustomerDetailView.tsx", 2],
      ["src/components/professionals/ProfessionalDetailView.tsx", 1],
      ["src/components/tasks/TaskDetailView.tsx", 1],
    ];

    for (const [file, expectedGates] of expectations) {
      const source = readSource(file);
      const gated =
        source.match(
          /renderMode === ['"]dialog['"] \? \(\s*<VisuallyHidden>\s*<DialogTitle/g,
        ) ?? [];

      expect(gated.length, file).toBe(expectedGates);
      expect(source, file).toContain('<h2 className="sr-only">');
    }
  });

  it("passes overlayClassName from the transparent hideOverlay branch", () => {
    const source = readSource("src/components/ui/dialog.tsx");

    expect(source).toContain('"fixed inset-0 z-[80] bg-transparent", overlayClassName');
  });

  it("supports overlayClassName on AlertDialogContent", () => {
    const source = readSource("src/components/ui/alert-dialog.tsx");

    expect(source).toContain("overlayClassName?: string");
    expect(source).toContain("<AlertDialogOverlay className={overlayClassName} />");
  });

  it("gives every sub-modal an overlay matching its content z-index", () => {
    const expectations: Array<[string, string]> = [
      ["src/components/leads/MarkAsLostDialog.tsx", 'overlayClassName="z-[120]"'],
      [
        "src/components/leads/activity/AddManualActivityDialog.tsx",
        'overlayClassName="z-[120]"',
      ],
      [
        "src/components/professionals/AddProfessionalDialog.tsx",
        'overlayClassName="z-[100]"',
      ],
    ];

    for (const [file, expected] of expectations) {
      expect(readSource(file), file).toContain(expected);
    }

    const taskView = readSource("src/components/tasks/TaskDetailView.tsx");
    expect(taskView).toContain('overlayClassName="z-[100]"');
    expect(taskView).toContain('overlayClassName="z-[130]"');

    const professionalView = readSource(
      "src/components/professionals/ProfessionalDetailView.tsx",
    );
    const professionalOverlays =
      professionalView.match(/overlayClassName="z-\[130\]"/g) ?? [];
    expect(professionalOverlays.length).toBe(3);
  });

  it("stops row-click propagation on professional phone, mailto and plus-code cells", () => {
    const source = readSource(
      "src/components/professionals/EnhancedProfessionalTable.tsx",
    );
    const stops = source.match(/onClick=\{\(e\) => e\.stopPropagation\(\)\}/g) ?? [];

    expect(stops.length).toBeGreaterThanOrEqual(3);
    expect(source).toContain("onClick={(e) => e.stopPropagation()}");
  });

  it("falls back from the Tasks deep link unless a window opened or focused", () => {
    const source = readSource("src/pages/Tasks.tsx");

    expect(source).toContain("const result = openProfileWindow");
    expect(source).toContain(
      'if (result.status !== "opened" && result.status !== "focused") {',
    );
  });

  it("guards the LeadDetailView initial edit deep link", () => {
    const source = readSource("src/components/leads/LeadDetailView.tsx");

    expect(source).toContain("if (isArchived || !canManageLeadFields) return;");
  });
});

describe("PR #190 closing fixes", () => {
  it("openProfileWindowOrFallback falls back only on invalid", async () => {
    const { openProfileWindowOrFallback } = await import(
      "@/components/desktop-windows/profileWindowFallback"
    );
    const openFallback = vi.fn();
    const baseResult = { windows: [], status: "opened" as const, windowId: "w1" };

    // opened
    openProfileWindowOrFallback(() => ({ ...baseResult, status: "opened" }), { entityType: "lead", entityId: "1" }, "/leads?view=1", openFallback);
    // focused
    openProfileWindowOrFallback(() => ({ ...baseResult, status: "focused" }), { entityType: "lead", entityId: "1" }, "/leads?view=1", openFallback);
    // limit_reached
    openProfileWindowOrFallback(() => ({ ...baseResult, status: "limit_reached" }), { entityType: "lead", entityId: "1" }, "/leads?view=1", openFallback);
    expect(openFallback).not.toHaveBeenCalled();

    // invalid
    openProfileWindowOrFallback(() => ({ ...baseResult, status: "invalid" }), { entityType: "lead", entityId: "1" }, "/leads?view=1", openFallback);
    expect(openFallback).toHaveBeenCalledTimes(1);
    expect(openFallback).toHaveBeenCalledWith("/leads?view=1");
  });

  it("DesktopProfileWindowBody enforces soft-delete guards", () => {
    const source = readSource("src/components/desktop-windows/DesktopProfileWindowBody.tsx");
    expect(source).toContain('.is("deleted_at", null)');
    expect(source).toContain('.neq("status", "deleted")');
    expect(source).toContain('.eq("is_deleted", false)');
  });

  it("reminder tabs pass z-[100] overlay classes", () => {
    const lead = readSource("src/components/leads/detail-tabs/LeadRemindersTab.tsx");
    const customer = readSource("src/components/customers/detail-tabs/CustomerRemindersTab.tsx");
    expect(lead).toContain('contentClassName="z-[100]"');
    expect(lead).toContain('overlayClassName="z-[100]"');
    expect(customer).toContain('contentClassName="z-[100]"');
    expect(customer).toContain('overlayClassName="z-[100]"');
  });

  it("PlusCodeLink invokes onClick before await logActivity", () => {
    const source = readSource("src/components/shared/PlusCodeLink.tsx");
    const onClickIdx = source.indexOf("onClick?.(e);");
    const awaitIdx = source.indexOf("await logActivity(");
    expect(onClickIdx).toBeGreaterThan(-1);
    expect(awaitIdx).toBeGreaterThan(onClickIdx);
  });

  it("raises SmartLeadForm duplicate and collaboration dialogs to z-[110] and AddManualActivityDialog to z-[120]", () => {
    const duplicateModal = readSource("src/components/leads/DuplicateLeadModal.tsx");
    expect(duplicateModal).toContain('z-[110]" overlayClassName="z-[110]"');
    expect(duplicateModal).not.toContain("z-[60]");

    const actionDialog = readSource(
      "src/components/leads/DuplicateLeadActionDialog.tsx",
    );
    expect(actionDialog).toContain('z-[110]" overlayClassName="z-[110]"');

    const activityDialog = readSource(
      "src/components/leads/activity/AddManualActivityDialog.tsx",
    );
    expect(activityDialog).toContain('z-[120]" overlayClassName="z-[120]"');
    expect(activityDialog).not.toContain("z-[110]");

    const smartLeadForm = readSource("src/components/leads/SmartLeadForm.tsx");
    expect(smartLeadForm).toContain("z-[85]");
    expect(smartLeadForm).toContain("DuplicateLeadActionDialog");
  });

  it("elevates FloatingProfileWindow with active state, accent hairline and Lucide controls", () => {
    const source = readSource(
      "src/components/desktop-windows/FloatingProfileWindow.tsx",
    );

    expect(source).toContain("getTopmostVisibleWindowId");
    expect(source).toContain("data-active={isActive ? \"true\" : \"false\"}");
    expect(source).toContain("border-t-2 border-t-accent");
    expect(source).toContain("bg-primary/80");
    expect(source).toContain("Minus");
    expect(source).toContain("Minimize2");
    expect(source).toContain("Square");
    expect(source).toContain("X");
    expect(source).toContain('d="M13 5L5 13M13 9L9 13M13 1L1 13"');
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(source).not.toContain("instanceof HTMLElement");
    expect(source).toContain("instanceof Element");
    expect(source).toContain("pointer-events-none");
    expect(source).toContain("onPointerDown={(e) => e.stopPropagation()}");
    expect(source).toContain("onDoubleClick={(e) => e.stopPropagation()}");
    expect(source).toContain("text-primary-foreground ring-1 ring-accent/70");

    const taskbar = readSource(
      "src/components/desktop-windows/DesktopWindowTaskbar.tsx",
    );
    expect(taskbar).toContain("pointer-events-none");
  });

  it("LeadDetailView guards before burning the ref", () => {
    const source = readSource("src/components/leads/LeadDetailView.tsx");
    const guardIdx = source.indexOf("if (isArchived || !canManageLeadFields) return;");
    const refIdx = source.indexOf("initialEditHandledRef.current = true;");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(refIdx).toBeGreaterThan(guardIdx);
  });
});
