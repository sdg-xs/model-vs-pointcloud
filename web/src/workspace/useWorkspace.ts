import { useEffect, useRef, useState } from "react";
import { ApiError, developmentClient as client, readArtifact } from "../api/development-client";
import { describeError } from "./errors";
import { importModel, isFragmentsFile } from "../model";
import type {
  WorkspaceState,
  WorkspaceSummary,
  UploadKind,
  Results,
  Finding,
  ExpectedVersions,
} from "../api/contracts";
import type {
  ModelRuntime,
  ModelSelection,
  ModelAssetSet,
  ScanTool,
} from "../model/contracts";
import type { Pair } from "./AlignmentPanel";
const flattenMatrix = (matrix: number[][]) =>
  Array.from({ length: 16 }, (_, i) => matrix[i % 4][Math.floor(i / 4)]);
const RECONNECT_BANNER_MS = 15_000;
const OFFLINE_MESSAGE = "The application service could not be reached";
const isNetworkError = (e: unknown) => e instanceof ApiError && e.network;
const isStaleError = (e: unknown) =>
  (e instanceof ApiError && e.status === 409) ||
  /refresh state|refresh results|project changed/i.test((e as Error)?.message ?? "");
export function useWorkspace() {
  const [state, setState] = useState<WorkspaceState | null>(null),
    [projects, setProjects] = useState<WorkspaceSummary[]>([]),
    [assets, setAssets] = useState<ModelAssetSet | null>(null),
    [runtime, setRuntime] = useState<ModelRuntime | null>(null),
    [selection, setSelection] = useState<ModelSelection | null>(null),
    [properties, setProperties] = useState<unknown>(null),
    [results, setResults] = useState<Results | null>(null),
    [busy, setBusy] = useState(false),
    [scanPicking, setScanPicking] = useState(false),
    [scanSelected, setScanSelected] = useState(false),
    [scanDragging, setScanDragging] = useState(false),
    [scanPreview, setScanPreview] = useState<{ runtime: ModelRuntime; version: string; count: number } | null>(null),
    [scanSource, setScanSource] = useState<{ runtime: ModelRuntime; version: string; blob: Blob } | null>(null),
    [scanLoading, setScanLoading] = useState(false),
    [scanTool, setScanToolState] = useState<ScanTool>("Move"),
    [status, setStatus] = useState("Ready"),
    [error, setError] = useState(""),
    [dismissedJobError, setDismissedJobError] = useState(""),
    [disconnectedAt, setDisconnectedAt] = useState<number | null>(null),
    [offlineBanner, setOfflineBanner] = useState(false),
    [scanReload, setScanReload] = useState(0),
    [resultsReload, setResultsReload] = useState(0);
  const lastComparison = useRef<number | null | undefined>(undefined);
  const disconnected = () => setDisconnectedAt(value => value ?? Date.now());
  const selectionRequest = useRef(0);
  const generation = useRef(0),
    mounted = useRef(true),
    upload = useRef<AbortController | null>(null),
    stateRef = useRef(state),
    requested = useRef(""),
    opening = useRef(Promise.resolve()),
    runtimeRef = useRef(runtime),
    loadedRun = useRef(""),
    transformExpected = useRef<ExpectedVersions | null>(null);
  stateRef.current = state;
  runtimeRef.current = runtime;
  const apply = (next: WorkspaceState) => {
    if (
      stateRef.current?.project?.id !== next.project?.id ||
      stateRef.current?.project?.model_assets?.manifest.modelVersionId !==
        next.project?.model_assets?.manifest.modelVersionId
    ) {
      runtimeRef.current = null;
      setRuntime(null);
    }
    setState(next);
    const current = next.project;
    if (current)
      setProjects((list) =>
        list.map((p) =>
          p.projectId === current.id
            ? { ...p, name: current.name, status: current.status }
            : p,
        ),
      );
    setAssets((previous) =>
      previous?.manifest.modelVersionId ===
        next.project?.model_assets?.manifest.modelVersionId &&
      previous?.manifest.projectId === next.project?.id
        ? previous
        : (next.project?.model_assets ?? null),
    );
  };
  const refresh = async (token = generation.current) => {
    const next = await client.getState();
    if (
      mounted.current &&
      token === generation.current &&
      (!requested.current || next.project?.id === requested.current)
    ) {
      apply(next);
      return next;
    }
    return null;
  };
  useEffect(() => {
    mounted.current = true;
    const token = generation.current;
    void Promise.all([client.listProjects(), client.getState()])
      .then(([list, next]) => {
        if (mounted.current && token === generation.current) {
          setProjects(list);
          requested.current = next.project?.id ?? "";
          apply(next);
        }
      })
      .catch((e) => {
        if (!mounted.current) return;
        if (isNetworkError(e)) disconnected();
        else setError(e.message);
      });
    return () => {
      mounted.current = false;
      generation.current++;
      upload.current?.abort();
    };
  }, []);
  const reconnect = async () => {
    try {
      const [list, next] = await Promise.all([client.listProjects(), client.getState()]);
      if (!mounted.current) return;
      setProjects(list);
      if (!requested.current) requested.current = next.project?.id ?? "";
      if (!requested.current || next.project?.id === requested.current) apply(next);
      setDisconnectedAt(null);
      setOfflineBanner(false);
      setError(current => (current === OFFLINE_MESSAGE ? "" : current));
    } catch (e) {
      if (!mounted.current) return;
      if (!isNetworkError(e)) setError((e as Error).message);
      else if (disconnectedAtRef.current !== null && Date.now() - disconnectedAtRef.current >= RECONNECT_BANNER_MS)
        setOfflineBanner(true);
    }
  };
  const disconnectedAtRef = useRef(disconnectedAt);
  disconnectedAtRef.current = disconnectedAt;
  useEffect(() => {
    if (disconnectedAt === null) return;
    const timer = setInterval(() => void reconnect(), 2000);
    return () => clearInterval(timer);
  }, [disconnectedAt]);
  useEffect(() => {
    if (!state?.job || !["running", "queued"].includes(state.job.status))
      return;
    const token = generation.current;
    const timer = setInterval(() => {
      void refresh(token).catch((e) => {
        if (token !== generation.current) return;
        if (isNetworkError(e)) disconnected();
        else setError(e.message);
      });
    }, 750);
    return () => clearInterval(timer);
  }, [state?.job.status, state?.project?.id]);
  const action = async (label: string, work: () => Promise<unknown>) => {
    const token = generation.current;
    setBusy(true);
    setError("");
    setStatus(label);
    try {
      await work();
      if (token === generation.current) {
        await refresh(token);
        setStatus("Ready");
        return true;
      }
      return false;
    } catch (e) {
      if (token === generation.current) {
        if ((e as Error).name === "AbortError") setStatus("Upload cancelled");
        else {
          if (isNetworkError(e)) disconnected();
          else if (isStaleError(e)) await refresh(token).catch(() => null);
          setError((e as Error).message || "Operation failed. Please retry.");
        }
      }
      return false;
    } finally {
      if (token === generation.current) setBusy(false);
    }
  };
  const open = (id: string) => {
    if (!id) return;
    generation.current++;
    upload.current?.abort();
    const token = generation.current;
    requested.current = id;
    runtimeRef.current = null;
    setRuntime(null);
    setAssets(null);
    setState(null);
    setSelection(null);
    setProperties(null);
    setResults(null);
    loadedRun.current = "";
    setBusy(true);
    setError("");
    setStatus("Opening project");
    opening.current = opening.current
      .catch(() => {})
      .then(async () => {
        if (token !== generation.current) return;
        try {
          const next = await client.openProject(id);
          if (token === generation.current && mounted.current) {
            apply(next);
            setStatus("Ready");
          }
        } catch (e) {
          if (token === generation.current) {
            if (isNetworkError(e)) disconnected();
            setError((e as Error).message || "Operation failed. Please retry.");
          }
        } finally {
          if (token === generation.current) setBusy(false);
        }
      });
  };
  const create = (name: string) =>
    void action("Creating project", async () => {
      const token = generation.current;
      const p = await client.createProject(name);
      const list = await client.listProjects();
      if (!mounted.current || token !== generation.current) return;
      setProjects(list);
      open(p.projectId);
    });
  const remove = (ids: string[]) => {
    const activeId = stateRef.current?.project?.id;
    if (activeId && ids.includes(activeId)) {
      // Close the viewer before the server removes the open project's files.
      generation.current++;
      upload.current?.abort();
      requested.current = "";
      runtimeRef.current = null;
      setRuntime(null);
      setAssets(null);
      setState(null);
      setSelection(null);
      setProperties(null);
      setResults(null);
      loadedRun.current = "";
    }
    const names = new Map(projects.map((p) => [p.projectId, p.name]));
    return action(
      ids.length === 1 ? "Deleting project" : `Deleting ${ids.length} projects`,
      async () => {
        const token = generation.current;
        const failed: string[] = [];
        for (const id of ids) {
          try {
            await client.deleteProject(id);
          } catch (e) {
            failed.push(`${names.get(id) ?? id}: ${(e as Error).message}`);
          }
        }
        const list = await client.listProjects();
        if (mounted.current) setProjects(list);
        if (failed.length) {
          await refresh(token);
          throw Error(`Could not delete ${failed.join("; ")}`);
        }
      },
    );
  };
  const model = (file: File) => {
    const stage = isFragmentsFile(file) ? "Reading Fragments" : "Converting IFC";
    void action(stage, async () => {
      const id = stateRef.current?.project?.id;
      if (!id) throw Error("Open a project first");
      const token = generation.current;
      const abort = new AbortController();
      upload.current = abort;
      const prepared = await importModel(file, {
        projectId: id,
        signal: abort.signal,
        onProgress: (p) => {
          if (token === generation.current)
            setStatus(`${stage}  |  ${Math.round(p * 100)}%`);
        },
      });
      if (token !== generation.current || abort.signal.aborted) return;
      setStatus("Saving model assets");
      await client.uploadModel(prepared, abort.signal);
    });
  };
  const scan = (file: File) =>
    void action("Uploading site scan", async () => {
      setDismissedJobError("");
      const limit = stateRef.current?.limits?.scanBytes;
      if (limit != null && file.size > limit)
        throw Error("Scan exceeds upload limit");
      const id = stateRef.current?.project?.id;
      if (!id) throw Error("Open a project first");
      upload.current = new AbortController();
      await client.uploadScan(id, file, upload.current.signal);
    });
  const activateUpload = (kind: UploadKind, id: string) =>
    action("Opening saved upload", () => client.activateUpload(requested.current, kind, id));
  const deleteUploads = (kind: UploadKind, ids: string[]) =>
    action("Deleting uploads", () => client.deleteUploads(requested.current, kind, ids));
  const selected = async (s: ModelSelection) => {
    const current = stateRef.current?.project;
    if (
      s.projectId !== current?.id ||
      s.modelVersionId !== current.model_assets?.manifest.modelVersionId
    )
      return;
    setSelection(s);
    setProperties(null);
    const request = ++selectionRequest.current;
    const token = generation.current;
    try {
      const p = await runtimeRef.current?.getProperties(s.guid);
      if (
        request === selectionRequest.current &&
        token === generation.current &&
        stateRef.current?.project?.model_assets?.manifest.modelVersionId ===
          s.modelVersionId
      )
        setProperties(p);
    } catch (e) {
      if (token === generation.current)
        setError((e as Error).message || "Operation failed. Please retry.");
    }
  };
  useEffect(() => {
    selectionRequest.current++;
    setSelection(null);
    setProperties(null);
  }, [assets]);
  useEffect(() => {
    runtime?.setScan(null);
    setScanPreview(null);
    setScanSource(null);
    setScanLoading(false);
    setScanPicking(false);
    setScanSelected(false);
    setScanDragging(false);
  }, [runtime, state?.project?.scan_asset?.scanVersionId, state?.project?.scan_asset?.artifact.artifactId]);
  useEffect(() => {
    if (runtime && state?.project?.alignment)
      runtime.setAlignment(flattenMatrix(state.project.alignment.matrix));
  }, [runtime, state?.project?.alignment.revision]);
  useEffect(() => {
    if (!runtime || !state?.project?.scan_asset || state.project.status !== "ready") return;
    let active = true;
    const token = generation.current;
    const asset = state.project.scan_asset;
    const abort = new AbortController();
    let worker: Worker | undefined;
    setScanLoading(true);
    void readArtifact(asset.artifact.artifactId, abort.signal)
      .then(blob => {
        if (!active || token !== generation.current) return;
        setScanSource({runtime, version: asset.scanVersionId, blob});
        worker = new Worker("/scan-points-worker.js", {type: "module"});
        worker.onmessage = (event: MessageEvent<{positions?: Float64Array; error?: string}>) => {
          if (!active || token !== generation.current) return;
          try {
            if (event.data.error) throw Error(event.data.error);
            if (!(event.data.positions instanceof Float64Array) || !event.data.positions.length ||
                event.data.positions.length % 3 !== 0) throw Error("Invalid point data from scan worker");
            runtime.setScan({positions: event.data.positions});
            setScanPreview({runtime, version: asset.scanVersionId, count: event.data.positions.length / 3});
          } catch (e) {
            setError(`Scan points unavailable. ${(e as Error).message}`);
          } finally {
            setScanLoading(false);
            worker?.terminate();
            worker = undefined;
          }
        };
        worker.onerror = event => {
          if (active && token === generation.current) {
            setError(`Scan points unavailable. ${event.message || "Scan worker failed"}`);
            setScanLoading(false);
          }
          worker?.terminate();
          worker = undefined;
        };
        worker.postMessage(blob);
      })
      .catch((e) => {
        worker?.terminate();
        worker = undefined;
        if (active && token === generation.current) {
          setScanLoading(false);
          if (isNetworkError(e)) disconnected();
          setError(`Scan points unavailable. ${e.message}`);
        }
      });
    return () => {
      active = false;
      abort.abort();
      worker?.terminate();
    };
  }, [
    runtime,
    state?.project?.scan_asset?.scanVersionId,
    state?.project?.scan_asset?.artifact.artifactId,
    state?.project?.status,
    scanReload,
  ]);
  useEffect(() => {
    if (!runtime) return;
    return runtime.onScanTransform(event => {
      if (event.type === "selected") {
        setScanPicking(false);
        setScanSelected(true);
        setScanToolState("Move");
      } else if (event.type === "deselected") {
        setScanSelected(false);
        setScanPicking(true);
      } else if (event.type === "start") {
        const p = stateRef.current?.project;
        if (!p) return;
        transformExpected.current = {
          projectId: p.id,
          modelVersionId: p.model_assets?.manifest.modelVersionId ?? null,
          scanVersionId: p.scan_asset?.scanVersionId ?? null,
          alignmentRevision: p.alignment.revision,
        };
        setBusy(true);
        setScanDragging(true);
        setError("");
      } else if (event.type === "cancel") {
        transformExpected.current = null;
        setScanDragging(false);
        setBusy(false);
        runtime.setAlignment(flattenMatrix(stateRef.current!.project!.alignment.matrix));
      } else if (event.type === "commit") {
        const expected = transformExpected.current;
        transformExpected.current = null;
        const token = generation.current;
        void (async () => {
          try {
            if (!expected) throw Error("Scan transform has no starting revision");
            const matrix = Array.from({ length: 4 }, (_, row) =>
              Array.from({ length: 4 }, (_, col) => event.matrix[col * 4 + row]));
            await client.setAlignmentTransform(matrix, expected);
            await refresh(token);
          } catch (e) {
            if (token !== generation.current) return;
            runtime.setAlignment(flattenMatrix(stateRef.current!.project!.alignment.matrix));
            try {
              await refresh(token);
            } catch (refreshError) {
              setError(`Scan transform failed: ${(e as Error).message}. Refresh failed: ${(refreshError as Error).message}`);
              return;
            }
            setError(`Scan transform failed: ${(e as Error).message}`);
          } finally {
            if (token === generation.current) {
              setScanDragging(false);
              setBusy(false);
            }
          }
        })();
      }
    });
  }, [runtime]);
  useEffect(() => {
    const p = state?.project;
    if (!p?.active_run || !p.alignment.confirmed) {
      setResults(null);
      runtime?.setResults(null);
      loadedRun.current = "";
      return;
    }
    if (loadedRun.current === p.active_run) return;
    setResults(null);
    let active = true;
    const token = generation.current;
    void client
      .getResults(p.active_run)
      .then((r) => {
        if (
          active &&
          token === generation.current &&
          r.modelVersionId === p.model_assets?.manifest.modelVersionId
        ) {
          setResults(r);
          loadedRun.current = p.active_run!;
        }
      })
      .catch((e) => {
        if (!active) return;
        if (isNetworkError(e)) disconnected();
        setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [
    state?.project?.active_run,
    state?.project?.alignment.confirmed,
    runtime,
    resultsReload,
  ]);
  const serverBusy = ["running", "queued"].includes(state?.job.status ?? "");
  const comparisonProgress = serverBusy && state?.job.kind === "comparison"
    ? state.job.stage
    : busy && status === "Starting comparison" ? status : null;
  const compare = (voxelMm: number | null = null) => {
    lastComparison.current = voxelMm;
    setDismissedJobError("");
    void action("Starting comparison", () =>
      client.compare({
        tolerance_mm: 20,
        sampling_mode: "automatic",
        bounds: null,
        ...(voxelMm === null ? {} : {voxel_mm: voxelMm}),
      }),
    );
  };
  const job = state?.job;
  const jobErrorKey = job?.error ? [state?.project?.id, job.status, job.stage, job.error].join("|") : "";
  const jobError = jobErrorKey && jobErrorKey !== dismissedJobError ? job!.error! : "";
  const shownError = error || (offlineBanner ? OFFLINE_MESSAGE : "") || jobError;
  const errorInfo = shownError ? describeError(shownError, error || offlineBanner ? null : job,
    {engineAvailable: state?.measurementEngine?.available}) : null;
  return {
    state,
    projects,
    assets,
    runtime,
    setRuntime,
    selection,
    properties,
    results,
    busy: busy || serverBusy,
    scanPicking,
    scanSelected,
    scanDragging,
    scanReady: !!state?.project?.scan_asset && scanPreview?.runtime === runtime &&
      scanPreview.version === state.project.scan_asset.scanVersionId,
    scanPointCount: scanPreview?.runtime === runtime &&
      scanPreview.version === state?.project?.scan_asset?.scanVersionId ? scanPreview.count : null,
    scanSource: scanSource?.runtime === runtime &&
      scanSource.version === state?.project?.scan_asset?.scanVersionId ? scanSource.blob : null,
    scanLoading,
    scanTool,
    selectScan: () => {
      runtime?.selectScan(true);
      setScanSelected(false);
      setScanPicking(true);
    },
    selectScanFromList: () => {
      try {
        if (!runtime) throw Error("Viewer is not ready");
        runtime.selectScanFromList();
      } catch (e) {
        setError((e as Error).message);
      }
    },
    clearScanSelection: () => {
      runtime?.selectScan(false);
      runtime?.setScanTool(null);
      setScanSelected(false);
      setScanPicking(false);
    },
    setScanTool: (tool: ScanTool) => {
      runtime?.setScanTool(tool);
      setScanToolState(tool);
    },
    uploading:
      busy &&
      /^(Converting IFC|Reading Fragments|Uploading site scan|Saving model assets)/.test(status),
    status: disconnectedAt !== null ? "Reconnecting to the application service..." :
      comparisonProgress ? "Comparing" : serverBusy ? `${state?.job.stage} | ` : status,
    comparisonProgress,
    error: shownError,
    errorInfo,
    setError,
    dismissError: () => {
      setError("");
      if (offlineBanner) {
        setOfflineBanner(false);
        setDisconnectedAt(value => (value === null ? null : Date.now()));
      }
      if (jobErrorKey) setDismissedJobError(jobErrorKey);
    },
    reconnect: () => void reconnect(),
    reloadScan: () => {
      setError("");
      setScanReload(value => value + 1);
    },
    reloadResults: () => {
      setError("");
      loadedRun.current = "";
      setResultsReload(value => value + 1);
    },
    /** Reruns the last comparison from this session; returns false when the settings are unknown. */
    retryComparison: () => {
      if (lastComparison.current === undefined) return false;
      if (jobErrorKey) setDismissedJobError(jobErrorKey);
      compare(lastComparison.current);
      return true;
    },
    open,
    create,
    remove,
    activateUpload,
    deleteUploads,
    model,
    scan,
    selected,
    clearSelection: () => {
      selectionRequest.current++;
      setSelection(null);
      setProperties(null);
    },
    cancel: () => upload.current?.abort(),
    solve: (pairs: Pair[]) =>
      void action("Solving alignment", () =>
        client.setAlignment(
          pairs.map((p) => p.scan),
          pairs.map((p) => p.model),
        ),
      ),
    reset: () =>
      void action("Resetting alignment", () => client.resetAlignment()),
    confirm: () =>
      void action("Confirming alignment", () =>
        client.confirmAlignment(state!.project!.alignment.revision),
      ),
    unlock: () =>
      void action("Unlocking scan placement", () =>
        client.unlockAlignment(state!.project!.alignment.revision),
      ),
    compare,
    save: (finding: Finding) =>
      void action("Saving review", () => client.saveFinding(finding)),
    exportCSV: (includeAll = false) =>
      void action("Exporting findings", async () => {
        const blob = await client.exportFindings(includeAll);
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "bimvscloud-findings.csv";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }),
  };
}
