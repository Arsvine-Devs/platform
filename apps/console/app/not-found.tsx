import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';

export default function NotFound() {
  return (
    <main className="grid min-h-64 place-content-center gap-4 px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">找不到页面</h1>
      <p className="text-sm text-muted-foreground">请检查网址，或返回站点项目列表。</p>
      <div>
        <Link href="/projects" className={buttonVariants({ variant: 'outline' })}>
          返回站点项目
        </Link>
      </div>
    </main>
  );
}
