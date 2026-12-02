import type { UploadEntry } from "../api/contracts";
export function ScanPlacementPanel({
  scans, selectedId, available, busy, onSelect, onLock,
}: {
  scans: UploadEntry[];
  selectedId: string | null;
  available: boolean;
  busy: boolean;
  onSelect: (scan: UploadEntry) => void;
  onLock: (locked: boolean) => void;
}) {
  return <section className="panel scan-placement" aria-label="Scan placement">
    <h2>Scans</h2>
    {!scans.length ? <p className="muted">Upload a point cloud to place it.</p> : <>
      <ul className="scan-placement-list" aria-label="Scans">
        {scans.map(scan => <li key={scan.id}>
          <button type="button" className="scan-placement-select" aria-label={`Select ${scan.name}`}
            aria-pressed={selectedId === scan.id} disabled={busy || !scan.available}
            onClick={() => onSelect(scan)}>
            <span>{scan.name}</span>
            <small>{scan.active ? "Open" : scan.available ? "Saved" : "Not decoded"}{scan.locked == null ? "" : scan.locked ? " · Locked" : " · Unlocked"}</small>
          </button>
          <button type="button" className="scan-lock" aria-label={`${scan.locked ? "Unlock" : "Lock"} ${scan.name} placement`}
            aria-pressed={!!scan.locked} disabled={!scan.active || !available || busy}
            title={!scan.active ? "Select this scan before changing its lock" : scan.locked ? "Unlock placement for editing" : "Lock the checked placement for comparison"}
            onClick={() => onLock(!!scan.locked)}>
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"
              strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="5" y="10" width="14" height="11" rx="2" />
              {scan.locked ? <path d="M8 10V7a4 4 0 0 1 8 0v3" /> : <path d="M8 10V7a4 4 0 0 1 7-2.6" />}
            </svg>
          </button>
        </li>)}
      </ul>
    </>}
  </section>;
}
