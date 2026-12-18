const test = require('node:test');
const assert = require('node:assert/strict');

const { runActionBatch } = require('../dist/nodes/SoundCloud/action-core.js');

function like(id, extra = {}) {
	return {
		resource: 'track',
		id,
		urn: `soundcloud:tracks:${id}`,
		kind: 'track',
		title: `Track ${id}`,
		description: null,
		user: null,
		permalink_url: null,
		artwork_url: null,
		duration: null,
		track_count: null,
		liked_at: null,
		blocked: false,
		access: null,
		downloadable: false,
		...extra,
	};
}

const OPTIONS = {
	authMode: 'web',
	resource: 'track',
	account: 'hack_nug',
	pageSize: 2,
	includeBlocked: false,
	returnAll: false,
	resetCursor: false,
};

function makeDeps(pages) {
	const calls = [];
	return {
		calls,
		deps: {
			resolveUser: async () => 445857,
			fetchPage: async ({ nextHref, limit }) => {
				calls.push({ nextHref: nextHref ?? null, limit });
				const entry = pages[nextHref ?? 'first'];
				if (!entry) throw new Error(`unexpected page: ${nextHref ?? 'first'}`);
				return entry;
			},
		},
	};
}

test('fetches one batch per run and resumes from the saved cursor', async () => {
	const state = {};
	const pages = {
		first: { items: [like(1), like(2)], nextHref: 'next' },
		next: { items: [like(3)], nextHref: null },
	};
	const { deps, calls } = makeDeps(pages);

	assert.deepEqual((await runActionBatch(state, OPTIONS, deps)).map((x) => x.id), [1, 2]);
	assert.deepEqual(calls[0], { nextHref: null, limit: 2 });

	assert.deepEqual((await runActionBatch(state, OPTIONS, deps)).map((x) => x.id), [3]);
	assert.deepEqual(calls[1], { nextHref: 'next', limit: 2 });

	// Finished: no more requests until the cursor is reset.
	const count = calls.length;
	assert.deepEqual(await runActionBatch(state, OPTIONS, deps), []);
	assert.equal(calls.length, count);

	// Reset starts from the newest page again.
	assert.deepEqual(
		(await runActionBatch(state, { ...OPTIONS, resetCursor: true }, deps)).map((x) => x.id),
		[1, 2],
	);
	assert.deepEqual(calls[calls.length - 1], { nextHref: null, limit: 2 });
});

test('returns all remaining pages in one run when returnAll is enabled', async () => {
	const state = {};
	const pages = {
		first: { items: [like(1)], nextHref: 'next' },
		next: { items: [like(2), like(3, { blocked: true })], nextHref: null },
	};
	const { deps, calls } = makeDeps(pages);

	const results = await runActionBatch(state, { ...OPTIONS, returnAll: true }, deps);
	assert.deepEqual(results.map((x) => x.id), [1, 2]);
	assert.deepEqual(calls.map((c) => c.limit), [200, 200]);
	assert.deepEqual(calls.map((c) => c.nextHref), [null, 'next']);
});

test('scope changes and blocked filtering work', async () => {
	const state = {};
	const pages = {
		first: { items: [like(1), like(2, { blocked: true })], nextHref: 'next' },
		next: { items: [like(3)], nextHref: null },
	};
	const { deps } = makeDeps(pages);

	assert.deepEqual(
		(await runActionBatch(state, { ...OPTIONS, includeBlocked: true }, deps)).map((x) => x.id),
		[1, 2],
	);
	assert.equal(state.scActionScope, 'web:track:hack_nug');

	// Changing the account resets the cursor and starts from the first page.
	assert.deepEqual(
		(await runActionBatch(state, { ...OPTIONS, account: 'other_user' }, deps)).map((x) => x.id),
		[1],
	);
	assert.equal(state.scActionScope, 'web:track:other_user');
});
