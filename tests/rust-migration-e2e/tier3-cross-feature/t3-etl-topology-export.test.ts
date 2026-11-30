import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ClusterListItem, DbTicket } from '@repo/shared';
import {
  buildDatekCsvBuffer,
  buildDatekXlsxBuffer,
  buildOdpExportMeta,
  buildOverviewExportMeta,
  buildSampleDbTickets,
  buildZipBombBuffer,
  type ExcelFillPatternLike,
  type ExcelJsModuleLike,
  type ExcelWorkbookLike,
} from '../helpers/fixture-builders';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  requireRustCore,
  resolveRepoRoot,
  restoreTestEnv,
  webRequire,
} from '../helpers/rust-e2e-harness';

async function loadWorkbook(buf: Buffer): Promise<ExcelWorkbookLike> {
  const ExcelJSMod = webRequire('exceljs') as ExcelJsModuleLike;
  const wb = new ExcelJSMod.Workbook();
  await wb.xlsx.load(buf);
  return wb;
}

function makeNextRequest<T>(
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: FormData;
  } = {},
): T {
  const nextServer = webRequire('next/server') as {
    NextRequest: new (
      input: string | URL,
      requestInit?: { method?: string; headers?: Record<string, string>; body?: FormData },
    ) => T;
  };
  return new nextServer.NextRequest(url, {
    method: init.method ?? 'GET',
    headers: init.headers,
    body: init.body,
  });
}

