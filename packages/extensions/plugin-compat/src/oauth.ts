/** Interactive MCP OAuth with a one-use, state-checked loopback callback and SDK-managed PKCE. */
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import {
  auth, type OAuthClientProvider, type OAuthDiscoveryState, type StoredOAuthClientInformation, type StoredOAuthTokens,
} from '@modelcontextprotocol/client'

/** OAuth client, bound to the authorization server that issued or accepted it. */
export interface OAuthClient {
  client_id: string
  client_secret?: string | undefined
  issuer?: string | undefined
}

/** Result of a sign-in or renewal. All of it stays on the host. */
export interface Grant {
  readonly accessToken: string
  readonly client: OAuthClient
  readonly refreshToken?: string
  /** Epoch milliseconds, absent when the server names no lifetime. */
  readonly expiresAt?: number
}

/** One pending authorization. Only the public sign-in URL leaves the host. */
export interface Login {
  url: string
  grant: Promise<Grant>
}

/** Details from the plugin or the person. Without a client, fi registers one dynamically. */
export interface SignInOptions {
  readonly client?: OAuthClient | undefined
  readonly scopes?: readonly string[] | undefined
  /** Complete redirect address when the client is registered for a fixed one. */
  readonly callback?: string | undefined
  /** Resource indicator that replaces the endpoint. */
  readonly resource?: string | undefined
  /** Resource metadata advertised by the endpoint. */
  readonly metadataUrl?: URL | undefined
}

/** Sign-in endpoints must use HTTPS. A loopback MCP server may use loopback endpoints. */
function endpointCheck(serverUrl: string): (url: URL) => boolean {
  const endpoint = new URL(serverUrl)
  const safe = (url: URL): boolean => !url.username && !url.password && (url.protocol === 'https:'
    || (url.protocol === 'http:' && url.hostname === '127.0.0.1' && endpoint.hostname === '127.0.0.1'))
  if (!safe(endpoint)) throw new Error('MCP sign-in requires HTTPS or a loopback server.')
  return safe
}

function toGrant(tokens: StoredOAuthTokens, client: OAuthClient, refreshToken?: string): Grant {
  if (!tokens.access_token || /[\r\n]/.test(tokens.access_token)) throw new Error('Missing token')
  const refresh = tokens.refresh_token ?? refreshToken
  return {
    accessToken: tokens.access_token,
    client: {
      client_id: client.client_id, ...client.client_secret && { client_secret: client.client_secret },
      ...client.issuer && { issuer: client.issuer },
    },
    ...refresh && { refreshToken: refresh },
    ...tokens.expires_in && { expiresAt: Date.now() + tokens.expires_in * 1000 },
  }
}

/**
 * Exchange a refresh token without involving the person.
 * @param serverUrl - reviewed MCP endpoint.
 * @param client - client the token was issued to.
 * @param refreshToken - saved refresh token.
 * @param signal - deadline and service lifetime.
 * @param resource - resource indicator that replaces the endpoint.
 * @returns the new tokens. A server that does not rotate refresh tokens leaves the old one in use.
 */
export async function renew(
  serverUrl: string, client: OAuthClient, refreshToken: string, signal: AbortSignal, resource?: string,
): Promise<Grant> {
  const safe = endpointCheck(serverUrl)
  let tokens: StoredOAuthTokens | undefined
  let offered: string | undefined = refreshToken
  // Without `saveClientInformation` the SDK refuses to send this client to a different authorization server.
  const provider: OAuthClientProvider = {
    redirectUrl: 'http://127.0.0.1/callback',
    clientMetadata: { client_name: 'fi', redirect_uris: ['http://127.0.0.1/callback'] },
    clientInformation: () => client as StoredOAuthClientInformation,
    tokens: () => offered === undefined ? undefined
      : { access_token: '', token_type: 'Bearer', refresh_token: offered, ...client.issuer && { issuer: client.issuer } },
    // The SDK retries a refused token unless it is withdrawn.
    invalidateCredentials() { offered = undefined },
    saveTokens(value) { if (value.access_token) tokens = value },
    redirectToAuthorization() { throw new Error('The sign-in expired.') },
    saveCodeVerifier() { /* A renewal never starts a browser sign-in. */ },
    codeVerifier: () => '',
    ...resource && { validateResourceURL: () => Promise.resolve(new URL(resource)) },
  }
  await auth(provider, { serverUrl, fetchFn: guardedFetch(safe, signal) })
  if (!tokens) throw new Error('The sign-in expired.')
  return toGrant(tokens, client, refreshToken)
}

