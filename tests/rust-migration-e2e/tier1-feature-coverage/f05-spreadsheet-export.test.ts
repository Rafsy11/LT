import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOdpExportMeta,
  buildOverviewExportMeta,
  buildSampleClusterSplitter,
  buildSampleDbTickets,
  type ExcelFillPatternLike,
  type ExcelJsModuleLike,
  type ExcelWorkbookLike,
} from '../helpers/fixture-builders';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  requireRustCore,
  restoreTestEnv,
  webRequire,
} from '../helpers/rust-e2e-harness';

async function loadWorkbookFromBuffer(buf: Buffer): Promise<ExcelWorkbookLike> {
  const ExcelJSMod = webRequire('exceljs') as ExcelJsModuleLike;
  const workbook = new ExcelJSMod.Workbook();
  await workbook.xlsx.load(buf);
  return workbook;
}

describe('Tier 1 — F5: Rust Spreadsheet Export & CWE-1236 Neutralizer', () => {
  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F5-01: generateOverviewWorkbook builds Laporan Operasional sheet with #0E5B92 banner, frozen row 5, and autoFilter', async () => {
    const rustCore = requireRustCore();
    const tickets = buildSampleDbTickets();
    const meta = buildOverviewExportMeta();

    const buf = await rustCore.generateOverviewWorkbook(JSON.stringify({ tickets, meta }));
    assert.ok(Buffer.isBuffer(buf) && buf.length > 0);

    const wb = await loadWorkbookFromBuffer(buf);
    assert.equal(wb.creator, 'FiberOps Lintasarta');
    const sheet = wb.getWorksheet('Laporan Operasional');
    assert.ok(sheet, 'Worksheet "Laporan Operasional" must exist');

    const titleCell = sheet.getCell(1, 1);
    assert.match(String(titleCell.value), /LAPORAN OPERASIONAL/);
    const titleFill = titleCell.fill as ExcelFillPatternLike;
    assert.equal(titleFill.fgColor?.argb?.toUpperCase(), 'FF0E5B92');

    const headerRow = sheet.getRow(5);
    const headerFill = headerRow.getCell(1).fill as ExcelFillPatternLike;
    assert.equal(headerFill.fgColor?.argb?.toUpperCase(), 'FF0E5B92');

    assert.equal(sheet.views[0]?.state, 'frozen');
    assert.equal(sheet.views[0]?.ySplit, 5);
    assert.ok(sheet.autoFilter, 'autoFilter must be enabled on row 5');
  });

  it('F5-02: generateOverviewWorkbook writes 14 headers, text SIA numFmt @, dBm numFmt, and semantic badge styles', async () => {
    const rustCore = requireRustCore();
    const tickets = buildSampleDbTickets();
    const meta = buildOverviewExportMeta();

    const buf = await rustCore.generateOverviewWorkbook(JSON.stringify({ tickets, meta }));
    const wb = await loadWorkbookFromBuffer(buf);
    const sheet = wb.getWorksheet('Laporan Operasional')!;

    const expectedHeaders = [
      'No',
      'No. Tiket',
      'Pelanggan',
      'Nomor SIA',
      'Tipe Pekerjaan',
      'Cluster',
      'ODP / Port',
      'Teknisi',
      'Status',
      'Prioritas',
      'Redaman (dBm)',
      'Klasifikasi Redaman',
      'Waktu Dibuat (WIB)',
      'Keterangan / Anomali',
    ];
    for (let c = 1; c <= 14; c += 1) {
      assert.equal(sheet.getRow(5).getCell(c).value, expectedHeaders[c - 1]);
    }

    // Row 6: Selesai / Normal attenuation (-18.45 dBm)
    const row6 = sheet.getRow(6);
    assert.equal(row6.getCell(4).numFmt, '@');
    assert.equal(row6.getCell(11).numFmt, '0.00" dBm"');
    assert.equal((row6.getCell(9).fill as ExcelFillPatternLike).fgColor?.argb?.toUpperCase(), 'FFDCFCE7');

    // Row 7: Dalam proses / High / Kritis (-29.8 dBm)
    const row7 = sheet.getRow(7);
    assert.equal((row7.getCell(9).fill as ExcelFillPatternLike).fgColor?.argb?.toUpperCase(), 'FFE0F2FE');
    assert.equal((row7.getCell(10).fill as ExcelFillPatternLike).fgColor?.argb?.toUpperCase(), 'FFFEE2E2');
    assert.equal((row7.getCell(12).fill as ExcelFillPatternLike).fgColor?.argb?.toUpperCase(), 'FFFEE2E2');

    // Row 8: Menunggu verifikasi / Peringatan (-26.2 dBm)
    const row8 = sheet.getRow(8);
    assert.equal((row8.getCell(9).fill as ExcelFillPatternLike).fgColor?.argb?.toUpperCase(), 'FFFEF3C7');
    assert.equal((row8.getCell(12).fill as ExcelFillPatternLike).fgColor?.argb?.toUpperCase(), 'FFFEF3C7');
  });

  it('F5-03: generateOverviewWorkbook neutralizes CWE-1236 formula payloads with leading apostrophe', async () => {
    const rustCore = requireRustCore();
    const tickets = buildSampleDbTickets([
      {
        customerName: '=CMD("calc")',
        siaNumber: '+123456',
        cluster: '@SUM(A1:A10)',
        complaintSummary: '-1+1',
      },
      {
        customerName: '\t=HYPERLINK("http://evil.example")',
        siaNumber: 'SIA-SAFE-02',
      },
    ]);
    const meta = buildOverviewExportMeta({ exportedBy: '=EXPORT_INJECT()' });

    const buf = await rustCore.generateOverviewWorkbook(JSON.stringify({ tickets, meta }));
    const wb = await loadWorkbookFromBuffer(buf);
    const sheet = wb.getWorksheet('Laporan Operasional')!;

    assert.equal(sheet.getRow(6).getCell(3).value, `'=CMD("calc")`);
    assert.equal(sheet.getRow(6).getCell(4).value, `'+123456`);
    assert.equal(sheet.getRow(6).getCell(6).value, `'@SUM(A1:A10)`);
    assert.equal(sheet.getRow(6).getCell(14).value, `'-1+1`);
    assert.ok(
      String(sheet.getRow(7).getCell(3).value).startsWith(`'`),
      'Tab-prefixed formula must be neutralized with leading apostrophe',
    );
  });

  it('F5-04: generateOdpInspectionWorkbook builds Inspeksi ODP sheet with 11 headers, port formatting, and Siap PSB badge', async () => {
    const rustCore = requireRustCore();
    const splitter = buildSampleClusterSplitter();
    const meta = buildOdpExportMeta();

    const buf = await rustCore.generateOdpInspectionWorkbook(JSON.stringify({ splitter, meta }));
    const wb = await loadWorkbookFromBuffer(buf);
    const sheet = wb.getWorksheet('Inspeksi ODP');
    assert.ok(sheet, 'Worksheet "Inspeksi ODP" must exist');

    const expectedHeaders = [
      'Cluster',
      'Kode ODP',
      'Port',
      'Status Port',
      'Pelanggan',
      'Nomor SIA',
      'Redaman (dBm)',
      'Klasifikasi Redaman',
      'Terakhir Dicek (WIB)',
      'Teknisi',
      'Catatan Inspeksi',
    ];
    for (let c = 1; c <= 11; c += 1) {
      assert.equal(sheet.getRow(5).getCell(c).value, expectedHeaders[c - 1]);
    }

    const occupiedRow = sheet.getRow(6);
    assert.equal(occupiedRow.getCell(3).value, 'P01');
    assert.equal(occupiedRow.getCell(4).value, 'Terisi');
    assert.equal(occupiedRow.getCell(6).numFmt, '@');
    assert.equal(occupiedRow.getCell(7).numFmt, '0.00" dBm"');
    assert.equal(
      (occupiedRow.getCell(8).fill as ExcelFillPatternLike).fgColor?.argb?.toUpperCase(),
      'FFDCFCE7',
    );

    const freeRow = sheet.getRow(7);
    assert.equal(freeRow.getCell(3).value, 'P02');
    assert.equal(freeRow.getCell(4).value, 'Siap PSB');
    assert.equal(
      (freeRow.getCell(4).fill as ExcelFillPatternLike).fgColor?.argb?.toUpperCase(),
      'FFE0F2FE',
    );
    assert.equal(sheet.views[0]?.state, 'frozen');
    assert.equal(sheet.views[0]?.ySplit, 5);
  });

  it('F5-05: generateOdpInspectionWorkbook neutralizes CWE-1236 payloads in port customer and notes cells', async () => {
    const rustCore = requireRustCore();
    const splitter = buildSampleClusterSplitter({
      ports: [
        {
          portNumber: 1,
          isOccupied: true,
          customerName: '=IMPORTXML("http://evil")',
          siaNumber: 'SIA-001',
          attenuation: -20.0,
          lastActivity: {
            type: 'MAINTENANCE',
            date: '2026-11-23T05:30:00.000Z',
            technician: '+Admin',
            notes: '@Alert("x")',
          },
        },
      ],
    });
    const buf = await rustCore.generateOdpInspectionWorkbook(
      JSON.stringify({ splitter, meta: buildOdpExportMeta() }),
    );
    const wb = await loadWorkbookFromBuffer(buf);
    const sheet = wb.getWorksheet('Inspeksi ODP')!;

    assert.equal(sheet.getRow(6).getCell(5).value, `'=IMPORTXML("http://evil")`);
    assert.equal(sheet.getRow(6).getCell(10).value, `'+Admin`);
    assert.equal(sheet.getRow(6).getCell(11).value, `'@Alert("x")`);
  });

  it('F5-06: sanitizeExportFilenameSegment strips unsafe path sequences and falls back to report', () => {
    const rustCore = requireRustCore();
    assert.equal(rustCore.sanitizeExportFilenameSegment('  ODP/PLB..001  '), 'ODP-PLB-001');
    assert.equal(rustCore.sanitizeExportFilenameSegment('---'), 'report');
    assert.equal(rustCore.sanitizeExportFilenameSegment(''), 'report');
  });
});
