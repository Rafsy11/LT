import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type { ClusterListItem, DbTicket } from '@repo/shared';
import type {
  OdpExcelExportMeta,
  OverviewExcelExportMeta,
} from '@/server/services/report-export.service';
import { webRequire } from './rust-e2e-harness';

export interface ExcelFillPatternLike {
  type?: string;
  pattern?: string;
  fgColor?: { argb?: string };
}

export interface ExcelCellLike {
  value: unknown;
  numFmt?: string;
  fill?: ExcelFillPatternLike;
}

export interface ExcelRowLike {
  getCell(col: number): ExcelCellLike;
}

export interface ExcelWorksheetLike {
  views: Array<{ state?: string; ySplit?: number }>;
  autoFilter?: unknown;
  addRow(values: unknown[]): ExcelRowLike;
  getCell(row: number, col: number): ExcelCellLike;
  getRow(row: number): ExcelRowLike;
}

export interface ExcelWorkbookLike {
  creator: string;
  addWorksheet(name: string): ExcelWorksheetLike;
  getWorksheet(name: string): ExcelWorksheetLike | undefined;
  xlsx: {
    writeBuffer(): Promise<ArrayBuffer | Uint8Array>;
    load(buffer: Buffer | ArrayBuffer | Uint8Array): Promise<ExcelWorkbookLike>;
  };
}

export interface ExcelJsModuleLike {
  Workbook: new () => ExcelWorkbookLike;
}

interface BcryptJsModuleLike {
  hash(s: string, salt: number | string): Promise<string>;
  compare(s: string, hash: string): Promise<boolean>;
}

export function buildValidJpegBuffer(width = 640, height = 480): Buffer {
  const app0 = Buffer.from([
    0xff, 0xe0, 0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00, // "JFIF\0"
    0x01, 0x01, 0x00,
    0x00, 0x01, 0x00, 0x01,
    0x00, 0x00,
  ]);
  const sof0 = Buffer.alloc(19);
  sof0[0] = 0xff;
  sof0[1] = 0xc0; // SOF0
  sof0.writeUInt16BE(17, 2); // segment length
  sof0[4] = 8; // precision 8
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 3; // 3 components (YCbCr)
  sof0.set([1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1], 10);

  const sosAndEnd = Buffer.from([
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x00, 0xff, 0xd9,
  ]);

  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof0, sosAndEnd]);
}

export function buildPolyglotJpegBuffer(payload = '<script>alert(1)</script>'): Buffer {
  const payloadBytes = Buffer.from(payload, 'latin1');
  const comLen = payloadBytes.length + 2;
  const com = Buffer.alloc(2 + comLen);
  com[0] = 0xff;
  com[1] = 0xfe;
  com.writeUInt16BE(comLen, 2);
  payloadBytes.copy(com, 4);

  const valid = buildValidJpegBuffer(320, 240);
  // Insert COM segment right after SOI (FF D8)
  return Buffer.concat([valid.subarray(0, 2), com, valid.subarray(2)]);
}

export function buildValidPngBuffer(width = 640, height = 480): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace

  const ihdrChunk = Buffer.alloc(4 + 4 + 13 + 4);
  ihdrChunk.writeUInt32BE(13, 0);
  ihdrChunk.write('IHDR', 4, 'ascii');
  ihdrData.copy(ihdrChunk, 8);
  ihdrChunk.writeUInt32BE(0, 21); // dummy CRC (not checked by header validators)

  const iendChunk = Buffer.from([
    0x00, 0x00, 0x00, 0x00,
    0x49, 0x45, 0x4e, 0x44,
    0xae, 0x42, 0x60, 0x82,
  ]);

  return Buffer.concat([signature, ihdrChunk, iendChunk]);
}

export function buildPngDimensionBombBuffer(width = 9000, height = 9000): Buffer {
  return buildValidPngBuffer(width, height);
}

export function buildValidWebpBuffer(width = 640, height = 480): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4); // file size - 8
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16); // VP8X payload length
  buf.writeUInt32LE(0, 20); // flags
  buf.writeUIntLE(width - 1, 24, 3);
  buf.writeUIntLE(height - 1, 27, 3);
  return buf;
}

