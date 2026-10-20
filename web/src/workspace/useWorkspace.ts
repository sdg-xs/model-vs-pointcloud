import { useEffect, useRef, useState } from "react";
import { developmentClient as client } from "../api/development-client";
import { importModel } from "../model";
import type {
  WorkspaceState,
  WorkspaceSummary,
  Results,
  Finding,
} from "../api/contracts";
import type {
  ModelRuntime,
  ModelSelection,
  ModelAssetSet,
  NavigationNode,
} from "../model/contracts";
import type { Pair } from "./AlignmentPanel";
import type { ComparisonSettings } from "./ComparisonPanel";
const flattenMatrix = (matrix: number[][]) =>
  Array.from({ length: 16 }, (_, i) => matrix[i % 4][Math.floor(i / 4)]);
export function useWorkspace() {
  const [state, setState] = useState<WorkspaceState | null>(null),
    [projects, setProjects] = useState<WorkspaceSummary[]>([]),
    [assets, setAssets] = useState<ModelAssetSet | null>(null),
    [runtime, setRuntime] = useState<ModelRuntime | null>(null),
    [selection, setSelection] = useState<ModelSelection | null>(null),
    [properties, setProperties] = useState<unknown>(null),
    [navigation, setNavigation] = useState<NavigationNode | null>(null),
    [results, setResults] = useState<Results | null>(null),
    [busy, setBusy] = useState(false),
    [status, setStatus] = useState("Ready"),
    [error, setError] = useState("");
  const selectionRequest = useRef(0);
  const generation = useRef(0),
    mounted = useRef(true),
    upload = useRef<AbortController | null>(null),
    stateRef = useRef(state),
    requested = useRef(""),
    opening = useRef(Promise.resolve()),
    runtimeRef = useRef(runtime),
    loadedRun = useRef("");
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
        if (mounted.current) setError(e.message);
      });
    return () => {
      mounted.current = false;
      generation.current++;
      upload.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!state?.job || !["running", "queued"].includes(state.job.status))
      return;
    const token = generation.current;
    const timer = setInterval(() => {
      void refresh(token).catch((e) => {
        if (token === generation.current) setError(e.message);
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
      }
    } catch (e) {
      if (token === generation.current) {
        if ((e as Error).name === "AbortError") setStatus("Upload cancelled");
        else
          setError((e as Error).message || "Operation failed. Please retry.");
      }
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
          if (token === generation.current)
            setError((e as Error).message || "Operation failed. Please retry.");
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
  const model = (file: File) =>
    void action("Converting IFC", async () => {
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
            setStatus(`Converting IFC  |  ${Math.round(p * 100)}%`);
        },
      });
      if (token !== generation.current || abort.signal.aborted) return;
      setStatus("Saving model assets");
      await client.uploadModel(prepared, abort.signal);
    });
  const scan = (file: File) =>
    void action("Uploading site scan", async () => {
      if (file.size > (stateRef.current?.limits?.scanBytes ?? 1024 ** 3))
        throw Error("Scan exceeds upload limit");
      const id = stateRef.current?.project?.id;
      if (!id) throw Error("Open a project first");
      upload.current = new AbortController();
      await client.uploadScan(id, file, upload.current.signal);
    });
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
    setNavigation(null);
    if (!runtime) return;
    let active = true;
    const token = generation.current;
    void runtime.getNavigation().then((tree) => {
      if (active && token === generation.current) setNavigation(tree);
    }).catch((e) => {
      if (active && token === generation.current) setError(`Model navigation unavailable. ${e.message}`);
    });
    return () => { active = false; };
  }, [runtime]);
  useEffect(() => {
    if (
      !runtime ||
      !state?.project?.scan_asset ||
      ["running", "queued"].includes(state.job.status)
    )
      return;
    let active = true;
    const token = generation.current;
    void client
      .getGeometry()
      .then((g) => {
        if (active && token === generation.current) {
          runtime.setScan({
            positions: new Float32Array(g.scan.points.flat()),
          });
          runtime.setAlignment(flattenMatrix(g.alignment.matrix));
        }
      })
      .catch((e) => {
        if (active && token === generation.current)
          setError(`Scan preview unavailable. ${e.message}`);
      });
    return () => {
      active = false;
    };
  }, [
    runtime,
    state?.project?.scan_asset?.scanVersionId,
    state?.job.status,
    state?.project?.alignment.revision,
  ]);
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
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [
    state?.project?.active_run,
    state?.project?.alignment.confirmed,
    runtime,
  ]);
  useEffect(() => {
    if (!runtime || !results) {
      runtime?.setResults(null);
      return;
    }
    runtime.setResults({
      positions: new Float32Array(results.points.flat()),
      colors: new Float32Array(
        results.suspect.flatMap((s) => (s ? [1, 0.25, 0.2] : [0.1, 0.75, 0.6])),
      ),
    });
  }, [runtime, results]);
  const serverBusy = ["running", "queued"].includes(state?.job.status ?? "");
  return {
    state,
    projects,
    assets,
    runtime,
    setRuntime,
    selection,
    properties,
    navigation,
    results,
    busy: busy || serverBusy,
    uploading:
      busy &&
      /^(Converting IFC|Uploading site scan|Saving model assets)/.test(status),
    status: serverBusy ? `${state?.job.stage} | ` : status,
    error: error || state?.job.error || "",
    setError,
    open,
    create,
    model,
    scan,
    selected,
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
    compare: (s: ComparisonSettings) =>
      void action("Starting comparison", () =>
        client.compare({
          tolerance_mm: s.tolerance_m * 1000,
          voxel_mm: s.voxel_size_m * 1000,
          max_points: s.point_cap,
          bounds: s.region ? [s.region.min, s.region.max] : null,
        }),
      ),
    save: (finding: Finding) =>
      void action("Saving review", () => client.saveFinding(finding)),
    exportCSV: (includeAll = false) =>
      void action("Exporting findings", async () => {
        const blob = await client.exportFindings(includeAll);
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "hemyrso-findings.csv";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }),
  };
}
