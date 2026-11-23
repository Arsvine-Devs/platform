import { NextResponse, type NextRequest } from 'next/server';
import { callControlApi, controlSuccess, isControlApiSuccess } from '../../../../lib/control-api';
import type { ApiPost, ApiTweet } from '@arsvine/contracts';
import type {
  BlogIndexData,
  BlogDraftInput,
  BlogVariantData,
  LibraryData,
} from '../../../../lib/admin-api/contracts';
import type {
  CreateTweetInput,
  TweetItem,
  TweetsDashboardData,
  UpdateTweetInput,
} from '../../../../lib/tweets-types';

type Context = { params: Promise<{ path: string[] }> };

function bodyValue(result: unknown) {
  return result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
}

function postIndexItem(post: ApiPost): BlogIndexData['posts'][number] {
  const date = post.date;
  return {
    slug: post.slug,
    date,
    updatedAt: post.updatedAt,
    tags: post.tags,
    pinned: post.pinned,
    access: {
      mode: post.accessMode,
      ...(post.accessGroup ? { group: post.accessGroup } : {}),
    },
    availableLocales: post.variants.map(
      (variant) => variant.locale,
    ) as BlogIndexData['posts'][number]['availableLocales'],
    variants: Object.fromEntries(
      post.variants.map((variant) => [
        variant.locale,
        {
          title: variant.title,
          excerpt: variant.excerpt,
          ...(variant.originLocale
            ? {
                originLocale:
                  variant.originLocale as BlogIndexData['posts'][number]['availableLocales'][number],
              }
            : {}),
        },
      ]),
    ),
  };
}

function tweetMonth(tweet: ApiTweet) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date(tweet.createdAt));
  return `${parts.find(({ type }) => type === 'year')!.value}-${parts.find(({ type }) => type === 'month')!.value}`;
}

function tweetWriteBody(input: CreateTweetInput | UpdateTweetInput) {
  return {
    content: input.content,
    locale: input.lang,
    tags: input.tags,
    visibility: input.visibility,
    pinned: input.pinned,
    // The composer displays and accepts China Standard Time.
    publishedAt: 'createdAt' in input && input.createdAt ? `${input.createdAt}+08:00` : undefined,
  };
}

