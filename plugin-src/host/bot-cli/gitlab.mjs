import { fail } from '../../../cli/catalog.mjs';
// Only operator-configured repositories and HTTPS origins can receive the API token.
export function gitlabHooks(config, credentials, fetcher = fetch) {
  if (!config) return null;
  const origin = new URL(config.origin);
  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    !Array.isArray(config.repositories)
  )
    fail('INVALID_GIT_PROVIDER');
  return async ({
    action,
    repository,
    hookId,
    events,
    url,
    secret,
    signal,
  }) => {
    if (!config.repositories.includes(repository))
      fail('REPOSITORY_NOT_ALLOWED');
    if (action !== 'create' && !/^\d+$/.test(String(hookId)))
      fail('INVALID_HOOK');
    const token = (await credentials.resolve(config.credentialRef))?.value;
    if (!token) fail('GIT_AUTHORIZATION_REQUIRED');
    const path =
      '/api/v4/projects/' +
      encodeURIComponent(repository) +
      '/hooks' +
      (action === 'create' ? '' : '/' + hookId);
    const response = await fetcher(new URL(path, origin), {
      redirect: 'error',
      method: { create: 'POST', update: 'PUT', delete: 'DELETE' }[action],
      headers: { 'private-token': token, 'content-type': 'application/json' },
      signal: signal ?? AbortSignal.timeout(15000),
      ...(action === 'delete'
        ? {}
        : {
            body: JSON.stringify({
              url,
              push_events: events.includes('push'),
              merge_requests_events: events.includes('mr'),
              note_events: events.includes('comment'),
              enable_ssl_verification: true,
              ...(secret ? { token: secret } : {}),
            }),
          }),
    });
    if (!response.ok && !(action === 'delete' && response.status === 404))
      fail('GIT_WEBHOOK_REJECTED');
    if (action === 'delete') return;
    const id = (await response.json()).id;
    if (!Number.isSafeInteger(id) || id < 1)
      fail('GIT_WEBHOOK_OUTCOME_UNKNOWN');
    return id;
  };
}
