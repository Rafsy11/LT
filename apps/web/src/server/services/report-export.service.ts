import type { ClusterListItem, DbTicket } from '@repo/shared';
import {
  generateOdpInspectionWorkbook as rustGenerateOdpInspectionWorkbook,
  generateOverviewWorkbook as rustGenerateOverviewWorkbook,
  sanitizeExportFilenameSegment as rustSanitizeExportFilenameSegment,
} from '@repo/rust-core';

export interface OverviewExcelExportMeta {
  clusterLabel: string;
  statusLabel: string;
  query?: string;
  exportedBy: string;
}

export interface OdpExcelExportMeta {
  exportedBy: string;
}

/**
 * Sanitizes a report filename segment to strictly safe ASCII characters for Content-Disposition.
 *
 * @param segment - Untrusted filename segment (e.g., splitter code).
 * @returns Sanitized filename token.
 * @example
 * sanitizeExportFilenameSegment('ODP-PLB 01/A'); // 'ODP-PLB-01-A'
 */
export function sanitizeExportFilenameSegment(segment: string): string {
  return rustSanitizeExportFilenameSegment(segment);
}

export class ReportExportService {
  /**
   * Builds a formatted, CWE-1236 safe Excel workbook for Overview operational tickets.
   *
   * @param tickets - Scoped and filtered operational tickets.
   * @param meta - Filter metadata and actor display name.
   * @returns Binary `.xlsx` Buffer ready for HTTP download response.
   * @example
   * const buffer = await ReportExportService.generateOverviewWorkbook(tickets, meta);
   */
  public static async generateOverviewWorkbook(
    tickets: DbTicket[],
    meta: OverviewExcelExportMeta,
  ): Promise<Buffer> {
    const payload = {
      tickets: tickets.map((t) => ({
        ticketNumber: t.ticketNumber,
        customerName: t.customerName,
        siaNumber: t.siaNumber,
        ticketType: t.ticketType,
        cluster: t.cluster,
        splitterCode: t.splitterCode ?? null,
        portNumber:
          typeof t.portNumber === 'number' && Number.isFinite(t.portNumber) ? t.portNumber : null,
        assignedTech: t.assignedTech,
        status: t.status,
        priority: t.priority ?? null,
        currentAttenuation:
          typeof t.currentAttenuation === 'number' && Number.isFinite(t.currentAttenuation)
            ? t.currentAttenuation
            : null,
        createdAt: t.createdAt,
        isLocationFlagged: Boolean(t.isLocationFlagged),
        distanceToSplitterM:
          typeof t.distanceToSplitterM === 'number' && Number.isFinite(t.distanceToSplitterM)
            ? t.distanceToSplitterM
            : null,
        complaintSummary: t.complaintSummary ?? null,
        adminNotes: t.adminNotes ?? null,
      })),
      meta: {
        clusterLabel: meta.clusterLabel ?? '',
        statusLabel: meta.statusLabel ?? '',
        query: meta.query ?? null,
        exportedBy: meta.exportedBy ?? '',
      },
      generatedAtIso: new Date().toISOString(),
    };
    return await rustGenerateOverviewWorkbook(JSON.stringify(payload));
  }

  /**
   * Builds a formatted, CWE-1236 safe Excel workbook for a single ODP splitter inspection report.
   *
   * @param splitter - Active ODP splitter and its ports.
   * @param meta - Actor display name.
   * @returns Binary `.xlsx` Buffer ready for HTTP download response.
   * @example
   * const buffer = await ReportExportService.generateOdpInspectionWorkbook(splitter, { exportedBy: 'Admin' });
   */
  public static async generateOdpInspectionWorkbook(
    splitter: ClusterListItem,
    meta: OdpExcelExportMeta,
  ): Promise<Buffer> {
    const payload = {
      splitter: {
        clusterCode: splitter.clusterCode ?? '',
        name: splitter.name ?? '',
        splitterCode: splitter.splitterCode ?? '',
        locationName: splitter.locationName ?? null,
        usedPorts: Math.max(
          0,
          Math.trunc(Number.isFinite(splitter.usedPorts) ? splitter.usedPorts : 0),
        ),
        maxPorts: Math.max(
          0,
          Math.trunc(Number.isFinite(splitter.maxPorts) ? splitter.maxPorts : 0),
        ),
        ports: (splitter.ports ?? []).map((p) => ({
          portNumber:
            typeof p.portNumber === 'number' && Number.isFinite(p.portNumber) ? p.portNumber : 0,
          isOccupied: Boolean(p.isOccupied),
          customerName: p.customerName ?? null,
          siaNumber: p.siaNumber ?? null,
          attenuation:
            typeof p.attenuation === 'number' && Number.isFinite(p.attenuation)
              ? p.attenuation
              : null,
          lastActivity: p.lastActivity
            ? {
                date: p.lastActivity.date ?? null,
                technician: p.lastActivity.technician ?? null,
                notes: p.lastActivity.notes ?? null,
              }
            : null,
        })),
      },
      meta: {
        exportedBy: meta.exportedBy ?? '',
      },
      generatedAtIso: new Date().toISOString(),
    };
    return await rustGenerateOdpInspectionWorkbook(JSON.stringify(payload));
  }
}
