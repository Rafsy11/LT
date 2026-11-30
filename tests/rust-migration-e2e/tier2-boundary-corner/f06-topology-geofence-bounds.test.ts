import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  requireRustCore,
  restoreTestEnv,
  type RawDatekRow,
} from '../helpers/rust-e2e-harness';

describe('Tier 2 — F6: Topology, Haversine, Geofence & SIA Dedup Boundary Cases', () => {
  const EARTH_RADIUS_M = 6_371_000;

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F6-B1: calculateHaversineDistance matches antipodal half-circumference and satisfies distance symmetry', () => {
    const rustCore = requireRustCore();
    const expectedAntipodal = Math.PI * EARTH_RADIUS_M;

    const eqAntipodal = rustCore.calculateHaversineDistance(0, 0, 0, 180);
    assert.ok(
      Math.abs(eqAntipodal - expectedAntipodal) < 1.0,
      `Expected equatorial antipodal ~${expectedAntipodal}, got ${eqAntipodal}`,
    );

    const poleAntipodal = rustCore.calculateHaversineDistance(90, 0, -90, 0);
    assert.ok(
      Math.abs(poleAntipodal - expectedAntipodal) < 1.0,
      `Expected polar antipodal ~${expectedAntipodal}, got ${poleAntipodal}`,
    );

    const dAB = rustCore.calculateHaversineDistance(-2.974656, 104.756455, -2.9143, 104.6912);
    const dBA = rustCore.calculateHaversineDistance(-2.9143, 104.6912, -2.974656, 104.756455);
    assert.ok(Math.abs(dAB - dBA) < 1e-6, `Expected symmetric distance, got ${dAB} vs ${dBA}`);
  });

  it('F6-B2: hasCommaDecimal lookbehind and parseCoordinatePair handle null/invalid strings, extreme bounds, and newline pairs', () => {
    const rustCore = requireRustCore();

    assert.equal(rustCore.hasCommaDecimal('-2.9833,104.7644'), false);
    assert.equal(rustCore.hasCommaDecimal('-2.9833, 104,7644'), true);
    assert.equal(rustCore.hasCommaDecimal(''), false);
    assert.equal(rustCore.hasCommaDecimal(null), false);

    for (const invalid of [
      '',
      '   ',
      '-',
      'null',
      'NULL',
      'none',
      'NONE',
      'NaN, NaN',
      '-2.97',
      '90.0001, 104.7',
      '-90.0001, 104.7',
      '-2.97, 180.0001',
      '-2.97, -180.0001',
    ]) {
      assert.equal(
        rustCore.parseCoordinatePair(invalid),
        null,
        `Expected null for invalid coordinate input "${invalid}"`,
      );
    }

    assert.deepEqual(rustCore.parseCoordinatePair('-90, -180'), {
      lat: -90,
      lng: -180,
      isOutlier: true,
    });
    assert.deepEqual(rustCore.parseCoordinatePair('90, 180'), {
      lat: 90,
      lng: 180,
      isOutlier: true,
    });

    const newlineComma = rustCore.parseCoordinatePair('-2,98424\n104,75121');
    assert.deepEqual(newlineComma, {
      lat: -2.98424,
      lng: 104.75121,
      isOutlier: false,
    });
  });

  it('F6-B3: SOUTH_SUMATRA_GEOFENCE treats exact corners as inside and 0.0001-degree steps outside as outliers', () => {
    const rustCore = requireRustCore();

    const insideCorners = [
      '-4.0, 103.5',
      '-2.0, 106.0',
      '-4.0, 106.0',
      '-2.0, 103.5',
    ];
    for (const coord of insideCorners) {
      const parsed = rustCore.parseCoordinatePair(coord);
      assert.ok(parsed !== null, `Corner "${coord}" must parse`);
      assert.equal(parsed.isOutlier, false, `Corner "${coord}" must be inside geofence`);
    }

    const justOutside = [
      '-4.0001, 103.5',
      '-1.9999, 106.0',
      '-3.0, 103.4999',
      '-3.0, 106.0001',
    ];
    for (const coord of justOutside) {
      const parsed = rustCore.parseCoordinatePair(coord);
      assert.ok(parsed !== null, `Boundary "${coord}" must parse`);
      assert.equal(parsed.isOutlier, true, `Outside edge "${coord}" must be flagged as outlier`);
    }
  });

  it('F6-B4: buildPalembangTopology assigns exact regional outlier labels at -6.5, -5.5, -4.5, and longitude bounds', () => {
    const rustCore = requireRustCore();

    const rows: RawDatekRow[] = [
      { rowNumber: 2, sia: 'SIA-JB', customerName: 'Cust Jabar', rawCustomerCoord: '-6.5001, 107.6', gponNode: 'PLBHRAGA01' },
      { rowNumber: 3, sia: 'SIA-JKT', customerName: 'Cust JKT', rawCustomerCoord: '-6.5, 106.8', gponNode: 'PLBHRAGA01' },
      { rowNumber: 4, sia: 'SIA-LPG', customerName: 'Cust Lampung', rawCustomerCoord: '-5.5, 105.2', gponNode: 'PLBHRAGA01' },
      { rowNumber: 5, sia: 'SIA-OUT-LAT', customerName: 'Cust Lat', rawCustomerCoord: '-4.5, 104.7', gponNode: 'PLBHRAGA01' },
      { rowNumber: 6, sia: 'SIA-OUT-LNG', customerName: 'Cust Lng', rawCustomerCoord: '-3.0, 106.5', gponNode: 'PLBHRAGA01' },
    ];

    const topology = rustCore.buildPalembangTopology(rows);
    assert.equal(topology.summary.outliersDetected, 5);
    const bySia = new Map(topology.anomalies.outliers.map((o) => [o.sia, o.locationNote]));
    assert.equal(bySia.get('SIA-JB'), 'Jawa Barat (Bandung)');
    assert.equal(bySia.get('SIA-JKT'), 'Jabodetabek (Tangerang/Jakarta)');
    assert.equal(bySia.get('SIA-LPG'), 'Lampung');
    assert.equal(bySia.get('SIA-OUT-LAT'), 'Outlier');
    assert.equal(bySia.get('SIA-OUT-LNG'), 'Outlier');
  });

  it('F6-B5: buildPalembangTopology breaks SIA ties by smaller rowNumber, appends secondary aliases, strips P1=, truncates >120 chars, and marks missing ODP PENDING_INSTALL', () => {
    const rustCore = requireRustCore();

    const p1OdpName = 'Jl. Jendral Sudirman Palembang P1=PORT-EXTRA';
    const longOdpName = `Jl. Basuki Rahmat Palembang ${'X'.repeat(110)}`;
    const rows: RawDatekRow[] = [
      {
        rowNumber: 2,
        sia: 'SIA-TIE-1',
        customerName: 'Nama Utama',
        rawCustomerCoord: '-2.974656, 104.756455',
        odpName: p1OdpName,
        rawOdpCoord: '-2.974600, 104.756400',
        port: 1,
        gponNode: 'PLBHRAGA01',
        ontSn: 'SN111',
        oltSlot: '1/1',
        redaman: -18.5,
      },
      {
        rowNumber: 3,
        sia: 'SIA-TIE-1',
        customerName: 'Nama Alias',
        rawCustomerCoord: '-2.974656, 104.756455',
        odpName: 'ODP Sekunder',
        rawOdpCoord: '-2.974600, 104.756400',
        port: 2,
        gponNode: 'PLBBSGGA01',
        ontSn: 'SN222',
        oltSlot: '1/2',
        redaman: -19.0,
      },
      {
        rowNumber: 4,
        sia: 'SIA-LONG-ODP',
        customerName: 'Pelanggan ODP Panjang',
        rawCustomerCoord: '-2.950000, 104.740000',
        odpName: longOdpName,
        rawOdpCoord: '-2.950050, 104.740050',
        port: 3,
        gponNode: 'PLBBSGGA01',
      },
      {
        rowNumber: 5,
        sia: 'SIA-NO-ODP',
        customerName: 'Pelanggan Pending',
        rawCustomerCoord: '-2.980000, 104.760000',
        gponNode: 'PLBHRAGA01',
      },
    ];

    const topology = rustCore.buildPalembangTopology(rows);
    assert.equal(topology.anomalies.duplicateSias.length, 1);
    assert.equal(topology.anomalies.duplicateSias[0]!.keptRow, 2);
    assert.equal(topology.anomalies.duplicateSias[0]!.droppedRow, 3);

    const tieCust = topology.customers.find((c) => c.siaNumber === 'SIA-TIE-1')!;
    assert.equal(tieCust.fullName, 'Nama Utama');
    assert.match(tieCust.notes ?? '', /Alias: Nama Alias/);
    assert.match(tieCust.notes ?? '', /Ref ODP: ODP Sekunder/);
    assert.match(tieCust.notes ?? '', /Alt GPON: PLBBSGGA01/);

    const p1Splitter = topology.splitters.find((s) => s.name === 'Jl. Jendral Sudirman Palembang');
    assert.ok(p1Splitter, 'Splitter with P1= must split base name cleanly');
    assert.match(p1Splitter.notes ?? '', /P1=PORT-EXTRA/);

    const longSplitter = topology.splitters.find((s) => s.notes === longOdpName);
    assert.ok(longSplitter, 'Splitter with >120-char ODP name must preserve full name in notes');
    assert.equal((longSplitter.name ?? '').length, 120);

    const pendingCust = topology.customers.find((c) => c.siaNumber === 'SIA-NO-ODP')!;
    assert.equal(pendingCust.status, 'PENDING_INSTALL');
    assert.equal(pendingCust.splitterCode, null);
    assert.equal(pendingCust.portNumber, null);
  });
});
