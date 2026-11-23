'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ApiMusicCollection, ContentAsset, MusicTrackDraft } from '@arsvine/contracts';
import { ArrowDown, ArrowUp, Copy, ExternalLink, Plus, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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
  const [collection, setCollection] = useState<ApiMusicCollection | null>(null);
  const [draft, setDraft] = useState<MusicTrackDraft[]>([]);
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
    void Promise.allSettled([
      adminRequest<{ assets: ContentAsset[] }>('/api/control/assets', { signal }),
      adminRequest<{ collection: ApiMusicCollection }>('/api/control/music', { signal }),
    ]).then(([files, music]) => {
      if (signal.aborted) return;
      if (files.status === 'fulfilled') setAssets(files.value.assets);
      if (music.status === 'fulfilled') {
        setCollection(music.value.collection);
        setDraft(music.value.collection.tracks);
      }
      if (files.status === 'rejected' || music.status === 'rejected') {
        setError('部分素材或曲库未能加载，请刷新后重试。');
      }
    });
    return () => controller.abort();
  }, []);

  const publishedAssets = (assets ?? []).filter((asset) => asset.visibility === 'public');
  const audio = publishedAssets.filter((asset) => asset.mediaType.startsWith('audio/'));
  const artwork = publishedAssets.filter((asset) => asset.mediaType.startsWith('image/'));
  const isDirty = collection !== null && draft !== collection.tracks;

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (caught) {
      const detail = isAdminApiError(caught) ? caught.message : '操作未完成，请重试。';
      setError(
        isAdminApiError(caught) && caught.status === 412
          ? `${detail} 本次编辑仍保留在页面中。`
          : detail,
      );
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

  async function write<T>(path: string, revision: number, body?: unknown) {
    const request = JSON.stringify([path, revision, body]);
    if (actionKey.current?.request !== request)
      actionKey.current = { request, key: crypto.randomUUID() };
    const result = await adminRequest<T>(path, {
      method: body ? 'PATCH' : 'POST',
      body,
      csrfToken,
      headers: { 'If-Match': '"' + revision + '"', 'Idempotency-Key': actionKey.current.key },
    });
    actionKey.current = null;
    return result;
  }

  function changeAsset(asset: ContentAsset) {
    const isPublic = asset.visibility === 'public' || asset.visibility === 'withdrawing';
    void run(async () => {
      const response = await write<{ asset: ContentAsset }>(
        '/api/control/assets/' + asset.id + (isPublic ? '/unpublish' : '/publish'),
        asset.revision,
      );
      setAssets(
        (current) => current?.map((item) => (item.id === asset.id ? response.asset : item)) ?? null,
      );
      setNotice(isPublic ? '已撤下公开素材。' : '素材已公开。');
    });
  }

  function updateTrack(id: string, fields: Partial<MusicTrackDraft>) {
    setDraft((current) =>
      current.map((track) => (track.id === id ? { ...track, ...fields } : track)),
    );
  }

  function moveTrack(from: number, direction: number) {
    setDraft((current) => {
      const to = from + direction;
      if (to < 0 || to >= current.length) return current;
      const ordered = [...current];
      [ordered[from], ordered[to]] = [ordered[to], ordered[from]];
      return ordered;
    });
  }

  function savePlaylist(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!collection || !isDirty) return;
    const current = collection;
    void run(async () => {
      const result = await write<{ collection: ApiMusicCollection }>(
        '/api/control/music',
        current.revision,
        { tracks: draft },
      );
      setCollection(result.collection);
      setDraft(result.collection.tracks);
      setNotice('曲库草稿已保存。');
    });
  }

  function publishPlaylist(action: 'publish' | 'unpublish') {
    if (!collection || !canPublish || (action === 'publish' && isDirty)) return;
    const revision = collection.revision;
    void run(async () => {
      const result = await write<{ collection: ApiMusicCollection }>(
        '/api/control/music/' + action,
        revision,
      );
      setCollection(result.collection);
      if (!isDirty) setDraft(result.collection.tracks);
      setNotice(action === 'publish' ? 'Ripple 曲库已发布。' : 'Ripple 曲库已撤下。');
    });
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.title}>素材与曲库</h1>
        <nav aria-label="素材与曲库导航" className={styles.actions}>
          <a href="#assets" className={styles.actionLink}>
            素材
          </a>
          <a href="#playlist" className={styles.actionLink}>
            Ripple 曲库
          </a>
        </nav>
      </header>

      <div aria-live="polite">{notice && <p className={styles.notice}>{notice}</p>}</div>
      {error && (
        <p className={styles.notice} role="alert">
          {error}
        </p>
      )}

      <section className={styles.section} aria-labelledby="assets">
        <h2 id="assets">素材</h2>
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

      <section className={styles.section} aria-labelledby="playlist">
        <h2 id="playlist">Ripple 曲库</h2>
        {collection && (
          <form aria-labelledby="playlist" className={styles.section} onSubmit={savePlaylist}>
            <p className={styles.subtle}>
              {collection.publishedRevision == null
                ? '尚未发布'
                : `已发布版本 ${collection.publishedRevision}`}
            </p>
            <ol className={styles.trackList}>
              {draft.map((track, index) => (
                <li className={styles.card} key={track.id}>
                  <fieldset disabled={busy} className={styles.trackFields}>
                    <legend>{track.title || '新曲目'}</legend>
                    <label>
                      曲名
                      <Input
                        required
                        maxLength={400}
                        value={track.title}
                        onChange={(event) =>
                          updateTrack(track.id, { title: event.currentTarget.value })
                        }
                      />
                    </label>
                    <label>
                      艺人
                      <Input
                        required
                        maxLength={400}
                        value={track.artist}
                        onChange={(event) =>
                          updateTrack(track.id, { artist: event.currentTarget.value })
                        }
                      />
                    </label>
                    <label>
                      音频文件
                      <select
                        required
                        value={track.audioAssetId}
                        onChange={(event) =>
                          updateTrack(track.id, { audioAssetId: event.currentTarget.value })
                        }
                      >
                        <option value="">选择已公开的音频</option>
                        {audio.map((asset) => (
                          <option value={asset.id} key={asset.id}>
                            {filename(asset.filename)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      封面
                      <select
                        value={track.artworkAssetId ?? ''}
                        onChange={(event) =>
                          updateTrack(track.id, {
                            artworkAssetId: event.currentTarget.value || undefined,
                          })
                        }
                      >
                        <option value="">无封面</option>
                        {artwork.map((asset) => (
                          <option value={asset.id} key={asset.id}>
                            {filename(asset.filename)}
                          </option>
                        ))}
                      </select>
                    </label>
                  </fieldset>
                  <div className={styles.actions}>
                    <Button
                      variant="outline"
                      type="button"
                      size="icon"
                      disabled={busy || index === 0}
                      aria-label="上移曲目"
                      onClick={() => moveTrack(index, -1)}
                    >
                      <ArrowUp aria-hidden="true" />
                    </Button>
                    <Button
                      variant="outline"
                      type="button"
                      size="icon"
                      disabled={busy || index === draft.length - 1}
                      aria-label="下移曲目"
                      onClick={() => moveTrack(index, 1)}
                    >
                      <ArrowDown aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        setDraft((current) => current.filter((item) => item.id !== track.id))
                      }
                    >
                      移除曲目
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
            {!audio.length && <p className={styles.subtle}>公开音频素材后，即可将它加入曲库。</p>}
            <div className={styles.actions}>
              <Button
                variant="outline"
                type="button"
                disabled={busy || !audio.length}
                onClick={() =>
                  setDraft((current) => [
                    ...current,
                    { id: crypto.randomUUID(), title: '', artist: '', audioAssetId: '' },
                  ])
                }
              >
                <Plus aria-hidden="true" /> 添加曲目
              </Button>
              <Button variant="outline" type="submit" disabled={busy || !isDirty}>
                保存草稿
              </Button>
              {canPublish && (
                <Button
                  type="button"
                  disabled={busy || isDirty}
                  onClick={() => publishPlaylist('publish')}
                >
                  发布草稿
                </Button>
              )}
              {canPublish && collection.publishedRevision !== null && (
                <Button
                  variant="ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => publishPlaylist('unpublish')}
                >
                  撤下曲库
                </Button>
              )}
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
