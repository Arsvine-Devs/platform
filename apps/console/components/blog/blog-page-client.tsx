'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { PanelLeft, PanelRight } from 'lucide-react';
import { toast } from 'sonner';

import { adminRequest, isAdminApiError } from '@/lib/admin-api/client';
import type { ApiPost } from '@arsvine/contracts';
import type { BlogDraftInput, BlogIndexData, BlogVariantData } from '@/lib/admin-api/contracts';
import { DetailSheet, PageFrame, PageHeader } from '@/components/admin/blocks';
import { t } from '@/components/i18n/messages';
import { Button } from '@/components/ui/button';
import BlogArchivePanel, { type BlogIndexItem } from './blog-archive-panel';
import BlogEditorPanel, { INITIAL_BLOG_FORM, type BlogFormState } from './blog-editor-panel';
import BlogPreviewPanel from './blog-preview-panel';
import BlogWritingPanel from './blog-writing-panel';
import { BLOG_LOCALES, type BlogLocale } from './blog-locale-labels';

type BlogPageClientProps = {
  csrfToken: string;
  canPublish: boolean;
  initialSelection?: { slug?: string; locale?: string };
};

type BlogDraft = BlogFormState & {
  savedAt: number;
};

type DraftRevision = Pick<ApiPost, 'id' | 'revision' | 'publishedRevision'>;

function getDraftKey(slug: string, locale: BlogLocale) {
  return `${slug.trim().toLowerCase()}:${locale}`;
}

function hasMeaningfulFormContent(form: BlogFormState) {
  return Boolean(
    form.slug.trim() ||
    form.title.trim() ||
    form.excerpt.trim() ||
    form.tags.trim() ||
    form.content.trim(),
  );
}

function buildEmptyVariantForm(source: BlogFormState, locale: BlogLocale): BlogFormState {
  return {
    ...source,
    locale,
    title: '',
    excerpt: '',
    tags: '',
    originLocale: '',
    content: '',
  };
}

function optionalBlogLocale(value: string) {
  return BLOG_LOCALES.includes(value as BlogLocale) ? (value as BlogLocale) : undefined;
}

