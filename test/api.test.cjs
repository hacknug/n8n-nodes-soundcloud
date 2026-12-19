const test = require('node:test');
const assert = require('node:assert/strict');

const {
	clearSoundCloudCaches,
	fetchLikesPage,
	normalizeLike,
	parseAccountIdentifier,
	resolveUserId,
	SoundCloudApiError,
} = require('../dist/nodes/SoundCloud/api.js');

const WEB_CREDS = { authMode: 'web', clientId: '', clientSecret: '' };
const APP_CREDS = { authMode: 'app', clientId: 'cid', clientSecret: 'csecret' };

function full(statusCode, body, headers = {}) {
	return { statusCode, headers, body };
}

function homePage(clientId) {
	return `<html><script>window.__sc_hydration = [{"hydratable":"apiClient","data":{"id":"${clientId}","isExpiring":true}}];</script></html>`;
}

test('normalizeLike handles official track fields and web like wrapper', () => {
	const official = normalizeLike(
		{
			kind: 'track',
			id: 42,
			urn: 'soundcloud:tracks:42',
			title: 'Official',
			user: {
				id: 7,
				username: 'artist',
				permalink_url: 'https://soundcloud.com/artist',
				avatar_url: 'https://i1.sndcdn.com/avatar.jpg',
			},
			permalink_url: 'https://soundcloud.com/artist/official',
			artwork_url: 'https://i1.sndcdn.com/art-large.jpg',
			duration: 1234,
			access: 'blocked',
			liked_at: '2026-01-02T03:04:05Z',
			downloadable: false,
		},
		'track',
	);
	assert.equal(official.id, 42);
	assert.equal(official.title, 'Official');
	assert.equal(official.blocked, true);
	assert.equal(official.access, 'blocked');
	assert.equal(official.liked_at, '2026-01-02T03:04:05Z');
	assert.equal(official.user.username, 'artist');

	const web = normalizeLike(
		{
			created_at: '2026-02-03T04:05:06Z',
			kind: 'like',
			track: {
				id: 43,
				kind: 'track',
				title: 'Web track',
				policy: 'BLOCK',
				user: { id: 8, username: 'webartist' },
			},
		},
		'track',
	);
	assert.equal(web.id, 43);
	assert.equal(web.title, 'Web track');
	assert.equal(web.liked_at, '2026-02-03T04:05:06Z');
	assert.equal(web.blocked, true);
	assert.equal(web.access, 'blocked');
	assert.equal(web.user.username, 'webartist');

	const playlist = normalizeLike(
		{
			created_at: '2026-02-04T00:00:00Z',
			kind: 'like',
			playlist: { id: 99, kind: 'playlist', title: 'Album', track_count: 12, is_album: true },
		},
		'playlist',
	);
	assert.equal(playlist.id, 99);
	assert.equal(playlist.resource, 'playlist');
	assert.equal(playlist.track_count, 12);
	assert.equal(playlist.liked_at, '2026-02-04T00:00:00Z');
	assert.equal(playlist.blocked, false);
});

test('parseAccountIdentifier accepts slugs, numeric IDs and profile URLs', () => {
	assert.deepEqual(parseAccountIdentifier('hack_nug'), { slug: 'hack_nug' });
	assert.deepEqual(parseAccountIdentifier('445857'), { numericId: 445857 });
	assert.deepEqual(parseAccountIdentifier('https://soundcloud.com/hack_nug/likes'), {
		slug: 'hack_nug',
	});
	assert.throws(() => parseAccountIdentifier('   '), SoundCloudApiError);
});

test('web fallback extracts and caches the web client ID and normalizes likes', async () => {
	clearSoundCloudCaches();
	let homeCalls = 0;
	const seenUrls = [];
	const request = async (opts) => {
		if (opts.url === 'https://soundcloud.com/') {
			homeCalls++;
			return full(200, homePage('webclient123456'));
		}
		seenUrls.push(opts.url);
		assert.match(opts.url, /client_id=webclient123456/);
		return full(200, {
			collection: [
				{
					created_at: '2026-05-01T00:00:00Z',
					kind: 'like',
					track: { id: 1, kind: 'track', title: 'One' },
				},
			],
			next_href:
				'https://api-v2.soundcloud.com/users/445857/track_likes?offset=cursor-1&limit=50',
		});
	};

	const page = await fetchLikesPage(request, WEB_CREDS, {
		resource: 'track',
		userId: 445857,
		limit: 2,
	});
	assert.equal(homeCalls, 1);
	assert.equal(page.items.length, 1);
	assert.equal(page.items[0].id, 1);
	assert.equal(page.items[0].liked_at, '2026-05-01T00:00:00Z');
	assert.equal(
		page.nextHref,
		'https://api-v2.soundcloud.com/users/445857/track_likes?offset=cursor-1&limit=50',
	);
	assert.match(seenUrls[0], /limit=2/);

	await fetchLikesPage(request, WEB_CREDS, {
		resource: 'track',
		userId: 445857,
		limit: 2,
	});
	assert.equal(homeCalls, 1, 'client ID should be cached');
});

test('web fallback refreshes its client ID once after a 401', async () => {
	clearSoundCloudCaches();
	let homeCalls = 0;
	let likesCalls = 0;
	const request = async (opts) => {
		if (opts.url === 'https://soundcloud.com/') {
			homeCalls++;
			return full(200, homePage(homeCalls === 1 ? 'firstclient12345' : 'secondclient6789'));
		}
		likesCalls++;
		if (likesCalls === 1) return full(401, { error: 'expired' });
		assert.match(opts.url, /client_id=secondclient6789/);
		return full(200, { collection: [], next_href: null });
	};

	const page = await fetchLikesPage(request, WEB_CREDS, {
		resource: 'track',
		userId: 445857,
		limit: 50,
	});
	assert.equal(homeCalls, 2);
	assert.equal(likesCalls, 2);
	assert.deepEqual(page, { items: [], nextHref: null });
});

