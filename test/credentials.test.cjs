const test = require('node:test');
const assert = require('node:assert/strict');

const { SoundCloudApi } = require('../dist/credentials/SoundCloudApi.credentials.js');
const { clearSoundCloudCaches, SoundCloudApiError } = require('../dist/nodes/SoundCloud/api.js');

function full(statusCode, body, headers = {}) {
	return { statusCode, headers, body };
}

const WEB_HOME = `<html><script>window.__sc_hydration = [{"hydratable":"apiClient","data":{"id":"webclient123456"}}];</script></html>`;

test('credential defines a declarative test request', () => {
	const credential = new SoundCloudApi();
	assert.equal(typeof credential.test, 'object');
	assert.ok(credential.test.request);
	assert.equal(credential.test.request.method, 'GET');
	assert.match(credential.test.request.qs.url, /soundcloud\.com\/soundcloud/);
	assert.equal(typeof credential.preAuthentication, 'function');
	assert.equal(typeof credential.authenticate, 'function');
});

test('preAuthentication mints an app token with Basic auth', async () => {
	clearSoundCloudCaches();
	const credential = new SoundCloudApi();
	const calls = [];
	const context = {
		helpers: {
			httpRequest: async (options) => {
				calls.push(options);
				return full(200, { access_token: 'tok', expires_in: 3600 });
			},
		},
	};
	const result = await credential.preAuthentication.call(context, {
		authMode: 'app',
		clientId: 'cid',
		clientSecret: 'secret',
	});
	assert.deepEqual(result, { sessionToken: 'tok' });
	assert.equal(calls[0].url, 'https://secure.soundcloud.com/oauth/token');
	assert.equal(
		calls[0].headers.Authorization,
		`Basic ${Buffer.from('cid:secret').toString('base64')}`,
	);
});

test('preAuthentication scrapes a web client ID for the fallback', async () => {
	clearSoundCloudCaches();
	const credential = new SoundCloudApi();
	const context = {
		helpers: {
			httpRequest: async (options) => {
				if (options.url === 'https://soundcloud.com/') return full(200, WEB_HOME);
				throw new Error(`unexpected ${options.url}`);
			},
		},
	};
	const result = await credential.preAuthentication.call(context, { authMode: 'web' });
	assert.deepEqual(result, { sessionToken: 'webclient123456' });
});

test('authenticate adds OAuth header in app mode and client_id in web mode', async () => {
	const credential = new SoundCloudApi();
	const appOptions = await credential.authenticate(
		{ authMode: 'app', sessionToken: 'tok' },
		{ method: 'GET', url: 'https://api.soundcloud.com/resolve', headers: { Accept: 'application/json' } },
	);
	assert.equal(appOptions.headers.Authorization, 'OAuth tok');
	assert.equal(appOptions.qs, undefined);

	const webOptions = await credential.authenticate(
		{ authMode: 'web', sessionToken: 'webclient123456' },
		{ method: 'GET', url: 'https://api-v2.soundcloud.com/resolve', qs: { url: 'x' } },
	);
	assert.equal(webOptions.headers, undefined);
	assert.deepEqual(webOptions.qs, { url: 'x', client_id: 'webclient123456' });
});

test('preAuthentication surfaces rejected app credentials', async () => {
	clearSoundCloudCaches();
	const credential = new SoundCloudApi();
	const context = {
		helpers: {
			httpRequest: async () => full(401, { error: 'invalid_client' }),
		},
	};
	await assert.rejects(
		credential.preAuthentication.call(context, {
			authMode: 'app',
			clientId: 'cid',
			clientSecret: 'wrong',
		}),
		(err) => err instanceof SoundCloudApiError && err.message.includes('invalid_client'),
	);
});
