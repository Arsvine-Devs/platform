import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { getSessionFromRequestMock, verifyCsrfMock } = vi.hoisted(() => ({
  getSessionFromRequestMock: vi.fn(),
  verifyCsrfMock: vi.fn(),
}));

vi.mock('./auth', () => ({
  getSessionFromRequest: getSessionFromRequestMock,
  verifyCsrf: verifyCsrfMock,
}));

import { callControlApi, isControlApiSuccess } from './control-api';

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  getSessionFromRequestMock.mockResolvedValue({
    authSource: 'oidc',
    accessToken: 'access-token',
  });
  verifyCsrfMock.mockReturnValue(true);
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ posts: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fetchMock.mockReset();
  getSessionFromRequestMock.mockReset();
  verifyCsrfMock.mockReset();
});

describe('callControlApi', () => {
  it('sends delegated authoring calls to Content', async () => {
    const result = await callControlApi(
      new NextRequest('https://console.example.com/api/control/blog-index'),
      '/v1/admin/posts',
    );

    expect(isControlApiSuccess(result)).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('https://content.arsvine.com/v1/admin/posts');
    expect(init?.cache).toBe('no-store');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access-token');
  });

  it('presents the localized error while preserving the upstream status and code', async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        { error: { code: 'REVISION_CONFLICT', message: 'Load the current revision.' } },
        { status: 412 },
      ),
    );
    const result = await callControlApi(
      new NextRequest('https://console.example.com/api/control/blog-draft'),
      '/v1/admin/posts/a-draft',
    );
    if (isControlApiSuccess(result)) throw new Error('Expected a revision conflict');
    expect(result.response.status).toBe(412);
    expect(result.response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await result.response.json()).toEqual({
      ok: false,
      error: { code: 'REVISION_CONFLICT', message: '内容已被更新，请重新加载后再操作。' },
    });
  });

  it('uses one live session read for the Content calls within each request', async () => {
    fetchMock.mockImplementation(async () => Response.json({}));
    const url = 'https://console.example.com/api/control/library';
    const request = new NextRequest(url);
    await Promise.all([
      callControlApi(request, '/v1/admin/posts'),
      callControlApi(request, '/v1/admin/tweets'),
    ]);
    expect(getSessionFromRequestMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await callControlApi(new NextRequest(url), '/v1/admin/posts');
    expect(getSessionFromRequestMock).toHaveBeenCalledTimes(2);
  });
});
