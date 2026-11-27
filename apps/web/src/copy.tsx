import { useState } from "react";

export function Copy({
  value,
  label = "Copy",
}: {
  value: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false),
    [failed, setFailed] = useState(false);
  return (
    <button
      type="button"
      className="secondary small"
      onClick={() =>
        void navigator.clipboard
          .writeText(value)
          .then(() => {
            setFailed(false);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
          .catch(() => setFailed(true))
      }
    >
      {copied ? "Copied" : failed ? "Copy failed — try again" : label}
    </button>
  );
}
