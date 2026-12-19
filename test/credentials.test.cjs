const test = require('node:test');
const assert = require('node:assert/strict');

const { SoundCloudApi } = require('../dist/credentials/SoundCloudApi.credentials.js');
const { clearSoundCloudCaches } = require('../dist/nodes/SoundCloud/api.js');

function full(statusCode, body, headers = {}) {
	return { statusCode, headers, body };
}

test('credential test validates SoundCloud app credentials', async () => {
	clearSoundCloudCaches();
	const credential = new SoundCloudApi();
	const calls = [];
	const context = {
		helpers: {
			request: async (options) => {
				calls.push(options);
				const url = new URL(options.uri);
				if (url.toString() === 'https://secure.soundcloud.com/oauth/token') {
					return full(200, { access_token: 'tok', expires_in: 3600 });
				}
				if (url.origin === 'https://api.soundcloud.com') {
					return full(200, { id: 193 });
				}
				throw new Error(`unexpected ${options.uri}`);
			},
		},
	};
	const result = await credential.test.call(context, {
		data: { authMode: 'app', clientId: 'cid', clientSecret: 'secret' },
	});
	assert.deepEqual(result, { status: 'OK', message: 'SoundCloud app credentials are valid' });
	assert.equal(calls.length, 2);
	assert.equal(calls[0].uri, 'https://secure.soundcloud.com/oauth/token');
	assert.match(calls[0].headers.Authorization, /^Basic /);
});

test('credential test validates the web fallback without app credentials', async () => {
	clearSoundCloudCaches();
	const credential = new SoundCloudApi();
	const context = {
		helpers: {
			request: async (options) => {
				if (options.uri === 'https://soundcloud.com/') {
					return full(
						200,
						'<script>window.__sc_hydration=[{"hydratable":"apiClient","data":{"id":"webclient123456"}}]</script>',
					);
				}
				if (options.uri.startsWith('https://api-v2.soundcloud.com/resolve')) {
					return full(200, { id: 193 });
				}
				throw new Error(`unexpected ${options.uri}`);
			},
		},
	};
	const result = await credential.test.call(context, { data: { authMode: 'web' } });
	assert.deepEqual(result, { status: 'OK', message: 'SoundCloud web fallback is reachable' });
});

test('credential test reports rejected app credentials', async () => {
	clearSoundCloudCaches();
	const credential = new SoundCloudApi();
	const context = {
		helpers: {
			request: async () => full(401, { error: 'invalid_client' }),
		},
	};
	const result = await credential.test.call(context, {
		data: { authMode: 'app', clientId: 'cid', clientSecret: 'wrong' },
	});
	assert.equal(result.status, 'Error');
	assert.match(result.message, /invalid_client/);
});
