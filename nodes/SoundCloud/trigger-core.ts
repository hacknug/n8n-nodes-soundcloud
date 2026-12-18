import type { IDataObject } from 'n8n-workflow';

import type { AuthMode, LikePage, LikeResource, NormalizedLike } from './api';
import { filterBlocked, SoundCloudApiError } from './api';

const KNOWN_LIMIT = 100;
const MAX_SCAN_PAGES_PER_POLL = 5;
const MAX_SCAN_ITEMS = 1000;

export interface TriggerOptions {
	authMode: AuthMode;
	resource: LikeResource;
	account: string;
	pageSize: number;
	pollIntervalMinutes: number;
	includeBlocked: boolean;
}

export interface TriggerDeps {
	now: number;
	resolveUser(account: string): Promise<number>;
	fetchPage(args: {
		userId: number;
		limit: number;
		nextHref?: string | null;
	}): Promise<LikePage>;
}

interface PendingScan {
	items: NormalizedLike[];
	nextHref: string | null;
}

interface TriggerState {
	scopeKey?: string;
	initialized?: boolean;
	userId?: number;
	lastPollAt?: number;
	known?: string[];
	watermarkLikedAt?: string | null;
	scan?: PendingScan;
	pending?: NormalizedLike[];
}

const STATE_KEYS = [
	'scScopeKey',
	'scInitialized',
	'scUserId',
	'scLastPollAt',
	'scKnown',
	'scWatermarkLikedAt',
	'scScan',
	'scPending',
] as const;

function resetTriggerState(state: IDataObject): void {
	for (const key of STATE_KEYS) delete state[key];
}

// The persisted object uses the sc* keys; this adapter keeps the state machine readable.
function loadState(state: IDataObject): TriggerState {
	const s = state as Record<string, unknown>;
	const scan = s.scScan;
	return {
		scopeKey: typeof s.scScopeKey === 'string' ? s.scScopeKey : undefined,
		initialized: s.scInitialized === true,
		userId: typeof s.scUserId === 'number' ? s.scUserId : undefined,
		lastPollAt: typeof s.scLastPollAt === 'number' ? s.scLastPollAt : undefined,
		known: Array.isArray(s.scKnown) ? s.scKnown.map(String) : [],
		watermarkLikedAt: typeof s.scWatermarkLikedAt === 'string' ? s.scWatermarkLikedAt : null,
		scan:
			scan && typeof scan === 'object' && Array.isArray((scan as PendingScan).items)
				? (scan as PendingScan)
				: undefined,
		pending: Array.isArray(s.scPending) ? (s.scPending as NormalizedLike[]) : [],
	};
}

function storeState(state: IDataObject, s: TriggerState): void {
	state.scScopeKey = s.scopeKey;
	state.scInitialized = s.initialized === true;
	if (s.userId !== undefined) state.scUserId = s.userId;
	if (s.lastPollAt !== undefined) state.scLastPollAt = s.lastPollAt;
	state.scKnown = s.known ?? [];
	state.scWatermarkLikedAt = s.watermarkLikedAt ?? null;
	if (s.scan) state.scScan = s.scan as unknown as IDataObject;
	else delete state.scScan;
	state.scPending = (s.pending ?? []) as unknown as IDataObject[];
}

function isOlderThanWatermark(item: NormalizedLike, watermark: string | null): boolean {
	if (!watermark || !item.liked_at) return false;
	const itemTime = Date.parse(item.liked_at);
	const watermarkTime = Date.parse(watermark);
	return Number.isFinite(itemTime) && Number.isFinite(watermarkTime) && itemTime < watermarkTime;
}

function maxLikedAt(items: NormalizedLike[], current: string | null): string | null {
	let best = current;
	let bestTime = best ? Date.parse(best) : Number.NEGATIVE_INFINITY;
	for (const item of items) {
		if (!item.liked_at) continue;
		const time = Date.parse(item.liked_at);
		if (Number.isFinite(time) && time > bestTime) {
			best = item.liked_at;
			bestTime = time;
		}
	}
	return best;
}

