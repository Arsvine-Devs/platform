import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ArrowUpRight } from 'lucide-react';
import { siteConfig } from '@arsvine/site-config';
import AdminShell from '@/components/admin/admin-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  applicationState,
  deploymentStatus,
  environmentName,
  publicEntryState,
} from '@/components/projects/labels';
import styles from '@/components/projects/operations.module.css';
import { getSessionFromCookieStore } from '@/lib/auth';
import {
  grafanaUrl,
  listWebDeployments,
  listWebProjects,
  observeWebInfrastructure,
  observeWebProject,
  type WebEnvironment,
} from '@/lib/web-ops';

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
  const [projects, deployments, infrastructure] = await Promise.all([
    listWebProjects().catch(() => null),
    listWebDeployments().catch(() => null),
    observeWebInfrastructure().catch(() => null),
  ]);

  const rows = await Promise.all(
    (projects ?? []).map(async (project) => {
      const target = project.production ?? project.preview;
      const environment: WebEnvironment = project.production ? 'production' : 'preview';
      const observation = await observeWebProject(project.id).catch(() => null);
      return {
        project,
        target,
        environment,
        runtime: observation?.environments.find((entry) => entry.environment === environment),
        release: deployments?.find(({ id }) => id === target?.activeDeploymentId),
        latest: deployments?.find(
          ({ project: id, environment: slot }) => id === project.id && slot === environment,
        ),
      };
    }),
  );
  const metricsLink = grafanaUrl();
  const search = (await searchParams).q;
  const filter = typeof search === 'string' ? search.trim() : '';
  const visibleRows = filter
    ? rows.filter(({ project, target }) =>
        [project.id, project.repository, target?.hostname].some((text) =>
          text?.toLowerCase().includes(filter.toLowerCase()),
        ),
      )
    : rows;
  const host = infrastructure?.host;
  const needsAttention = rows.filter(
    ({ runtime }) =>
      runtime?.origin?.state === 'not_ready' || runtime?.publicProbe?.state === 'http_error',
  );

  return (
    <AdminShell csrfToken={session.csrf} email={session.email} role={session.role}>
      <div className={styles.page}>
        <header className={styles.header}>
          <h1 className={styles.title}>站点项目</h1>
          <div className={styles.actions}>
            <Button variant="outline" render={<a href={siteConfig.status.origin} />}>
              公开状态页 <ArrowUpRight aria-hidden="true" />
            </Button>
            {metricsLink && (
              <Button variant="outline" render={<a href={metricsLink} />}>
                Grafana <ArrowUpRight aria-hidden="true" />
              </Button>
            )}
          </div>
        </header>

        {!projects && <p role="status">部署服务暂时不可用。</p>}
        {needsAttention.length > 0 && (
          <aside className={styles.notice}>
            <strong>需要处理的站点</strong>
            <ul>
              {needsAttention.map(({ project }) => (
                <li key={project.id}>
                  <Link href={'/projects/' + project.id}>{project.id}</Link>
                </li>
              ))}
            </ul>
          </aside>
        )}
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
                  <th scope="col">公网入口</th>
                  <th scope="col">应用状态</th>
                  <th scope="col">运行中的提交</th>
                  <th scope="col">最近部署（UTC）</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map(({ project, target, environment, runtime, release, latest }) => (
                  <tr key={project.id}>
                    <th scope="row">
                      <Link className={styles.projectName} href={'/projects/' + project.id}>
                        {project.id}
                      </Link>
                      <span className={styles.tableSecondary}>
                        {target?.hostname ?? environmentName[environment]}
                      </span>
                    </th>
                    <td>
                      {runtime?.publicProbe?.state === 'reachable' ? (
                        <span className={styles.status} data-state="ready">
                          {publicEntryState(runtime.publicProbe)}
                        </span>
                      ) : (
                        publicEntryState(runtime?.publicProbe)
                      )}
                    </td>
                    <td>
                      {runtime?.origin?.state === 'ready' ? (
                        <span className={styles.status} data-state="ready">
                          {applicationState(runtime.origin)}
                        </span>
                      ) : runtime?.origin?.state === 'not_ready' ? (
                        <span className={styles.status} data-state="failed">
                          {applicationState(runtime.origin)}
                        </span>
                      ) : (
                        applicationState(runtime?.origin)
                      )}
                    </td>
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
            {visibleRows.map(({ project, target, runtime, release, latest }) => (
              <li className={styles.card} key={project.id}>
                <div>
                  <Link className={styles.projectName} href={'/projects/' + project.id}>
                    {project.id}
                  </Link>
                  <span className={styles.tableSecondary}>{target?.hostname}</span>
                </div>
                <dl className={styles.details}>
                  <div>
                    <dt>公网入口</dt>
                    <dd>{publicEntryState(runtime?.publicProbe)}</dd>
                  </div>
                  <div>
                    <dt>应用状态</dt>
                    <dd>{applicationState(runtime?.origin)}</dd>
                  </div>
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

        <section className={styles.section} aria-labelledby="host-heading">
          <h2 id="host-heading">基础设施</h2>
          {infrastructure ? (
            <dl className={styles.hostGrid}>
              <div>
                <dt>CPU</dt>
                <dd>{host?.cpuPercent == null ? '—' : host.cpuPercent.toFixed(1) + '%'}</dd>
              </div>
              <div>
                <dt>内存</dt>
                <dd>
                  {host?.memoryUsedBytes == null
                    ? '—'
                    : `已用 ${Math.round(host.memoryUsedBytes / 1048576)} MiB`}
                </dd>
              </div>
              <div>
                <dt>系统盘</dt>
                <dd>
                  {host?.rootUsedBytes == null
                    ? '—'
                    : `已用 ${(host.rootUsedBytes / 1073741824).toFixed(1)} GiB`}
                </dd>
              </div>
              <div>
                <dt>Tunnel 连接数</dt>
                <dd>
                  {infrastructure.tunnel.connections ??
                    (infrastructure.tunnel.state === 'not_configured' ? '未配置' : '暂无数据')}
                </dd>
              </div>
            </dl>
          ) : (
            <p role="status">基础设施指标暂不可用。</p>
          )}
        </section>
      </div>
    </AdminShell>
  );
}
