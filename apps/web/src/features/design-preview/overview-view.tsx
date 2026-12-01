'use client';

import * as React from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowUpRight, Download, Plus, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { OpticalTelemetryCell } from './telemetry-cell';
import { TELEMETRY_TREND_30D } from './mock-data';
import type { ClientBrandProfile, PreviewTicket } from './types';

const SEARCH_DEBOUNCE_MS = 300;

interface OverviewViewProps {
  brand: ClientBrandProfile;
  tickets: PreviewTicket[];
  onSelectTicket: (ticket: PreviewTicket) => void;
}

export function OverviewView({ brand, tickets, onSelectTicket }: OverviewViewProps) {
  const [range, setRange] = React.useState<'7d' | '14d' | '30d'>('30d');
  const [queryInput, setQueryInput] = React.useState('');
  const [debouncedQuery, setDebouncedQuery] = React.useState('');
  const [clusterFilter, setClusterFilter] = React.useState('all');

  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(queryInput.trim().toLowerCase()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  const chartData = React.useMemo(() => {
    if (range === '7d') return TELEMETRY_TREND_30D.slice(-5);
    if (range === '14d') return TELEMETRY_TREND_30D.slice(-9);
    return TELEMETRY_TREND_30D;
  }, [range]);

  const filteredTickets = React.useMemo(() => {
    return tickets.filter((item) => {
      if (clusterFilter !== 'all' && item.cluster !== clusterFilter) return false;
      if (!debouncedQuery) return true;
      return (
        item.id.toLowerCase().includes(debouncedQuery) ||
        item.customerId.toLowerCase().includes(debouncedQuery) ||
        item.customerName.toLowerCase().includes(debouncedQuery) ||
        item.odpCode.toLowerCase().includes(debouncedQuery)
      );
    });
  }, [tickets, clusterFilter, debouncedQuery]);

  const criticalCount = tickets.filter((t) => t.opticalStatus === 'Critical').length;
  const pendingVerifyCount = tickets.filter((t) => t.status === 'Verifikasi NOC').length;

  return (
    <div className="flex flex-col gap-5">
      {/* Page Title Row — zero screaming badges */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-foreground">
            Ringkasan Operasional
          </h1>
          <p className="text-xs text-muted-foreground">
            Kapasitas distribusi ODP, antrean verifikasi NOC, dan pengecualian redaman optik.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm">
            <Download className="size-3.5" strokeWidth={1.5} />
            Ekspor XLSX
          </Button>
          <Button size="sm">
            <Plus className="size-3.5" strokeWidth={1.75} />
            Buat Tiket
          </Button>
        </div>
      </div>

      {/* 4 Quiet Monochrome KPI Cards (shadcn dashboard-01 grammar — zero decorative icon boxes) */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Total ODP Aktif</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-1">
            <div className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
              148
            </div>
            <p className="text-xs text-muted-foreground">Dari 156 titik distribusi terdaftar</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Utilisasi Port</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-1">
            <div className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
              76.4%
            </div>
            <p className="text-xs text-muted-foreground">1.130 dari 1.480 port terpasang</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Menunggu Verifikasi</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-1">
            <div className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
              {pendingVerifyCount}
            </div>
            <p className="text-xs text-muted-foreground">Siap ditinjau operator NOC</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>Redaman Kritis (&gt;28 dB)</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-1">
            <div className="text-2xl font-semibold tracking-tight tabular-nums text-red-700 dark:text-red-400">
              {criticalCount}
            </div>
            <p className="text-xs text-muted-foreground">
              ODP-REG1-014 memerlukan tindak lanjut
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Monochrome Recharts Area Chart (shadcn dashboard-01 chart-area-interactive) */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div>
            <CardTitle>Tren Penyelesaian Tiket &amp; Anomali Optik</CardTitle>
            <CardDescription>
              Perbandingan tiket selesai (garis solid) dan temuan redaman &gt;28 dB (garis putus)
            </CardDescription>
          </div>
          <Tabs value={range} onValueChange={(v) => setRange(v as '7d' | '14d' | '30d')}>
            <TabsList className="h-8">
              <TabsTrigger value="7d" className="text-[11px] px-2.5">
                7 Hari
              </TabsTrigger>
              <TabsTrigger value="14d" className="text-[11px] px-2.5">
                14 Hari
              </TabsTrigger>
              <TabsTrigger value="30d" className="text-[11px] px-2.5">
                30 Hari
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </CardHeader>
        <CardContent className="pt-4">
          <div className="h-[200px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 6, right: 8, left: -24, bottom: 0 }}>
                <defs>
                  <linearGradient id="monoResolvedFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--foreground)" stopOpacity={0.14} />
                    <stop offset="95%" stopColor="var(--foreground)" stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  vertical={false}
                  stroke="var(--border)"
                  strokeDasharray="3 3"
                />
                <XAxis
                  dataKey="date"
                  tickLine={false}
                  axisLine={false}
                  tickMargin={8}
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--popover)',
                    borderColor: 'var(--border)',
                    borderRadius: '6px',
                    fontSize: '12px',
                    color: 'var(--popover-foreground)',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="resolved"
                  name="Tiket Selesai"
                  stroke="var(--foreground)"
                  strokeWidth={1.75}
                  fill="url(#monoResolvedFill)"
                />
                <Area
                  type="monotone"
                  dataKey="anomalies"
                  name="Anomali >28 dB"
                  stroke="var(--muted-foreground)"
                  strokeWidth={1.5}
                  strokeDasharray="4 4"
                  fill="none"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>

      {/* Dense Monochrome DataTable (Silent Normal telemetry rule) */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
            <div className="relative w-full max-w-xs">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground"
                strokeWidth={1.5}
              />
              <Input
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder={`Cari tiket, ${brand.customerIdLabel}, atau ODP...`}
                className="h-8 pl-8 text-xs"
                aria-label="Cari tiket operasional"
              />
            </div>
            <Select value={clusterFilter} onValueChange={setClusterFilter}>
              <SelectTrigger className="h-8 text-xs" aria-label="Filter wilayah cluster">
                <SelectValue placeholder="Semua Cluster" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{brand.regionLabel}</SelectItem>
                <SelectItem value="Cluster Utara">Cluster Utara</SelectItem>
                <SelectItem value="Cluster Timur">Cluster Timur</SelectItem>
                <SelectItem value="Cluster Barat">Cluster Barat</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">
            {filteredTickets.length} dari {tickets.length} tiket
          </span>
        </CardHeader>
        <CardContent className="p-0">
          <Table wrapperLabel="Tabel ringkasan tiket dan redaman optik">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>No. Tiket</TableHead>
                <TableHead>{brand.customerIdLabel}</TableHead>
                <TableHead>Pelanggan</TableHead>
                <TableHead>ODP / Port</TableHead>
                <TableHead>Redaman OPM</TableHead>
                <TableHead>Teknisi</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Aksi</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredTickets.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="h-24 text-center text-xs text-muted-foreground">
                    Tidak ada tiket yang cocok dengan filter pencarian.
                  </TableCell>
                </TableRow>
              ) : (
                filteredTickets.map((ticket) => (
                  <TableRow
                    key={ticket.id}
                    className="cursor-pointer"
                    onClick={() => onSelectTicket(ticket)}
                  >
                    <TableCell className="font-mono text-xs font-medium">{ticket.id}</TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {ticket.customerId}
                    </TableCell>
                    <TableCell className="font-medium">{ticket.customerName}</TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {ticket.odpCode} / {ticket.port}
                    </TableCell>
                    <TableCell>
                      <OpticalTelemetryCell
                        dbm={ticket.attenuationDbm}
                        status={ticket.opticalStatus}
                      />
                    </TableCell>
                    <TableCell className="text-muted-foreground">{ticket.technician}</TableCell>
                    <TableCell>
                      <Badge variant={ticket.status === 'Verifikasi NOC' ? 'outline' : 'muted'}>
                        {ticket.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectTicket(ticket);
                        }}
                      >
                        Detail
                        <ArrowUpRight className="size-3.5" strokeWidth={1.5} />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
