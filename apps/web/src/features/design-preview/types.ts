export type PreviewNavKey = 'overview' | 'tickets' | 'network' | 'settings';

export type ClientPresetId = 'core' | 'nusafiber' | 'metrogrid';

export type OpticalStatus = 'Optimal' | 'Warning' | 'Critical';

export type TicketStatus = 'Verifikasi NOC' | 'Proses' | 'Menunggu' | 'Selesai';

export interface ClientBrandProfile {
  id: ClientPresetId;
  productName: string;
  companyName: string;
  customerIdLabel: string;
  aiPersonaName: string;
  telegramBotHandle: string;
  regionLabel: string;
  optionalAccentLight: string;
  optionalAccentDark: string;
}

export interface PreviewTicket {
  id: string;
  customerId: string;
  customerName: string;
  cluster: string;
  odpCode: string;
  port: string;
  attenuationDbm: number;
  opticalStatus: OpticalStatus;
  technician: string;
  status: TicketStatus;
  geofenceMeters: number;
  submittedAt: string;
  notes: string;
}

export interface PreviewOdpPort {
  port: string;
  customerId: string | null;
  customerName: string | null;
  attenuationDbm: number | null;
  status: OpticalStatus | 'Available';
  lastVerified: string | null;
}

export interface PreviewOdpNode {
  code: string;
  cluster: string;
  splitter: '1:8' | '1:16';
  coords: string;
  usedPorts: number;
  totalPorts: number;
  ports: PreviewOdpPort[];
}

export interface TelemetryTrendPoint {
  date: string;
  resolved: number;
  anomalies: number;
}
