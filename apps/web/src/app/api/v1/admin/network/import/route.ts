import { NextRequest, NextResponse } from 'next/server';
import {
  parseDatekXlsx,
  parseDatekCsv,
  buildPalembangTopology as buildRustPalembangTopology,
  type RawDatekRow as RustRawDatekRow,
} from '@repo/rust-core';
import {
  prisma,
  executePalembangImport,
  type PalembangTopology,
  type RawDatekRow,
} from '@repo/database';
import { ERROR_CODES, PERMISSIONS } from '@repo/shared';
import {
  requireAdminActor,
  handleAdminRouteError,
  isGlobalScopeActor,
  matchesAssignedClusters,
} from '@/server/lib/admin-auth';
import {
  checkRateLimit,
  extractClientIp,
  RATE_LIMIT_PROFILES,
} from '@/server/lib/rate-limit';

const MAX_DATEK_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_DATEK_ROWS = 50_000;
const ALLOWED_DATEK_EXTS = ['.xlsx', '.csv'] as const;

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const;
const OLE2_MAGIC_8 = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;
const OLE2_MAGIC_4 = [0xd0, 0xcf, 0x11, 0xe0] as const;
const DANGEROUS_ROW_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function startsWithBytes(buffer: Buffer, signature: readonly number[]): boolean {
  if (buffer.length < signature.length) return false;
  for (let i = 0; i < signature.length; i++) {
    if (buffer[i] !== signature[i]) return false;
  }
  return true;
}

function normalizeRowKeys(raw: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = Object.create(null);
  if (!raw || typeof raw !== 'object') return normalized;
  for (const [key, val] of Object.entries(raw)) {
    const trimmedLower = key.trim().toLowerCase();
    if (DANGEROUS_ROW_KEYS.has(trimmedLower)) continue;
    const cleanKey = trimmedLower.replace(/[^a-z0-9]/g, '');
    if (cleanKey && !DANGEROUS_ROW_KEYS.has(cleanKey)) {
      normalized[cleanKey] = val;
    }
  }
  return normalized;
}

function mapToRawDatekRow(raw: Record<string, unknown>, rowNumber: number): RawDatekRow | null {
  const norm = normalizeRowKeys(raw);

  const sia = String(norm.sia || norm.sianumber || norm.nomorsia || '').trim();
  if (!sia) return null;

  const customerName = String(
    norm.customername || norm.namapelanggan || norm.customer || norm.nama || `Pelanggan ${sia}`,
  ).trim();

  const rawCustomerCoord =
    norm.laltogcustomer != null && String(norm.laltogcustomer).trim() !== ''
      ? String(norm.laltogcustomer).trim()
      : norm.latlogcustomer != null && String(norm.latlogcustomer).trim() !== ''
        ? String(norm.latlogcustomer).trim()
        : norm.koordinatcustomer != null && String(norm.koordinatcustomer).trim() !== ''
          ? String(norm.koordinatcustomer).trim()
          : null;

  const odpName =
    norm.lokasinamaodp != null && String(norm.lokasinamaodp).trim() !== ''
      ? String(norm.lokasinamaodp).trim()
      : norm.namaodp != null && String(norm.namaodp).trim() !== ''
        ? String(norm.namaodp).trim()
        : norm.odp != null && String(norm.odp).trim() !== ''
          ? String(norm.odp).trim()
          : null;

  const rawOdpCoord =
    norm.latlogodp != null && String(norm.latlogodp).trim() !== ''
      ? String(norm.latlogodp).trim()
      : norm.koordinatodp != null && String(norm.koordinatodp).trim() !== ''
        ? String(norm.koordinatodp).trim()
        : null;

  const rawPort = norm.portdiodp ?? norm.portodp ?? norm.port;
  let port: number | null = null;
  if (rawPort != null && rawPort !== '') {
    const parsedPort = parseInt(String(rawPort).trim(), 10);
    if (!Number.isNaN(parsedPort) && parsedPort > 0) {
      port = parsedPort;
    }
  }

  const gponNode = String(
    norm.nodeaksesgpon || norm.gponnode || norm.nodegpon || 'PLBHRAGA01',
  )
    .trim()
    .toUpperCase();

  const ontSn =
    norm.snmodemont != null && String(norm.snmodemont).trim() !== ''
      ? String(norm.snmodemont).trim()
      : norm.ontsn != null && String(norm.ontsn).trim() !== ''
        ? String(norm.ontsn).trim()
        : null;

  const oltSlot =
    norm.slotolt != null && String(norm.slotolt).trim() !== ''
      ? String(norm.slotolt).trim()
      : norm.oltslot != null && String(norm.oltslot).trim() !== ''
        ? String(norm.oltslot).trim()
        : null;

  const rawRedaman = norm.redaman ?? norm.attenuation;
  let redaman: number | null = null;
  if (rawRedaman != null && rawRedaman !== '') {
    const parsedRedaman = parseFloat(String(rawRedaman).replace(',', '.').trim());
    if (!Number.isNaN(parsedRedaman)) {
      redaman = parsedRedaman;
    }
  }

  const catatan =
    norm.catatan != null && String(norm.catatan).trim() !== ''
      ? String(norm.catatan).trim()
      : norm.notes != null && String(norm.notes).trim() !== ''
        ? String(norm.notes).trim()
        : null;

  return {
    rowNumber,
    sia,
    customerName,
    rawCustomerCoord,
    odpName,
    rawOdpCoord,
    port,
    gponNode,
    ontSn,
    oltSlot,
    redaman,
    catatan,
  };
}

