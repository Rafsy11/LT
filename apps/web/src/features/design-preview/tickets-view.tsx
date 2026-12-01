'use client';

import * as React from 'react';
import { Check, MapPin, Plus, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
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
import type { ClientBrandProfile, PreviewTicket, TicketStatus } from './types';

const SEARCH_DEBOUNCE_MS = 300;

interface TicketsViewProps {
  brand: ClientBrandProfile;
  tickets: PreviewTicket[];
  selectedTicket: PreviewTicket | null;
  onSelectTicket: (ticket: PreviewTicket | null) => void;
  onApproveTicket: (ticketId: string) => void;
}

export function TicketsView({
  brand,
  tickets,
  selectedTicket,
  onSelectTicket,
  onApproveTicket,
}: TicketsViewProps) {
  const [statusTab, setStatusTab] = React.useState<'all' | TicketStatus>('all');
  const [queryInput, setQueryInput] = React.useState('');
  const [debouncedQuery, setDebouncedQuery] = React.useState('');

  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(queryInput.trim().toLowerCase()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  const filtered = React.useMemo(() => {
    return tickets.filter((t) => {
      if (statusTab !== 'all' && t.status !== statusTab) return false;
      if (!debouncedQuery) return true;
      return (
        t.id.toLowerCase().includes(debouncedQuery) ||
        t.customerId.toLowerCase().includes(debouncedQuery) ||
        t.customerName.toLowerCase().includes(debouncedQuery) ||
        t.odpCode.toLowerCase().includes(debouncedQuery)
      );
    });
  }, [tickets, statusTab, debouncedQuery]);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-foreground">
            Tiket &amp; Work Orders
          </h1>
          <p className="text-xs text-muted-foreground">
            Klik baris tiket mana pun untuk membuka panel verifikasi bukti OPM &amp; geofence.
          </p>
        </div>
        <Button size="sm">
          <Plus className="size-3.5" strokeWidth={1.75} />
          Buat Tiket
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={statusTab} onValueChange={(v) => setStatusTab(v as 'all' | TicketStatus)}>
          <TabsList>
            <TabsTrigger value="all">Semua ({tickets.length})</TabsTrigger>
            <TabsTrigger value="Verifikasi NOC">
              Verifikasi ({tickets.filter((t) => t.status === 'Verifikasi NOC').length})
            </TabsTrigger>
            <TabsTrigger value="Proses">
              Proses ({tickets.filter((t) => t.status === 'Proses').length})
            </TabsTrigger>
            <TabsTrigger value="Menunggu">
              Menunggu ({tickets.filter((t) => t.status === 'Menunggu').length})
            </TabsTrigger>
            <TabsTrigger value="Selesai">
              Selesai ({tickets.filter((t) => t.status === 'Selesai').length})
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="relative w-full max-w-xs">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground"
            strokeWidth={1.5}
          />
          <Input
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            placeholder={`Cari WO, ${brand.customerIdLabel}, ODP...`}
            className="h-8 pl-8 text-xs"
            aria-label="Cari tiket work order"
          />
        </div>
      </div>

      <Card>
        <CardHeader className="py-3 border-b border-border">
          <span className="text-xs text-muted-foreground">
            Menampilkan {filtered.length} work order aktif
          </span>
        </CardHeader>
        <CardContent className="p-0">
          <Table wrapperLabel="Daftar work order tiket lapangan">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>No. Tiket</TableHead>
                <TableHead>{brand.customerIdLabel}</TableHead>
                <TableHead>Pelanggan</TableHead>
                <TableHead>ODP / Port</TableHead>
                <TableHead>Redaman OPM</TableHead>
                <TableHead>Teknisi</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((ticket) => (
                <TableRow
                  key={ticket.id}
                  data-state={selectedTicket?.id === ticket.id ? 'selected' : undefined}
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
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Radix Sheet Slide-Over for NOC Evidence Verification */}
      <Sheet open={Boolean(selectedTicket)} onOpenChange={(open) => !open && onSelectTicket(null)}>
        <SheetContent>
          {selectedTicket ? (
            <>
              <SheetHeader>
                <SheetTitle>Verifikasi Laporan NOC</SheetTitle>
                <SheetDescription className="font-mono">
                  {selectedTicket.id} · {selectedTicket.customerName} ({selectedTicket.customerId})
                </SheetDescription>
              </SheetHeader>

              <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
                <div className="rounded-md border border-border bg-muted/35 p-3.5 text-xs space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Titik ODP</span>
                    <span className="font-mono font-medium text-foreground">
                      {selectedTicket.odpCode} · {selectedTicket.port}
                    </span>
                  </div>
                  <Separator />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Validasi Geofence</span>
                    <span className="inline-flex items-center gap-1 font-medium text-foreground">
                      <MapPin className="size-3.5 text-muted-foreground" strokeWidth={1.5} />
                      {selectedTicket.geofenceMeters > 0
                        ? `${selectedTicket.geofenceMeters.toFixed(1)}m dari ODP (Valid)`
                        : 'Belum check-in'}
                    </span>
                  </div>
                  <Separator />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Redaman Terukur</span>
                    <OpticalTelemetryCell
                      dbm={selectedTicket.attenuationDbm}
                      status={selectedTicket.opticalStatus}
                    />
                  </div>
                  <Separator />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Teknisi &amp; Waktu</span>
                    <span className="text-foreground">
                      {selectedTicket.technician} · {selectedTicket.submittedAt}
                    </span>
                  </div>
                </div>

                {/* Minimal Photo Evidence Frame + Dark Watermark Scrim */}
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-foreground">Foto Evidensi OPM</span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      218 KB / maks 300 KB
                    </span>
                  </div>
                  <div className="relative flex h-44 flex-col justify-end overflow-hidden rounded-md border border-border bg-zinc-900">
                    <div className="absolute inset-0 flex items-center justify-center text-xs text-zinc-400">
                      Pratinjau foto terminasi splitter ODP ({selectedTicket.odpCode})
                    </div>
                    <div className="relative bg-black/85 px-3 py-2 font-mono text-[11px] leading-relaxed text-zinc-200">
                      <div>
                        {selectedTicket.odpCode} / {selectedTicket.port} · {selectedTicket.customerId}
                      </div>
                      <div>
                        OPM: {selectedTicket.attenuationDbm.toFixed(2)} dBm · DEV:{' '}
                        {selectedTicket.geofenceMeters.toFixed(1)}m
                      </div>
                      <div className="text-zinc-400">
                        30 NOV 2026 {selectedTicket.submittedAt} · {selectedTicket.technician}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-foreground">Catatan Teknisi</span>
                  <p className="rounded-md border border-border bg-background px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
                    {selectedTicket.notes}
                  </p>
                </div>
              </div>

              <SheetFooter>
                <Button
                  variant="outline"
                  className="flex-1"
                  onClick={() => onSelectTicket(null)}
                >
                  Tutup
                </Button>
                <Button
                  className="flex-1"
                  disabled={selectedTicket.status === 'Selesai'}
                  onClick={() => {
                    onApproveTicket(selectedTicket.id);
                    onSelectTicket(null);
                  }}
                >
                  <Check className="size-3.5" strokeWidth={1.75} />
                  {selectedTicket.status === 'Selesai' ? 'Sudah Disetujui' : 'Setujui & Tutup'}
                </Button>
              </SheetFooter>
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  );
}
