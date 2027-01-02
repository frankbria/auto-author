import { resolveServers, STAGING } from '../../../servers';

describe('resolveServers', () => {
  it('uses staging when nothing is set', () => {
    expect(resolveServers({})).toEqual({ appEnv: 'staging', ...STAGING });
    expect(resolveServers({ APP_WEB_URL: ' ', APP_API_URL: '' })).toEqual({ appEnv: 'staging', ...STAGING });
  });

  it('takes other servers from the environment, without a trailing slash', () => {
    expect(resolveServers({ APP_WEB_URL: 'http://10.0.2.2:3000/', APP_API_URL: 'http://localhost:8000/api/v1' })).toEqual({
      appEnv: 'custom',
      webUrl: 'http://10.0.2.2:3000',
      apiUrl: 'http://localhost:8000/api/v1',
    });
  });

  it.each([
    [{ APP_WEB_URL: 'https://app.autoauthor.app' }, 'live service'],
    [{ APP_API_URL: 'https://API.app.autoauthor.app/api/v1' }, 'live service'],
    [{ APP_WEB_URL: 'http://example.test' }, 'https'],
    [{ APP_API_URL: 'not a url' }, 'not an address'],
  ])('refuses %o', (env, message) => {
    expect(() => resolveServers(env)).toThrow(message);
  });
});
