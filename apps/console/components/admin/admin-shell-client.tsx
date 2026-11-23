'use client';

import Link from 'next/link';
import { FileText, Globe, Library, LogOut, MessageCircle, Music, Search } from 'lucide-react';
import { useEffect, useState, useTransition, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { toast } from 'sonner';

import { adminRequest } from '@/lib/admin-api/client';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from '@/components/ui/sidebar';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Separator } from '@/components/ui/separator';
import { Toaster } from '@/components/ui/sonner';
import { ThemeToggle } from '@/components/theme-toggle';
import { t } from '@/components/i18n/messages';

type NavItem = {
  href: string;
  labelKey: string;
  icon: ReactNode;
};

type AdminShellClientProps = {
  csrfToken: string;
  email: string;
  role: 'owner' | 'editor';
  children: ReactNode;
};

const NAV_ITEMS: NavItem[] = [
  { href: '/projects', labelKey: 'nav.projects', icon: <Globe /> },
  { href: '/library', labelKey: 'nav.library', icon: <Library /> },
  { href: '/blog', labelKey: 'nav.blog', icon: <FileText /> },
  { href: '/tweets', labelKey: 'nav.tweets', icon: <MessageCircle /> },
  { href: '/media', labelKey: 'nav.media', icon: <Music /> },
];

export default function AdminShellClient({
  csrfToken,
  email,
  role,
  children,
}: AdminShellClientProps) {
  const currentPath = usePathname();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (
        !event.defaultPrevented &&
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, []);

  const handleLogout = () => {
    startTransition(async () => {
      try {
        const result = await adminRequest<{ authLogoutUrl: string | null }>('/api/admin/logout', {
          method: 'POST',
          csrfToken,
        });
        window.location.replace(result.authLogoutUrl ?? '/auth/signed-out');
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t('shell.logoutError'));
      }
    });
  };

  const pageLabelKey = NAV_ITEMS.find(
    ({ href }) => currentPath === href || currentPath.startsWith(`${href}/`),
  )?.labelKey;
  const pageLabel = pageLabelKey ? t(pageLabelKey) : t('shell.admin');
  const navItems = NAV_ITEMS.filter((item) => role === 'owner' || item.href !== '/projects').map(
    (item) => ({ ...item, label: t(item.labelKey) }),
  );

  function navigateFromSearch(href: string) {
    setSearchOpen(false);
    router.push(href);
  }

  return (
    <SidebarProvider>
      <a
        href="#main-content"
        className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm font-medium focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:ring-2"
      >
        {t('shell.skip')}
      </a>
      <Toaster richColors position="top-right" />
      <Sidebar
        collapsible="icon"
        mobileTitle={t('shell.sidebarTitle')}
        mobileDescription={t('shell.sidebarDescription')}
      >
        <SidebarHeader className="gap-3 p-3">
          <Link
            href="/"
            aria-label="Arsvine Console"
            className="flex min-h-11 items-center gap-2.5 rounded-lg px-1.5 text-sm outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
          >
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand text-xs font-bold text-brand-foreground">
              A
            </span>
            <span className="font-semibold tracking-tight text-sidebar-foreground group-data-[collapsible=icon]:hidden">
              Arsvine Console
            </span>
          </Link>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 w-full justify-start border-sidebar-border bg-sidebar/60 px-3 text-sidebar-foreground shadow-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
            onClick={() => setSearchOpen(true)}
            aria-label={t('shell.search')}
            aria-keyshortcuts="Control+K Meta+K"
          >
            <Search aria-hidden="true" />
            <span className="group-data-[collapsible=icon]:hidden">{t('shell.search')}</span>
          </Button>
        </SidebarHeader>
        <SidebarContent className="px-2">
          <nav aria-label={t('shell.sidebarTitle')}>
            {[
              {
                label: t('shell.operations'),
                items: navItems.filter((item) => item.href === '/projects'),
              },
              {
                label: t('shell.content'),
                items: navItems.filter((item) => item.href !== '/projects'),
              },
            ]
              .filter((group) => group.items.length)
              .map((group) => (
                <SidebarGroup className="px-1 py-2" key={group.label}>
                  <SidebarGroupLabel className="px-2 text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground group-data-[collapsible=icon]:hidden">
                    {group.label}
                  </SidebarGroupLabel>
                  <SidebarGroupContent>
                    <SidebarMenu>
                      {group.items.map((item) => {
                        const label = item.label;
                        const current = currentPath === item.href;
                        const active = current || currentPath.startsWith(`${item.href}/`);
                        return (
                          <SidebarMenuItem key={item.href}>
                            <SidebarMenuButton
                              render={<Link href={item.href} aria-label={label} />}
                              isActive={active}
                              aria-current={current ? 'page' : active ? 'location' : undefined}
                              tooltip={label}
                            >
                              {item.icon}
                              <span className="group-data-[collapsible=icon]:hidden">{label}</span>
                            </SidebarMenuButton>
                          </SidebarMenuItem>
                        );
                      })}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>
              ))}
          </nav>
        </SidebarContent>
        <SidebarFooter className="p-3 group-data-[collapsible=icon]:p-1">
          <div className="flex min-h-10 items-center gap-2 group-data-[collapsible=icon]:flex-col">
            <div className="flex min-w-0 flex-1 items-center gap-2 group-data-[collapsible=icon]:flex-none">
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-sidebar-primary text-xs font-semibold text-sidebar-primary-foreground">
                {email.slice(0, 1).toUpperCase()}
              </span>
              <div className="min-w-0 group-data-[collapsible=icon]:hidden">
                <div className="truncate text-xs font-medium text-sidebar-foreground">{email}</div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  {role === 'owner' ? t('shell.role.owner') : t('shell.role.editor')}
                </div>
              </div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={handleLogout}
              disabled={pending}
              className="min-h-10 min-w-10 shrink-0 group-data-[collapsible=icon]:size-10"
              title={t('shell.logout')}
              aria-label={t('shell.logout')}
            >
              <LogOut />
            </Button>
          </div>
          <div className="mt-1 flex items-center gap-1 sm:hidden">
            <ThemeToggle />
          </div>
        </SidebarFooter>
        <SidebarRail aria-label={t('shell.sidebar')} title={t('shell.sidebar')} />
      </Sidebar>

      <SidebarInset>
        <header className="flex min-h-14 shrink-0 items-center gap-3 border-b px-4 sm:px-6">
          <SidebarTrigger
            className="-ml-1"
            aria-label={t('shell.sidebar')}
            title={t('shell.sidebar')}
          />
          <Separator orientation="vertical" className="mr-1 h-4" />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{pageLabel}</p>
          </div>
          <div className="ml-auto flex items-center gap-1">
            <div className="hidden items-center gap-1 sm:flex">
              <ThemeToggle />
            </div>
          </div>
        </header>
        <div id="main-content" tabIndex={-1} className="flex-1 overflow-auto">
          {children}
        </div>
      </SidebarInset>
      <CommandDialog
        open={searchOpen}
        onOpenChange={setSearchOpen}
        title={t('shell.searchTitle')}
        description={t('shell.searchDescription')}
        className="sm:max-w-lg"
      >
        <Command>
          <CommandInput placeholder={t('shell.searchPlaceholder')} autoFocus />
          <CommandList>
            <CommandEmpty>{t('shell.searchEmpty')}</CommandEmpty>
            <CommandGroup heading={t('shell.content')}>
              {navItems.map((item) => (
                <CommandItem
                  key={item.href}
                  value={`${item.label} ${item.href}`}
                  onSelect={() => navigateFromSearch(item.href)}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </CommandDialog>
    </SidebarProvider>
  );
}
