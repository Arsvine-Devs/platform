import { createHmac, timingSafeEqual } from 'node:crypto';
import * as client from 'openid-client';
import { requiredEnv } from '@arsvine/env';
import { internalServiceUrl, siteConfig } from '@arsvine/site-config';

export const OIDC_STATE_COOKIE = '__Host-console_oidc_state';
export const OIDC_SESSION_COOKIE = '__Host-console_session';
export const OIDC_SESSION_TTL_SECONDS = 60 * 60 * 12;

export type OidcState = {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  expiresAt: number;
};

export type OidcTokens = {
  accessToken: string;
  refreshToken?: string;
  idToken: string;
  expiresAt: number;
  userId: string;
  email: string;
  role: 'owner' | 'editor';
};

function required(name: string) {
  return requiredEnv(name);
}

function sessionSecret() {
  return required('SESSION_SECRET');
}

function sign(value: string) {
  return createHmac('sha256', sessionSecret()).update(value).digest('base64url');
}

export function sealState(state: OidcState) {
  const payload = Buffer.from(JSON.stringify(state), 'utf8').toString('base64url');
  return `${payload}.${sign(payload)}`;
}

export function openState(value: string | undefined): OidcState | null {
  if (!value) return null;
  const [payload, signature] = value.split('.');
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const state = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as OidcState;
    if (!state.state || !state.nonce || !state.codeVerifier || state.expiresAt <= Date.now())
      return null;
    return state;
  } catch {
    return null;
  }
}

export function normalizeReturnTo(value: string | null | undefined) {
  if (!value?.startsWith('/') || value.startsWith('//')) return '/library';
  const { origin } = siteConfig.console;
  const target = URL.parse(value, origin);
  if (!target || target.origin !== origin || target.pathname.startsWith('//')) return '/library';
  return `${target.pathname}${target.search}${target.hash}`;
}

export async function buildAuthorizationRequest(returnTo: string) {
  const { oidc } = siteConfig.console;
  const state: OidcState = {
    state: client.randomState(),
    nonce: client.randomNonce(),
    codeVerifier: client.randomPKCECodeVerifier(),
    returnTo: normalizeReturnTo(returnTo),
    expiresAt: Date.now() + 10 * 60 * 1000,
  };
  const challenge = await client.calculatePKCECodeChallenge(state.codeVerifier);
  const url = new URL(oidc.authorizationUrl);
  url.search = new URLSearchParams({
    client_id: required('AUTH_OIDC_CLIENT_ID'),
    redirect_uri: oidc.redirectUri,
    response_type: 'code',
    scope: oidc.scope,
    resource: oidc.resource,
    state: state.state,
    nonce: state.nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return { state, authorizationUrl: url.toString() };
}

export function buildLogoutUrl(idTokenHint: string) {
  const url = new URL(siteConfig.console.oidc.endSessionUrl);
  url.search = new URLSearchParams({
    id_token_hint: idTokenHint,
    client_id: required('AUTH_OIDC_CLIENT_ID'),
    post_logout_redirect_uri: siteConfig.console.oidc.postLogoutRedirectUri,
  }).toString();
  return url.toString();
}

function oidcClient() {
  const { oidc } = siteConfig.console;
  const configuration = new client.Configuration(
    {
      issuer: oidc.issuer,
      token_endpoint: oidc.tokenUrl,
      userinfo_endpoint: oidc.userinfoUrl,
      jwks_uri: oidc.jwksUrl,
      revocation_endpoint: new URL('revoke', oidc.tokenUrl).href,
      id_token_signing_alg_values_supported: ['EdDSA'],
      authorization_response_iss_parameter_supported: true,
    },
    required('AUTH_OIDC_CLIENT_ID'),
    { id_token_signed_response_alg: 'EdDSA' },
    client.ClientSecretBasic(required('AUTH_OIDC_CLIENT_SECRET')),
  );
  configuration.timeout = 8;
  configuration[client.customFetch] = (url, options) => {
    const target = new URL(url);
    if (target.origin !== oidc.issuer) throw new Error('Unexpected OIDC endpoint');
    const body = options.body instanceof Uint8Array ? new Uint8Array(options.body) : options.body;
    return fetch(internalServiceUrl('auth', target.href), { ...options, body, cache: 'no-store' });
  };
  client.enableNonRepudiationChecks(configuration);
  return configuration;
}

async function identify(
  configuration: client.Configuration,
  tokens: client.TokenEndpointResponse & client.TokenEndpointResponseHelpers,
  subject: string,
  previous?: OidcTokens,
): Promise<OidcTokens> {
  const userInfo = await client.fetchUserInfo(configuration, tokens.access_token, subject);
  const email = typeof userInfo.email === 'string' ? userInfo.email : '';
  const roleValue = userInfo.role;
  const role = Array.isArray(roleValue)
    ? roleValue.find(
        (value): value is 'owner' | 'editor' => value === 'owner' || value === 'editor',
      )
    : roleValue === 'owner' || roleValue === 'editor'
      ? roleValue
      : undefined;
  const idToken = tokens.id_token ?? previous?.idToken;
  const refreshToken = tokens.refresh_token ?? previous?.refreshToken;
  const refreshedSubject = tokens.claims()?.sub;
  const expiresIn = tokens.expiresIn();
  if (
    !idToken ||
    !email ||
    !role ||
    expiresIn === undefined ||
    expiresIn <= 0 ||
    (refreshedSubject && refreshedSubject !== subject)
  ) {
    throw new Error('OIDC identity claims are incomplete.');
  }
  return {
    accessToken: tokens.access_token,
    refreshToken,
    idToken,
    expiresAt: Date.now() + expiresIn * 1000,
    userId: subject,
    email,
    role,
  };
}

export async function exchangeAuthorizationCode(query: URLSearchParams, state: OidcState) {
  const { oidc } = siteConfig.console;
  const callback = new URL(oidc.redirectUri);
  callback.search = query.toString();
  const configuration = oidcClient();
  const tokens = await client.authorizationCodeGrant(
    configuration,
    callback,
    {
      expectedState: state.state,
      expectedNonce: state.nonce,
      pkceCodeVerifier: state.codeVerifier,
      idTokenExpected: true,
    },
    { resource: oidc.resource },
  );
  const subject = tokens.claims()?.sub;
  if (!subject || !tokens.refresh_token) throw new Error('OIDC identity claims are incomplete.');
  return identify(configuration, tokens, subject);
}

export async function refreshOidcTokens(previous: OidcTokens): Promise<OidcTokens | null> {
  if (!previous.refreshToken) return null;
  const configuration = oidcClient();
  try {
    const tokens = await client.refreshTokenGrant(configuration, previous.refreshToken, {
      resource: siteConfig.console.oidc.resource,
    });
    return await identify(configuration, tokens, previous.userId, previous);
  } catch (error) {
    if (error instanceof client.ResponseBodyError && error.error === 'invalid_grant') return null;
    throw error;
  }
}

export async function revokeOidcSession(session: OidcTokens) {
  if (!session.refreshToken) return;
  await client.tokenRevocation(oidcClient(), session.refreshToken, {
    token_type_hint: 'refresh_token',
  });
}
