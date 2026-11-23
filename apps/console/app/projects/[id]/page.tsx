import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import AdminShell from '@/components/admin/admin-shell';
import { DeployRelease } from '@/components/projects/deploy-release';
import {
  applicationState,
  deploymentStatus,
  environmentName,
  processState,
  publicEntryState,
  runtimeName,
} from '@/components/projects/labels';
import styles from '@/components/projects/operations.module.css';
import { getSessionFromCookieStore } from '@/lib/auth';
import {
  listWebBuilds,
  grafanaUrl,
  listWebDeployments,
  listWebProjects,
  observeWebProject,
  type WebEnvironment,
} from '@/lib/web-ops';

export const dynamic = 'force-dynamic';

const formatTime = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});

function displayTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : formatTime.format(date);
}

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ environment?: string; view?: string }>;
}) {
  const { id } = await params;
  const session = await getSessionFromCookieStore();
  if (!session) redirect(`/auth/start?returnTo=${encodeURIComponent(`/projects/${id}`)}`);
  if (session.role !== 'owner') redirect('/library');

  const projects = await listWebProjects().catch(() => null);
  const project = projects?.find((entry) => entry.id === id);
  if (!project && projects) notFound();
  if (!project) {
    return (
      <AdminShell csrfToken={session.csrf} email={session.email} role={session.role}>
        <div className={styles.page}>
          <Link href="/projects">站点项目</Link>
          <p role="status">部署服务暂时不可用。</p>
        </div>
      </AdminShell>
    );
  }

  const { environment: requested, view } = await searchParams;
  const section =
    view === 'deployments' || view === 'logs' || view === 'access' ? view : 'overview';
  const readOnly = !project.production;
  const environment: WebEnvironment =
    readOnly || (requested === 'preview' && project.preview) ? 'preview' : 'production';
  const target = environment === 'preview' ? project.preview : project.production;
  if (!target) notFound();
  const [builds, deployments, observation] = await Promise.all([
    !readOnly && section === 'deployments'
      ? listWebBuilds(id, environment).catch(() => null)
      : Promise.resolve(null),
    listWebDeployments(id, environment).catch(() => null),
    section === 'deployments' ? Promise.resolve(null) : observeWebProject(id).catch(() => null),
  ]);
  const runtime = observation?.environments.find((entry) => entry.environment === environment);
  const traffic = runtime?.traffic;
  const requests = traffic?.requests;
  const errors = traffic?.errors5xx;
  const trafficWindow = traffic ? Math.round(traffic.windowSeconds / 60) : null;
  const origin = runtime?.origin;
  const publicProbe = runtime?.publicProbe;
  const metricsLink = grafanaUrl();
  const running =
    deployments?.some(({ status }) => status === 'queued' || status === 'deploying') ?? false;
  const current = deployments?.find(({ id }) => id === target.activeDeploymentId);
  const productionPath = `/projects/${project.id}`;
  function sectionHref(targetEnvironment: WebEnvironment, targetSection: string) {
    const query = new URLSearchParams();
    if (targetEnvironment === 'preview') query.set('environment', 'preview');
    if (targetSection !== 'overview') query.set('view', targetSection);
    return productionPath + (query.size ? `?${query}` : '');
  }

  return (
    <AdminShell csrfToken={session.csrf} email={session.email} role={session.role}>
      <div className={styles.page}>
        <header className={styles.header}>
          <div>
            <Link className={styles.actionLink} href="/projects">
              站点项目
            </Link>
            <h1 className={styles.title}>{project.id}</h1>
            <a className={styles.subtle} href={`https://github.com/${project.repository}`}>
              {project.repository}
            </a>
          </div>
          <a className={styles.actionLink} href={`https://${target.hostname}`}>
            访问 {target.hostname}
          </a>
        </header>

        <nav className={styles.nav} aria-label="部署环境">
          {project.production && (
            <Link
              href={sectionHref('production', section)}
              aria-current={environment === 'production' ? 'page' : undefined}
            >
              {environmentName.production}
            </Link>
          )}
          {project.preview && (
            <Link
              href={sectionHref('preview', section)}
              aria-current={environment === 'preview' ? 'page' : undefined}
            >
              {environmentName.preview}
            </Link>
          )}
        </nav>

        <nav className={styles.sectionNav} aria-label="项目页面">
          {[
            ['overview', '概览'],
            ['deployments', '部署'],
            ['logs', '请求日志'],
            ['access', '访问与配置'],
          ].map(([key, label]) => (
            <Link
              key={key}
              href={sectionHref(environment, key)}
              aria-current={section === key ? 'page' : undefined}
            >
              {label}
            </Link>
          ))}
        </nav>

        {section === 'overview' && (
          <>
            <div className={styles.grid}>
              <div className={styles.card}>
                <span className={styles.subtle}>当前版本</span>
                <strong className={styles.mono}>{current?.commit.slice(0, 12) ?? '—'}</strong>
              </div>
              <div className={styles.card}>
                <span className={styles.subtle}>应用状态</span>
                <strong>{applicationState(origin)}</strong>
              </div>
              <div className={styles.card}>
                <span className={styles.subtle}>公网入口</span>
                <strong>{publicEntryState(publicProbe)}</strong>
              </div>
              <div className={styles.card}>
                <span className={styles.subtle}>源站请求数</span>
                <strong>
                  {requests ?? (traffic?.state === 'no_samples' ? '暂无样本' : '暂不可用')}
                </strong>
                {trafficWindow !== null && <small>最近 {trafficWindow} 分钟</small>}
              </div>
              <div className={styles.card}>
                <span className={styles.subtle}>源站延迟（P95）</span>
                <strong>
                  {traffic?.p95Milliseconds == null
                    ? '暂无样本'
                    : `${Math.round(traffic.p95Milliseconds)} ms`}
                </strong>
              </div>
              <div className={styles.card}>
                <span className={styles.subtle}>源站 5xx 请求数</span>
                <strong>
                  {errors ?? (traffic?.state === 'no_samples' ? '暂无样本' : '暂不可用')}
                </strong>
              </div>
            </div>

            {metricsLink && (
              <p>
                <a className={styles.actionLink} href={metricsLink}>
                  打开 Grafana
                </a>
              </p>
            )}
          </>
        )}

        {section === 'deployments' && (
          <section className={styles.section} aria-labelledby="deploy-heading">
            <h2 id="deploy-heading">部署</h2>
            {builds ? (
              <DeployRelease
                key={environment}
                project={project.id}
                environment={environment}
                hostname={target.hostname}
                builds={builds}
                repository={project.repository}
                liveCommit={current?.commit}
                csrf={session.csrf}
                running={running}
              />
            ) : !readOnly ? (
              <p role="status">暂时无法获取构建记录。</p>
            ) : null}
            {deployments?.length ? (
              <div className={styles.tableRegion} role="region" aria-label="部署记录" tabIndex={0}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th scope="col">状态</th>
                      <th scope="col">提交</th>
                      <th scope="col">更新时间（UTC）</th>
                      <th scope="col">详情</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deployments.map((deployment) => (
                      <tr key={deployment.id}>
                        <td>
                          <span className={styles.status} data-state={deployment.status}>
                            {deploymentStatus[deployment.status]}
                          </span>
                        </td>
                        <td>{deployment.commit.slice(0, 8)}</td>
                        <td>
                          <time dateTime={deployment.updatedAt}>
                            {displayTime(deployment.updatedAt)}
                          </time>
                        </td>
                        <td>
                          {deployment.runId === null ? (
                            <span>本地部署</span>
                          ) : (
                            <a
                              href={`https://github.com/${project.repository}/actions/runs/${deployment.runId}`}
                            >
                              构建 #{deployment.runId}
                            </a>
                          )}
                          {deployment.error && (
                            <details className={styles.subtle}>
                              <summary className="cursor-pointer">查看原始诊断</summary>
                              <p>{deployment.error}</p>
                            </details>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className={styles.subtle}>
                {deployments ? '暂无部署记录。' : '暂时无法获取部署记录。'}
              </p>
            )}
          </section>
        )}

        {section === 'logs' && (
          <section className={styles.section} aria-labelledby="logs-heading">
            <h2 id="logs-heading">请求日志样本</h2>
            {runtime?.ingress?.entries.length ? (
              <div
                className={styles.tableRegion}
                role="region"
                aria-label="最近的源站请求"
                tabIndex={0}
              >
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th scope="col">时间（UTC）</th>
                      <th scope="col">路径</th>
                      <th scope="col">状态码</th>
                      <th scope="col">耗时</th>
                      <th scope="col">请求 ID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {runtime.ingress.entries.map((entry) => (
                      <tr key={`${entry.at}-${entry.requestId ?? entry.cfRay}-${entry.path}`}>
                        <td>
                          <time dateTime={entry.at}>{displayTime(entry.at)}</time>
                        </td>
                        <td>{entry.path ?? '—'}</td>
                        <td>{entry.status}</td>
                        <td>{entry.durationMs} ms</td>
                        <td className={styles.mono}>{entry.cfRay ?? entry.requestId ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className={styles.subtle}>
                {runtime?.ingress?.state === 'available'
                  ? '当前统计时段内没有源站请求。'
                  : '请求日志暂不可用。'}
              </p>
            )}
          </section>
        )}

        {section === 'access' && (
          <section className={styles.section} aria-labelledby="config-heading">
            <h2 id="config-heading">访问与配置</h2>
            <dl className={styles.grid}>
              <div className={styles.card}>
                <dt>域名</dt>
                <dd>{target.hostname}</dd>
              </div>
              <div className={styles.card}>
                <dt>运行方式</dt>
                <dd>{runtimeName[project.runtime]}</dd>
              </div>
              <div className={styles.card}>
                <dt>生产分支</dt>
                <dd className={styles.mono}>{project.productionRef}</dd>
              </div>
              {runtime?.service && (
                <div className={styles.card}>
                  <dt>进程</dt>
                  <dd>
                    {processState(runtime.service.activeState)} · 重启{' '}
                    {runtime.service.restarts ?? '—'} 次
                  </dd>
                  {runtime.service.memoryBytes !== null && (
                    <dd>内存占用 {Math.round(runtime.service.memoryBytes / 1048576)} MiB</dd>
                  )}
                </div>
              )}
            </dl>
            <Link className={styles.actionLink} href="/library">
              管理已发布内容
            </Link>
          </section>
        )}
      </div>
    </AdminShell>
  );
}
