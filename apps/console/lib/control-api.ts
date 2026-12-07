import { NextResponse, type NextRequest } from 'next/server';
import { internalServiceUrl } from '@arsvine/site-config';
import { getSessionFromRequest, verifyCsrf, type AuthenticatedSession } from './auth';

type ControlApiSuccess = {
  session: AuthenticatedSession;
  data: unknown;
  status: number;
};

type ControlApiFailure = { response: NextResponse; session?: AuthenticatedSession };

export type ControlApiResult = ControlApiSuccess | ControlApiFailure;

const requestSessions = new WeakMap<NextRequest, ReturnType<typeof getSessionFromRequest>>();

const contentErrorMessages = new Map([
  ['AUTH_REQUIRED', '请先登录。'],
  ['AUTH_INVALID', '登录已失效，请重新登录。'],
  ['INSUFFICIENT_SCOPE', '当前账号没有执行此操作的权限。'],
  ['NOT_FOUND', '找不到这项内容。'],
  ['REVISION_CONFLICT', '内容已被更新，请重新加载后再操作。'],
  ['PRECONDITION_REQUIRED', '缺少当前版本，请重新加载后再操作。'],
  ['IDEMPOTENCY_KEY_REQUIRED', '缺少有效的操作标识，请刷新页面后重试。'],
  ['IDEMPOTENCY_CONFLICT', '同一次操作提交了不同的数据，请刷新页面后重试。'],
  ['RESOURCE_CONFLICT', '当前状态有冲突，请检查相关内容后重试。'],
  ['VALIDATION_FAILED', '请求数据无效，请检查填写的内容。'],
  ['UPLOAD_BUSY', '上传服务繁忙，请稍后再试。'],
  ['NOT_READY', '内容服务暂时不可用。'],
]);

function failure(status: number, message: string, code?: string) {
  return NextResponse.json(
    { ok: false, error: { ...(code ? { code } : {}), message } },
    { status, headers: { 'Cache-Control': 'private, no-store' } },
  );
}

export async function callControlApi(
  request: NextRequest,
  path: string,
  options: {
    method?: string;
    body?: unknown;
    upload?: boolean;
    requireCsrf?: boolean;
    headers?: HeadersInit;
  } = {},
): Promise<ControlApiResult> {
  let session;
  try {
    let sessionRead = requestSessions.get(request);
    if (!sessionRead) {
      sessionRead = getSessionFromRequest(request);
      requestSessions.set(request, sessionRead);
    }
    session = await sessionRead;
  } catch {
    return {
      response: failure(503, '登录服务暂时不可用。', 'AUTH_UNAVAILABLE'),
    };
  }
  if (!session) return { response: failure(401, '请先登录。') };

  if (options.requireCsrf && !verifyCsrf(request, session)) {
    return { response: failure(403, '请求验证失败，请刷新页面后重试。', 'CSRF_INVALID'), session };
  }

  if (
    session.authSource !== 'oidc' ||
    !('accessToken' in session) ||
    typeof session.accessToken !== 'string'
  ) {
    return {
      response: failure(503, '无法建立内容管理会话，请重新登录。', 'CONTROL_API_UNAVAILABLE'),
      session,
    };
  }

  let url: URL;
  try {
    url = new URL(path, internalServiceUrl('content'));
  } catch {
    return {
      response: failure(503, '内容管理服务尚未配置。', 'CONTROL_API_UNAVAILABLE'),
      session,
    };
  }

  let response: Response;
  try {
    const headers = new Headers(options.headers);
    headers.set('Accept', 'application/json');
    headers.set('Authorization', `Bearer ${session.accessToken}`);
    if (options.body !== undefined) headers.set('Content-Type', 'application/json');
    if (options.upload) {
      for (const name of ['content-type', 'x-filename']) {
        const value = request.headers.get(name);
        if (value) headers.set(name, value);
      }
    }
    for (const name of ['if-match', 'idempotency-key']) {
      const value = request.headers.get(name);
      if (value && !headers.has(name)) headers.set(name, value);
    }
    const init: RequestInit & { duplex?: 'half' } = {
      method: options.method ?? 'GET',
      headers,
      ...(options.upload
        ? { body: request.body, duplex: 'half' as const }
        : { body: options.body === undefined ? undefined : JSON.stringify(options.body) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(options.upload ? 120000 : 10000),
    };
    response = await fetch(url, init);
  } catch (error) {
    console.error('[control-api] request failed:', error);
    return {
      response: failure(503, '内容管理服务暂时不可用。', 'CONTROL_API_UNAVAILABLE'),
      session,
    };
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const { status } = response;
    const code =
      typeof payload?.code === 'string'
        ? payload.code
        : typeof payload?.error?.code === 'string'
          ? payload.error.code
          : undefined;
    const message =
      status === 413
        ? '上传文件不能超过 32 MiB。'
        : status === 415
          ? '文件格式不受支持，或与实际内容不符。'
          : ((code ? contentErrorMessages.get(code) : undefined) ??
            `内容请求失败（HTTP ${status}）。`);
    return { response: failure(status, message, code), session };
  }

  return { session, data: payload, status: response.status };
}

export function controlSuccess(result: ControlApiSuccess, data: unknown, status = result.status) {
  return NextResponse.json(
    { ok: true, data },
    {
      status,
      headers: {
        'Cache-Control': 'private, no-store',
      },
    },
  );
}

export function isControlApiSuccess(result: ControlApiResult): result is ControlApiSuccess {
  return 'data' in result;
}
