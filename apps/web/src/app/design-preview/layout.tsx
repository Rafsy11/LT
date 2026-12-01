import type { Metadata } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';

const geistSans = Geist({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-geist-sans',
});

const geistMono = Geist_Mono({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-geist-mono',
});

export const metadata: Metadata = {
  title: 'FTTH Core Engine — shadcn/ui Monochrome Preview',
  description:
    'Live interactive monochrome shadcn/ui design system preview for the white-label FTTH operations engine.',
};

export default function DesignPreviewLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`${geistSans.variable} ${geistMono.variable} min-h-screen antialiased`}>
      {children}
    </div>
  );
}