export default function BlogPageClient({
  csrfToken,
  canPublish,
  initialSelection,
}: BlogPageClientProps) {
  const router = useRouter();
  const [form, setForm] = useState<BlogFormState>(INITIAL_BLOG_FORM);
  const [savedForm, setSavedForm] = useState<BlogFormState>(INITIAL_BLOG_FORM);
  const dirty = form !== savedForm;
  const [items, setItems] = useState<BlogIndexItem[]>([]);
  const [panelMode, setPanelMode] = useState<'edit' | 'preview'>('edit');
  const [drafts, persistDrafts] = useState<Record<string, BlogDraft>>({});
  const [revisions, setRevisions] = useState<Record<string, DraftRevision>>({});
  const pendingWrite = useRef<{ request: string; key: string } | null>(null);
  const [loadingIndex, setLoadingIndex] = useState(true);
  const [selectedKey, setSelectedKey] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);

  function notifyError(error: unknown, fallback: string) {
    if (isAdminApiError(error) && error.status === 401) {
      router.push('/login');
      return;
    }
    toast.error(isAdminApiError(error) ? error.message : fallback);
  }

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadIndex(controller.signal, true);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // The initial load is intentionally scoped to this page instance.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- loadIndex is not a stable dependency.
  }, []);

  async function loadIndex(signal?: AbortSignal, selectInitial = false) {
    setLoadingIndex(true);
    try {
      const data = await adminRequest<BlogIndexData>('/api/control/blog-index', { signal });
      setItems(data.posts);
      if (selectInitial && initialSelection?.slug) {
        const locale = BLOG_LOCALES.includes(initialSelection.locale as BlogLocale)
          ? (initialSelection.locale as BlogLocale)
          : 'zh-CN';
        void loadVariant(initialSelection.slug, locale);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (isAdminApiError(error) && error.status === 401) {
        router.push('/login');
        return;
      }
      toast.error(isAdminApiError(error) ? error.message : t('blog.loadError'));
    } finally {
      setLoadingIndex(false);
    }
  }

  function updateField<K extends keyof BlogFormState>(key: K, value: BlogFormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function resetForm() {
    setSelectedKey('');
    setForm(INITIAL_BLOG_FORM);
    setSavedForm(INITIAL_BLOG_FORM);
  }

  function getDraftCountForSlug(slug: string) {
    const normalizedSlug = slug.trim().toLowerCase();
    if (!normalizedSlug) return 0;
    return Object.values(drafts).filter(
      (draft) => draft.slug.trim().toLowerCase() === normalizedSlug,
    ).length;
  }

  const draftCount = getDraftCountForSlug(form.slug);
  const normalizedCurrentSlug = form.slug.trim().toLowerCase();
  const publishedLocalesForSlug =
    items.find((item) => item.slug === normalizedCurrentSlug)?.availableLocales ?? [];
  const draftLocalesForSlug = Object.values(drafts)
    .filter((draft) => draft.slug.trim().toLowerCase() === normalizedCurrentSlug)
    .map((draft) => draft.locale);
  const localeStates = BLOG_LOCALES.map((locale) => ({
    locale,
    hasDraft: draftLocalesForSlug.includes(locale),
    isPublished: publishedLocalesForSlug.includes(locale),
  }));

  function saveDraft(currentForm: BlogFormState, options?: { silent?: boolean }) {
    const normalizedSlug = currentForm.slug.trim().toLowerCase();
    if (!normalizedSlug) {
      if (!options?.silent) {
        toast.error(t('blog.slugRequiredDraft'));
      }
      return false;
    }

    const nextDraft: BlogDraft = {
      ...currentForm,
      slug: normalizedSlug,
      savedAt: Date.now(),
    };

    const nextDrafts = { ...drafts };
    for (const [key, draft] of Object.entries(nextDrafts)) {
      if (draft.slug.trim().toLowerCase() !== normalizedSlug) continue;
      nextDrafts[key] = {
        ...draft,
        slug: normalizedSlug,
        date: currentForm.date,
        pinned: currentForm.pinned,
        accessMode: currentForm.accessMode,
        accessGroup: currentForm.accessGroup,
      };
    }

    nextDrafts[getDraftKey(normalizedSlug, currentForm.locale)] = nextDraft;
    persistDrafts(nextDrafts);

    if (!options?.silent) {
      toast.success(t('blog.savedDraft', { slug: normalizedSlug, locale: currentForm.locale }));
    }
    return true;
  }

  function clearDraftsForSlug(slug: string, locales?: BlogLocale[]) {
    const normalizedSlug = slug.trim().toLowerCase();
    if (!normalizedSlug) return;

    const nextDrafts = { ...drafts };
    for (const [key, draft] of Object.entries(nextDrafts)) {
      if (draft.slug.trim().toLowerCase() !== normalizedSlug) continue;
      if (locales && !locales.includes(draft.locale)) continue;
      delete nextDrafts[key];
    }
    persistDrafts(nextDrafts);
  }

  async function loadVariant(slug: string, locale: BlogLocale) {
    const normalizedSlug = slug.trim().toLowerCase();
    const draftKey = getDraftKey(normalizedSlug, locale);
    const localDraft = drafts[draftKey];
    if (localDraft) {
      setSelectedKey(`${normalizedSlug}:${locale}`);
      setForm(localDraft);
      return;
    }

    try {
      const data = await adminRequest<BlogVariantData>(
        `/api/control/blog-variant?slug=${encodeURIComponent(normalizedSlug)}&locale=${encodeURIComponent(locale)}`,
      );
      const remoteForm: BlogFormState = {
        slug: data.slug,
        locale: data.locale,
        title: data.title,
        excerpt: data.excerpt,
        date: data.date,
        tags: data.tags.join(', '),
        pinned: data.pinned,
        accessMode: data.accessMode,
        accessGroup: data.accessGroup,
        originLocale: data.originLocale,
        content: data.content,
      };
      setSelectedKey(`${data.slug}:${data.locale}`);
      setForm(remoteForm);
      setSavedForm(remoteForm);
      setRevisions((current) => {
        const hasEdits = Object.values(drafts).some((draft) => draft.slug === data.slug);
        return hasEdits && current[data.slug] ? current : { ...current, [data.slug]: data };
      });
    } catch (caught) {
      if (isAdminApiError(caught) && caught.status === 404) {
        const fallback =
          localDraft ?? buildEmptyVariantForm({ ...form, slug: normalizedSlug }, locale);
        setSelectedKey(`${normalizedSlug}:${locale}`);
        setForm(fallback);
        return;
      }
      if (isAdminApiError(caught) && caught.status === 401) {
        router.push('/login');
        return;
      }
      toast.error(isAdminApiError(caught) ? caught.message : t('blog.variantLoadError'));
    }
  }

  async function handleLocaleSelect(locale: BlogLocale) {
    if (locale === form.locale) return;

    if (dirty && hasMeaningfulFormContent(form) && form.slug.trim()) {
      saveDraft(form, { silent: true });
    }

    if (!form.slug.trim()) {
      setForm((current) => ({ ...current, locale }));
      return;
    }

    await loadVariant(form.slug, locale);
  }

  async function handleSelectArchiveItem(item: BlogIndexItem, locale: BlogLocale) {
    if (dirty && hasMeaningfulFormContent(form) && form.slug.trim()) {
      saveDraft(form, { silent: true });
    }
    await loadVariant(item.slug, locale);
  }

  async function writeArticle(path: string, body: unknown) {
    const request = JSON.stringify({ path, body });
    if (pendingWrite.current?.request !== request) {
      pendingWrite.current = { request, key: crypto.randomUUID() };
    }
    const entry = pendingWrite.current;
    const saved = await adminRequest<ApiPost>(path, {
      method: 'POST',
      csrfToken,
      headers: { 'Idempotency-Key': entry.key },
      body,
    });
    pendingWrite.current = null;
    return saved;
  }

  async function handleSaveDraft() {
    const slug = form.slug.trim().toLowerCase();
    if (!slug) {
      toast.error(t('blog.slugRequired'));
      return;
    }
    setSavingDraft(true);
    try {
      const otherVariants = Object.values(drafts).filter(
        (draft) => draft.slug === slug && draft.locale !== form.locale,
      );
      const identity = selectedKey ? revisions[selectedKey.split(':')[0]] : undefined;
      const saved = await writeArticle('/api/control/blog-draft', {
        id: identity?.id,
        revision: identity?.revision,
        slug,
        date: form.date,
        tags: form.tags
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
        pinned: form.pinned,
        accessMode: form.accessMode,
        accessGroup: form.accessMode === 'totp' ? form.accessGroup : undefined,
        variants: [...otherVariants, form].map((draft) => ({
          locale: draft.locale,
          title: draft.title,
          excerpt: draft.excerpt,
          originLocale: optionalBlogLocale(draft.originLocale),
          content: draft.content,
        })),
      } satisfies BlogDraftInput);
      setRevisions((current) => ({ ...current, [slug]: saved }));
      clearDraftsForSlug(slug);
      setSelectedKey(`${slug}:${form.locale}`);
      setSavedForm(form);
      toast.success(t('blog.savedDraft', { slug, locale: form.locale }));
      await loadIndex();
    } catch (error) {
      notifyError(error, t('blog.loadError'));
    } finally {
      setSavingDraft(false);
    }
  }

  async function changePublication(action: 'publish' | 'unpublish') {
    const slug = form.slug.trim().toLowerCase();
    const identity = revisions[slug];
    if (!identity || !canPublish || (action === 'publish' && (dirty || draftCount > 0))) return;
    const setPending = action === 'publish' ? setPublishing : setWithdrawing;
    setPending(true);
    try {
      const updated = await writeArticle('/api/control/blog-' + action, {
        id: identity.id,
        revision: identity.revision,
      });
      setRevisions((current) => ({ ...current, [slug]: updated }));
      toast.success(t(action === 'publish' ? 'blog.published' : 'blog.withdrawn'));
      await loadIndex();
    } catch (error) {
      notifyError(error, t('blog.batchPublishError'));
    } finally {
      setPending(false);
    }
  }

  const documentKey = selectedKey || `new:${form.locale}`;
  const activeRevision = selectedKey ? revisions[selectedKey.split(':')[0]] : undefined;
  const busy = savingDraft || publishing || withdrawing;
  const editorPanelProps = {
    form,
    localeStates,
    onChange: updateField,
    publishing,
    withdrawing,
    busy,
    savingDraft,
    draftCount,
    canPublish,
    hasSavedRevision: Boolean(activeRevision && !dirty && draftCount === 0),
    isPublished: activeRevision?.publishedRevision != null,
    onSaveDraft: () => void handleSaveDraft(),
    onUnpublish: () => void changePublication('unpublish'),
    onSelectLocale: (locale: BlogLocale) => void handleLocaleSelect(locale),
    onPublish: () => void changePublication('publish'),
  };

  return (
    <PageFrame size="full" className="gap-5 px-4 py-5 sm:px-6 lg:px-8">
      <PageHeader
        eyebrow={form.slug || t('blog.new')}
        title={t('blog.title')}
        description={t('blog.description')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-10 lg:hidden"
              onClick={() => setArchiveOpen(true)}
            >
              <PanelLeft />
              {t('blog.archive')}
            </Button>
            <Button
              type="button"
              variant={panelMode === 'edit' ? 'secondary' : 'outline'}
              size="sm"
              className="min-h-10"
              onClick={() => setPanelMode('edit')}
            >
              {t('common.write')}
            </Button>
            <Button
              type="button"
              variant={panelMode === 'preview' ? 'secondary' : 'outline'}
              size="sm"
              className="min-h-10"
              onClick={() => setPanelMode('preview')}
            >
              {t('common.preview')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-10 xl:hidden"
              onClick={() => setInspectorOpen(true)}
            >
              <PanelRight />
              {t('blog.settings')}
            </Button>
          </div>
        }
      />
      {editorError ? (
        <div
          className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning-foreground"
          role="alert"
        >
          {t('blog.editorParseError')}
        </div>
      ) : null}
      <div className="grid min-h-[calc(100svh-13rem)] grid-cols-1 gap-5 lg:grid-cols-[14rem_minmax(0,1fr)] xl:grid-cols-[15rem_minmax(0,1fr)_21rem]">
        <aside className="hidden min-h-0 lg:block">
          <BlogArchivePanel
            loading={loadingIndex}
            items={items}
            selectedKey={selectedKey}
            onSelect={(item, locale) => void handleSelectArchiveItem(item, locale)}
            onCreate={resetForm}
          />
        </aside>
        <section className="min-h-0">
          {panelMode === 'edit' ? (
            <BlogWritingPanel
              form={form}
              documentKey={documentKey}
              onChange={updateField}
              onEditorError={setEditorError}
            />
          ) : (
            <BlogPreviewPanel content={form.content} locale={form.locale} />
          )}
        </section>
        <aside className="hidden min-h-0 xl:block">
          <BlogEditorPanel {...editorPanelProps} />
        </aside>
      </div>
      <DetailSheet
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        title={t('blog.archive')}
        description={t('blog.archiveSelect')}
      >
        <BlogArchivePanel
          loading={loadingIndex}
          items={items}
          selectedKey={selectedKey}
          onSelect={(item, locale) => {
            setArchiveOpen(false);
            void handleSelectArchiveItem(item, locale);
          }}
          onCreate={() => {
            setArchiveOpen(false);
            resetForm();
          }}
        />
      </DetailSheet>
      <DetailSheet
        open={inspectorOpen}
        onOpenChange={setInspectorOpen}
        title={t('blog.settings')}
        description={t('blog.inspectorDescription')}
      >
        <BlogEditorPanel {...editorPanelProps} />
      </DetailSheet>
    </PageFrame>
  );
}
