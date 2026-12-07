'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ContentAsset } from '@arsvine/contracts';
import { Copy, ExternalLink, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AdminApiError, adminRequest, isAdminApiError } from '@/lib/admin-api/client';
import styles from '@/components/projects/operations.module.css';

const supportedMedia =
  'image/avif,image/gif,image/jpeg,image/png,image/webp,audio/mpeg,audio/flac,audio/mp4,video/mp4,video/webm';
const maxBytes = 32 * 1024 * 1024;
const assetVisibility: Record<ContentAsset['visibility'], string> = {
  private: '私有',
  publishing: '正在公开',
  public: '公开',
  withdrawing: '正在撤下',
};

function filename(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export default function MediaWorkspace({
  csrfToken,
  canPublish,
}: {
  csrfToken: string;
  canPublish: boolean;
}) {
  const [assets, setAssets] = useState<ContentAsset[] | null>(null);
  const [selected, setSelected] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const uploadKey = useRef('');
  const actionKey = useRef<{ request: string; key: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void adminRequest<{ assets: ContentAsset[] }>('/api/control/assets', { signal }).then(
      ({ assets }) => {
        if (!signal.aborted) setAssets(assets);
      },
      () => {
        if (!signal.aborted) setError('素材加载失败，请刷新后重试。');
      },
    );
    return () => controller.abort();
  }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (caught) {
      setError(isAdminApiError(caught) ? caught.message : '操作未完成，请重试。');
    } finally {
      setBusy(false);
    }
  }

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const file = selected;
    if (file.size > maxBytes) {
      setError('请选择不超过 32 MiB 的文件。');
      return;
    }
    void run(async () => {
      const response = await fetch('/api/control/assets', {
        method: 'POST',
        body: file,
        headers: {
          'Content-Type': file.type,
          'X-Filename': encodeURIComponent(file.name),
          'X-CSRF-Token': csrfToken,
          'Idempotency-Key': uploadKey.current,
        },
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.ok) {
        throw new AdminApiError(result?.error?.message ?? '上传失败，请重试。', {
          status: response.status,
        });
      }
      const asset = result.data.asset as ContentAsset;
      setAssets((current) => [asset, ...(current ?? []).filter((item) => item.id !== asset.id)]);
      if (inputRef.current) inputRef.current.value = '';
      setSelected(null);
      setNotice('已上传为私有素材。');
    });
  }

  function changeAsset(asset: ContentAsset) {
    const isPublic = asset.visibility === 'public' || asset.visibility === 'withdrawing';
    void run(async () => {
      const path = '/api/control/assets/' + asset.id + (isPublic ? '/unpublish' : '/publish');
      const revision = '"' + asset.revision + '"';
      const request = path + revision;
      if (actionKey.current?.request !== request)
        actionKey.current = { request, key: crypto.randomUUID() };
      const response = await adminRequest<{ asset: ContentAsset }>(path, {
        method: 'POST',
        csrfToken,
        headers: { 'If-Match': revision, 'Idempotency-Key': actionKey.current.key },
      });
      actionKey.current = null;
      setAssets(
        (current) => current?.map((item) => (item.id === asset.id ? response.asset : item)) ?? null,
      );
      setNotice(isPublic ? '已撤下公开素材。' : '素材已公开。');
    });
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.title} id="assets">
          素材
        </h1>
      </header>

      <div aria-live="polite">{notice && <p className={styles.notice}>{notice}</p>}</div>
      {error && (
        <p className={styles.notice} role="alert">
          {error}
        </p>
      )}

      <section className={styles.section} aria-labelledby="assets">
        {canPublish && (
          <form aria-labelledby="asset-file-label" className={styles.assetUpload} onSubmit={upload}>
            <label id="asset-file-label" htmlFor="asset-file">
              上传私有素材
            </label>
            <input
              id="asset-file"
              type="file"
              accept={supportedMedia}
              required
              disabled={busy}
              ref={inputRef}
              className={styles.fileInput}
              onChange={(event) => {
                setSelected(event.currentTarget.files?.item(0) ?? null);
                uploadKey.current = crypto.randomUUID();
              }}
            />
            <Button type="submit" disabled={busy || !selected}>
              <Upload aria-hidden="true" /> 上传
            </Button>
          </form>
        )}
        {assets && assets.length === 0 && <p className={styles.subtle}>暂无素材。</p>}
        {assets && assets.length > 0 && (
          <div role="region" aria-label="素材列表" tabIndex={0} className={styles.tableRegion}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">文件</th>
                  <th scope="col">大小</th>
                  <th scope="col">可见性</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {assets.map((asset) => (
                  <tr key={asset.id}>
                    <th scope="row">
                      {filename(asset.filename)}
                      <span className={styles.tableSecondary}>{asset.mediaType}</span>
                    </th>
                    <td>{(asset.size / 1024).toFixed(1)} KiB</td>
                    <td>
                      {asset.visibility === 'public' ? (
                        <span className={styles.status} data-state="ready">
                          {assetVisibility.public}
                        </span>
                      ) : (
                        assetVisibility[asset.visibility]
                      )}
                    </td>
                    <td>
                      <div className={styles.actions}>
                        <Button
                          variant="ghost"
                          type="button"
                          title="复制素材引用"
                          aria-label={`复制 ${filename(asset.filename)} 的引用`}
                          onClick={() =>
                            void navigator.clipboard.writeText('asset:' + asset.id).then(
                              () => setNotice('已复制素材引用。'),
                              () => setError('无法使用剪贴板。'),
                            )
                          }
                        >
                          <Copy aria-hidden="true" />
                        </Button>
                        {asset.url && (
                          <Button
                            variant="ghost"
                            title="打开公开文件"
                            aria-label={`打开 ${filename(asset.filename)}`}
                            render={<a href={asset.url} />}
                          >
                            <ExternalLink aria-hidden="true" />
                          </Button>
                        )}
                        {canPublish && (
                          <Button
                            variant="outline"
                            type="button"
                            disabled={busy}
                            onClick={() => changeAsset(asset)}
                          >
                            {asset.visibility === 'public' || asset.visibility === 'withdrawing'
                              ? '撤下'
                              : '公开'}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
