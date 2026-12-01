import * as React from 'react';
import { AlertTriangle, Check, OctagonAlert } from 'lucide-react';
import type { OpticalStatus } from './types';

interface OpticalTelemetryCellProps {
  dbm: number;
  status: OpticalStatus;
}

/**
 * Enforces the "Silent Normal" rule: Optimal optical readings stay calm monochrome
 * so Warning and Critical (>28 dB) anomalies stand out immediately without color noise.
 * Always pairs icons + text with color (WCAG 1.4.1).
 *
 * @param props - Measured attenuation in dBm and classified optical status.
 * @returns Compact inline telemetry readout.
 * @example
 * <OpticalTelemetryCell dbm={-30.15} status="Critical" />
 */
export function OpticalTelemetryCell({ dbm, status }: OpticalTelemetryCellProps) {
  const formatted = `${dbm.toFixed(2)} dBm`;

  if (status === 'Critical') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-400">
        <OctagonAlert className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span className="font-mono tabular-nums">{formatted}</span>
        <span className="text-[11px]">Kritis</span>
      </span>
    );
  }

  if (status === 'Warning') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800 dark:text-amber-400">
        <AlertTriangle className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span className="font-mono tabular-nums">{formatted}</span>
        <span className="text-[11px]">Warning</span>
      </span>
    );
  }

  // Silent Normal: calm monochrome reading — no green traffic-light clutter
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <Check className="size-3.5 shrink-0 text-muted-foreground/75" strokeWidth={1.5} aria-hidden="true" />
      <span className="font-mono tabular-nums text-foreground">{formatted}</span>
      <span className="text-[11px]">Normal</span>
    </span>
  );
}
