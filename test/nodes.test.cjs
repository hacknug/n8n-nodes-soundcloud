const test = require('node:test');
const assert = require('node:assert/strict');

const { SoundCloud } = require('../dist/nodes/SoundCloud/SoundCloud.node.js');
const { SoundCloudTrigger } = require('../dist/nodes/SoundCloud/SoundCloudTrigger.node.js');

function full(statusCode, body, headers = {}) {
	return { statusCode, headers, body };
}

function fakeNode(name) {
	return { name, type: name, typeVersion: 1, parameters: {}, position: [0, 0] };
}

function makeHttp(options) {
	const home = `<html><script>window.__sc_hydration = [{"hydratable":"apiClient","data":{"id":"webclient123456"}}];</script></html>`;
	return async (opts) => {
		if (opts.url === 'https://soundcloud.com/') return full(200, home);
		if (opts.url.startsWith('https://api-v2.soundcloud.com/resolve')) {
			return full(200, { id: 445857, permalink: 'hack_nug' });
		}
		if (opts.url.startsWith('https://api-v2.soundcloud.com/users/445857/track_likes')) {
			return full(200, {
				collection: [
					{
						created_at: '2026-03-01T00:00:00Z',
						kind: 'like',
						track: {
							id: 501,
							kind: 'track',
							title: 'From node',
							user: { id: 1, username: 'someone' },
						},
					},
				],
				next_href: null,
			});
		}
		throw new Error(`unexpected request ${options} ${opts.url}`);
	};
}

test('node descriptions expose the expected parameters and credential flags', () => {
	const action = new SoundCloud().description;
	const trigger = new SoundCloudTrigger().description;
	assert.equal(trigger.polling, true);
	assert.ok(trigger.properties.some((p) => p.name === 'account'));
	assert.ok(trigger.properties.some((p) => p.name === 'pageSize' && p.default === 50));
	assert.ok(trigger.properties.some((p) => p.name === 'pollIntervalMinutes' && p.default === 30));
	assert.ok(action.properties.some((p) => p.name === 'batchSize' && p.default === 200));
	assert.ok(action.properties.some((p) => p.name === 'resetCursor'));
	assert.equal(trigger.credentials[0].name, 'soundCloudApi');
});

test('SoundCloud action execute reads a batch and saves its cursor', async () => {
	const node = new SoundCloud();
	const state = {};
	const params = {
		resource: 'track',
		operation: 'getAll',
		account: 'hack_nug',
		returnAll: false,
		batchSize: 2,
		includeBlocked: false,
		resetCursor: false,
	};
	const context = {
		getInputData: () => [{ json: {} }],
		getNode: () => fakeNode('SoundCloud'),
		getCredentials: async () => ({ authMode: 'web', clientId: '', clientSecret: '' }),
		getNodeParameter: (name) => params[name],
		getWorkflowStaticData: () => state,
		helpers: { httpRequest: makeHttp('action') },
		continueOnFail: () => false,
	};
	const result = await node.execute.call(context);
	assert.equal(result[0].length, 1);
	assert.equal(result[0][0].json.id, 501);
	assert.equal(result[0][0].json.title, 'From node');
	assert.equal(result[0][0].json.liked_at, '2026-03-01T00:00:00Z');
	assert.equal(state.scActionStarted, true);
	assert.equal(state.scActionNextHref, null);
});

test('SoundCloud Trigger manual test returns a sample without changing state', async () => {
	const node = new SoundCloudTrigger();
	const state = {};
	const params = {
		resource: 'track',
		account: 'hack_nug',
		pageSize: 50,
		pollIntervalMinutes: 30,
		includeBlocked: false,
	};
	const context = {
		getNode: () => fakeNode('SoundCloud Trigger'),
		getCredentials: async () => ({ authMode: 'web', clientId: '', clientSecret: '' }),
		getNodeParameter: (name) => params[name],
		getMode: () => 'manual',
		getWorkflowStaticData: () => state,
		helpers: { httpRequest: makeHttp('trigger') },
	};
	const result = await node.poll.call(context);
	assert.equal(result[0][0].json.id, 501);
	assert.deepEqual(state, {});
});
