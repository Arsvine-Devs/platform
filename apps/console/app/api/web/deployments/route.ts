import { NextResponse, type NextRequest } from 'next/server';
import { siteConfig } from '@arsvine/site-config';
import { getSessionFromRequest, verifyCsrf } from '@/lib/auth';
import { enforceRateLimit } from '@/lib/rate-limit';
import { requestDeployment, WebOpsError } from '@/lib/web-ops';

export const runtime = 'nodejs';

function result(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request: NextRequest) {
  const session = await getSessionFromRequest(request);
  if (!session) return result({ error: '请登录后再部署。' }, 401);
  if (
    session.role !== 'owner' ||
    request.headers.get('origin') !== siteConfig.console.origin ||
    !verifyCsrf(request, session)
  ) {
    return result({ error: '当前会话无法发起部署。' }, 403);
  }

  const rate = await enforceRateLimit(`deployment:${session.userId}`, 10, 60_000);
  if (!rate.ok) return result({ error: '部署请求过于频繁，请稍后再试。' }, 429);

  const payload = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const { project, environment, runId, commit } = payload ?? {};
  if (
    typeof project !== 'string' ||
    !/^[a-z][a-z0-9-]{0,23}$/.test(project) ||
    (environment !== 'production' && environment !== 'preview') ||
    typeof runId !== 'number' ||
    !Number.isSafeInteger(runId) ||
    runId < 1 ||
    typeof commit !== 'string' ||
    !/^[0-9a-f]{40}$/.test(commit)
  ) {
    return result({ error: '请选择有效的构建和部署环境。' }, 400);
  }

  try {
    const deployment = await requestDeployment({
      project,
      environment,
      runId,
      commit,
      actor: session.userId,
    });
    return result({ deployment }, 202);
  } catch (error) {
    const status =
      error instanceof WebOpsError && [400, 404, 409, 422].includes(error.status)
        ? error.status
        : 503;
    return result(
      {
        error: status === 503 ? '部署服务暂时不可用。' : '无法部署此构建。',
      },
      status,
    );
  }
}
