import type { Job } from "../api/contracts";

export type ErrorAction = "retry-compare" | "use-voxel" | "reconnect" | "reload-scan" | "reload-results" | "compare-settings";
export interface ErrorDescription {
  title: string;
  guidance: string;
  action?: ErrorAction;
  actionLabel?: string;
  details: string;
}
type Rule = {
  test: RegExp;
  title: string;
  guidance?: string;
  action?: ErrorAction;
  actionLabel?: string;
};

const engineRule: Rule = {
  test: /comparison engine|cccorelib worker|worker (input|output)|worker distance|native c2m/i,
  title: "The comparison engine is unavailable",
  guidance: "Restart the development server (npm run dev); it rebuilds the CCCoreLib worker automatically. If this persists, check the CMake/Visual Studio build output in the terminal.",
};

// Order matters: the first matching rule wins.
const rules: Rule[] = [
  {
    test: /could not be reached|failed to fetch|networkerror|load failed/i,
    title: "Can't reach the application service",
    guidance: "Check that the development server (npm run dev) is still running. The workspace keeps reconnecting automatically.",
    action: "reconnect",
    actionLabel: "Retry now",
  },
  {
    test: /insufficient|available memory|memory for|budget/i,
    title: "Not enough memory or disk space for this comparison",
    guidance: "Voxel sampling measures one scan point per voxel against the exact model triangles and needs far less memory. Free system resources, or use voxel sampling (a larger voxel size needs less), then run the comparison.",
    action: "use-voxel",
    actionLabel: "Use voxel sampling",
  },
  engineRule,
  {
    test: /stale project|alignment changed|project changed|reviewed run is no longer active|scan changed during|workspace changed during/i,
    title: "The project changed while you were working",
    guidance: "The latest project state has been loaded. Check it and repeat your last action.",
  },
  {
    test: /already running|still in progress/i,
    title: "Another task is still running",
    guidance: "Wait until the current processing step finishes, then try again.",
  },
  {
    test: /locked by another|open in another|files are in use/i,
    title: "The project is open somewhere else",
    guidance: "Close other browser tabs or application instances using this project, then try again.",
  },
  {
    test: /access is denied|permission denied|winerror (5|32)\b|being used by another process/i,
    title: "Project files are temporarily in use",
    guidance: "Another program (antivirus, backup or cloud sync such as OneDrive) held a project file while it was being saved, so the save did not complete. Try again. If it keeps happening, exclude the project data folder from scanning or sync.",
  },
  {
    test: /integrity|digest|inventory|mismatch|truncated|unexpected (files|mesh)|invalid array|escapes its artifact/i,
    title: "Saved project data could not be verified",
    guidance: "A stored file is missing or damaged. Upload the affected model or scan again.",
  },
  {
    test: /exceeds .*limit|upload is empty/i,
    title: "This file can't be uploaded",
  },
  {
    test: /no scan points in the selected region/i,
    title: "No scan points to compare",
    guidance: "The scan does not overlap the model in the comparison area. Check the scan placement in Review.",
  },
  {
    test: /\bply\b|splat|point cloud was not decoded|scan point|scan counts/i,
    title: "The scan file could not be read",
    guidance: "Upload a binary little-endian Gaussian splat .ply with x, y and z vertex properties.",
  },
  {
    test: /\bifc\b|model manifest|model artifacts|model version|triangle|mesh|guid|fragments|source format|import ready/i,
    title: "The model could not be processed",
  },
  {
    test: /coordinate precision|float32 range/i,
    title: "Model coordinates are too far from the origin",
    guidance: "Reduce the coordinate extent of the comparison area, or place the model nearer to the project origin before exporting.",
  },
  {
    test: /voxel|tolerance|sample count/i,
    title: "Check the comparison settings",
    action: "compare-settings",
    actionLabel: "Open comparison settings",
  },
  {
    test: /results?\b|run not found|chunk/i,
    title: "Comparison results could not be loaded",
    action: "reload-results",
    actionLabel: "Load results again",
  },
  {
    test: /alignment|point pairs|non-collinear|scan placement|transform must|rotation/i,
    title: "Scan placement needs attention",
  },
  {
    test: /scan transform failed/i,
    title: "The scan move was not saved",
    guidance: "The scan returned to its last saved position. Move it again.",
  },
  {
    test: /viewer is not ready/i,
    title: "The 3D viewer is still loading",
    guidance: "Wait for the viewer to finish loading, then try again.",
  },
  {
    test: /open a project first|workspace not found|no project manifest/i,
    title: "No project is open",
    guidance: "Create or open a project in the left panel first.",
  },
  {
    test: /request failed \(5\d\d/i,
    title: "The application service hit an unexpected error",
    guidance: "Check the server terminal for details, then try again.",
  },
];

const interrupted: Rule = {
  test: /interrupted/i,
  title: "Processing was interrupted",
  guidance: "The application service restarted while a job was running, so it did not finish.",
};

export function describeError(raw: string, job?: Pick<Job, "status" | "kind"> | null,
  context: { engineAvailable?: boolean } = {}): ErrorDescription {
  const details = raw.trim();
  if (job?.status === "interrupted" || interrupted.test.test(details)) {
    if (job?.kind === "comparison")
      return { ...interrupted, guidance: interrupted.guidance + " Run the comparison again.", action: "retry-compare", actionLabel: "Run comparison again", details };
    if (job?.kind === "scan")
      return { ...interrupted, guidance: interrupted.guidance + " Upload the scan file again.", details };
    return { ...interrupted, guidance: interrupted.guidance + " Repeat the last step.", details };
  }
  // Viewer scan loading errors are prefixed by the workspace, so they are matched before generic scan rules.
  if (/^(scan points unavailable|gaussian splats could not load)/i.test(details))
    return {
      title: "The scan could not be displayed",
      guidance: "The saved scan is unchanged. Load it again; if it keeps failing, upload the scan again.",
      action: "reload-scan",
      actionLabel: "Load scan again",
      details,
    };
  const rule = rules.find(candidate => candidate.test.test(details));
  if (!rule) return { title: "Something went wrong", guidance: details || "The action could not be completed. Try again.", details };
  // A saved job failure can outlive the engine problem that caused it.
  // Only comparisons use the engine; jobs saved before `kind` existed have no kind.
  if (rule === engineRule && context.engineAvailable && job?.status === "failed" && job.kind !== "scan")
    return {
      title: "The last comparison failed in the comparison engine",
      guidance: "The comparison engine stopped during the last run but is available now. Run the comparison again; if it fails again, try voxel sampling or copy the technical details for support.",
      action: "retry-compare",
      actionLabel: "Run comparison again",
      details,
    };
  return {
    title: rule.title,
    guidance: rule.guidance ?? details,
    ...(rule.action ? { action: rule.action, actionLabel: rule.actionLabel } : {}),
    details,
  };
}
