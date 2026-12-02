import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { UploadEntry, UploadKind } from "../api/contracts";
import { EyeIcon } from "./EyeIcon";

type ProjectSummary = { projectId: string; name: string; status: string };

const statusLabels: Record<string, string> = {
  "awaiting-assets": "Needs model and scan",
  ready: "Ready",
  invalid: "Needs re-import",
  failed: "Failed",
  interrupted: "Interrupted",
};

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-body">
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

function CreateDialog({
  onCreate,
  onClose,
}: {
  onCreate: (name: string) => void;
  onClose: () => void;
}) {
  return (
    <Modal title="Create project" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const name = (
            new FormData(e.currentTarget).get("name") as string
          ).trim();
          if (!name) return;
          onCreate(name);
          onClose();
        }}
      >
        <label>
          Project name
          <input
            name="name"
            placeholder="Project name"
            required
            maxLength={120}
          />
        </label>
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary">Create project</button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteDialog({
  items, noun, description, error,
  onDelete,
  onClose,
}: {
  items: { id: string; name: string; active: boolean }[];
  noun: string;
  description: string;
  error: string;
  onDelete: (ids: string[]) => Promise<boolean>;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set()),
    [deleting, setDeleting] = useState(false);
  const checkedIds = items.filter(p => selected.has(p.id)).map(p => p.id);
  const count = checkedIds.length;
  const close = () => {
    if (!deleting) onClose();
  };
  const toggle = (id: string, checked: boolean) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  return (
    <Modal title={`Delete ${noun}s`} onClose={close}>
      <p className="muted">{description}</p>
      {error && <p role="alert">{error}</p>}
      <ul className="delete-list" aria-label={`${noun}s to delete`}>
        {items.map((p) => (
          <li key={p.id}>
            <label className="check">
              <input
                type="checkbox"
                checked={selected.has(p.id)}
                disabled={deleting}
                onChange={(e) => toggle(p.id, e.target.checked)}
              />
              <span>{p.name}</span>
              {p.active && <small>Open</small>}
            </label>
          </li>
        ))}
      </ul>
      <div className="modal-actions">
        <button type="button" onClick={close} disabled={deleting}>
          Cancel
        </button>
        <button
          type="button"
          className="danger"
          disabled={!count || deleting}
          onClick={async () => {
            setDeleting(true);
            const ok = await onDelete(checkedIds);
            if (ok) onClose();
            else setDeleting(false);
          }}
        >
          {deleting
            ? "Deleting…"
            : count
              ? `Delete ${count} ${noun}${count === 1 ? "" : "s"}`
              : "Delete"}
        </button>
      </div>
    </Modal>
  );
}

function UploadList({ kind, entries, disabled, error, visible, viewerReady, onToggleVisible, onUpload, onActivate, onDelete }: {
  kind: UploadKind;
  entries: UploadEntry[];
  disabled: boolean;
  error: string;
  visible: boolean;
  viewerReady: boolean;
  onToggleVisible: (kind: UploadKind) => void;
  onUpload: (file: File) => void;
  onActivate: (kind: UploadKind, id: string) => void;
  onDelete: (kind: UploadKind, ids: string[]) => Promise<boolean>;
}) {
  const [deleting, setDeleting] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const model = kind === "model", title = model ? "Model" : "Point Cloud";
  const noun = title.toLowerCase();
  return <section className="upload-card" aria-label={title}>
    <div className="upload-heading">
      <h2>{title}</h2>
      <span>{model ? "IFC or Fragments (.frag)" : "Gaussian splat PLY"}</span>
    </div>
    <div className="project-toolbar">
      <button className="primary" aria-label={`Upload ${noun}`} disabled={disabled}
        onClick={() => picker.current?.click()}><span aria-hidden="true">+ </span>Upload</button>
      <button aria-label={`Delete ${noun}s`} disabled={disabled || !entries.length}
        onClick={() => setDeleting(true)}>Delete</button>
    </div>
    <input hidden ref={picker} aria-label={model ? "Upload IFC model or Fragments (.frag)" : "Upload site scan"} type="file"
      accept={model ? ".ifc,.frag" : ".ply"} disabled={disabled} onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) onUpload(file);
      }} />
    {entries.length ? <ul className="project-list" aria-label={`Uploaded ${noun}s`}>
      {entries.map(item => {
        const inserted = item.active && item.available && viewerReady;
        const shown = inserted && visible;
        return <li key={item.id} className="upload-row">
        <button disabled={disabled || !item.available} aria-current={item.active ? "true" : undefined}
          title={item.name}
          onClick={() => { if (!item.active) onActivate(kind, item.id); }}>
          <span>{item.name}</span>
          <small>{!item.available ? "Not decoded" : item.active ? "Open" : "Saved"}</small>
        </button>
        <button type="button" className="upload-eye" aria-label={`Visibility of ${item.name}`}
          aria-pressed={shown} disabled={!inserted}
          title={inserted ? `${shown ? "Hide" : "Show"} ${item.name}` : !item.active ? "Open this file to control its visibility" : "Not loaded in the viewer"}
          onClick={() => onToggleVisible(kind)}>
          <EyeIcon visible={shown} />
        </button>
      </li>;})}
    </ul> : <p className="muted project-empty">No {noun}s uploaded.</p>}
    {deleting && <DeleteDialog items={entries} noun={noun} error={error}
      description={`Tick the ${noun}s to remove from this project. The original files and saved findings are kept.`}
      onDelete={ids => onDelete(kind, ids)} onClose={() => setDeleting(false)} />}
  </section>;
}

