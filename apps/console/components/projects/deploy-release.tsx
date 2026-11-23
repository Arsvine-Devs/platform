'use client';

import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@ui-sdk/react/alert-dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select';
import { ChevronDown } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { Button, buttonVariants } from '@/components/ui/button';
import type { WebBuild, WebEnvironment } from '@/lib/web-ops';
import styles from './operations.module.css';

const selectBuild = '选择已成功的构建';
const submitting = '正在提交部署请求…';

export function DeployRelease({
  project,
  environment,
  hostname,
  builds,
  repository,
  liveCommit,
  csrf,
  running,
}: {
  project: string;
  environment: WebEnvironment;
  hostname: string;
  builds: WebBuild[];
  repository: string;
  liveCommit?: string;
  csrf: string;
  running: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const submission = useRef(false);
  const [refreshing, startRefresh] = useTransition();
  const busy = pending || refreshing;
  const build = builds.find(({ runId }) => String(runId) === selected);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => router.refresh(), 2500);
    return () => window.clearInterval(timer);
  }, [router, running]);

  async function deploy() {
    if (!build || running || busy || submission.current) return;
    submission.current = true;
    setPending(true);
    setNotice('');
    try {
      const response = await fetch('/api/web/deployments', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({ project, environment, runId: build.runId, commit: build.commit }),
      });
      const payload = await response.json();
      if (!response.ok) {
        setNotice(payload.error ?? '提交部署请求失败。');
        return;
      }
      setOpen(false);
      setNotice('部署已排队。可在部署记录中查看进度。');
      startRefresh(() => router.refresh());
    } catch {
      setNotice('连接中断。请查看部署记录，确认请求是否已提交。');
    } finally {
      submission.current = false;
      setPending(false);
    }
  }

  if (!builds.length) {
    return (
      <p className={styles.subtle}>没有可部署的构建。请在 GitHub 上运行 Web builds 工作流。</p>
    );
  }

  return (
    <div className={styles.card}>
      <Select
        value={selected}
        onValueChange={(value) => setSelected(typeof value === 'string' ? value : null)}
        placeholder={selectBuild}
      >
        <SelectLabel>构建</SelectLabel>
        <SelectTrigger className={styles.selectTrigger}>
          <SelectValue>
            {build ? `${build.branch} · ${build.commit.slice(0, 8)}` : selectBuild}
          </SelectValue>
          <ChevronDown aria-hidden="true" size={16} />
        </SelectTrigger>
        <SelectContent className={styles.selectPopup}>
          {builds.map((item) => (
            <SelectItem key={item.runId} value={String(item.runId)} className={styles.selectItem}>
              {item.branch} · {item.commit.slice(0, 8)} · #{item.runId}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className={styles.actions}>
        {environment === 'preview' ? (
          <Button className="min-h-11" disabled={!build || running || busy} onClick={deploy}>
            {pending ? submitting : '部署到预览环境'}
          </Button>
        ) : (
          <AlertDialog
            open={open}
            onOpenChange={(nextOpen) => {
              if (!pending) setOpen(nextOpen);
            }}
          >
            <AlertDialogTrigger
              className={buttonVariants({ className: 'min-h-11' })}
              disabled={!build || running || busy}
            >
              部署到生产环境
            </AlertDialogTrigger>
            <AlertDialogBackdrop className={styles.backdrop} />
            <AlertDialogContent className={styles.dialog}>
              <AlertDialogTitle className="text-lg font-semibold">
                部署到生产环境？
              </AlertDialogTitle>
              <AlertDialogDescription className={styles.subtle}>
                将提交 {build?.commit.slice(0, 8)} 部署到 {hostname}。
              </AlertDialogDescription>
              <div className={styles.actions}>
                <AlertDialogClose
                  className={buttonVariants({ variant: 'outline', className: 'min-h-11' })}
                  disabled={pending}
                >
                  取消
                </AlertDialogClose>
                <Button className="min-h-11" disabled={!build || running || busy} onClick={deploy}>
                  {pending ? submitting : '确认部署'}
                </Button>
              </div>
              <p role="status">{open ? (pending ? submitting : notice) : ''}</p>
            </AlertDialogContent>
          </AlertDialog>
        )}
        {build && (
          <a className={styles.actionLink} href={build.url}>
            查看构建
          </a>
        )}
        {build && liveCommit && liveCommit !== build.commit && (
          <a
            className={styles.actionLink}
            href={`https://github.com/${repository}/compare/${liveCommit}...${build.commit}`}
          >
            与当前版本比较
          </a>
        )}
      </div>
      <p role="status">{!open ? (pending ? submitting : notice) : ''}</p>
    </div>
  );
}
