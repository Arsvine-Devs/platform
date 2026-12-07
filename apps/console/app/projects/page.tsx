import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ArrowUpRight } from 'lucide-react';
import { siteConfig } from '@arsvine/site-config';
import AdminShell from '@/components/admin/admin-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { deploymentStatus, environmentName } from '@/components/projects/labels';
import styles from '@/components/projects/operations.module.css';
import { getSessionFromCookieStore } from '@/lib/auth';
import { listWebDeployments, listWebProjects, type WebEnvironment } from '@/lib/web-ops';

export const dynamic = 'force-dynamic';

const recentTime = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});

export default async function ProjectsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const session = await getSessionFromCookieStore();
  if (!session) redirect('/auth/start?returnTo=/projects');
  if (session.role !== 'owner') redirect('/library');
  const [projects, deployments] = await Promise.all([
    listWebProjects().catch(() => null),
    listWebDeployments().catch(() => null),
  ]);

  const rows = (projects ?? []).map((project) => {
    const target = project.production ?? project.preview;
    const environment: WebEnvironment = project.production ? 'production' : 'preview';
    return {
      project,
      target,
      environment,
      release: deployments?.find(({ id }) => id === target?.activeDeploymentId),
      latest: deployments?.find(
        ({ project: id, environment: slot }) => id === project.id && slot === environment,
      ),
    };
  });
  const search = (await searchParams).q;
  const filter = typeof search === 'string' ? search.trim() : '';
  const visibleRows = filter
    ? rows.filter(({ project, target }) =>
        [project.id, project.repository, target?.hostname].some((text) =>
          text?.toLowerCase().includes(filter.toLowerCase()),
        ),
      )
    : rows;
  return (
    <AdminShell csrfToken={session.csrf} email={session.email} role={session.role}>
      <div className={styles.page}>
        <header className={styles.header}>
          <h1 className={styles.title}>站点项目</h1>
          <div className={styles.actions}>
            <Button variant="outline" render={<a href={siteConfig.status.origin} />}>
              公开状态页 <ArrowUpRight aria-hidden="true" />
            </Button>
          </div>
        </header>

        {!projects && <p role="status">部署服务暂时不可用。</p>}
        {projects?.length === 0 && <p>还没有登记站点。登记后即可查看部署和运行状态。</p>}
        {rows.length > 0 && (
          <form
            className={styles.actions}
            role="search"
            aria-label="搜索站点项目"
            action="/projects"
          >
            <Input
              type="search"
              name="q"
              aria-label="项目名称、仓库或域名"
              placeholder="搜索项目…"
              defaultValue={filter}
              className="max-w-md"
            />
            <Button type="submit" variant="outline">
              搜索
            </Button>
            {filter && (
              <Button variant="ghost" render={<Link href="/projects" />}>
                清除
              </Button>
            )}
          </form>
        )}
        {filter && rows.length > 0 && visibleRows.length === 0 && (
          <p role="status">没有匹配的项目。</p>
        )}
        {visibleRows.length > 0 && (
          <div
            className={`${styles.tableRegion} ${styles.projectsTable}`}
            role="region"
            aria-label="项目状态"
            tabIndex={0}
          >
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">项目</th>
                  <th scope="col">运行中的提交</th>
                  <th scope="col">最近部署（UTC）</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map(({ project, target, environment, release, latest }) => (
                  <tr key={project.id}>
                    <th scope="row">
                      <Link className={styles.projectName} href={'/projects/' + project.id}>
                        {project.id}
                      </Link>
                      <span className={styles.tableSecondary}>
                        {target?.hostname ?? environmentName[environment]}
                      </span>
                    </th>
                    <td>{release ? <code>{release.commit.slice(0, 8)}</code> : '—'}</td>
                    <td>
                      {latest ? (
                        <>
                          <span className={styles.status} data-state={latest.status}>
                            {deploymentStatus[latest.status]}
                          </span>
                          <time className={styles.tableSecondary} dateTime={latest.updatedAt}>
                            {recentTime.format(new Date(latest.updatedAt))}
                          </time>
                        </>
                      ) : deployments ? (
                        '尚未部署'
                      ) : (
                        '暂不可用'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {visibleRows.length > 0 && (
          <ul className={styles.projectCards} aria-label="项目状态">
            {visibleRows.map(({ project, target, release, latest }) => (
              <li className={styles.card} key={project.id}>
                <div>
                  <Link className={styles.projectName} href={'/projects/' + project.id}>
                    {project.id}
                  </Link>
                  <span className={styles.tableSecondary}>{target?.hostname}</span>
                </div>
                <dl className={styles.details}>
                  <div>
                    <dt>运行中的提交</dt>
                    <dd>{release ? <code>{release.commit.slice(0, 8)}</code> : '—'}</dd>
                  </div>
                  <div>
                    <dt>最近部署</dt>
                    <dd>
                      {latest
                        ? deploymentStatus[latest.status]
                        : deployments
                          ? '尚未部署'
                          : '暂不可用'}
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        )}
      </div>
    </AdminShell>
  );
}