/**
 * POST /api/v1/admin/network/import
 * Ingests Palembang GPON & ODP Datek Master Data.
 * Supports multipart/form-data (.xlsx, .csv) and JSON payload ({ rows: RawDatekRow[] }).
 * Query param ?dryRun=true previews analysis metrics without writing to PostgreSQL.
 * Query param ?dryRun=false performs transactional upsert with ActivityLog audit.
 */
export async function POST(request: NextRequest) {
  try {
    const actor = await requireAdminActor(request, PERMISSIONS.NETWORK_UPDATE);
    const clientIp = extractClientIp(request);

    const rateResult = await checkRateLimit(
      `network_import:${actor.userId}:${clientIp}`,
      RATE_LIMIT_PROFILES.NETWORK_IMPORT,
    );
    if (!rateResult.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: ERROR_CODES.RATE_LIMITED,
            message: 'Terlalu banyak permintaan import Datek. Silakan tunggu 60 detik.',
          },
          meta: { retryAfterMs: rateResult.retryAfterMs },
        },
        {
          status: 429,
          headers: { 'Retry-After': String(Math.ceil(rateResult.retryAfterMs / 1000)) },
        },
      );
    }

    const { searchParams } = new URL(request.url);
    const dryRunParam = searchParams.get('dryRun');
    const isDryRun = dryRunParam !== 'false';

    let datekRows: RawDatekRow[] = [];
    const contentType = request.headers.get('content-type') || '';

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const file = (formData.get('file') || formData.get('datekFile')) as File | null;
      if (!file) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: ERROR_CODES.VALIDATION_ERROR,
              message: 'Berkas datek (.xlsx atau .csv) wajib dipilih sebelum mengunggah.',
            },
          },
          { status: 400 },
        );
      }

      const lowerName = (file.name || '').toLowerCase();
      if (lowerName.endsWith('.xls')) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
              message:
                'Format .xls (Excel biner lama) tidak didukung. Simpan ulang berkas ke format .xlsx atau .csv lalu unggah kembali.',
            },
          },
          { status: 415 },
        );
      }

      if (!ALLOWED_DATEK_EXTS.some((ext) => lowerName.endsWith(ext))) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
              message:
                'Format berkas belum didukung. Unggah berkas berformat .xlsx atau .csv dengan ukuran maksimal 10 MB.',
            },
          },
          { status: 415 },
        );
      }

      if (file.size <= 0) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: ERROR_CODES.VALIDATION_ERROR,
              message: 'Berkas yang diunggah kosong. Pilih berkas berisi data jaringan lalu coba kembali.',
            },
          },
          { status: 400 },
        );
      }

      if (file.size > MAX_DATEK_FILE_BYTES) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: ERROR_CODES.PAYLOAD_TOO_LARGE,
              message:
                'Ukuran berkas melebihi batas maksimal 10 MB. Perkecil berkas (.xlsx atau .csv) lalu unggah kembali.',
            },
          },
          { status: 413 },
        );
      }

      const arrayBuffer = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      if (startsWithBytes(buffer, OLE2_MAGIC_8) || startsWithBytes(buffer, OLE2_MAGIC_4)) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
              message:
                'Berkas terdeteksi sebagai format biner Excel lama (.xls / OLE2) yang tidak didukung. Simpan ulang berkas ke format .xlsx atau .csv lalu unggah kembali.',
            },
          },
          { status: 415 },
        );
      }

      if (lowerName.endsWith('.xlsx')) {
        if (!startsWithBytes(buffer, ZIP_MAGIC)) {
          return NextResponse.json(
            {
              success: false,
              error: {
                code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
                message:
                  'Konten berkas tidak sesuai dengan tanda tangan biner .xlsx (OOXML ZIP) yang valid.',
              },
            },
            { status: 415 },
          );
        }
        datekRows = (await parseDatekXlsx(buffer)) as unknown as RawDatekRow[];
      } else {
        const hasUtf16LeBom = buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe;
        if (startsWithBytes(buffer, ZIP_MAGIC) || (!hasUtf16LeBom && buffer.includes(0x00))) {
          return NextResponse.json(
            {
              success: false,
              error: {
                code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
                message:
                  'Konten berkas .csv tidak valid atau mengandung data biner yang tidak didukung.',
              },
            },
            { status: 415 },
          );
        }
        datekRows = (await parseDatekCsv(buffer)) as unknown as RawDatekRow[];
      }
    } else if (contentType.includes('application/json')) {
      const body = (await request.json()) as
        | { rows?: Record<string, unknown>[] }
        | Record<string, unknown>[];

      let rawList: Record<string, unknown>[] = [];
      if (Array.isArray(body)) {
        rawList = body;
      } else if (body && typeof body === 'object' && Array.isArray(body.rows)) {
        rawList = body.rows;
      }

      if (rawList.length > MAX_DATEK_ROWS) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: ERROR_CODES.PAYLOAD_TOO_LARGE,
              message: `Jumlah baris JSON melebihi batas maksimal ${MAX_DATEK_ROWS} baris.`,
            },
          },
          { status: 413 },
        );
      }

      datekRows = rawList
        .map((item, idx) =>
          item && typeof item === 'object' && !Array.isArray(item)
            ? mapToRawDatekRow(item, idx + 1)
            : null,
        )
        .filter(Boolean) as RawDatekRow[];
    } else {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: ERROR_CODES.VALIDATION_ERROR,
            message:
              'Content-Type tidak didukung. Harap gunakan multipart/form-data atau application/json.',
          },
        },
        { status: 415 },
      );
    }

    if (datekRows.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: ERROR_CODES.VALIDATION_ERROR,
            message: 'Data datek kosong atau kolom SIA tidak ditemukan pada file.',
          },
        },
        { status: 400 },
      );
    }

    const topology = buildRustPalembangTopology(
      datekRows as unknown as RustRawDatekRow[],
    ) as unknown as PalembangTopology;

    const importedClusterCodes = Array.from(
      new Set([
        ...datekRows.map((r) => (r.gponNode ? r.gponNode.trim().toUpperCase() : 'PLBHRAGA01')),
        ...topology.splitters.map((s) => s.clusterCode),
        ...topology.customers.map((c) => c.clusterCode),
      ]),
    );

    if (!isGlobalScopeActor(actor)) {
      const unauthorizedCluster = importedClusterCodes.some(
        (code) => !matchesAssignedClusters(actor, code),
      );
      if (unauthorizedCluster) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: ERROR_CODES.FORBIDDEN,
              message:
                'Akses ditolak: Berkas import mengandung data cluster di luar wilayah wewenang Anda.',
            },
          },
          { status: 403 },
        );
      }
    }

    if (isDryRun) {
      return NextResponse.json({
        success: true,
        data: {
          dryRun: true,
          summary: topology.summary,
          anomalies: topology.anomalies,
        },
      });
    }

    const result = await executePalembangImport(prisma, topology, {
      dryRun: false,
      actorUserId: actor.userId,
      actorRole: actor.role,
      ipAddress: clientIp,
      allowedClusterCodes: importedClusterCodes,
    });

    return NextResponse.json({
      success: true,
      data: {
        dryRun: false,
        summary: result.summary,
        anomalies: result.anomalies,
        counts: result.counts,
        durationMs: result.durationMs,
      },
    });
  } catch (err) {
    return handleAdminRouteError(
      err,
      ERROR_CODES.INTERNAL_ERROR,
      'Gagal memproses import datek jaringan.',
    );
  }
}