export async function buildDatekXlsxBuffer(
  rows: Array<Record<string, string | number | null | undefined>>,
  sheetName = 'GPON PLB',
): Promise<Buffer> {
  const ExcelJSMod = webRequire('exceljs') as ExcelJsModuleLike;
  const workbook = new ExcelJSMod.Workbook();
  const sheet = workbook.addWorksheet(sheetName);

  const headers =
    rows.length > 0
      ? Object.keys(rows[0]!)
      : [
          'SIA',
          'Customer Name',
          'Lal Tog Customer',
          'Lokasi / Nama ODP',
          'Lat Log ODP',
          'Port di ODP',
          'Node Akses GPON',
          'SN Modem / ONT',
          'Slot OLT',
          'Redaman',
          'Catatan',
        ];
  sheet.addRow(headers);

  for (const row of rows) {
    sheet.addRow(headers.map((h) => row[h] ?? null));
  }

  const arrayBuf = await workbook.xlsx.writeBuffer();
  return arrayBuf instanceof ArrayBuffer
    ? Buffer.from(arrayBuf)
    : Buffer.from(arrayBuf.buffer, arrayBuf.byteOffset, arrayBuf.byteLength);
}

function escapeCsvField(val: string | number | null | undefined, delimiter: string): string {
  if (val === null || val === undefined) return '';
  const text = String(val);
  if (text.includes(delimiter) || text.includes('"') || /[\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildDatekCsvBuffer(
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>,
  opts: {
    delimiter?: ',' | ';' | '\t';
    encoding?: 'utf8' | 'utf8-bom' | 'utf16le-bom';
  } = {},
): Buffer {
  const delimiter = opts.delimiter ?? ',';
  const encoding = opts.encoding ?? 'utf8';
  const lines = [
    headers.map((h) => escapeCsvField(h, delimiter)).join(delimiter),
    ...rows.map((r) => r.map((c) => escapeCsvField(c, delimiter)).join(delimiter)),
  ];
  const body = `${lines.join('\r\n')}\r\n`;

  if (encoding === 'utf8-bom') {
    return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'utf8')]);
  }
  if (encoding === 'utf16le-bom') {
    return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, 'utf16le')]);
  }
  return Buffer.from(body, 'utf8');
}

interface RawZipEntrySpec {
  name: string;
  uncompressed: Buffer;
  flags?: number;
  method?: number;
}

function buildMinimalZipFromEntries(entries: RawZipEntrySpec[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const method = entry.method ?? 8;
    const flags = entry.flags ?? 0;
    const compressed =
      method === 0 ? entry.uncompressed : zlib.deflateRawSync(entry.uncompressed);

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10); // mod time
    lfh.writeUInt16LE(0, 12); // mod date
    lfh.writeUInt32LE(0, 14); // crc32 placeholder
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(entry.uncompressed.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra len
    nameBuf.copy(lfh, 30);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4); // version made by
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(entry.uncompressed.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30); // extra len
    cd.writeUInt16LE(0, 32); // comment len
    cd.writeUInt16LE(0, 34); // disk start
    cd.writeUInt16LE(0, 36); // internal attrs
    cd.writeUInt32LE(0, 38); // external attrs
    cd.writeUInt32LE(offset, 42); // local header offset
    nameBuf.copy(cd, 46);

    localParts.push(lfh, compressed);
    cdParts.push(cd);
    offset += lfh.length + compressed.length;
  }

  const cdBuffer = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

export function buildZipBombBuffer(
  opts: { entryCount?: number; uncompressedBytesPerEntry?: number } = {},
): Buffer {
  const entryCount = opts.entryCount ?? 260;
  const bytesPerEntry = opts.uncompressedBytesPerEntry ?? 64;
  const payload = Buffer.alloc(bytesPerEntry, 0x41);
  const entries: RawZipEntrySpec[] = [];
  for (let i = 0; i < entryCount; i += 1) {
    entries.push({
      name: `entry-${i}.xml`,
      uncompressed: payload,
      method: 8,
    });
  }
  return buildMinimalZipFromEntries(entries);
}