test('web fallback rejects system playlists without app credentials', async () => {
	await assert.rejects(
		fetchLikesPage(async () => full(200, {}), WEB_CREDS, {
			resource: 'systemPlaylist',
			userId: 445857,
			limit: 50,
		}),
		/app credentials/i,
	);
});

test('official app mode fetches and caches a client-credentials token', async () => {
	clearSoundCloudCaches();
	let tokenCalls = 0;
	let likesCalls = 0;
	const request = async (opts) => {
		if (opts.url === 'https://secure.soundcloud.com/oauth/token') {
			tokenCalls++;
			assert.equal(opts.method, 'POST');
			assert.equal(
				opts.headers.Authorization,
				`Basic ${Buffer.from('cid:csecret').toString('base64')}`,
			);
			assert.equal(opts.body, 'grant_type=client_credentials');
			return full(200, { access_token: 'official-token', expires_in: 3600 });
		}
		likesCalls++;
		assert.equal(opts.headers.Authorization, 'OAuth official-token');
		const decoded = decodeURIComponent(opts.url);
		assert.match(decoded, /\/users\/soundcloud:users:445857\/likes\/tracks/);
		assert.match(decoded, /linked_partitioning=true/);
		if (likesCalls === 1) assert.match(decoded, /access=playable,preview(?:&|$)/);
		if (likesCalls === 2) assert.match(decoded, /access=playable,preview,blocked/);
		return full(200, {
			collection: [
				{
					kind: 'track',
					id: 77,
					title: 'Official two',
					liked_at: '2026-06-01T00:00:00Z',
					access: 'playable',
				},
			],
			next_href: 'https://api.soundcloud.com/users/soundcloud:users:445857/likes/tracks?cursor=x',
		});
	};

	const page = await fetchLikesPage(request, APP_CREDS, {
		resource: 'track',
		userId: 445857,
		limit: 200,
	});
	assert.equal(tokenCalls, 1);
	assert.equal(likesCalls, 1);
	assert.equal(page.items[0].id, 77);
	assert.equal(page.items[0].liked_at, '2026-06-01T00:00:00Z');

	await fetchLikesPage(request, APP_CREDS, {
		resource: 'track',
		userId: 445857,
		limit: 10,
		includeBlocked: true,
	});
	assert.equal(tokenCalls, 1, 'token should be reused');
	assert.equal(likesCalls, 2);
});

test('official app mode includes blocked tracks only when requested', async () => {
	clearSoundCloudCaches();
	const seen = [];
	const request = async (opts) => {
		if (opts.url === 'https://secure.soundcloud.com/oauth/token') {
			return full(200, { access_token: 't', expires_in: 3600 });
		}
		seen.push(opts.url);
		return full(200, { collection: [], next_href: null });
	};
	await fetchLikesPage(request, APP_CREDS, {
		resource: 'track',
		userId: 1,
		limit: 50,
		includeBlocked: true,
	});
	await fetchLikesPage(request, APP_CREDS, {
		resource: 'playlist',
		userId: 1,
		limit: 50,
		includeBlocked: true,
	});
	assert.match(decodeURIComponent(seen[0]), /access=playable,preview,blocked/);
	assert.doesNotMatch(decodeURIComponent(seen[1]), /access=/);
	assert.match(decodeURIComponent(seen[1]), /\/likes\/playlists/);
});

test('official token errors surface the status and body', async () => {
	clearSoundCloudCaches();
	await assert.rejects(
		fetchLikesPage(
			async () => full(401, { error: 'invalid_client' }),
			APP_CREDS,
			{ resource: 'track', userId: 1, limit: 50 },
		),
		(err) => err instanceof SoundCloudApiError && err.status === 401,
	);
});

test('resolveUserId supports numeric, web and official resolution', async () => {
	clearSoundCloudCaches();
	let requests = 0;
	const noRequest = async () => {
		requests++;
		throw new Error('should not request');
	};
	assert.equal(await resolveUserId(noRequest, WEB_CREDS, '445857'), 445857);
	assert.equal(requests, 0);

	const webRequest = async (opts) => {
		if (opts.url === 'https://soundcloud.com/') return full(200, homePage('webclient123456'));
		assert.match(opts.url, /api-v2\.soundcloud\.com\/resolve\?url=https%3A%2F%2Fsoundcloud\.com%2Fhack_nug/);
		return full(200, { id: 445857, permalink: 'hack_nug' });
	};
	assert.equal(await resolveUserId(webRequest, WEB_CREDS, 'hack_nug'), 445857);

	clearSoundCloudCaches();
	let resolveCalls = 0;
	const officialRequest = async (opts) => {
		if (opts.url === 'https://secure.soundcloud.com/oauth/token') {
			return full(200, { access_token: 't', expires_in: 3600 });
		}
		resolveCalls++;
		assert.equal(opts.qs.url, 'https://soundcloud.com/hack_nug');
		return full(302, null, { Location: 'https://api.soundcloud.com/users/445857' });
	};
	assert.equal(await resolveUserId(officialRequest, APP_CREDS, 'hack_nug'), 445857);
	assert.equal(resolveCalls, 1);
});
