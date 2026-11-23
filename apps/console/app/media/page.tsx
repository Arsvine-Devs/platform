import { redirect } from 'next/navigation';
import AdminShell from '@/components/admin/admin-shell';
import MediaWorkspace from '@/components/media/media-workspace';
import { getSessionFromCookieStore } from '@/lib/auth';

export default async function MediaPage() {
  const session = await getSessionFromCookieStore();
  if (!session) redirect('/auth/start?returnTo=/media');

  return (
    <AdminShell csrfToken={session.csrf} email={session.email} role={session.role}>
      <MediaWorkspace csrfToken={session.csrf} canPublish={session.role === 'owner'} />
    </AdminShell>
  );
}