function tweetDashboard(tweets: ApiTweet[]): TweetsDashboardData {
  const grouped = new Map<string, ApiTweet[]>();
  for (const tweet of tweets) {
    const month = tweetMonth(tweet);
    const list = grouped.get(month) ?? [];
    list.push(tweet);
    grouped.set(month, list);
  }
  const toTweetItem = (tweet: ApiTweet): TweetItem => ({
    id: tweet.id,
    revision: tweet.revision,
    createdAt: tweet.createdAt,
    updatedAt: tweet.updatedAt,
    content: tweet.content,
    lang: tweet.lang,
    tags: tweet.tags,
    visibility: tweet.visibility,
    pinned: tweet.pinned,
    translations: tweet.translations as TweetItem['translations'],
    origin: tweet.origin as TweetItem['origin'],
  });
  const months = [...grouped.entries()]
    .sort(([left], [right]) => right.localeCompare(left))
    .map(([month, entries]) => ({
      month,
      count: entries.length,
      updatedAt: entries
        .map((entry) => entry.updatedAt)
        .sort()
        .at(-1),
      tweets: entries
        .sort(
          (left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime(),
        )
        .map(toTweetItem),
    }));
  return {
    months,
  };
}

async function get(request: NextRequest, segments: string[]) {
  const route = segments.join('/');
  if (route === 'assets' || route === 'music') {
    const path = route === 'assets' ? '/v1/admin/assets' : '/v1/admin/music/ripple';
    const result = await callControlApi(request, path);
    return isControlApiSuccess(result) ? controlSuccess(result, result.data) : result.response;
  }
  if (route === 'library') {
    const [postsResult, tweetsResult] = await Promise.all([
      callControlApi(request, '/v1/admin/posts'),
      callControlApi(request, '/v1/admin/tweets'),
    ]);
    if (!isControlApiSuccess(postsResult)) return postsResult.response;
    if (!isControlApiSuccess(tweetsResult)) return tweetsResult.response;
    const posts = Array.isArray(bodyValue(postsResult.data).posts)
      ? (bodyValue(postsResult.data).posts as ApiPost[])
      : [];
    const tweets = Array.isArray(bodyValue(tweetsResult.data).tweets)
      ? (bodyValue(tweetsResult.data).tweets as ApiTweet[])
      : [];
    const data: LibraryData = {
      items: [
        ...posts.map((post) => ({
          id: `blog:${post.slug}`,
          type: 'blog' as const,
          title:
            post.variants.find((variant) => variant.locale === 'zh-CN')?.title ??
            post.variants[0]?.title ??
            post.slug,
          locale: post.variants.map((variant) => variant.locale).join(' · '),
          status: post.status === 'published' ? ('published' as const) : ('draft' as const),
          updatedAt: post.updatedAt,
          href: `/blog?slug=${encodeURIComponent(post.slug)}&locale=${encodeURIComponent(post.variants[0]?.locale ?? 'zh-CN')}`,
        })),
        ...tweets.map((tweet) => ({
          id: `tweet:${tweet.id}`,
          type: 'tweet' as const,
          title: tweet.content.replace(/\s+/g, ' ').slice(0, 90) || tweet.id,
          locale: tweet.lang ?? 'other',
          status: tweet.visibility === 'hidden' ? ('draft' as const) : ('published' as const),
          updatedAt: tweet.updatedAt,
          href: `/tweets?month=${encodeURIComponent(tweetMonth(tweet))}&id=${encodeURIComponent(tweet.id)}`,
        })),
      ].sort(
        (left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime(),
      ),
    };
    return controlSuccess(postsResult, data);
  }

  if (route === 'blog-index') {
    const result = await callControlApi(request, '/v1/admin/posts');
    if (!isControlApiSuccess(result)) return result.response;
    const posts = Array.isArray(bodyValue(result.data).posts)
      ? (bodyValue(result.data).posts as ApiPost[])
      : [];
    const data: BlogIndexData = {
      version: 1,
      updatedAt: new Date().toISOString(),
      posts: posts.map(postIndexItem),
    };
    return controlSuccess(result, data);
  }

  if (route === 'blog-variant') {
    const url = new URL(request.url);
    const slug = url.searchParams.get('slug')?.trim();
    const locale = url.searchParams.get('locale')?.trim();
    if (!slug || !locale)
      return NextResponse.json(
        { ok: false, error: { message: '请选择文章和语言。' } },
        { status: 400 },
      );
    const result = await callControlApi(
      request,
      `/v1/admin/posts/${encodeURIComponent(slug)}/variants/${encodeURIComponent(locale)}`,
    );
    if (!isControlApiSuccess(result)) return result.response;
    const body = bodyValue(result.data);
    const post = body.post as ApiPost;
    const variant = body.variant as ApiPost['variants'][number];
    const data: BlogVariantData = {
      id: post.id,
      revision: post.revision,
      publishedRevision: post.publishedRevision,
      slug: post.slug,
      locale: variant.locale as BlogVariantData['locale'],
      title: variant.title,
      excerpt: variant.excerpt,
      date: post.date,
      tags: post.tags,
      pinned: post.pinned,
      accessMode: post.accessMode,
      accessGroup: post.accessGroup ?? '',
      originLocale: variant.originLocale ?? '',
      content: variant.bodyMarkdown ?? '',
    };
    return controlSuccess(result, data);
  }

  if (route === 'tweets') {
    const result = await callControlApi(request, '/v1/admin/tweets');
    if (!isControlApiSuccess(result)) return result.response;
    const tweets = Array.isArray(bodyValue(result.data).tweets)
      ? (bodyValue(result.data).tweets as ApiTweet[])
      : [];
    return controlSuccess(result, tweetDashboard(tweets));
  }

  const tweetMatch = /^tweets\/([^/]+)$/.exec(route);
  if (tweetMatch) {
    const result = await callControlApi(
      request,
      `/v1/admin/tweets/${encodeURIComponent(tweetMatch[1])}`,
    );
    if (!isControlApiSuccess(result)) return result.response;
    return controlSuccess(result, bodyValue(result.data).tweet);
  }

  return NextResponse.json(
    { ok: false, error: { message: '找不到对应的管理接口。' } },
    { status: 404 },
  );
}

async function mutation(request: NextRequest, segments: string[]) {
  const route = segments.join('/');
  const method = request.method;
  const requireCsrf = method !== 'GET';
  if (route === 'assets' && method === 'POST') {
    const result = await callControlApi(request, '/v1/admin/assets', {
      method,
      requireCsrf,
      upload: true,
    });
    return isControlApiSuccess(result) ? controlSuccess(result, result.data) : result.response;
  }
  const raw = await request.json().catch(() => ({}));

  const assetAction = /^assets\/([a-f0-9-]+)\/(publish|unpublish)$/.exec(route);
  if (assetAction && method === 'POST') {
    const result = await callControlApi(request, '/v1/admin/' + route, { method, requireCsrf });
    return isControlApiSuccess(result) ? controlSuccess(result, result.data) : result.response;
  }
  if (
    (route === 'music' && method === 'PATCH') ||
    ((route === 'music/publish' || route === 'music/unpublish') && method === 'POST')
  ) {
    const result = await callControlApi(
      request,
      '/v1/admin/music/ripple' + route.slice('music'.length),
      {
        method,
        requireCsrf,
        body: method === 'PATCH' ? raw : undefined,
      },
    );
    return isControlApiSuccess(result) ? controlSuccess(result, result.data) : result.response;
  }

  if (route === 'blog-draft' && method === 'POST') {
    const input = raw as BlogDraftInput;
    const slug = typeof input.slug === 'string' ? input.slug.trim().toLowerCase() : '';
    if (!slug || !Array.isArray(input.variants) || input.variants.length === 0) {
      return NextResponse.json(
        { ok: false, error: { message: '请填写文章链接标识，并添加至少一个语言版本。' } },
        { status: 422 },
      );
    }
    if (
      input.id &&
      (!Number.isSafeInteger(input.revision) || !input.revision || input.revision < 1)
    ) {
      return NextResponse.json(
        { ok: false, error: { message: '缺少草稿版本，请重新加载后再保存。' } },
        { status: 428 },
      );
    }
    const saved = await callControlApi(
      request,
      input.id ? `/v1/admin/posts/${encodeURIComponent(input.id)}` : '/v1/admin/posts',
      {
        method: input.id ? 'PATCH' : 'POST',
        requireCsrf,
        headers: input.id ? { 'If-Match': `"${input.revision}"` } : undefined,
        body: {
          slug,
          ...(!input.id ? { sourceLocale: input.variants[0].locale } : {}),
          date: input.date || undefined,
          pinned: input.pinned,
          accessMode: input.accessMode,
          accessGroup: input.accessGroup,
          tags: input.tags,
          variants: input.variants.map(({ content, ...variant }) => ({
            ...variant,
            bodyMarkdown: content,
          })),
        },
      },
    );
    if (!isControlApiSuccess(saved)) return saved.response;
    return controlSuccess(saved, bodyValue(saved.data).post);
  }

  if (method === 'POST' && (route === 'blog-publish' || route === 'blog-unpublish')) {
    const { id, revision } = bodyValue(raw);
    if (
      typeof id !== 'string' ||
      typeof revision !== 'number' ||
      !Number.isSafeInteger(revision) ||
      revision < 1
    ) {
      return NextResponse.json(
        { ok: false, error: { message: '请先保存草稿，再调整发布状态。' } },
        { status: 428 },
      );
    }
    const action = route === 'blog-publish' ? 'publish' : 'unpublish';
    const result = await callControlApi(
      request,
      `/v1/admin/posts/${encodeURIComponent(id)}/${action}`,
      {
        method,
        requireCsrf,
        headers: { 'If-Match': `"${revision}"` },
      },
    );
    if (!isControlApiSuccess(result)) return result.response;
    return controlSuccess(result, bodyValue(result.data).post);
  }

  if (route === 'tweets') {
    const result = await callControlApi(request, '/v1/admin/tweets', {
      method: 'POST',
      requireCsrf,
      body: tweetWriteBody(raw as CreateTweetInput),
    });
    if (!isControlApiSuccess(result)) return result.response;
    return controlSuccess(
      result,
      {
        tweet: bodyValue(result.data).tweet,
        month: tweetMonth(bodyValue(result.data).tweet as ApiTweet),
      },
      201,
    );
  }

  const tweetMatch = /^tweets\/([^/]+)$/.exec(route);
  if (tweetMatch && (method === 'PATCH' || method === 'DELETE')) {
    const path = `/v1/admin/tweets/${encodeURIComponent(tweetMatch[1])}`;
    const revision = request.headers.get('If-Match');
    const result = await callControlApi(request, path, {
      method,
      requireCsrf,
      body: method === 'DELETE' ? undefined : tweetWriteBody(raw as UpdateTweetInput),
      headers: revision ? { 'If-Match': revision } : undefined,
    });
    if (!isControlApiSuccess(result)) return result.response;
    if (method === 'DELETE') return controlSuccess(result, { deletedId: tweetMatch[1] });
    const tweet = bodyValue(result.data).tweet as ApiTweet;
    return controlSuccess(result, { tweet, month: tweetMonth(tweet) });
  }

  return NextResponse.json(
    { ok: false, error: { message: '找不到对应的管理接口。' } },
    { status: 404 },
  );
}

export async function GET(request: NextRequest, context: Context) {
  return get(request, (await context.params).path);
}

export async function POST(request: NextRequest, context: Context) {
  return mutation(request, (await context.params).path);
}

export async function PATCH(request: NextRequest, context: Context) {
  return mutation(request, (await context.params).path);
}

export async function DELETE(request: NextRequest, context: Context) {
  return mutation(request, (await context.params).path);
}
