import React, { useEffect, useState } from 'react';
import { initials, tintFor } from '../logic/format';

const SIZES = {
  sm: 'h-7 w-7 text-[11px]',
  md: 'h-9 w-9 text-[13px]',
  lg: 'h-10 w-10 text-sm',
} as const;

/**
 * Profile picture with an initials fallback (no picture, or it failed to load).
 * Pictures load straight from Facebook's CDN; no referrer is sent.
 */
export default function Avatar({
  name,
  url = null,
  size = 'md',
}: {
  name: string;
  url?: string | null;
  size?: keyof typeof SIZES;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  const dims = SIZES[size];

  if (url && !failed) {
    return (
      <img
        src={url}
        alt=""
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setFailed(true)}
        className={`shrink-0 rounded-full bg-line object-cover ${dims}`}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-semibold ${dims} ${tintFor(name)}`}
    >
      {initials(name)}
    </span>
  );
}
