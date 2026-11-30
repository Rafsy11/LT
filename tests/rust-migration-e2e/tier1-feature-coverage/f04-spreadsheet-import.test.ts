import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDatekCsvBuffer,
  buildDatekXlsxBuffer,
  buildZipBombBuffer,
} from '../helpers/fixture-builders';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  requireRustCore,
  restoreTestEnv,
} from '../helpers/rust-e2e-harness';

interface TaggedError {
  statusCode?: number;
  code?: string;
  message?: string;
}

describe('Tier 1 — F4: Rust Spreadsheet Import & ZIP-Bomb Guard', () => {
  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F4-01: validateXlsxZipBuffer accepts a valid Datek .xlsx workbook buffer', async () => {
    const rustCore = requireRustCore();
    const xlsxBuf = await buildDatekXlsxBuffer([
      {
        SIA: 'SIA-PLB-1001',
        'Customer Name': 'PT Palembang Net',
        'Lal Tog Customer': '-2.974656, 104.756455',
        'Lokasi / Nama ODP': 'Jl. H. R. Agam',
        'Lat Log ODP': '-2.974700, 104.756500',
        'Port di ODP': 3,
        'Node Akses GPON': 'PLBHRAGA01',
        'SN Modem / ONT': 'ZTEGC1234567',
        'Slot OLT': '0/1/2',
        Redaman: -19.5,
        Catatan: 'Aktif normal',
      },
    ]);

    assert.doesNotThrow(() => rustCore.validateXlsxZipBuffer(xlsxBuf));
  });

  it('F4-02: validateXlsxZipBuffer rejects a ZIP bomb (>256 entries) with 413 PAYLOAD_TOO_LARGE', () => {
    const rustCore = requireRustCore();
    const bombBuf = buildZipBombBuffer({ entryCount: 260, uncompressedBytesPerEntry: 64 });

    assert.throws(
      () => rustCore.validateXlsxZipBuffer(bombBuf),
      (err: unknown) => {
        const tagged = err as TaggedError;
        assert.equal(tagged.statusCode, 413);
        assert.equal(tagged.code, 'PAYLOAD_TOO_LARGE');
        return true;
      },
    );
  });

  it('F4-03: parseDatekXlsx parses GPON PLB worksheet rows and maps Datek columns accurately', async () => {
    const rustCore = requireRustCore();
    const xlsxBuf = await buildDatekXlsxBuffer(
      [
        {
          SIA: 'SIA-PLB-2001',
          'Customer Name': 'Andi Saputra',
          'Lal Tog Customer': '-2.976546, 104.751214',
          'Lokasi / Nama ODP': 'Simpang Polda',
          'Lat Log ODP': '-2.976600, 104.751300',
          'Port di ODP': 5,
          'Node Akses GPON': 'plbbsgga01',
          'SN Modem / ONT': 'HWTC88990011',
          'Slot OLT': '1/2/3',
          Redaman: '-21,4',
          Catatan: 'OK',
        },
        {
          SIA: 'SIA-PLB-2002',
          'Customer Name': 'Budi Hartono',
          'Lal Tog Customer': '-2.914267, 104.723914',
          'Lokasi / Nama ODP': 'Kebun Bunga',
          'Lat Log ODP': '-2.914300, 104.724000',
          'Port di ODP': 8,
          'Node Akses GPON': 'PLBKBNGR01',
          'SN Modem / ONT': 'ALCL77665544',
          'Slot OLT': '1/4/1',
          Redaman: -18.2,
          Catatan: null,
        },
      ],
      'GPON PLB',
    );

    const rows = await rustCore.parseDatekXlsx(xlsxBuf);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.sia, 'SIA-PLB-2001');
    assert.equal(rows[0]!.customerName, 'Andi Saputra');
    assert.equal(rows[0]!.rawCustomerCoord, '-2.976546, 104.751214');
    assert.equal(rows[0]!.gponNode, 'PLBBSGGA01');
    assert.equal(rows[0]!.port, 5);
    assert.ok(Math.abs((rows[0]!.redaman ?? 0) - -21.4) < 0.01);
    assert.equal(rows[0]!.rowNumber, 2);

    assert.equal(rows[1]!.sia, 'SIA-PLB-2002');
    assert.equal(rows[1]!.rowNumber, 3);
  });

  it('F4-04: parseDatekCsv parses UTF-8 BOM comma CSV and honors laltogcustomer alias', async () => {
    const rustCore = requireRustCore();
    const csvBuf = buildDatekCsvBuffer(
      [
        'Nomor SIA',
        'Nama Pelanggan',
        'laltogcustomer',
        'Nama ODP',
        'Lat Log ODP',
        'Port ODP',
        'GPON Node',
        'ONT SN',
        'OLT Slot',
        'Attenuation',
        'Notes',
      ],
      [
        [
          'SIA-PLB-3001',
          'Siti Aminah',
          '-2.954798, 104.771168',
          'Kenten Permai',
          '-2.954810, 104.771200',
          7,
          'PLBTKEGR01',
          'FHTT99887766',
          '0/3/4',
          '-23.1',
          'Survey awal',
        ],
      ],
      { delimiter: ',', encoding: 'utf8-bom' },
    );

    const rows = await rustCore.parseDatekCsv(csvBuf);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.sia, 'SIA-PLB-3001');
    assert.equal(rows[0]!.customerName, 'Siti Aminah');
    assert.equal(rows[0]!.rawCustomerCoord, '-2.954798, 104.771168');
    assert.equal(rows[0]!.odpName, 'Kenten Permai');
    assert.equal(rows[0]!.port, 7);
    assert.equal(rows[0]!.gponNode, 'PLBTKEGR01');
    assert.equal(rows[0]!.ontSn, 'FHTT99887766');
    assert.equal(rows[0]!.oltSlot, '0/3/4');
    assert.ok(Math.abs((rows[0]!.redaman ?? 0) - -23.1) < 0.01);
    assert.equal(rows[0]!.catatan, 'Survey awal');
  });

  it('F4-05: parseDatekCsv supports UTF-16LE BOM and semicolon or tab delimiters', async () => {
    const rustCore = requireRustCore();
    const semiCsv = buildDatekCsvBuffer(
      ['SIA', 'Customer', 'Koordinat Customer', 'Node GPON', 'Port', 'Redaman'],
      [['SIA-PLB-4001', 'Toko Palembang', '-2,975000, 104,755000', 'PLBHRAGA01', 2, '-20,5']],
      { delimiter: ';', encoding: 'utf16le-bom' },
    );
    const semiRows = await rustCore.parseDatekCsv(semiCsv);
    assert.equal(semiRows.length, 1);
    assert.equal(semiRows[0]!.sia, 'SIA-PLB-4001');
    assert.equal(semiRows[0]!.rawCustomerCoord, '-2,975000, 104,755000');
    assert.ok(Math.abs((semiRows[0]!.redaman ?? 0) - -20.5) < 0.01);

    const tabCsv = buildDatekCsvBuffer(
      ['SIA', 'Nama', 'Node GPON', 'Port'],
      [['SIA-PLB-4002', 'Kantor Camat', 'PLBBSGGA01', 9]],
      { delimiter: '\t', encoding: 'utf8' },
    );
    const tabRows = await rustCore.parseDatekCsv(tabCsv);
    assert.equal(tabRows.length, 1);
    assert.equal(tabRows[0]!.sia, 'SIA-PLB-4002');
    assert.equal(tabRows[0]!.port, 9);
  });

  it('F4-06: parseDatekCsv strips prototype-pollution column headers (__proto__, constructor, prototype)', async () => {
    const rustCore = requireRustCore();
    const pollutedCsv = buildDatekCsvBuffer(
      ['SIA', 'Customer Name', '__proto__', 'constructor', 'prototype', 'GPON Node'],
      [['SIA-PLB-5001', 'Pelanggan Aman', '{"admin":true}', 'polluted', 'polluted', 'PLBHRAGA01']],
      { delimiter: ',', encoding: 'utf8' },
    );

    const rows = await rustCore.parseDatekCsv(pollutedCsv);
    assert.equal(rows.length, 1);
    const row = rows[0]!;
    assert.equal(row.sia, 'SIA-PLB-5001');
    assert.equal(Object.prototype.hasOwnProperty.call(row, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(row, 'constructor'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(row, 'prototype'), false);
    assert.equal(({} as Record<string, unknown>).admin, undefined);
  });
});
