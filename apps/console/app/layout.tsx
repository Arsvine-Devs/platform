import type { Metadata } from 'next';
import { ThemeProvider } from '@/components/theme-provider';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import { DeveloperTools } from '@/components/projects/developer-tools';
import { CONSOLE_LOCALE } from '@/components/i18n/messages';
import './globals.css';

export const metadata: Metadata = {
  title: 'Arsvine Console',
  description: '管理 Arsvine 的站点、部署和内容。',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang={CONSOLE_LOCALE} suppressHydrationWarning>
      <body className={`${GeistSans.variable} ${GeistMono.variable}`}>
        <ThemeProvider>{children}</ThemeProvider>
        {process.env.NODE_ENV === 'development' && <DeveloperTools />}
      </body>
    </html>
  );
}
