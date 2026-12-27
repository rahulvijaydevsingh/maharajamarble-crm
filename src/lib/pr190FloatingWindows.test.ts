import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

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
      const calls = source.match(/openProfileWindow\(/g) ?? [];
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
    expect(source).toContain("openedAtSeqRef");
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

    expect(source).toContain('"fixed inset-0 z-50 bg-transparent", overlayClassName');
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