function guardedFetch(safe: (url: URL) => boolean, signal: AbortSignal) {
  return async (input: string | URL, init?: RequestInit) => {
    if (!safe(new URL(input))) throw new Error('Invalid sign-in endpoint')
    return fetch(input, { ...init, signal, redirect: 'error' })
  }
}

/**
 * Obtain a URL and wait for the matching browser callback. Server changes cancel the attempt.
 * @param serverUrl - reviewed MCP endpoint.
 * @param signal - registry revision, timeout and service lifetime.
 * @param options - client, scopes and addresses declared by the plugin or entered by the person.
 * @returns the browser link and the eventual tokens.
 */
export async function signIn(serverUrl: string, signal: AbortSignal, options: SignInOptions = {}): Promise<Login> {
  const safe = endpointCheck(serverUrl)
  const { resource, metadataUrl } = options
  const scope = options.scopes?.join(' ')
  const state = randomBytes(32).toString('hex')
  const reply = Promise.withResolvers<URL>()
  const server = createServer((req, res) => {
    const url = URL.parse(req.url ?? '/', 'http://127.0.0.1')
    if (req.method !== 'GET' || url?.pathname !== '/callback' || url.searchParams.get('state') !== state) {
      res.writeHead(400).end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('Return to fi to finish signing in.')
    reply.resolve(url)
  })
  const cancel = (): void => { reply.resolve(new URL('http://127.0.0.1/')) }
  const close = async (): Promise<void> => {
    signal.removeEventListener('abort', cancel)
    if (server.listening) await new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() })
  }
  try {
    signal.throwIfAborted()
    server.listen(options.callback === undefined ? 0 : Number(new URL(options.callback).port), '127.0.0.1')
    await once(server, 'listening')
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('No callback address')
    const redirectUrl = options.callback ?? `http://127.0.0.1:${addr.port}/callback`
    let client = options.client as StoredOAuthClientInformation | undefined
    let discovery: OAuthDiscoveryState | undefined
    let verifier = ''
    let link = ''
    let tokens: StoredOAuthTokens | undefined
    const provider: OAuthClientProvider = {
      redirectUrl, state: () => state,
      clientMetadata: { client_name: 'fi', redirect_uris: [redirectUrl], token_endpoint_auth_method: 'none', ...scope && { scope } },
      clientInformation: () => client,
      saveClientInformation(value) { client = value },
      discoveryState: () => discovery,
      saveDiscoveryState(value) { discovery = value },
      tokens: () => undefined,
      saveTokens(value) { tokens = value },
      redirectToAuthorization(url) {
        // Google issues a refresh token only when asked, and otherwise ends the sign-in after an hour.
        if (url.hostname === 'accounts.google.com') {
          url.searchParams.set('access_type', 'offline')
          url.searchParams.set('prompt', 'consent')
        }
        if (safe(url)) link = url.href
      },
      saveCodeVerifier(value) { verifier = value },
      codeVerifier: () => verifier,
      ...resource && { validateResourceURL: () => Promise.resolve(new URL(resource)) },
    }
    const request = {
      serverUrl, fetchFn: guardedFetch(safe, signal), ...scope && { scope }, ...metadataUrl && { resourceMetadataUrl: metadataUrl },
    }
    await auth(provider, request)
    if (!link || !verifier) throw new Error('Missing sign-in link')
    const completion = reply.promise.then(async (url) => {
      try {
        const code = url.searchParams.get('code')
        const iss = url.searchParams.get('iss')
        if (!code || signal.aborted) throw new Error('No authorization code')
        await auth(provider, { ...request, authorizationCode: code, ...iss && { iss } })
        if (!tokens || !client) throw new Error('Missing token')
        return toGrant(tokens, client)
      } finally {
        await close()
      }
    })
    // The user may close the panel without asking for the result.
    void completion.catch(() => {})
    return { url: link, grant: completion }
  } catch (_error) {
    await close()
    throw new Error(options.callback
      ? `Could not start sign-in. Check the client ID and that no other program uses ${new URL(options.callback).host}.`
      : 'Could not start OAuth. Check the server and the public client ID.')
  }
}
