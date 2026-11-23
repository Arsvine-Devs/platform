'use client';

import dynamic from 'next/dynamic';
import type { MdxEditorClientProps } from './mdx-editor-client';
import { t } from '@/components/i18n/messages';

const ClientEditor = dynamic(() => import('./mdx-editor-client'), {
  ssr: false,
  loading: () => <EditorLoading />,
});

function EditorLoading() {
  return (
    <div
      className="min-h-96 animate-pulse rounded-xl bg-muted/40 motion-reduce:animate-none"
      aria-label={t('blog.editorLoading')}
    />
  );
}

export default function MdxEditor(props: MdxEditorClientProps) {
  return <ClientEditor {...props} />;
}
