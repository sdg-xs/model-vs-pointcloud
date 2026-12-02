export function EyeIcon({ visible = true }: { visible?: boolean }) {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {visible ? <>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </> : <path d="m3 3 18 18M10.6 5.1A12 12 0 0 1 12 5c6.4 0 10 7 10 7a21 21 0 0 1-3.1 3.9M6.3 6.8A22 22 0 0 0 2 12s3.6 7 10 7c1.7 0 3.1-.4 4.4-1M9.9 9.9a3 3 0 0 0 4.2 4.2" />}
  </svg>;
}