describe('Tier 3 — Cross-Feature ETL, Topology & Export Chain (F4, F5, F6, F9)', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('T3-04 (F4<->F6): UTF-16LE semicolon CSV with laltogcustomer & comma decimals flows cleanly into buildPalembangTopology', async () => {
    const rustCore = requireRustCore();
    const csvBuf = buildDatekCsvBuffer(
      [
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
      ],
      [
        [
          'SIA-T3-001',
          'PT Sriwijaya Satu',
          '-2,974656, 104,756455',
          'ODP Agam 01 P1 = 8',
          '-2,974700, 104,756500',
          '1',
          'plbhraga01',
          '',
          '',
          '-18,25',
        ],
        [
          'SIA-T3-001',
          'PT Sriwijaya Satu Lengkap',
          '-2.974656, 104.756455',
          'ODP Agam 01 P1 = 8',
          '-2.974700, 104.756500',
          '1',
          'plbhraga01',
          'ZTEGC1234567',
          '1/1/2',
          '-18,25',
        ],
        [
          'SIA-T3-002',
          'CV Basuki Dua',
          '-2.976546, 104.751214',
          'ODP Basuki 02',
          '-2.976600, 104.751300',
          '3',
          'PLBBSGGA01',
          'HWTC9876543',
          '1/2/1',
          '-21.5',
        ],
      ],
      { delimiter: ';', encoding: 'utf16le-bom' },
    );

    const rows = await rustCore.parseDatekCsv(csvBuf);
    assert.equal(rows.length, 3);
    assert.equal(rows[0]!.gponNode, 'PLBHRAGA01');
    assert.equal(rows[0]!.redaman, -18.25);

    const topology = rustCore.buildPalembangTopology(rows);
    assert.equal(topology.summary.totalRows, 3);
    assert.equal(topology.summary.uniqueSias, 2);
    assert.equal(topology.summary.duplicateSiasMerged, 1);
    assert.ok(topology.summary.commaCoordinatesNormalized >= 1);

    const fieldsFixed = new Set(topology.anomalies.coordinateFixes.map((f) => f.field));
    assert.ok(fieldsFixed.has('customer'), 'Customer comma decimal must be recorded in coordinateFixes');
    assert.ok(fieldsFixed.has('odp'), 'ODP comma decimal must be recorded in coordinateFixes');

    const sia1 = topology.customers.find((c) => c.siaNumber === 'SIA-T3-001');
    assert.ok(sia1, 'Merged SIA-T3-001 must exist');
    assert.equal(sia1.ontSn, 'ZTEGC1234567', 'Higher completeness row must win duplicate SIA merge');
    assert.equal(sia1.status, 'ACTIVE');
    assert.equal(topology.splitters[0]!.splitterCode, 'ODP-PLB-001');
  });

  it('T3-05 (F4<->F6): XLSX GPON PLB sheet with geofence outlier and missing-ODP row produces expected topology anomalies', async () => {
    const rustCore = requireRustCore();
    const xlsxBuf = await buildDatekXlsxBuffer(
      [
        {
          SIA: 'SIA-OUT-01',
          'Customer Name': 'Klien Bandung Outlier',
          'Lal Tog Customer': '-6.917464, 107.619123',
          'Lokasi / Nama ODP': 'ODP Agam A',
          'Lat Log ODP': '-2.974656, 104.756455',
          'Port di ODP': 2,
          'Node Akses GPON': 'PLBHRAGA01',
          Redaman: -20.1,
        },
        {
          SIA: 'SIA-NOODP-02',
          'Customer Name': 'Klien Tanpa ODP',
          'Lal Tog Customer': '-2.954798, 104.771168',
          'Lokasi / Nama ODP': '',
          'Lat Log ODP': '',
          'Port di ODP': null,
          'Node Akses GPON': 'PLBTKEGR01',
          Redaman: null,
        },
      ],
      'GPON PLB',
    );

    const rows = await rustCore.parseDatekXlsx(xlsxBuf);
    assert.equal(rows.length, 2);

    const topology = rustCore.buildPalembangTopology(rows);
    assert.equal(topology.summary.outliersDetected, 1);
    assert.equal(topology.summary.rowsWithoutOdp, 1);
    assert.equal(topology.anomalies.outliers[0]!.locationNote, 'Jawa Barat (Bandung)');

    const outlierCust = topology.customers.find((c) => c.siaNumber === 'SIA-OUT-01');
    assert.ok(outlierCust?.notes?.includes('[Koordinat Luar Sumsel]'));

    const pendingCust = topology.customers.find((c) => c.siaNumber === 'SIA-NOODP-02');
    assert.equal(pendingCust?.status, 'PENDING_INSTALL');
    assert.equal(pendingCust?.splitterCode, null);
  });

  it('T3-06 (F6<->F5): Topology + Haversine distance + formula payloads serialize safely into Overview XLSX', async () => {
    const rustCore = requireRustCore();
    const topology = rustCore.buildPalembangTopology([
      {
        rowNumber: 2,
        sia: 'SIA-F6-01',
        customerName: '=HYPERLINK("http://evil.example","Klik")',
        rawCustomerCoord: '-2.980000, 104.760000',
        odpName: 'ODP Kenten',
        rawOdpCoord: '-2.954798, 104.771168',
        port: 5,
        gponNode: 'PLBTKEGR01',
        redaman: -29.5,
      },
    ]);

    const cust = topology.customers[0]!;
    const splitter = topology.splitters[0]!;
    const distMeters = Math.round(
      rustCore.calculateHaversineDistance(cust.lat!, cust.lng!, splitter.lat, splitter.lng),
    );
    assert.ok(distMeters > 2000, `Expected Haversine distance > 2000m, got ${distMeters}`);

    const tickets: DbTicket[] = buildSampleDbTickets([
      {
        customerName: cust.fullName,
        siaNumber: cust.siaNumber,
        clusterCode: cust.clusterCode,
        splitterCode: splitter.splitterCode,
        portNumber: cust.portNumber ?? undefined,
        currentAttenuation: cust.currentAttenuation ?? -29.5,
        isLocationFlagged: true,
        distanceToSplitterM: distMeters,
        complaintSummary: 'Verifikasi koordinat pelanggan',
      },
    ]);

    const buf = await rustCore.generateOverviewWorkbook(
      JSON.stringify({ tickets, meta: buildOverviewExportMeta() }),
    );
    const wb = await loadWorkbook(buf);
    const sheet = wb.getWorksheet('Laporan Operasional')!;

    const row6 = sheet.getRow(6);
    assert.equal(row6.getCell(3).value, `'=HYPERLINK("http://evil.example","Klik")`);
    assert.equal(row6.getCell(4).numFmt, '@');
    assert.equal(row6.getCell(11).numFmt, '0.00" dBm"');
    assert.equal((row6.getCell(12).fill as ExcelFillPatternLike).fgColor?.argb?.toUpperCase(), 'FFFEE2E2');
    assert.ok(
      String(row6.getCell(14).value).includes(`Anomali Lokasi (${distMeters} m)`),
      `Expected distance anomaly note in col 14, got: ${String(row6.getCell(14).value)}`,
    );
  });

  it('T3-07 (F4<->F5): Untrusted Datek CSV payloads sanitize ODP Inspection XLSX & Content-Disposition filename', async () => {
    const rustCore = requireRustCore();
    const csvBuf = buildDatekCsvBuffer(
      ['SIA', 'Customer Name', 'Lokasi / Nama ODP', 'Lat Log ODP', 'Port di ODP', 'Redaman', 'Catatan'],
      [
        ['+123456', '=CMD("calc")', '../ODP/PLB 01', '-2.974656, 104.756455', '1', '-19.1', '@note(1)'],
      ],
      { delimiter: ',', encoding: 'utf8-bom' },
    );

    const parsed = await rustCore.parseDatekCsv(csvBuf);
    assert.equal(parsed.length, 1);
    const row = parsed[0]!;

    const safeSegment = rustCore.sanitizeExportFilenameSegment(row.odpName ?? '');
    assert.equal(safeSegment, 'ODP-PLB-01');

    const splitter: ClusterListItem = {
      id: 'spl-t3',
      clusterCode: row.gponNode,
      name: 'Palembang H. R. Agam',
      splitterCode: 'ODP-PLB-01',
      locationName: row.odpName ?? undefined,
      usedPorts: 1,
      maxPorts: 2,
      lat: -2.974656,
      lng: 104.756455,
      ports: [
        {
          portNumber: row.port ?? 1,
          isOccupied: true,
          customerName: row.customerName,
          siaNumber: row.sia,
          attenuation: row.redaman ?? -19.1,
          lastActivity: {
            type: 'MAINTENANCE',
            date: '2026-11-23T05:30:00.000Z',
            technician: '+Teknisi',
            notes: row.catatan ?? undefined,
          },
        },
        { portNumber: 2, isOccupied: false },
      ],
    };

    const buf = await rustCore.generateOdpInspectionWorkbook(
      JSON.stringify({ splitter, meta: buildOdpExportMeta() }),
    );
    const wb = await loadWorkbook(buf);
    const sheet = wb.getWorksheet('Inspeksi ODP')!;

    assert.equal(sheet.getRow(6).getCell(3).value, 'P01');
    assert.equal(sheet.getRow(6).getCell(4).value, 'Terisi');
    assert.equal(sheet.getRow(6).getCell(5).value, `'=CMD("calc")`);
    assert.equal(sheet.getRow(6).getCell(6).value, `'+123456`);
    assert.equal(sheet.getRow(6).getCell(10).value, `'+Teknisi`);
    assert.equal(sheet.getRow(6).getCell(11).value, `'@note(1)`);
    assert.equal(sheet.getRow(7).getCell(4).value, 'Siap PSB');
  });

  it('T3-08 (F4<->F9): POST /api/v1/admin/network/import wires @repo/rust-core, rejects ZIP bomb (413), and dryRuns valid CSV (200)', async () => {
    try {
      webRequire.resolve('@repo/rust-core');
    } catch (err) {
      assert.fail(
        `apps/web cannot resolve @repo/rust-core (M2 wiring pending): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const importRoutePath = path.join(
      repoRoot,
      'apps',
      'web',
      'src',
      'app',
      'api',
      'v1',
      'admin',
      'network',
      'import',
      'route.ts',
    );
    const importRouteSrc = fs.readFileSync(importRoutePath, 'utf8');
    assert.ok(
      importRouteSrc.includes('@repo/rust-core'),
      'network/import/route.ts must wire @repo/rust-core (M2)',
    );

    const { AuthService } = await import('@/server/services/auth.service');
    const { POST } = await import('@/app/api/v1/admin/network/import/route');

    const adminToken = await AuthService.generateAccessToken({
      id: '00000000-0000-4000-8000-000000000001',
      username: 'superadmin',
      roleName: 'Super Admin',
      userType: 'SUPER_ADMIN',
      hierarchyLevel: 100,
      assignedClusters: ['PLBHRAGA01', 'PLBBSGGA01', 'PLBKBNGR01', 'PLBTKEGR01'],
      deviceId: 'web-browser',
    });

    const bombForm = new FormData();
    bombForm.append(
      'file',
      new File([new Uint8Array(buildZipBombBuffer())], 'bomb.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    );
    const bombRes = await POST(
      makeNextRequest('http://localhost:3000/api/v1/admin/network/import?dryRun=true', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${adminToken}`,
          'x-real-ip': '10.20.30.41',
        },
        body: bombForm,
      }),
    );
    assert.equal(bombRes.status, 413);
    const bombBody = (await bombRes.json()) as { success: boolean; error: { code: string } };
    assert.equal(bombBody.success, false);
    assert.equal(bombBody.error.code, 'PAYLOAD_TOO_LARGE');

    const csvBuf = buildDatekCsvBuffer(
      ['SIA', 'Customer Name', 'Lal Tog Customer', 'Lokasi / Nama ODP', 'Lat Log ODP', 'Port di ODP', 'Node Akses GPON'],
      [
        ['SIA-IMP-01', 'PT Musi Net', '-2,974656, 104,756455', 'ODP Agam 1', '-2.974700, 104.756500', '1', 'PLBHRAGA01'],
      ],
      { delimiter: ';', encoding: 'utf8-bom' },
    );
    const okForm = new FormData();
    okForm.append('file', new File([new Uint8Array(csvBuf)], 'datek.csv', { type: 'text/csv' }));
    const okRes = await POST(
      makeNextRequest('http://localhost:3000/api/v1/admin/network/import?dryRun=true', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${adminToken}`,
          'x-real-ip': '10.20.30.42',
        },
        body: okForm,
      }),
    );
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as {
      success: boolean;
      data: { dryRun: boolean; summary: { uniqueSias: number; commaCoordinatesNormalized: number } };
    };
    assert.equal(okBody.success, true);
    assert.equal(okBody.data.dryRun, true);
    assert.equal(okBody.data.summary.uniqueSias, 1);
    assert.ok(okBody.data.summary.commaCoordinatesNormalized >= 1);
  });

  it('T3-09 (F5<->F9): ReportExportService & GET /api/v1/admin/reports/export wire @repo/rust-core with secure headers', async () => {
    try {
      webRequire.resolve('@repo/rust-core');
    } catch (err) {
      assert.fail(
        `apps/web cannot resolve @repo/rust-core (M2 wiring pending): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const reportServicePath = path.join(
      repoRoot,
      'apps',
      'web',
      'src',
      'server',
      'services',
      'report-export.service.ts',
    );
    assert.ok(
      fs.readFileSync(reportServicePath, 'utf8').includes('@repo/rust-core'),
      'report-export.service.ts must wire @repo/rust-core (M2)',
    );

    const { AuthService } = await import('@/server/services/auth.service');
    const { GET } = await import('@/app/api/v1/admin/reports/export/route');

    const adminToken = await AuthService.generateAccessToken({
      id: '00000000-0000-4000-8000-000000000001',
      username: 'superadmin',
      roleName: 'Super Admin',
      userType: 'SUPER_ADMIN',
      hierarchyLevel: 100,
      assignedClusters: ['PLBHRAGA01', 'PLBBSGGA01', 'PLBKBNGR01', 'PLBTKEGR01'],
      deviceId: 'web-browser',
    });

    const res = await GET(
      makeNextRequest('http://localhost:3000/api/v1/admin/reports/export?type=overview', {
        method: 'GET',
        headers: {
          authorization: `Bearer ${adminToken}`,
          'x-real-ip': '10.20.30.43',
        },
      }),
    );

    assert.equal(res.status, 200);
    assert.equal(
      res.headers.get('content-type'),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    assert.match(res.headers.get('content-disposition') ?? '', /^attachment; filename="laporan-operasional-/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');

    const wb = await loadWorkbook(Buffer.from(await res.arrayBuffer()));
    assert.ok(wb.getWorksheet('Laporan Operasional'), 'Exported workbook must contain Laporan Operasional');
  });

  it('T3-10 (F6<->F9): palembang-datek.ts / TicketService.calculateHaversineDistance wire @repo/rust-core with exact parity', async () => {
    try {
      webRequire.resolve('@repo/rust-core');
    } catch (err) {
      assert.fail(
        `apps/web cannot resolve @repo/rust-core (M2 wiring pending): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const palembangDatekPath = path.join(
      repoRoot,
      'packages',
      'database',
      'src',
      'importers',
      'palembang-datek.ts',
    );
    const ticketServicePath = path.join(
      repoRoot,
      'apps',
      'web',
      'src',
      'server',
      'services',
      'ticket.service.ts',
    );
    const hasWiring =
      fs.readFileSync(palembangDatekPath, 'utf8').includes('@repo/rust-core') ||
      fs.readFileSync(ticketServicePath, 'utf8').includes('@repo/rust-core');
    assert.ok(
      hasWiring,
      'At least one of palembang-datek.ts or ticket.service.ts must wire @repo/rust-core (M2)',
    );

    const rustCore = requireRustCore();
    const db = await import('@repo/database');
    const { calculateHaversineDistance } = await import('@/server/services/ticket.service');

    const rustDist = rustCore.calculateHaversineDistance(-2.974656, 104.756455, -2.954798, 104.771168);
    const webDist = calculateHaversineDistance(-2.974656, 104.756455, -2.954798, 104.771168);
    assert.ok(Math.abs(rustDist - webDist) < 1e-6, `Haversine parity mismatch: rust=${rustDist}, web=${webDist}`);

    const sampleRows = [
      {
        rowNumber: 2,
        sia: 'SIA-PARITY-01',
        customerName: 'Parity Customer',
        rawCustomerCoord: '-2,974656, 104,756455',
        odpName: 'ODP Agam',
        rawOdpCoord: '-2,974700, 104,756500',
        port: 1,
        gponNode: 'PLBHRAGA01',
      },
    ];
    const rustTopo = rustCore.buildPalembangTopology(sampleRows);
    const dbTopo = db.buildPalembangTopology(sampleRows);
    assert.deepEqual(dbTopo.summary, rustTopo.summary);
    assert.equal(dbTopo.splitters[0]!.splitterCode, rustTopo.splitters[0]!.splitterCode);
  });
});
