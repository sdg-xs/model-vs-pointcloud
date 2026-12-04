import { useState } from "react";
import type { ErrorAction, ErrorDescription } from "./errors";

export function ErrorBanner({ info, onAction, onDismiss }: {
  info: ErrorDescription;
  onAction: (action: ErrorAction) => void;
  onDismiss: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard?.writeText(info.details).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => setCopied(false));
  return (
    <div role="alert" className="error-banner">
      <div className="error-banner-body">
        <strong>{info.title}</strong>
        {info.guidance !== info.title && <span>{info.guidance}</span>}
        {info.details && info.details !== info.guidance && (
          <details>
            <summary>Technical details</summary>
            <code>{info.details}</code>
            <button type="button" onClick={copy}>{copied ? "Copied" : "Copy details"}</button>
          </details>
        )}
      </div>
      {info.action && <button type="button" className="primary" onClick={() => onAction(info.action!)}>{info.actionLabel}</button>}
      <button type="button" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}