export function buildZip64Buffer(options?: { overflowEntries?: boolean }): Buffer {
  const zip = buildMinimalZipFromEntries([
    { name: 'xl/workbook.xml', uncompressed: Buffer.from('<workbook/>', 'utf8'), method: 8 },
  ]);
  const eocdOffset = zip.length - 22;
  const entryCountMarker = options?.overflowEntries === true ? 0xffff : 1;
  // Set ZIP64 sentinel markers in EOCD (entries=1 by default so validators reach the 415 ZIP64 check)
  zip.writeUInt16LE(entryCountMarker, eocdOffset + 8);
  zip.writeUInt16LE(entryCountMarker, eocdOffset + 10);
  zip.writeUInt32LE(0xffffffff, eocdOffset + 12);
  zip.writeUInt32LE(0xffffffff, eocdOffset + 16);
  return zip;
}

export function buildEncryptedZipBuffer(): Buffer {
  return buildMinimalZipFromEntries([
    {
      name: 'xl/workbook.xml',
      uncompressed: Buffer.from('<workbook/>', 'utf8'),
      flags: 0x0001,
      method: 8,
    },
  ]);
}

export function buildCorruptZipBuffer(): Buffer {
  return Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0xff, 0xfe, 0xfd]);
}

export function buildSampleDbTickets(
  overrides: Array<Partial<DbTicket>> = [],
): DbTicket[] {
  const defaults: DbTicket[] = [
    {
      id: 'tkt-001',
      ticketNumber: 'TKT-20261128-001',
      customerName: 'PT Sriwijaya Prima',
      siaNumber: 'SIA-PLB-000101',
      ticketType: 'Pasang baru',
      cluster: 'Palembang H. R. Agam',
      clusterCode: 'PLBHRAGA01',
      assignedTech: 'Budi Santoso',
      assignedTechUsername: 'budi.tech',
      techInitials: 'BS',
      status: 'Selesai',
      priority: 'Normal',
      currentAttenuation: -18.45,
      complaintSummary: 'Aktivasi ONT selesai sesuai SOP',
      createdAt: '2026-11-23T05:30:00.000Z',
      splitterCode: 'ODP-PLB-001',
      portNumber: 4,
      isLocationFlagged: false,
    },
    {
      id: 'tkt-002',
      ticketNumber: 'TKT-20261128-002',
      customerName: 'CV Musi Jaya',
      siaNumber: 'SIA-PLB-000102',
      ticketType: 'Perbaikan',
      cluster: 'Palembang Basuki Rahmat',
      clusterCode: 'PLBBSGGA01',
      assignedTech: 'Andi Wijaya',
      assignedTechUsername: 'andi.tech',
      techInitials: 'AW',
      status: 'Dalam proses',
      priority: 'High',
      currentAttenuation: -29.8,
      complaintSummary: 'LOS pada patchcord ODP',
      createdAt: '2026-11-23T06:15:00.000Z',
      splitterCode: 'ODP-PLB-002',
      portNumber: 12,
      isLocationFlagged: true,
      distanceToSplitterM: 185,
    },
    {
      id: 'tkt-003',
      ticketNumber: 'TKT-20261128-003',
      customerName: 'Klinik Kenten Sehat',
      siaNumber: 'SIA-PLB-000103',
      ticketType: 'Maintenance',
      cluster: 'Palembang Kenten',
      clusterCode: 'PLBTKEGR01',
      assignedTech: 'Citra Lestari',
      assignedTechUsername: 'citra.tech',
      techInitials: 'CL',
      status: 'Menunggu verifikasi',
      priority: 'Low',
      currentAttenuation: -26.2,
      adminNotes: 'Menunggu review foto redaman',
      createdAt: '2026-11-23T07:00:00.000Z',
      splitterCode: 'ODP-PLB-003',
      portNumber: 2,
      isLocationFlagged: false,
    },
  ];

  if (overrides.length === 0) return defaults;
  return overrides.map((override, idx) => ({
    ...defaults[idx % defaults.length]!,
    ...override,
  }));
}

