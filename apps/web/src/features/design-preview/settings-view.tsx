'use client';

import * as React from 'react';
import { RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { ClientBrandMark } from './brand-logos';
import { CLIENT_PRESETS } from './mock-data';
import type { ClientBrandProfile, ClientPresetId } from './types';

interface SettingsViewProps {
  brand: ClientBrandProfile;
  useBrandAccentOnCta: boolean;
  onSelectPreset: (id: ClientPresetId) => void;
  onUpdateBrand: (patch: Partial<ClientBrandProfile>) => void;
  onToggleBrandAccent: (checked: boolean) => void;
  onResetBrand: () => void;
}

export function SettingsView({
  brand,
  useBrandAccentOnCta,
  onSelectPreset,
  onUpdateBrand,
  onToggleBrandAccent,
  onResetBrand,
}: SettingsViewProps) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-foreground">
            Pengaturan White-Label &amp; Klien
          </h1>
          <p className="text-xs text-muted-foreground">
            Ubah identitas klien tanpa merusak disiplin warna monokrom antarmuka inti.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={onResetBrand}>
          <RotateCcw className="size-3.5" strokeWidth={1.5} />
          Reset Default
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card>
          <CardHeader className="border-b border-border pb-3">
            <CardTitle>Konfigurasi Tenant Aktif</CardTitle>
            <CardDescription>
              Perubahan langsung terlihat pada sidebar, header kolom tabel, dan tombol di layar ini.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-5 pt-5">
            {/* Quick Tenant Switcher */}
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-foreground">Preset Demo Klien</span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(Object.values(CLIENT_PRESETS) as ClientBrandProfile[]).map((preset) => {
                  const active = preset.id === brand.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => onSelectPreset(preset.id)}
                      className={`flex items-center gap-2.5 rounded-md border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-ring bg-accent text-accent-foreground'
                          : 'border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground'
                      }`}
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-sm border border-border bg-background text-foreground">
                        <ClientBrandMark presetId={preset.id} className="size-3.5" />
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-foreground truncate">
                          {preset.productName}
                        </div>
                        <div className="text-[11px] text-muted-foreground truncate">
                          {preset.customerIdLabel}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <Separator />

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                Nama Produk Konsol
                <Input
                  value={brand.productName}
                  onChange={(e) => onUpdateBrand({ productName: e.target.value })}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                Nama Perusahaan Klien
                <Input
                  value={brand.companyName}
                  onChange={(e) => onUpdateBrand({ companyName: e.target.value })}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                Label ID Pelanggan (Tabel &amp; Detail)
                <Input
                  value={brand.customerIdLabel}
                  onChange={(e) => onUpdateBrand({ customerIdLabel: e.target.value })}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                Nama Persona AI On-Premise
                <Input
                  value={brand.aiPersonaName}
                  onChange={(e) => onUpdateBrand({ aiPersonaName: e.target.value })}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                Handle Bot Telegram 2FA
                <Input
                  className="font-mono"
                  value={brand.telegramBotHandle}
                  onChange={(e) => onUpdateBrand({ telegramBotHandle: e.target.value })}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                Label Wilayah Default
                <Input
                  value={brand.regionLabel}
                  onChange={(e) => onUpdateBrand({ regionLabel: e.target.value })}
                />
              </label>
            </div>

            <Separator />

            {/* Optional Accent Override Toggle (OFF by default for pure monochrome!) */}
            <div className="flex items-center justify-between gap-4">
              <div className="flex flex-col gap-0.5">
                <span className="text-xs font-medium text-foreground">
                  Gunakan Warna Aksen Klien di Tombol Primer (Opsional)
                </span>
                <span className="text-xs text-muted-foreground">
                  Default mati (hitam/putih monokrom ala Vercel &amp; Linear). Aktifkan hanya jika klien meminta warna korporat pada CTA ({brand.optionalAccentLight}).
                </span>
              </div>
              <Switch
                checked={useBrandAccentOnCta}
                onCheckedChange={onToggleBrandAccent}
                aria-label="Gunakan warna aksen klien di tombol primer"
              />
            </div>
          </CardContent>
        </Card>

        {/* Clean Minimal Preview Card */}
        <Card className="h-fit bg-muted/25">
          <CardHeader className="border-b border-border pb-3">
            <CardTitle>Pratinjau Komponen</CardTitle>
            <CardDescription>
              Mode warna aktif: {useBrandAccentOnCta ? 'Aksen Klien Terbatas' : 'Achromatic Monochrome'}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 pt-4">
            <div className="flex items-center gap-2.5 rounded-md border border-border bg-background p-2.5">
              <span className="flex size-8 items-center justify-center rounded-md bg-primary text-primary-foreground">
                <ClientBrandMark presetId={brand.id} className="size-4" />
              </span>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-foreground truncate">
                  {brand.productName}
                </div>
                <div className="text-[11px] text-muted-foreground truncate">
                  {brand.companyName}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Button size="sm" className="flex-1">
                Simpan Konfigurasi
              </Button>
              <Button size="sm" variant="outline">
                Batal
              </Button>
            </div>

            <div className="rounded-md border border-border bg-background p-3 text-xs space-y-1">
              <div className="text-muted-foreground">Bot 2FA &amp; AI Persona</div>
              <div className="font-mono text-foreground">{brand.telegramBotHandle}</div>
              <div className="text-muted-foreground">{brand.aiPersonaName} · Lokal On-Premise</div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
