import type {
  ModelRuntime,
  ModelSelection,
  ModelAssetSet,
  PreparedModelAssets,
} from "../model/contracts";
import { loadModel } from "../model";
import { useEffect, useRef, useState } from "react";
export function ModelViewport({
  assets,
  onRuntime,
  onSelection,
  onError,
}: {
  assets: ModelAssetSet | PreparedModelAssets | null;
  onRuntime: (runtime: ModelRuntime | null) => void;
  onSelection: (selection: ModelSelection) => void;
  onError: (message: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const handlers = useRef({ onRuntime, onSelection, onError });
  handlers.current = { onRuntime, onSelection, onError };
  useEffect(() => {
    setLoading(!!assets);
    if (!assets || !host.current) return;
    let active = true;
    let runtime: ModelRuntime | undefined;
    let unsubscribe: (() => void) | undefined;
    const element = host.current;
    void loadModel(assets, element)
      .then(async (next) => {
        if (!active) {
          await next.dispose();
          return;
        }
        runtime = next;
        unsubscribe = next.onSelection((selection) => {
          if (active) handlers.current.onSelection(selection);
        });
        setLoading(false);
        handlers.current.onRuntime(next);
      })
      .catch((error) => {
        if (active)
          handlers.current.onError(
            `Viewer could not load. Retry opening the project. ${error.message}`,
          );
      });
    return () => {
      active = false;
      unsubscribe?.();
      handlers.current.onRuntime(null);
      void runtime?.dispose();
    };
  }, [assets]);
  return (
    <div
      className="viewport"
      ref={host}
      aria-label="3D model viewport"
      aria-busy={loading}
      data-ready={!!assets && !loading}
    >
      {assets && loading && (
        <div className="viewer-loading" role="status">
          Opening saved model assets...
        </div>
      )}
      {!assets && (
        <div className="empty-view">
          <span className="model-glyph" aria-hidden="true">
            &#x2B21;
          </span>
          <h2>Your project, in perspective</h2>
          <p>Upload an IFC model and site scan to start reviewing.</p>
          <small>Native 3D | Project coordinates in metres</small>
        </div>
      )}
    </div>
  );
}
