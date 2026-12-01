'use client';

import * as React from 'react';
import {
  AlertTriangle,
  ChevronRight,
  FileSpreadsheet,
  MapPin,
  OctagonAlert,
  Plus,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { PREVIEW_ODP_NODES } from './mock-data';
import type { ClientBrandProfile, PreviewOdpPort } from './types';

interface NetworkViewProps {
  brand: ClientBrandProfile;
}

export function NetworkView({ brand }: NetworkViewProps) {
  const [selectedCode, setSelectedCode] = React.useState(PREVIEW_ODP_NODES[0].code);
  const [selectedPortId, setSelectedPortId] = React.useState<string>('P-07');
  const [treeQuery, setTreeQuery] = React.useState('');

  const visibleNodes = React.useMemo(() => {
    const q = treeQuery.trim().toLowerCase();
    if (!q) return PREVIEW_ODP_NODES;
    return PREVIEW_ODP_NODES.filter(
      (n) => n.code.toLowerCase().includes(q) || n.cluster.toLowerCase().includes(q),
    );
  }, [treeQuery]);

  const activeNode =
    PREVIEW_ODP_NODES.find((n) => n.code === selectedCode) ?? PREVIEW_ODP_NODES[0];

  const activePort: PreviewOdpPort =
    activeNode.ports.find((p) => p.port === selectedPortId) ?? activeNode.ports[0];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-foreground">
            Master Jaringan &amp; Matriks ODP
          </h1>
          <p className="text-xs text-muted-foreground">
            Port normal tampil netral monokrom agar port warning &amp; kritis langsung terlihat tanpa noise warna.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm">
            <FileSpreadsheet className="size-3.5" strokeWidth={1.5} />
            Import Datek
          </Button>
          <Button size="sm">
            <Plus className="size-3.5" strokeWidth={1.75} />
            Tambah ODP
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[270px_minmax(0,1fr)]">
        {/* Left Cluster -> ODP List */}
        <Card className="h-fit">
          <CardHeader className="pb-3">
            <Input
              value={treeQuery}
              onChange={(e) => setTreeQuery(e.target.value)}
              placeholder="Cari kode ODP..."
              className="h-8 text-xs"
              aria-label="Cari kode ODP"
            />
          </CardHeader>
          <CardContent className="flex flex-col gap-1 px-3 pb-3">
            {visibleNodes.map((node) => {
              const isSelected = node.code === activeNode.code;
              return (
                <button
                  key={node.code}
                  type="button"
                  onClick={() => {
                    setSelectedCode(node.code);
                    setSelectedPortId(node.ports[0].port);
                  }}
                  className={cn(
                    'flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left transition-colors cursor-pointer',
                    isSelected
                      ? 'bg-accent text-accent-foreground font-medium'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                  )}
                >
                  <div className="flex flex-col min-w-0">
                    <span className="font-mono text-xs truncate">{node.code}</span>
                    <span className="text-[11px] text-muted-foreground">{node.cluster}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="font-mono text-[11px] tabular-nums">
                      {node.usedPorts}/{node.totalPorts}
                    </span>
                    <ChevronRight className="size-3.5 text-muted-foreground" strokeWidth={1.5} />
                  </div>
                </button>
              );
            })}
          </CardContent>
        </Card>

        {/* Right ODP Port Matrix */}
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
            <div>
              <CardTitle className="font-mono text-sm">
                {activeNode.code} · Splitter {activeNode.splitter}
              </CardTitle>
              <CardDescription className="flex items-center gap-1.5 font-mono text-[11px]">
                <MapPin className="size-3" strokeWidth={1.5} />
                {activeNode.coords} · {activeNode.usedPorts} dari {activeNode.totalPorts} port aktif
              </CardDescription>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
              <span>Normal: Netral</span>
              <span className="text-amber-800 dark:text-amber-400">Warning: 25–28 dB</span>
              <span className="text-red-700 dark:text-red-400">Kritis: &gt;28 dB</span>
            </div>
          </CardHeader>

          <CardContent className="flex flex-col gap-4 pt-4">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {activeNode.ports.map((port) => {
                const isSelected = port.port === activePort.port;
                const isCritical = port.status === 'Critical';
                const isWarning = port.status === 'Warning';
                const isAvailable = port.status === 'Available';

                return (
                  <button
                    key={port.port}
                    type="button"
                    onClick={() => setSelectedPortId(port.port)}
                    className={cn(
                      'flex flex-col gap-1 rounded-md border p-3 text-left transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                      isAvailable
                        ? 'border-dashed border-border bg-muted/35 text-muted-foreground hover:bg-muted/60'
                        : 'border-border bg-background hover:bg-muted/35',
                      isCritical && 'border-red-500/50 bg-red-500/[0.04]',
                      isWarning && 'border-amber-500/45 bg-amber-500/[0.04]',
                      isSelected && 'ring-2 ring-ring border-ring',
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-semibold text-foreground">
                        {port.port}
                      </span>
                      {isCritical ? (
                        <OctagonAlert
                          className="size-3.5 text-red-700 dark:text-red-400"
                          strokeWidth={1.75}
                          aria-label="Kritis"
                        />
                      ) : isWarning ? (
                        <AlertTriangle
                          className="size-3.5 text-amber-800 dark:text-amber-400"
                          strokeWidth={1.75}
                          aria-label="Warning"
                        />
                      ) : null}
                    </div>
                    <span className="font-mono text-[11px] text-muted-foreground truncate">
                      {port.customerId ?? 'Tersedia'}
                    </span>
                    <span
                      className={cn(
                        'font-mono text-[11px] tabular-nums',
                        isCritical
                          ? 'font-medium text-red-700 dark:text-red-400'
                          : isWarning
                            ? 'font-medium text-amber-800 dark:text-amber-400'
                            : 'text-muted-foreground',
                      )}
                    >
                      {port.attenuationDbm !== null ? `${port.attenuationDbm.toFixed(2)} dBm` : '—'}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Selected Port Inspector Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-muted/35 px-4 py-3">
              <div className="flex flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-foreground">
                    {activePort.port}
                  </span>
                  <span className="text-xs font-medium text-foreground">
                    {activePort.customerName ?? 'Port Kosong Siap Instalasi'}
                  </span>
                  {activePort.customerId ? (
                    <Badge variant="outline" className="font-mono">
                      {brand.customerIdLabel}: {activePort.customerId}
                    </Badge>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  {activePort.attenuationDbm !== null
                    ? `Redaman terakhir ${activePort.attenuationDbm.toFixed(2)} dBm · Verifikasi ${activePort.lastVerified}`
                    : 'Belum ada pelanggan terpasang pada splitter port ini.'}
                </p>
              </div>
              <Button size="sm" variant={activePort.status === 'Critical' ? 'default' : 'outline'}>
                {activePort.customerId ? 'Buat Tiket Perbaikan' : 'Alokasikan Pelanggan'}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
