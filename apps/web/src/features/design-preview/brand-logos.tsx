import * as React from 'react';
import type { ClientPresetId } from './types';

interface BrandMarkProps {
  presetId: ClientPresetId;
  className?: string;
}

/**
 * Minimal geometric SVG tenant mark that inherits monochrome `currentColor` cleanly.
 *
 * @param props - Active client preset ID and optional utility classes.
 * @returns Crisp geometric vector SVG logo mark.
 * @example
 * <ClientBrandMark presetId="core" className="size-4" />
 */
export function ClientBrandMark({ presetId, className = 'size-4' }: BrandMarkProps) {
  if (presetId === 'nusafiber') {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <path
          d="M5 19V5l14 14V5"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="19" cy="5" r="2" fill="currentColor" />
      </svg>
    );
  }

  if (presetId === 'metrogrid') {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <rect x="4" y="4" width="6.5" height="6.5" rx="1" stroke="currentColor" strokeWidth="1.9" />
        <rect x="13.5" y="4" width="6.5" height="6.5" rx="1" stroke="currentColor" strokeWidth="1.9" />
        <rect x="4" y="13.5" width="6.5" height="6.5" rx="1" stroke="currentColor" strokeWidth="1.9" />
        <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1" fill="currentColor" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M5 7h14M5 12h10M5 17h6"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <circle cx="18" cy="17" r="2.2" fill="currentColor" />
    </svg>
  );
}
