export function ProjectPanel({
  projects,
  projectId,
  busy,
  onOpen,
  onCreate,
  onModel,
  onScan,
}: {
  projects: { projectId: string; name: string }[];
  projectId: string;
  busy: boolean;
  onOpen: (id: string) => void;
  onCreate: (name: string) => void;
  onModel: (file: File) => void;
  onScan: (file: File) => void;
}) {
  return (
    <section className="panel">
      <h2>Project files</h2>
      <label>
        Active project
        <select
          aria-label="Active project"
          value={projectId}
          onChange={(e) => onOpen(e.target.value)}
        >
          <option value="">Choose a project</option>
          {projects.map((p) => (
            <option key={p.projectId} value={p.projectId}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const name = (new FormData(form).get("name") as string).trim();
          if (name) {
            onCreate(name);
            form.reset();
          }
        }}
      >
        <label>
          New project
          <input
            name="name"
            placeholder="Project name"
            required
            maxLength={120}
          />
        </label>
        <button className="secondary full" disabled={busy}>
          Create project
        </button>
      </form>
      <div className="upload-card">
        <strong>01 / BIM model</strong>
        <p>IFC | up to 256 MiB</p>
        <input
          aria-label="Upload IFC model"
          type="file"
          accept=".ifc"
          disabled={!projectId || busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) onModel(f);
          }}
        />
      </div>
      <div className="upload-card">
        <strong>02 / Site scan</strong>
        <p>E57 | up to 1 GiB</p>
        <input
          aria-label="Upload site scan"
          type="file"
          accept=".e57"
          disabled={!projectId || busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) onScan(f);
          }}
        />
      </div>
    </section>
  );
}
