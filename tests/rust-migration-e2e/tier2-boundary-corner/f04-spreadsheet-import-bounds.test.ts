import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  buildDatekCsvBuffer,
  buildDatekXlsxBuffer,
  buildEncryptedZipBuffer,
  buildZip64Buffer,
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
  message: string;
}

interface CustomZipEntry {
  name: string;
  uncompressed: Buffer;
  cdFlags?: number;
  lfhFlags?: number;
  cdMethod?: number;
  lfhMethod?: number;
  cdUncompressedSizeOverride?: number;
  cdCompressedSizeOverride?: number;
  rawCompressedOverride?: Buffer;
}

function buildCustomZip(entries: CustomZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const cdMethod = entry.cdMethod ?? 8;
    const lfhMethod = entry.lfhMethod ?? cdMethod;
    const cdFlags = entry.cdFlags ?? 0;
    const lfhFlags = entry.lfhFlags ?? cdFlags;

    const compressed =
      entry.rawCompressedOverride ??
      (cdMethod === 0 ? entry.uncompressed : zlib.deflateRawSync(entry.uncompressed));

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(lfhFlags, 6);
    lfh.writeUInt16LE(lfhMethod, 8);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(entry.uncompressed.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lfh, 30);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(cdFlags, 8);
    cd.writeUInt16LE(cdMethod, 10);
    cd.writeUInt32LE(entry.cdCompressedSizeOverride ?? compressed.length, 20);
    cd.writeUInt32LE(entry.cdUncompressedSizeOverride ?? entry.uncompressed.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    localParts.push(lfh, compressed);
    cdParts.push(cd);
    offset += lfh.length + compressed.length;
  }

  const cdBuffer = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

function assertTaggedError(
  fn: () => unknown,
  expectedStatus: number,
  expectedCode: string,
  messageRegex: RegExp,
): void {
  assert.throws(fn, (err: unknown) => {
    const tagged = err as TaggedError;
    assert.equal(tagged.statusCode, expectedStatus);
    assert.equal(tagged.code, expectedCode);
    assert.match(tagged.message, messageRegex);
    return true;
  });
}

describe('Tier 2 — F4: Spreadsheet Import & ZIP-Bomb Boundary Cases', () => {
  const MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
  const MAX_CSV_RECORD_BYTES = 1024 * 1024;

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F4-B1: validateXlsxZipBuffer allows exact 256 ZIP entries and rejects 257 entries with 413 PAYLOAD_TOO_LARGE', () => {
    const rustCore = requireRustCore();

    const exact256 = buildZipBombBuffer({ entryCount: 256, uncompressedBytesPerEntry: 16 });
    assert.doesNotThrow(() => rustCore.validateXlsxZipBuffer(exact256));

    const over257 = buildZipBombBuffer({ entryCount: 257, uncompressedBytesPerEntry: 16 });
    assertTaggedError(
      () => rustCore.validateXlsxZipBuffer(over257),
      413,
      'PAYLOAD_TOO_LARGE',
      /256/,
    );
  });

  it('F4-B2: validateXlsxZipBuffer enforces exact 50 MB uncompressed limit against declared size and spoofed CD deflate bombs', () => {
    const rustCore = requireRustCore();

    const exact50Mb = buildZipBombBuffer({
      entryCount: 1,
      uncompressedBytesPerEntry: MAX_UNCOMPRESSED_BYTES,
    });
    assert.doesNotThrow(() => rustCore.validateXlsxZipBuffer(exact50Mb));

    const over50MbDeclared = buildZipBombBuffer({
      entryCount: 1,
      uncompressedBytesPerEntry: MAX_UNCOMPRESSED_BYTES + 1,
    });
    assertTaggedError(
      () => rustCore.validateXlsxZipBuffer(over50MbDeclared),
      413,
      'PAYLOAD_TOO_LARGE',
      /50 MB/,
    );

    // Spoofed central directory claims only 100 bytes uncompressed while deflate stream expands to 50 MB + 1
    const spoofedBomb = buildCustomZip([
      {
        name: 'xl/sharedStrings.xml',
        uncompressed: Buffer.alloc(MAX_UNCOMPRESSED_BYTES + 1, 0x42),
        cdUncompressedSizeOverride: 100,
      },
    ]);
    assertTaggedError(
      () => rustCore.validateXlsxZipBuffer(spoofedBomb),
      413,
      'PAYLOAD_TOO_LARGE',
      /50 MB/,
    );
  });

  it('F4-B3: parseDatekCsv enforces exact 50,000 vs 50,001 row limit and 1,048,576 vs 1,048,577 byte record limit', async () => {
    const rustCore = requireRustCore();

    const header = 'SIA,Customer Name,Node Akses GPON\r\n';
    const rowLine = 'SIA-1,Pelanggan Satu,PLBHRAGA01\r\n';
    const csv50k = Buffer.from(header + rowLine.repeat(50_000), 'utf8');
    const parsed50k = await rustCore.parseDatekCsv(csv50k);
    assert.equal(parsed50k.length, 50_000);

    const csv50001 = Buffer.from(header + rowLine.repeat(50_001), 'utf8');
    await assert.rejects(
      () => rustCore.parseDatekCsv(csv50001),
      (err: TaggedError) =>
        err.statusCode === 413 && err.code === 'PAYLOAD_TOO_LARGE' && /50000/.test(err.message),
    );

    // Exact 1 MB (1,048,576 bytes) record including trailing '\n'
    const prefix = 'SIA-REC,';
    const suffix = ',PLBHRAGA01\n';
    const exactPayloadLen = MAX_CSV_RECORD_BYTES - Buffer.byteLength(prefix + suffix, 'utf8');
    const exact1MbCsv = Buffer.from(
      `SIA,Customer Name,Node Akses GPON\n${prefix}${'A'.repeat(exactPayloadLen)}${suffix}`,
      'utf8',
    );
    const exactRecRows = await rustCore.parseDatekCsv(exact1MbCsv);
    assert.equal(exactRecRows.length, 1);

    const over1MbCsv = Buffer.from(
      `SIA,Customer Name,Node Akses GPON\n${prefix}${'A'.repeat(exactPayloadLen + 1)}${suffix}`,
      'utf8',
    );
    await assert.rejects(
      () => rustCore.parseDatekCsv(over1MbCsv),
      (err: TaggedError) =>
        err.statusCode === 413 && err.code === 'PAYLOAD_TOO_LARGE' && /1 MB/.test(err.message),
    );
  });

  it('F4-B4: rejects ZIP64, encrypted flags (0x0001/0x0040), bad methods (9/14), LFH/CD mismatch, truncated EOCD, and OLE2 .xls', async () => {
    const rustCore = requireRustCore();

    assertTaggedError(
      () => rustCore.validateXlsxZipBuffer(buildZip64Buffer()),
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      /ZIP64/,
    );
    assertTaggedError(
      () => rustCore.validateXlsxZipBuffer(buildZip64Buffer({ overflowEntries: true })),
      413,
      'PAYLOAD_TOO_LARGE',
      /256/,
    );

    assertTaggedError(
      () => rustCore.validateXlsxZipBuffer(buildEncryptedZipBuffer()),
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      /terenkripsi/i,
    );
    assertTaggedError(
      () =>
        rustCore.validateXlsxZipBuffer(
          buildCustomZip([
            { name: 'xl/workbook.xml', uncompressed: Buffer.from('<w/>'), cdFlags: 0x0040 },
          ]),
        ),
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      /terenkripsi/i,
    );

    for (const method of [9, 14]) {
      assertTaggedError(
        () =>
          rustCore.validateXlsxZipBuffer(
            buildCustomZip([
              {
                name: 'xl/workbook.xml',
                uncompressed: Buffer.from('<w/>'),
                cdMethod: method,
                rawCompressedOverride: Buffer.from('<w/>'),
              },
            ]),
          ),
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        /Metode kompresi/,
      );
    }

    assertTaggedError(
      () =>
        rustCore.validateXlsxZipBuffer(
          buildCustomZip([
            {
              name: 'xl/workbook.xml',
              uncompressed: Buffer.from('<w/>'),
              cdMethod: 8,
              lfhMethod: 0,
            },
          ]),
        ),
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      /tidak konsisten/,
    );

    assertTaggedError(
      () =>
        rustCore.validateXlsxZipBuffer(
          buildCustomZip([
            {
              name: 'xl/workbook.xml',
              uncompressed: Buffer.from('12345'),
              cdMethod: 0,
              cdUncompressedSizeOverride: 6,
            },
          ]),
        ),
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      /tidak konsisten/,
    );

    assertTaggedError(
      () => rustCore.validateXlsxZipBuffer(Buffer.alloc(21, 0x50)),
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      /terpotong/,
    );

    const ole2Buffer = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    await assert.rejects(
      () => rustCore.parseDatekXlsx(ole2Buffer),
      (err: TaggedError) =>
        err.statusCode === 415 &&
        err.code === 'UNSUPPORTED_MEDIA_TYPE' &&
        /OLE2|\.xls/i.test(err.message),
    );
  });

  it('F4-B5: rejects binary/ZIP CSV, skips empty SIA rows, strips XLSX prototype-pollution keys, and falls back to GPON sheet', async () => {
    const rustCore = requireRustCore();

    const csvWithNul = Buffer.from('SIA,Customer Name\nSIA-1,Test\x00Binary\n', 'utf8');
    await assert.rejects(
      () => rustCore.parseDatekCsv(csvWithNul),
      (err: TaggedError) =>
        err.statusCode === 415 && err.code === 'UNSUPPORTED_MEDIA_TYPE' && /biner/i.test(err.message),
    );

    const zipAsCsv = buildZipBombBuffer({ entryCount: 1, uncompressedBytesPerEntry: 16 });
    await assert.rejects(
      () => rustCore.parseDatekCsv(zipAsCsv),
      (err: TaggedError) =>
        err.statusCode === 415 && err.code === 'UNSUPPORTED_MEDIA_TYPE',
    );

    const emptySiaCsv = buildDatekCsvBuffer(
      ['SIA', 'Customer Name', 'Node Akses GPON'],
      [
        ['', 'Tanpa SIA', 'PLBHRAGA01'],
        ['   ', 'Spasi SIA', 'PLBHRAGA01'],
      ],
    );
    const skippedRows = await rustCore.parseDatekCsv(emptySiaCsv);
    assert.deepEqual(skippedRows, []);

    // XLSX prototype-pollution headers + fallback sheet name containing "GPON"
    const protoRow: Record<string, string> = {
      ['__proto__']: 'polluted',
      constructor: 'polluted',
      prototype: 'polluted',
      SIA: 'SIA-XLSX-SAFE',
      'Customer Name': 'PT Aman',
      'Node Akses GPON': 'plbhraga01',
    };
    const skippedProtoRow: Record<string, string> = {
      ['__proto__']: 'ignored',
      constructor: 'ignored',
      prototype: 'ignored',
      SIA: '',
      'Customer Name': 'Skipped Empty SIA',
      'Node Akses GPON': 'plbhraga01',
    };
    assert.equal(Object.prototype.hasOwnProperty.call(protoRow, '__proto__'), true);
    assert.equal(Object.prototype.hasOwnProperty.call(skippedProtoRow, '__proto__'), true);

    const xlsxBuf = await buildDatekXlsxBuffer(
      [protoRow, skippedProtoRow],
      'Sheet GPON Utama',
    );
    const parsedXlsx = await rustCore.parseDatekXlsx(xlsxBuf);
    assert.equal(parsedXlsx.length, 1);
    assert.equal(parsedXlsx[0]!.sia, 'SIA-XLSX-SAFE');
    assert.equal(parsedXlsx[0]!.gponNode, 'PLBHRAGA01');
    assert.equal(Object.prototype.hasOwnProperty.call(parsedXlsx[0], '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(parsedXlsx[0], 'constructor'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(parsedXlsx[0], 'prototype'), false);
    assert.equal(({} as { polluted?: unknown }).polluted, undefined);
    assert.equal(({} as { admin?: unknown }).admin, undefined);
  });
});