export function ProjectPanel({
  projects,
  projectId,
  busy,
  onOpen,
  onCreate,
  onDelete,
  onModel,
  onScan,
  uploading,
  onCancelUpload,
  uploads, onActivateUpload, onDeleteUploads, visible, viewerReady, onToggleVisible, error,
}: {
  projects: ProjectSummary[];
  projectId: string;
  busy: boolean;
  onOpen: (id: string) => void;
  onCreate: (name: string) => void;
  onDelete: (ids: string[]) => Promise<boolean>;
  onModel: (file: File) => void;
  onScan: (file: File) => void;
  uploading: boolean;
  onCancelUpload: () => void;
  uploads?: Record<UploadKind, UploadEntry[]>;
  onActivateUpload: (kind: UploadKind, id: string) => void;
  onDeleteUploads: (kind: UploadKind, ids: string[]) => Promise<boolean>;
  error: string;
  visible: Record<UploadKind, boolean>;
  viewerReady: boolean;
  onToggleVisible: (kind: UploadKind) => void;
}) {
  const [dialog, setDialog] = useState<"create" | "delete" | null>(null);
  const close = () => setDialog(null);
  return (
    <>
      <section className="panel">
        <div className="project-browser">
          <h2>Project</h2>
          <div className="project-toolbar">
            <button
              className="primary"
              disabled={busy}
              onClick={() => setDialog("create")}
            >
              <span aria-hidden="true">+ </span>Create
            </button>
            <button
              disabled={busy || !projects.length}
              onClick={() => setDialog("delete")}
            >
              Delete
            </button>
          </div>
          {projects.length ? (
            <ul className="project-list" aria-label="Projects">
              {projects.map((p) => (
                <li key={p.projectId}>
                  <button
                    aria-current={p.projectId === projectId ? "true" : undefined}
                    onClick={() => {
                      if (p.projectId !== projectId) onOpen(p.projectId);
                    }}
                  >
                    <span>{p.name}</span>
                    <small>
                      {statusLabels[p.status] ?? p.status.replace(/-/g, " ")}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted project-empty">
              No projects yet. Choose Create to start one.
            </p>
          )}
          {uploading && <button onClick={onCancelUpload}>Cancel upload</button>}
        </div>
        {(["model", "scan"] as const).map(kind => <UploadList key={`${projectId}:${kind}`} kind={kind}
          entries={uploads?.[kind] ?? []} disabled={!projectId || busy} onUpload={kind === "model" ? onModel : onScan}
          visible={visible[kind]} viewerReady={viewerReady} onToggleVisible={onToggleVisible}
          onActivate={onActivateUpload} onDelete={onDeleteUploads} error={error} />)}
      </section>
      {dialog === "create" && <CreateDialog onCreate={onCreate} onClose={close} />}
      {dialog === "delete" && (
        <DeleteDialog
          items={projects.map(p => ({id:p.projectId, name:p.name, active:p.projectId === projectId}))}
          noun="project"
          error={error}
          description="Tick the projects to delete. Their uploaded files, results and findings are removed from this computer. This can't be undone."
          onDelete={onDelete}
          onClose={close}
        />
      )}
    </>
  );
}
