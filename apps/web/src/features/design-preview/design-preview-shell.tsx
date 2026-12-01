'use client';

import * as React from 'react';
import {
  Activity,
  Bot,
  LayoutDashboard,
  MapPin,
  Menu,
  Moon,
  Network,
  PanelLeft,
  Settings,
  ShieldCheck,
  Smartphone,
  Sun,
  Ticket,
  Users,
  Wrench,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { useTheme } from '@/providers';
import { ClientBrandMark } from './brand-logos';
import { CLIENT_PRESETS, PREVIEW_TICKETS } from './mock-data';
import { NetworkView } from './network-view';
import { OverviewView } from './overview-view';
import { SettingsView } from './settings-view';
import { TicketsView } from './tickets-view';
import type {
  ClientBrandProfile,
  ClientPresetId,
  PreviewNavKey,
  PreviewTicket,
} from './types';

interface NavEntry {
  key?: PreviewNavKey;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  badge?: string;
}

const PRIMARY_NAV: NavEntry[] = [
  { key: 'overview', label: 'Ringkasan', icon: LayoutDashboard },
  { label: 'Pantauan Langsung', icon: Activity },
  { key: 'tickets', label: 'Tiket & Tugas', icon: Ticket },
  { key: 'network', label: 'Master Jaringan', icon: Network },
  { label: 'Peta GIS ODP', icon: MapPin },
  { label: 'Pelanggan', icon: Users },
];

const SECONDARY_NAV: NavEntry[] = [
  { label: 'Teknisi Lapangan', icon: Wrench },
  { label: 'Role & Akses', icon: ShieldCheck },
  { key: 'settings', label: 'Pengaturan', icon: Settings },
  { label: 'Asisten AI', icon: Bot },
  { label: 'Mobile Simulator', icon: Smartphone },
];

const BREADCRUMB_MAP: Record<PreviewNavKey, { group: string; page: string }> = {
  overview: { group: 'Operasional', page: 'Ringkasan' },
  tickets: { group: 'Operasional', page: 'Tiket & Tugas' },
  network: { group: 'Operasional', page: 'Master Jaringan' },
  settings: { group: 'Sistem', page: 'Pengaturan White-Label' },
};

export function DesignPreviewShell() {
  const { resolvedTheme, setTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';

  const [activeNav, setActiveNav] = React.useState<PreviewNavKey>('overview');
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);
  const [mobileNavOpen, setMobileNavOpen] = React.useState(false);
  const [brand, setBrand] = React.useState<ClientBrandProfile>(CLIENT_PRESETS.core);
  const [useBrandAccentOnCta, setUseBrandAccentOnCta] = React.useState(false);
  const [tickets, setTickets] = React.useState<PreviewTicket[]>(PREVIEW_TICKETS);
  const [selectedTicket, setSelectedTicket] = React.useState<PreviewTicket | null>(null);

  const pendingVerifyCount = React.useMemo(
    () => tickets.filter((t) => t.status === 'Verifikasi NOC').length,
    [tickets],
  );

  const handleSelectPreset = React.useCallback((id: ClientPresetId) => {
    setBrand(CLIENT_PRESETS[id]);
  }, []);

  const handleUpdateBrand = React.useCallback((patch: Partial<ClientBrandProfile>) => {
    setBrand((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleResetBrand = React.useCallback(() => {
    setBrand(CLIENT_PRESETS.core);
    setUseBrandAccentOnCta(false);
  }, []);

  const handleApproveTicket = React.useCallback((ticketId: string) => {
    setTickets((prev) =>
      prev.map((t) => (t.id === ticketId ? { ...t, status: 'Selesai' } : t)),
    );
  }, []);

  const handleInspectTicket = React.useCallback((ticket: PreviewTicket) => {
    setSelectedTicket(ticket);
    setActiveNav('tickets');
  }, []);

  const accentOverrideStyle = React.useMemo<React.CSSProperties>(() => {
    if (!useBrandAccentOnCta) return {};
    return {
      '--primary': isDark ? brand.optionalAccentDark : brand.optionalAccentLight,
      '--primary-foreground': isDark ? '#09090b' : '#ffffff',
      '--ring': isDark ? brand.optionalAccentDark : brand.optionalAccentLight,
    } as React.CSSProperties;
  }, [useBrandAccentOnCta, isDark, brand.optionalAccentDark, brand.optionalAccentLight]);

  const crumb = BREADCRUMB_MAP[activeNav];

  const renderNavSection = (title: string, items: NavEntry[], collapsed: boolean) => (
    <div className="flex flex-col gap-1">
      {!collapsed ? (
        <span className="px-2.5 pb-1 text-[11px] font-medium text-muted-foreground">
          {title}
        </span>
      ) : null}
      {items.map((item) => {
        const IconComp = item.icon;
        const isClickable = Boolean(item.key);
        const isActive = item.key === activeNav;
        const dynamicBadge = item.key === 'tickets' ? String(pendingVerifyCount) : item.badge;

        return (
          <button
            key={item.label}
            type="button"
            disabled={!isClickable}
            title={collapsed ? item.label : undefined}
            onClick={() => {
              if (item.key) {
                setActiveNav(item.key);
                setMobileNavOpen(false);
              }
            }}
            className={cn(
              'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              collapsed && 'justify-center px-0',
              isActive
                ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
                : isClickable
                  ? 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground cursor-pointer'
                  : 'text-muted-foreground/55 cursor-default',
            )}
          >
            <IconComp
              className={cn(
                'size-4 shrink-0',
                isActive ? 'text-foreground' : 'text-muted-foreground',
              )}
              strokeWidth={1.5}
            />
            {!collapsed ? (
              <>
                <span className="flex-1 truncate text-left">{item.label}</span>
                {dynamicBadge ? (
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {dynamicBadge}
                  </span>
                ) : null}
              </>
            ) : null}
          </button>
        );
      })}
    </div>
  );

  const sidebarContent = (collapsed: boolean) => (
    <div className="flex h-full flex-col justify-between gap-4 p-2.5">
      <div className="flex flex-col gap-5">
        {/* Minimal White-Label Brand Header */}
        <div
          className={cn(
            'flex items-center gap-2.5 rounded-md px-1.5 py-1.5',
            collapsed && 'justify-center px-0',
          )}
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <ClientBrandMark presetId={brand.id} className="size-4" />
          </span>
          {!collapsed ? (
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-semibold leading-tight text-foreground">
                {brand.productName}
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {brand.companyName}
              </div>
            </div>
          ) : null}
        </div>

        {renderNavSection('Operasional', PRIMARY_NAV, collapsed)}
        {renderNavSection('Sistem', SECONDARY_NAV, collapsed)}
      </div>

      {/* Quiet Operator Footer */}
      <div
        className={cn(
          'flex items-center gap-2.5 rounded-md border border-sidebar-border bg-background px-2.5 py-2',
          collapsed && 'justify-center border-0 bg-transparent px-0',
        )}
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-sm bg-muted font-mono text-[11px] font-medium text-foreground">
          RA
        </span>
        {!collapsed ? (
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-medium text-foreground">Rian Ardiansyah</div>
            <div className="truncate text-[11px] text-muted-foreground">NOC Supervisor</div>
          </div>
        ) : null}
      </div>
    </div>
  );

  return (
    <div
      style={accentOverrideStyle}
      className={cn(
        'design-preview-scope flex min-h-screen w-full bg-sidebar text-foreground',
        isDark && 'dark',
      )}
    >
      {/* Desktop Inset Sidebar Rail (shadcn dashboard-01 variant="inset") */}
      <aside
        aria-label="Navigasi utama"
        className={cn(
          'hidden lg:flex shrink-0 flex-col transition-[width] duration-150 ease-out',
          sidebarCollapsed ? 'w-[60px]' : 'w-[240px]',
        )}
      >
        {sidebarContent(sidebarCollapsed)}
      </aside>

      {/* Mobile Drawer Sidebar */}
      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent side="left" className="p-0 bg-sidebar">
          <SheetHeader className="sr-only">
            <SheetTitle>Navigasi</SheetTitle>
          </SheetHeader>
          {sidebarContent(false)}
        </SheetContent>
      </Sheet>

      {/* SidebarInset Floating Main Workspace */}
      <div className="flex flex-1 min-w-0 flex-col bg-background lg:m-2 lg:rounded-xl lg:border lg:border-border">
        {/* Clean 48px Site Header */}
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border px-4 lg:px-5">
          <div className="flex items-center gap-2 min-w-0">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Buka navigasi"
            >
              <Menu className="size-4" strokeWidth={1.5} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="hidden lg:inline-flex"
              onClick={() => setSidebarCollapsed((v) => !v)}
              aria-label="Lipat atau buka sidebar"
            >
              <PanelLeft className="size-4" strokeWidth={1.5} />
            </Button>
            <Separator orientation="vertical" className="h-4" />
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs truncate">
              <span className="text-muted-foreground">{crumb.group}</span>
              <span className="text-muted-foreground/60">/</span>
              <span className="font-medium text-foreground truncate">{crumb.page}</span>
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Live White-Label Client Switcher */}
            <Select
              value={brand.id}
              onValueChange={(v) => handleSelectPreset(v as ClientPresetId)}
            >
              <SelectTrigger
                className="h-8 text-xs min-w-[148px]"
                aria-label="Pilih preset klien white-label"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="core">Core Engine (Netral)</SelectItem>
                <SelectItem value="nusafiber">NusaFiber Ops</SelectItem>
                <SelectItem value="metrogrid">MetroGrid NOC</SelectItem>
              </SelectContent>
            </Select>

            <Button
              variant="outline"
              size="icon"
              className="size-8"
              onClick={() => setTheme(isDark ? 'light' : 'dark')}
              aria-label={isDark ? 'Aktifkan mode terang' : 'Aktifkan mode gelap'}
            >
              {isDark ? (
                <Sun className="size-4" strokeWidth={1.5} />
              ) : (
                <Moon className="size-4" strokeWidth={1.5} />
              )}
            </Button>
          </div>
        </header>

        {/* Active View Content */}
        <main className="flex-1 p-5 lg:p-6">
          {activeNav === 'overview' ? (
            <OverviewView
              brand={brand}
              tickets={tickets}
              onSelectTicket={handleInspectTicket}
            />
          ) : null}
          {activeNav === 'tickets' ? (
            <TicketsView
              brand={brand}
              tickets={tickets}
              selectedTicket={selectedTicket}
              onSelectTicket={setSelectedTicket}
              onApproveTicket={handleApproveTicket}
            />
          ) : null}
          {activeNav === 'network' ? <NetworkView brand={brand} /> : null}
          {activeNav === 'settings' ? (
            <SettingsView
              brand={brand}
              useBrandAccentOnCta={useBrandAccentOnCta}
              onSelectPreset={handleSelectPreset}
              onUpdateBrand={handleUpdateBrand}
              onToggleBrandAccent={setUseBrandAccentOnCta}
              onResetBrand={handleResetBrand}
            />
          ) : null}
        </main>
      </div>
    </div>
  );
}
