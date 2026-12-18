const test = require('node:test');
const assert = require('node:assert/strict');

const { runTriggerPoll } = require('../dist/nodes/SoundCloud/trigger-core.js');

const BASE_OPTIONS = {
	authMode: 'web',
	resource: 'track',
	account: 'hack_nug',
	pageSize: 50,
	pollIntervalMinutes: 30,
	includeBlocked: false,
};

function like(id, likedAt, extra = {}) {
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
		liked_at: likedAt ?? null,
		blocked: false,
		access: null,
		downloadable: false,
		...extra,
	};
}

function makeDeps(pagesByUrl, overrides = {}) {
	const calls = [];
	const deps = {
		now: 0,
		resolveUser: async () => 445857,
		fetchPage: async ({ nextHref }) => {
			calls.push(nextHref ?? 'first');
			const pages = pagesByUrl[nextHref ?? 'first'];
			if (!pages) throw new Error(`unexpected page request: ${nextHref ?? 'first'}`);
			const entry = Array.isArray(pages) ? pages.shift() : pages;
			if (!entry) throw new Error('page queue exhausted');
			return entry;
		},
		...overrides,
	};
	return { deps, calls };
}

test('baselines on the first poll and respects the poll interval', async () => {
	const state = {};
	const pages = {
		first: { items: [like(3, '2026-01-03T00:00:00Z'), like(2, '2026-01-02T00:00:00Z')], nextHref: null },
	};
	const { deps, calls } = makeDeps(pages);
	deps.now = 0;
	assert.equal(await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 2 }, deps), null);
	assert.equal(state.scInitialized, true);
	assert.equal(calls.length, 1);

	deps.now = 10 * 60_000;
	assert.equal(await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 2 }, deps), null);
	assert.equal(calls.length, 1, 'must not fetch inside the poll interval');

	deps.now = 30 * 60_000;
	pages.first = { items: [like(2, '2026-01-02T00:00:00Z'), like(3, '2026-01-03T00:00:00Z')], nextHref: null };
	// Keep ordering newest-first like the API.
	pages.first.items = [
		like(4, '2026-01-04T00:00:00Z'),
		like(3, '2026-01-03T00:00:00Z'),
		like(2, '2026-01-02T00:00:00Z'),
	];
	const emitted = await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 2 }, deps);
	assert.equal(calls.length, 2);
	assert.deepEqual(emitted.map((x) => x.id), [4]);
});

test('emits new likes oldest-first and drains pending across polls', async () => {
	const state = {};
	const pages = {
		first: { items: [like(10, '2026-01-10T00:00:00Z')], nextHref: null },
	};
	const { deps, calls } = makeDeps(pages);
	deps.now = 0;
	await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 2 }, deps);

	// Three new likes, batch size 2: oldest two emitted now, newest next poll.
	pages.first = {
		items: [
			like(15, '2026-01-15T00:00:00Z'),
			like(14, '2026-01-14T00:00:00Z'),
			like(13, '2026-01-13T00:00:00Z'),
			like(10, '2026-01-10T00:00:00Z'),
		],
		nextHref: null,
	};
	deps.now = 30 * 60_000;
	const first = await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 2 }, deps);
	assert.deepEqual(first.map((x) => x.id), [13, 14]);
	assert.equal(calls.length, 2);

	deps.now = 60 * 60_000;
	const second = await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 2 }, deps);
	assert.deepEqual(second.map((x) => x.id), [15]);
	assert.equal(calls.length, 2, 'draining pending should not hit the API');
});

test('survives an unliked anchor by overlapping on another known ID', async () => {
	const state = {};
	const pages = {
		first: {
			items: [
				like(10, '2026-01-10T00:00:00Z'),
				like(9, '2026-01-09T00:00:00Z'),
			],
			nextHref: null,
		},
	};
	const { deps } = makeDeps(pages);
	deps.now = 0;
	await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 2 }, deps);

	// 10 was unliked; 9 is now only on page 3.
	pages['page2'] = {
		items: [like(12, '2026-01-12T00:00:00Z')],
		nextHref: 'page2',
	};
	pages['page2-next'] = {
		items: [like(11, '2026-01-11T00:00:00Z')],
		nextHref: 'page3',
	};
	pages['page3'] = {
		items: [like(9, '2026-01-09T00:00:00Z')],
		nextHref: null,
	};
	// First page is 'first' replaced by new page8? Use a scan URL map:
	pages.first = { items: [like(12, '2026-01-12T00:00:00Z')], nextHref: 'page2' };
	pages['page2'] = { items: [like(11, '2026-01-11T00:00:00Z')], nextHref: 'page3' };
	pages['page3'] = { items: [like(9, '2026-01-09T00:00:00Z')], nextHref: null };

	deps.now = 30 * 60_000;
	const emitted = await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 2 }, deps);
	assert.deepEqual(emitted.map((x) => x.id), [11, 12]);
});

