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

describe('Tier 4 — Scenario 1: Palembang Datek ETL, Geofence Topology & CWE-1236 Workbook Export', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('S01-01: End-to-end Datek .csv/.xlsx import -> ZIP-bomb rejection -> topology/geofence/SIA dedup -> Overview & ODP XLSX export', async () => {
    // 1. M2 wiring gate: fail loudly if @repo/rust-core is not wired into @repo/web & topology
    try {
      webRequire.resolve('@repo/rust-core');
    } catch (err) {
      assert.fail(
        `apps/web cannot resolve @repo/rust-core (M2 wiring pending): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    for (const rel of [
      ['apps', 'web', 'src', 'app', 'api', 'v1', 'admin', 'network', 'import', 'route.ts'],
      ['apps', 'web', 'src', 'server', 'services', 'report-export.service.ts'],
    ]) {
      const p = path.join(repoRoot, ...rel);
      assert.ok(
        fs.readFileSync(p, 'utf8').includes('@repo/rust-core'),
        `${rel.join('/')} must wire @repo/rust-core (M2)`,
      );
    }

    const palembangDatekPath = path.join(repoRoot, 'packages', 'database', 'src', 'importers', 'palembang-datek.ts');
    const ticketServicePath = path.join(repoRoot, 'apps', 'web', 'src', 'server', 'services', 'ticket.service.ts');
    assert.ok(
      fs.readFileSync(palembangDatekPath, 'utf8').includes('@repo/rust-core') ||
        fs.readFileSync(ticketServicePath, 'utf8').includes('@repo/rust-core'),
      'palembang-datek.ts or ticket.service.ts must wire @repo/rust-core (M2)',
    );

    const rustCore = requireRustCore();
    const { AuthService } = await import('@/server/services/auth.service');
    const { POST: importPost } = await import('@/app/api/v1/admin/network/import/route');
    const { GET: exportGet } = await import('@/app/api/v1/admin/reports/export/route');
    const { ReportExportService } = await import('@/server/services/report-export.service');

    const adminToken = await AuthService.generateAccessToken({
      id: '00000000-0000-4000-8000-000000000001',
      username: 'superadmin',
      roleName: 'Super Admin',
      userType: 'SUPER_ADMIN',
      hierarchyLevel: 100,
      assignedClusters: ['PLBHRAGA01', 'PLBBSGGA01', 'PLBKBNGR01', 'PLBTKEGR01'],
      deviceId: 'web-browser',
    });

    // 2. Build realistic Palembang Datek CSV (UTF-16LE BOM, semicolon, comma decimals, dup SIA, outlier, no-ODP, CWE-1236)
    const csvHeaders = [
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
    const csvRows = [
      [
        'SIA-PLB-1001',
        '=HYPERLINK("http://evil.example","PT Musi")',
        '-2,974656, 104,756455',
        'ODP Agam 01 P1 = 8',
        '-2,974700, 104,756500',
        '1',
        'PLBHRAGA01',
        '',
        '',
        '-20,5',
        '+CMD("incomplete")',
      ],
      [
        'SIA-PLB-1001',
        '=HYPERLINK("http://evil.example","PT Musi")',
        '-2,974656, 104,756455',
        'ODP Agam 01 P1 = 8',
        '-2,974700, 104,756500',
        '1',
        'PLBHRAGA01',
        'ZTEGC8881111',
        '1/1/1',
        '-20,5',
        '@SUM(A1:A5)',
      ],
      [
        'SIA-PLB-1002',
        'Pelanggan Bandung Outlier',
        '-6.917464, 107.619123',
        'ODP Basuki 01',
        '-2.976546, 104.751214',
        '2',
        'PLBBSGGA01',
        'HWTC4442222',
        '1/2/3',
        '-29.4',
        'Outlier test',
      ],
      [
        'SIA-PLB-1003',
        'Pelanggan Belum Pasang',
        '-2.954798, 104.771168',
        '',
        '',
        '',
        'PLBTKEGR01',
        '',
        '',
        '',
        'Menunggu ODP',
      ],
    ];
    const csvBuf = buildDatekCsvBuffer(csvHeaders, csvRows, {
      delimiter: ';',
      encoding: 'utf16le-bom',
    });

    const csvForm = new FormData();
    csvForm.append('file', new File([new Uint8Array(csvBuf)], 'palembang-datek.csv', { type: 'text/csv' }));
    const dryRunRes = await importPost(
      makeNextRequest('http://localhost:3000/api/v1/admin/network/import?dryRun=true', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${adminToken}`,
          'x-real-ip': '10.40.0.10',
        },
        body: csvForm,
      }),
    );
    assert.equal(dryRunRes.status, 200);
    const dryRunBody = (await dryRunRes.json()) as {
      success: boolean;
      data: {
        dryRun: boolean;
        summary: {
          totalRows: number;
          uniqueSias: number;
          duplicateSiasMerged: number;
          commaCoordinatesNormalized: number;
          outliersDetected: number;
          rowsWithoutOdp: number;
        };
        anomalies: {
          outliers: Array<{ locationNote: string }>;
        };
      };
    };
    assert.equal(dryRunBody.success, true);
    assert.equal(dryRunBody.data.dryRun, true);
    assert.equal(dryRunBody.data.summary.totalRows, 4);
    assert.equal(dryRunBody.data.summary.uniqueSias, 3);
    assert.equal(dryRunBody.data.summary.duplicateSiasMerged, 1);
    assert.ok(dryRunBody.data.summary.commaCoordinatesNormalized >= 1);
    assert.equal(dryRunBody.data.summary.outliersDetected, 1);
    assert.equal(dryRunBody.data.summary.rowsWithoutOdp, 1);
    assert.equal(dryRunBody.data.anomalies.outliers[0]!.locationNote, 'Jawa Barat (Bandung)');

    // 3. Also verify GPON PLB XLSX batch + ZIP bomb rejection on the same endpoint
    const xlsxBuf = await buildDatekXlsxBuffer(
      [
        {
          SIA: 'SIA-PLB-XLSX-1',
          'Customer Name': 'Klinik Kenten',
          'Lal Tog Customer': '-2.954798, 104.771168',
          'Lokasi / Nama ODP': 'ODP Kenten 01',
          'Lat Log ODP': '-2.954800, 104.771200',
          'Port di ODP': 4,
          'Node Akses GPON': 'PLBTKEGR01',
          Redaman: -18.8,
        },
      ],
      'GPON PLB',
    );
    const xlsxForm = new FormData();
    xlsxForm.append(
      'file',
      new File([new Uint8Array(xlsxBuf)], 'palembang-gpon.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    );
    const xlsxRes = await importPost(
      makeNextRequest('http://localhost:3000/api/v1/admin/network/import?dryRun=true', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${adminToken}`,
          'x-real-ip': '10.40.0.11',
        },
        body: xlsxForm,
      }),
    );
    assert.equal(xlsxRes.status, 200);

    const bombForm = new FormData();
    bombForm.append(
      'file',
      new File([new Uint8Array(buildZipBombBuffer())], 'malicious-bomb.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    );
    const bombRes = await importPost(
      makeNextRequest('http://localhost:3000/api/v1/admin/network/import?dryRun=true', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${adminToken}`,
          'x-real-ip': '10.40.0.12',
        },
        body: bombForm,
      }),
    );
    assert.equal(bombRes.status, 413);
    const bombJson = (await bombRes.json()) as { success: boolean; error: { code: string } };
    assert.equal(bombJson.error.code, 'PAYLOAD_TOO_LARGE');

    // 4. Transform parsed CSV topology into Overview & ODP Inspection workbooks and verify CWE-1236 + formatting
    const parsedRows = await rustCore.parseDatekCsv(csvBuf);
    const topology = rustCore.buildPalembangTopology(parsedRows);
    const firstSplitter = topology.splitters[0]!;
    const outlierCust = topology.customers.find((c) => c.siaNumber === 'SIA-PLB-1002')!;
    const outlierDist = Math.round(
      rustCore.calculateHaversineDistance(
        outlierCust.lat!,
        outlierCust.lng!,
        firstSplitter.lat,
        firstSplitter.lng,
      ),
    );

    const overviewTickets: DbTicket[] = buildSampleDbTickets([
      {
        ticketNumber: 'TKT-S01-001',
        customerName: topology.customers[0]!.fullName,
        siaNumber: topology.customers[0]!.siaNumber,
        clusterCode: topology.customers[0]!.clusterCode,
        splitterCode: firstSplitter.splitterCode,
        portNumber: topology.customers[0]!.portNumber ?? 1,
        currentAttenuation: topology.customers[0]!.currentAttenuation ?? -20.5,
        status: 'Selesai',
        priority: 'Normal',
        complaintSummary: topology.customers[0]!.notes ?? '',
      },
      {
        ticketNumber: 'TKT-S01-002',
        customerName: outlierCust.fullName,
        siaNumber: outlierCust.siaNumber,
        clusterCode: outlierCust.clusterCode,
        splitterCode: outlierCust.splitterCode ?? undefined,
        portNumber: outlierCust.portNumber ?? 2,
        currentAttenuation: outlierCust.currentAttenuation ?? -29.4,
        status: 'Dalam proses',
        priority: 'High',
        isLocationFlagged: true,
        distanceToSplitterM: outlierDist,
        complaintSummary: outlierCust.notes ?? '',
      },
    ]);

    const overviewBuf = await ReportExportService.generateOverviewWorkbook(
      overviewTickets,
      buildOverviewExportMeta({ exportedBy: 'NOC Palembang' }),
    );
    const overviewWb = await loadWorkbook(overviewBuf);
    const overviewSheet = overviewWb.getWorksheet('Laporan Operasional')!;
    assert.equal((overviewSheet.getCell(1, 1).fill as ExcelFillPatternLike).fgColor?.argb?.toUpperCase(), 'FF0E5B92');
    assert.equal(overviewSheet.views[0]?.state, 'frozen');
    assert.equal(overviewSheet.views[0]?.ySplit, 5);
    assert.ok(overviewSheet.autoFilter);
    assert.equal(
      overviewSheet.getRow(6).getCell(3).value,
      `'=HYPERLINK("http://evil.example","PT Musi")`,
    );
    assert.equal(overviewSheet.getRow(6).getCell(4).numFmt, '@');
    assert.equal(overviewSheet.getRow(6).getCell(11).numFmt, '0.00" dBm"');
    assert.equal(
      (overviewSheet.getRow(7).getCell(12).fill as ExcelFillPatternLike).fgColor?.argb?.toUpperCase(),
      'FFFEE2E2',
    );
    assert.ok(
      String(overviewSheet.getRow(7).getCell(14).value).includes(`Anomali Lokasi (${outlierDist} m)`),
    );

    const odpSplitter: ClusterListItem = {
      id: 'spl-s01',
      clusterCode: firstSplitter.clusterCode,
      name: 'Palembang H. R. Agam',
      splitterCode: firstSplitter.splitterCode,
      locationName: firstSplitter.name ?? 'ODP Agam 01',
      usedPorts: 1,
      maxPorts: 2,
      lat: firstSplitter.lat,
      lng: firstSplitter.lng,
      ports: [
        {
          portNumber: 1,
          isOccupied: true,
          customerName: topology.customers[0]!.fullName,
          siaNumber: topology.customers[0]!.siaNumber,
          attenuation: -20.5,
          lastActivity: {
            type: 'PEMASANGAN',
            date: '2026-11-23T05:30:00.000Z',
            technician: '+Andi',
            notes: '@SUM(A1:A5)',
          },
        },
        { portNumber: 2, isOccupied: false },
      ],
    };
    const odpBuf = await ReportExportService.generateOdpInspectionWorkbook(
      odpSplitter,
      buildOdpExportMeta(),
    );
    const odpWb = await loadWorkbook(odpBuf);
    const odpSheet = odpWb.getWorksheet('Inspeksi ODP')!;
    assert.equal(odpSheet.getRow(6).getCell(5).value, `'=HYPERLINK("http://evil.example","PT Musi")`);
    assert.equal(odpSheet.getRow(6).getCell(10).value, `'+Andi`);
    assert.equal(odpSheet.getRow(6).getCell(11).value, `'@SUM(A1:A5)`);
    assert.equal(odpSheet.getRow(7).getCell(4).value, 'Siap PSB');

    // 5. Verify HTTP GET /api/v1/admin/reports/export?type=overview end-to-end
    const httpExportRes = await exportGet(
      makeNextRequest('http://localhost:3000/api/v1/admin/reports/export?type=overview', {
        method: 'GET',
        headers: {
          authorization: `Bearer ${adminToken}`,
          'x-real-ip': '10.40.0.13',
        },
      }),
    );
    assert.equal(httpExportRes.status, 200);
    assert.equal(
      httpExportRes.headers.get('content-type'),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    const httpWb = await loadWorkbook(Buffer.from(await httpExportRes.arrayBuffer()));
    assert.ok(httpWb.getWorksheet('Laporan Operasional'));
  });
});