export function buildOverviewExportMeta(
  overrides: Partial<OverviewExcelExportMeta> = {},
): OverviewExcelExportMeta {
  return {
    clusterLabel: 'Semua cluster',
    statusLabel: 'Semua',
    exportedBy: 'Admin Palembang',
    ...overrides,
  };
}

export function buildSampleClusterSplitter(
  overrides: Partial<ClusterListItem> = {},
): ClusterListItem {
  return {
    id: 'spl-001',
    clusterCode: 'PLBHRAGA01',
    name: 'Palembang H. R. Agam',
    splitterCode: 'ODP-PLB-001',
    locationName: 'Jl. H. R. Agam Depan Masjid',
    usedPorts: 2,
    maxPorts: 16,
    lat: -2.974656,
    lng: 104.756455,
    ports: [
      {
        portNumber: 1,
        isOccupied: true,
        customerId: 'cust-001',
        customerName: 'PT Sriwijaya Prima',
        siaNumber: 'SIA-PLB-000101',
        attenuation: -19.25,
        lastActivity: {
          type: 'PEMASANGAN',
          date: '2026-11-23T05:30:00.000Z',
          technician: 'Budi Santoso',
          ticketNumber: 'TKT-20261128-001',
          notes: 'Redaman baik',
        },
      },
      {
        portNumber: 2,
        isOccupied: false,
      },
    ],
    ...overrides,
  };
}

export function buildOdpExportMeta(
  overrides: Partial<OdpExcelExportMeta> = {},
): OdpExcelExportMeta {
  return {
    exportedBy: 'Admin Palembang',
    ...overrides,
  };
}

export function deriveFopsenc1Key(explicitKey?: string, hmacSecret?: string): Buffer {
  if (explicitKey && explicitKey.trim().length > 0) {
    return crypto.createHash('sha256').update(explicitKey.trim(), 'utf8').digest();
  }
  const secret = hmacSecret ?? '';
  if (!secret || secret.trim().length === 0) {
    throw new Error('Either explicitKey or hmacSecret is required for FOPSENC1 key derivation.');
  }
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      secret,
      'fiberops-backup-salt-v1',
      'fiberops-aes-256-gcm-backup-v1',
      32,
    ),
  );
}

export function encryptFopsenc1Reference(
  plaintext: Buffer,
  keyMaterial: { explicitKey?: string; hmacSecret?: string },
): { encrypted: Buffer; sha256Hex: string } {
  const key = deriveFopsenc1Key(keyMaterial.explicitKey, keyMaterial.hmacSecret);
  const compressed = zlib.gzipSync(plaintext);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const encrypted = Buffer.concat([
    Buffer.from('FOPSENC1', 'ascii'),
    iv,
    authTag,
    ciphertext,
  ]);
  const sha256Hex = crypto.createHash('sha256').update(encrypted).digest('hex');
  return { encrypted, sha256Hex };
}

export function decryptFopsenc1Reference(
  encrypted: Buffer,
  keyMaterial: { explicitKey?: string; hmacSecret?: string },
): Buffer {
  if (encrypted.length < 36) {
    throw new Error(`Encrypted FOPSENC1 buffer too short (${encrypted.length} bytes)`);
  }
  const magic = encrypted.subarray(0, 8).toString('ascii');
  if (magic !== 'FOPSENC1') {
    throw new Error(`Invalid FOPSENC1 magic header: ${magic}`);
  }
  const key = deriveFopsenc1Key(keyMaterial.explicitKey, keyMaterial.hmacSecret);
  const iv = encrypted.subarray(8, 20);
  const authTag = encrypted.subarray(20, 36);
  const ciphertext = encrypted.subarray(36);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return zlib.gunzipSync(compressed);
}

export async function bcryptHashReference(password: string, rounds = 10): Promise<string> {
  const bcrypt = webRequire('bcryptjs') as BcryptJsModuleLike;
  return await bcrypt.hash(password, rounds);
}

export async function bcryptVerifyReference(password: string, hash: string): Promise<boolean> {
  const bcrypt = webRequire('bcryptjs') as BcryptJsModuleLike;
  return await bcrypt.compare(password, hash);
}