test('uses liked_at watermark when no known ID remains', async () => {
	const state = {};
	const pages = {
		first: { items: [like(10, '2026-01-10T00:00:00Z')], nextHref: null },
	};
	const { deps } = makeDeps(pages);
	deps.now = 0;
	await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 2 }, deps);

	// 10 is gone and 9 is older than the watermark.
	pages.first = {
		items: [
			like(12, '2026-01-12T00:00:00Z'),
			like(11, '2026-01-11T00:00:00Z'),
			like(9, '2026-01-09T00:00:00Z'),
		],
		nextHref: null,
	};
	deps.now = 30 * 60_000;
	const emitted = await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 5 }, deps);
	assert.deepEqual(emitted.map((x) => x.id), [11, 12]);
});

test('partial scans resume on the next poll without emitting until anchored', async () => {
	const state = {};
	const pages = {
		first: { items: [like(10, '2026-01-10T00:00:00Z')], nextHref: null },
	};
	const { deps } = makeDeps(pages);
	deps.now = 0;
	await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 1 }, deps);

	// Six pages of one item each; the scan takes 5 pages per poll, so the
	// known item on page 6 is only reached on the next poll.
	pages.first = { items: [like(15, '2026-01-15T00:00:00Z')], nextHref: 'p2' };
	pages['p2'] = { items: [like(14, '2026-01-14T00:00:00Z')], nextHref: 'p3' };
	pages['p3'] = { items: [like(13, '2026-01-13T00:00:00Z')], nextHref: 'p4' };
	pages['p4'] = { items: [like(12, '2026-01-12T00:00:00Z')], nextHref: 'p5' };
	pages['p5'] = { items: [like(11, '2026-01-11T00:00:00Z')], nextHref: 'p6' };
	pages['p6'] = { items: [like(10, '2026-01-10T00:00:00Z')], nextHref: null };

	deps.now = 30 * 60_000;
	const first = await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 1 }, deps);
	assert.equal(first, null, 'incomplete scan must not emit');
	assert.ok(state.scScan, 'scan state should be persisted');

	deps.now = 60 * 60_000;
	const second = await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 1 }, deps);
	assert.deepEqual(second.map((x) => x.id), [11]);

	deps.now = 90 * 60_000;
	assert.deepEqual(
		(await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 1 }, deps)).map((x) => x.id),
		[12],
	);
});

test('respects includeBlocked and resets state when the scope changes', async () => {
	const state = {};
	const pages = {
		first: {
			items: [
				like(30, '2026-01-30T00:00:00Z', { blocked: true }),
				like(20, '2026-01-20T00:00:00Z'),
			],
			nextHref: null,
		},
	};
	const { deps } = makeDeps(pages);
	deps.now = 0;
	await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 5 }, deps);

	pages.first = {
		items: [
			like(31, '2026-01-31T00:00:00Z', { blocked: true }),
			like(20, '2026-01-20T00:00:00Z'),
		],
		nextHref: null,
	};
	deps.now = 30 * 60_000;
	const hidden = await runTriggerPoll(state, { ...BASE_OPTIONS, pageSize: 5 }, deps);
	assert.deepEqual(hidden, []);

	// Changing the resource resets the baseline; the first poll returns null.
	pages.first = { items: [like(40, '2026-02-01T00:00:00Z')], nextHref: null };
	deps.now = 60 * 60_000;
	const afterReset = await runTriggerPoll(
		state,
		{ ...BASE_OPTIONS, resource: 'playlist', pageSize: 5 },
		deps,
	);
	assert.equal(afterReset, null);
	assert.equal(state.scInitialized, true);
});