function scopeKeyFor(options: TriggerOptions): string {
	return `${options.authMode}:${options.resource}:${options.account.trim()}`;
}

export async function runTriggerPoll(
	staticData: IDataObject,
	options: TriggerOptions,
	deps: TriggerDeps,
): Promise<NormalizedLike[] | null> {
	const scopeKey = scopeKeyFor(options);
	const existing = loadState(staticData);
	if (existing.scopeKey !== scopeKey) {
		resetTriggerState(staticData);
		storeState(staticData, {
			scopeKey,
			initialized: false,
			known: [],
			watermarkLikedAt: null,
			pending: [],
		});
	}
	const s = loadState(staticData);
	s.scopeKey = scopeKey;

	if (s.initialized) {
		const intervalMs = Math.max(options.pollIntervalMinutes, 0) * 60_000;
		if (s.lastPollAt !== undefined && deps.now - s.lastPollAt < intervalMs) return null;
	}

	s.lastPollAt = deps.now;
	if (s.userId === undefined) {
		s.userId = await deps.resolveUser(options.account);
	}
	storeState(staticData, s);
	const userId = s.userId;

	if (!s.initialized) {
		const page = await deps.fetchPage({ userId, limit: options.pageSize });
		s.known = page.items.slice(0, KNOWN_LIMIT).map((item) => String(item.id));
		s.watermarkLikedAt = maxLikedAt(page.items, null);
		s.pending = [];
		s.scan = undefined;
		s.initialized = true;
		s.lastPollAt = deps.now;
		storeState(staticData, s);
		return null;
	}

	if ((s.pending ?? []).length > 0) {
		const batch = (s.pending ?? []).splice(0, Math.max(1, options.pageSize));
		s.pending = s.pending ?? [];
		storeState(staticData, s);
		return filterBlocked(batch, options.includeBlocked);
	}

	const scan: PendingScan = s.scan ?? { items: [], nextHref: null };
	const known = new Set(s.known ?? []);
	const collected = new Set(scan.items.map((item) => String(item.id)));
	let completed = false;
	let pagesThisPoll = 0;

	while (!completed && pagesThisPoll < MAX_SCAN_PAGES_PER_POLL) {
		const page = await deps.fetchPage({
			userId,
			limit: options.pageSize,
			nextHref: scan.nextHref,
		});
		pagesThisPoll++;

		for (const item of page.items) {
			const key = String(item.id);
			if (known.has(key)) {
				completed = true;
				break;
			}
			if (isOlderThanWatermark(item, s.watermarkLikedAt ?? null)) {
				completed = true;
				break;
			}
			if (collected.has(key)) continue;
			scan.items.push(item);
			collected.add(key);
		}
		if (completed) break;

		if (!page.nextHref) {
			completed = true;
			scan.nextHref = null;
			break;
		}
		scan.nextHref = page.nextHref;
		if (scan.items.length > MAX_SCAN_ITEMS) {
			throw new SoundCloudApiError(
				`Could not find a previously seen like to anchor the scan after ${scan.items.length} items. If you unliked many recent tracks, reset this trigger's saved state (re-add the node or change the account and back).`,
			);
		}
	}

	if (!completed) {
		s.scan = scan;
		storeState(staticData, s);
		return null;
	}

	s.scan = undefined;
	if (scan.items.length === 0) {
		storeState(staticData, s);
		return null;
	}

	const newestFirst = scan.items;
	const oldestFirst = [...newestFirst].reverse();
	s.known = [
		...newestFirst.map((item) => String(item.id)),
		...(s.known ?? []),
	].slice(0, KNOWN_LIMIT);
	s.watermarkLikedAt = maxLikedAt(newestFirst, s.watermarkLikedAt ?? null);
	s.pending = oldestFirst;
	const batch = s.pending.splice(0, Math.max(1, options.pageSize));
	storeState(staticData, s);
	return filterBlocked(batch, options.includeBlocked);
}
