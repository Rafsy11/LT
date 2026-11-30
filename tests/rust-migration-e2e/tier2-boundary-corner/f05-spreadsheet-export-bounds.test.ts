import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOdpExportMeta,
  buildOverviewExportMeta,
  buildSampleClusterSplitter,
  buildSampleDbTickets,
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

interface TaggedError {
  statusCode?: number;
  code?: string;
  message: string;
}

async function loadWorkbook(buf: Buffer): Promise<ExcelWorkbookLike> {
  const ExcelJSMod = webRequire('exceljs') as ExcelJsModuleLike;
  const wb = new ExcelJSMod.Workbook();
  await wb.xlsx.load(buf);
  return wb;
}

describe('Tier 2 — F5: Spreadsheet Export & CWE-1236 Sanitizer Boundary Cases', () => {
  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F5-B1: handles empty tickets and empty ODP ports with clamped autoFilter and zero-clamped Siap PSB', async () => {
    const rustCore = requireRustCore();

    const emptyOverviewBuf = await rustCore.generateOverviewWorkbook(
      JSON.stringify({ tickets: [], meta: buildOverviewExportMeta() }),
    );
    const overviewWb = await loadWorkbook(emptyOverviewBuf);
    const overviewSheet = overviewWb.getWorksheet('Laporan Operasional')!;
    assert.equal(String(overviewSheet.getCell(3, 1).value).includes('Total 0 Tiket'), true);
    assert.equal(overviewSheet.autoFilter, 'A5:N5');

    const emptySplitter = buildSampleClusterSplitter({
      usedPorts: 20,
      maxPorts: 16,
      ports: [],
    });
    const emptyOdpBuf = await rustCore.generateOdpInspectionWorkbook(
      JSON.stringify({ splitter: emptySplitter, meta: buildOdpExportMeta() }),
    );
    const odpWb = await loadWorkbook(emptyOdpBuf);
    const odpSheet = odpWb.getWorksheet('Inspeksi ODP')!;
    const summaryText = String(odpSheet.getCell(3, 1).value);
    assert.ok(summaryText.includes('Siap PSB: 0'), `Expected clamped Siap PSB: 0, got: ${summaryText}`);
    assert.ok(summaryText.includes('Belum diukur'), `Expected Belum diukur, got: ${summaryText}`);
    assert.equal(odpSheet.autoFilter, 'A5:K5');
  });

  it('F5-B2: neutralizes CWE-1236 triggers across tab/CR/leading-space prefixes and normalizes standalone hyphen', async () => {
    const rustCore = requireRustCore();

    const tickets = buildSampleDbTickets([
      {
        customerName: '-',
        siaNumber: '\r=CMD()',
        splitterCode: '  =1+1',
        complaintSummary: '\t+SUM(A1:A2)',
      },
      {
        customerName: '  @IMPORTXML("x")',
        siaNumber: 'SIA-002',
        splitterCode: '\r-1+1',
        complaintSummary: '=HYPERLINK("https://evil.test")',
        isLocationFlagged: false,
      },
    ]);

    const buf = await rustCore.generateOverviewWorkbook(
      JSON.stringify({ tickets, meta: buildOverviewExportMeta() }),
    );
    const wb = await loadWorkbook(buf);
    const sheet = wb.getWorksheet('Laporan Operasional')!;

    // Row 6: standalone '-' normalizes to empty string rather than formula-prefixed "'-"
    const emptyNormCell = sheet.getRow(6).getCell(3).value;
    assert.ok(
      emptyNormCell === null || emptyNormCell === '' || emptyNormCell === undefined,
      `Expected empty cell for standalone '-', got ${String(emptyNormCell)}`,
    );
    // '\r=CMD()' -> normalize_report_text trims leading '\r' -> '=CMD()' -> neutralized "'=CMD()"
    assert.equal(sheet.getRow(6).getCell(4).value, `'=CMD()`);
    // splitterCode bypasses normalize_report_text, so leading whitespace is preserved after "'"
    assert.ok(String(sheet.getRow(6).getCell(7).value).startsWith(`'  =1+1`));
    assert.equal(sheet.getRow(6).getCell(14).value, `'+SUM(A1:A2)`);

    // Row 7
    assert.equal(sheet.getRow(7).getCell(3).value, `'@IMPORTXML("x")`);
    assert.ok(String(sheet.getRow(7).getCell(7).value).startsWith(`'\r-1+1`));
    assert.equal(sheet.getRow(7).getCell(14).value, `'=HYPERLINK("https://evil.test")`);
  });

  it('F5-B3: enforces exact attenuation boundaries (-10.0, -9.99, -25.0, -25.01, -28.0, -28.01) and 0/null/NaN Belum Diukur', async () => {
    const rustCore = requireRustCore();

    const tickets = buildSampleDbTickets([
      { currentAttenuation: 0 },
      { currentAttenuation: -0 },
      { currentAttenuation: undefined },
      { currentAttenuation: null as unknown as number | undefined },
      { currentAttenuation: Number.NaN },
      { currentAttenuation: -10.0 },
      { currentAttenuation: -9.99 },
      { currentAttenuation: -25.0 },
      { currentAttenuation: -25.01 },
      { currentAttenuation: -28.0 },
      { currentAttenuation: -28.01 },
    ]);

    const buf = await rustCore.generateOverviewWorkbook(
      JSON.stringify({ tickets, meta: buildOverviewExportMeta() }),
    );
    const wb = await loadWorkbook(buf);
    const sheet = wb.getWorksheet('Laporan Operasional')!;

    const expectedLabels = [
      'Belum Diukur',
      'Belum Diukur',
      'Belum Diukur',
      'Belum Diukur',
      'Belum Diukur',
      'Normal',
      'Kritis',
      'Normal',
      'Peringatan',
      'Peringatan',
      'Kritis',
    ];

    for (let i = 0; i < expectedLabels.length; i += 1) {
      const row = sheet.getRow(6 + i);
      assert.equal(
        row.getCell(12).value,
        expectedLabels[i],
        `Row ${6 + i} expected attenuation label ${expectedLabels[i]}`,
      );
      if (i < 5) {
        const attVal = row.getCell(11).value;
        assert.ok(
          attVal === null || attVal === '' || attVal === undefined,
          `Row ${6 + i} expected empty attenuation cell, got ${String(attVal)}`,
        );
        assert.notEqual(row.getCell(11).numFmt, '0.00" dBm"');
      } else {
        assert.equal(typeof row.getCell(11).value, 'number');
        assert.equal(row.getCell(11).numFmt, '0.00" dBm"');
      }
    }
  });

  it('F5-B4: calculates wrapped row height >= 42 for long multi-line notes and keeps leading zeros on numeric SIA via @', async () => {
    const rustCore = requireRustCore();

    const longMultiLineNote =
      'Baris inspeksi pertama cukup panjang untuk melewati batas kolom 58.\n' +
      'Baris inspeksi kedua juga mencatat hasil pengukuran OTDR lengkap di ODP-PLB-001.';
    const tickets = buildSampleDbTickets([
      {
        siaNumber: '001234567890',
        complaintSummary: longMultiLineNote,
      },
    ]);

    const buf = await rustCore.generateOverviewWorkbook(
      JSON.stringify({ tickets, meta: buildOverviewExportMeta() }),
    );
    const wb = await loadWorkbook(buf);
    const sheet = wb.getWorksheet('Laporan Operasional')!;
    const row6 = sheet.getRow(6) as unknown as { height?: number; getCell: (c: number) => { value: unknown; numFmt?: string } };

    assert.equal(row6.getCell(4).value, '001234567890');
    assert.equal(row6.getCell(4).numFmt, '@');
    assert.ok(
      typeof row6.height === 'number' && row6.height >= 42,
      `Expected wrapped row height >= 42, got ${String(row6.height)}`,
    );
  });

  it('F5-B5: sanitizes path traversal/CRLF filename segments and rejects invalid export JSON with 400 VALIDATION_ERROR', async () => {
    const rustCore = requireRustCore();

    assert.equal(rustCore.sanitizeExportFilenameSegment('ODP/../evil\r\n.xlsx'), 'ODP-evil-.xlsx');
    assert.equal(rustCore.sanitizeExportFilenameSegment('..\\..\\evil\r\n'), 'evil');
    assert.equal(rustCore.sanitizeExportFilenameSegment('\r\n..'), 'report');

    await assert.rejects(
      () => rustCore.generateOverviewWorkbook('{not-valid-json'),
      (err: TaggedError) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );
    await assert.rejects(
      () => rustCore.generateOdpInspectionWorkbook('[]'),
      (err: TaggedError) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );
  });
});
