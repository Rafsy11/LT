import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  requireRustCore,
  restoreTestEnv,
  type RawDatekRow,
} from '../helpers/rust-e2e-harness';

function referenceHaversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const rLat1 = (lat1 * Math.PI) / 180;
  const rLat2 = (lat2 - lat1 + lat1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

describe('Tier 1 — F6: Rust Topology, Haversine, Geofence & SIA Deduplication', () => {
  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('F6-01: calculateHaversineDistance uses R=6371000m and returns 0 for identical coordinates', () => {
    const rustCore = requireRustCore();
    assert.equal(rustCore.calculateHaversineDistance(-2.974656, 104.756455, -2.974656, 104.756455), 0);

    const actual = rustCore.calculateHaversineDistance(-2.974656, 104.756455, -2.976546, 104.751214);
    const expected = referenceHaversine(-2.974656, 104.756455, -2.976546, 104.751214);
    assert.ok(
      Math.abs(actual - expected) < 0.01,
      `Expected Haversine ~${expected.toFixed(4)}m, got ${actual}`,
    );
  });

  it('F6-02: hasCommaDecimal and parseCoordinatePair normalize comma/dot pairs and classify South Sumatra geofence', () => {
    const rustCore = requireRustCore();
    assert.equal(rustCore.hasCommaDecimal('-2,974656, 104,756455'), true);
    assert.equal(rustCore.hasCommaDecimal('-2.974656, 104.756455'), false);

    const validComma = rustCore.parseCoordinatePair('-2,974656, 104,756455');
    assert.ok(validComma);
    assert.ok(Math.abs(validComma.lat - -2.974656) < 1e-6);
    assert.ok(Math.abs(validComma.lng - 104.756455) < 1e-6);
    assert.equal(validComma.isOutlier, false);

    const jakartaOutlier = rustCore.parseCoordinatePair('-6.200000, 106.816666');
    assert.ok(jakartaOutlier);
    assert.equal(jakartaOutlier.isOutlier, true);
  });

  it('F6-03: buildPalembangTopology assigns deterministic ODP-PLB-001.. codes sorted ascending by (lat, lng)', () => {
    const rustCore = requireRustCore();
    const rows: RawDatekRow[] = [
      {
        rowNumber: 2,
        sia: 'SIA-002',
        customerName: 'Pelanggan Utara',
        rawCustomerCoord: '-2.914267, 104.723914',
        rawOdpCoord: '-2.914300, 104.724000',
        odpName: 'ODP Kebun Bunga',
        port: 1,
        gponNode: 'PLBKBNGR01',
      },
      {
        rowNumber: 3,
        sia: 'SIA-001',
        customerName: 'Pelanggan Selatan',
        rawCustomerCoord: '-2.974656, 104.756455',
        rawOdpCoord: '-2.974700, 104.756500',
        odpName: 'ODP HR Agam',
        port: 2,
        gponNode: 'PLBHRAGA01',
      },
    ];

    const topo = rustCore.buildPalembangTopology(rows);
    assert.equal(topo.splitters.length, 2);
    assert.equal(topo.splitters[0]!.splitterCode, 'ODP-PLB-001');
    assert.ok(topo.splitters[0]!.lat < topo.splitters[1]!.lat);
    assert.equal(topo.splitters[0]!.maxPorts, 16);
    assert.equal(topo.splitters[1]!.splitterCode, 'ODP-PLB-002');
  });

  it('F6-04: buildPalembangTopology deduplicates duplicate SIA rows by highest completeness score', () => {
    const rustCore = requireRustCore();
    const rows: RawDatekRow[] = [
      {
        rowNumber: 2,
        sia: 'SIA-DUP-1',
        customerName: 'Pelanggan Kurang Lengkap',
        gponNode: 'PLBHRAGA01',
        rawCustomerCoord: '-2.974656, 104.756455',
      },
      {
        rowNumber: 3,
        sia: 'SIA-DUP-1',
        customerName: 'Pelanggan Lengkap',
        gponNode: 'PLBHRAGA01',
        rawCustomerCoord: '-2.974656, 104.756455',
        rawOdpCoord: '-2.974700, 104.756500',
        port: 4,
        ontSn: 'ZTEG11223344',
        oltSlot: '0/1/1',
        redaman: -19.8,
      },
    ];

    const topo = rustCore.buildPalembangTopology(rows);
    assert.equal(topo.summary.totalRows, 2);
    assert.equal(topo.summary.uniqueSias, 1);
    assert.equal(topo.summary.duplicateSiasMerged, 1);
    assert.equal(topo.customers.length, 1);
    assert.equal(topo.customers[0]!.fullName, 'Pelanggan Lengkap');
    assert.equal(topo.customers[0]!.ontSn, 'ZTEG11223344');
    assert.equal(topo.anomalies.duplicateSias.length, 1);
    assert.equal(topo.anomalies.duplicateSias[0]!.keptRow, 3);
    assert.equal(topo.anomalies.duplicateSias[0]!.droppedRow, 2);
  });

  it('F6-05: buildPalembangTopology detects South Sumatra geofence outliers in anomalies.outliers', () => {
    const rustCore = requireRustCore();
    const rows: RawDatekRow[] = [
      {
        rowNumber: 2,
        sia: 'SIA-OUT-1',
        customerName: 'Pelanggan Bandung',
        rawCustomerCoord: '-6.917464, 107.619123',
        rawOdpCoord: '-2.974700, 104.756500',
        port: 1,
        gponNode: 'PLBHRAGA01',
      },
    ];

    const topo = rustCore.buildPalembangTopology(rows);
    assert.equal(topo.summary.outliersDetected, 1);
    assert.equal(topo.anomalies.outliers.length, 1);
    assert.equal(topo.anomalies.outliers[0]!.sia, 'SIA-OUT-1');
    assert.match(topo.customers[0]!.notes ?? '', /Koordinat Luar Sumsel/);
  });
});
