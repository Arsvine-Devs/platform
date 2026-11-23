import Link from 'next/link';
import { AlertTriangle, ArrowLeft, RotateCw } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const messages = {
  invalid_callback: {
    title: '登录授权已失效',
    description: '本次登录已失效，请从 Console 重新发起登录。',
  },
  identity_claims_incomplete: {
    title: '未获取到账号角色',
    description: '身份验证已通过，Console 未收到所需的账号角色。请重新登录。',
  },
  oidc_callback_failed: {
    title: '无法完成登录',
    description: '登录服务返回的信息不完整。请重新登录。',
  },
} as const;

export default async function AuthErrorPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const { reason } = await searchParams;
  const message = messages[reason as keyof typeof messages] ?? messages.oidc_callback_failed;

  return (
    <main className="flex min-h-svh items-center justify-center bg-background px-4 py-12 text-foreground">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center gap-2 text-sm font-semibold tracking-tight">
          <span className="grid size-8 place-items-center rounded-lg bg-foreground text-background">
            A
          </span>
          <span>
            ARSVINE <span className="font-normal text-muted-foreground">CONSOLE</span>
          </span>
        </div>
        <Card className="shadow-sm">
          <CardHeader className="gap-4 p-6 sm:p-8">
            <div className="grid size-11 place-items-center rounded-xl border bg-muted text-muted-foreground">
              <AlertTriangle size={21} aria-hidden="true" />
            </div>
            <div className="grid gap-2">
              <CardTitle className="text-2xl tracking-tight">{message.title}</CardTitle>
              <CardDescription className="text-sm leading-6">{message.description}</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 border-t p-6 sm:flex-row sm:p-8">
            <Link
              className={cn(buttonVariants({ size: 'lg' }), 'flex-1')}
              href="/login?returnTo=/library"
            >
              <RotateCw size={16} aria-hidden="true" />
              重新登录
            </Link>
            <Link
              className={cn(buttonVariants({ size: 'lg', variant: 'outline' }), 'flex-1')}
              href="/"
            >
              <ArrowLeft size={16} aria-hidden="true" />
              返回首页
            </Link>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
