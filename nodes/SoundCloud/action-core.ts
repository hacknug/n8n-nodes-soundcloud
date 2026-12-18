import type { IDataObject } from 'n8n-workflow';

import type { AuthMode, LikePage, LikeResource, NormalizedLike } from './api';
import { filterBlocked, MAX_PAGE_SIZE } from './api';

export interface ActionOptions {
	authMode: AuthMode;
	resource: LikeResource;
	account: string;
	pageSize: number;
	includeBlocked: boolean;
	returnAll: boolean;
	resetCursor: boolean;
}

export interface ActionDeps {
	resolveUser(account: string): Promise<number>;
	fetchPage(args: {
		userId: number;
		limit: number;
		nextHref?: string | null;
	}): Promise<LikePage>;
}

interface ActionState {
	scopeKey?: string;
	resolvedKey?: string;
	userId?: number;
	started?: boolean;
	nextHref?: string | null;
}

const ACTION_KEYS = [
	'scActionScope',
	'scActionResolvedKey',
	'scActionUserId',
	'scActionStarted',
	'scActionNextHref',
] as const;

function clearActionState(state: IDataObject): void {
	for (const key of ACTION_KEYS) delete state[key];
}

function loadActionState(state: IDataObject): ActionState {
	return {
		scopeKey: typeof state.scActionScope === 'string' ? state.scActionScope : undefined,
		resolvedKey:
			typeof state.scActionResolvedKey === 'string' ? state.scActionResolvedKey : undefined,
		userId: typeof state.scActionUserId === 'number' ? state.scActionUserId : undefined,
		started: state.scActionStarted === true,
		nextHref:
			typeof state.scActionNextHref === 'string' ? state.scActionNextHref : state.scActionNextHref === null ? null : undefined,
	};
}

function storeActionState(state: IDataObject, s: ActionState): void {
	state.scActionScope = s.scopeKey;
	if (s.resolvedKey !== undefined) state.scActionResolvedKey = s.resolvedKey;
	else delete state.scActionResolvedKey;
	if (s.userId !== undefined) state.scActionUserId = s.userId;
	else delete state.scActionUserId;
	state.scActionStarted = s.started === true;
	if (s.nextHref === undefined) delete state.scActionNextHref;
	else state.scActionNextHref = s.nextHref;
}

export async function runActionBatch(
	staticData: IDataObject,
	options: ActionOptions,
	deps: ActionDeps,
): Promise<NormalizedLike[]> {
	const scopeKey = `${options.authMode}:${options.resource}:${options.account.trim()}`;
	const resolvedKey = `${options.authMode}:${options.account.trim()}`;
	let s = loadActionState(staticData);

	if (s.scopeKey !== scopeKey || options.resetCursor) {
		clearActionState(staticData);
		s = { scopeKey };
		storeActionState(staticData, s);
	}

	if (s.resolvedKey !== resolvedKey || s.userId === undefined) {
		s.userId = await deps.resolveUser(options.account);
		s.resolvedKey = resolvedKey;
		storeActionState(staticData, s);
	}
	const userId = s.userId;

	if (s.started && s.nextHref === null) {
		return [];
	}

	if (options.returnAll) {
		const all: NormalizedLike[] = [];
		let nextHref: string | null | undefined = s.started ? s.nextHref ?? undefined : undefined;
		for (;;) {
			const page = await deps.fetchPage({ userId, limit: MAX_PAGE_SIZE, nextHref });
			s.started = true;
			all.push(...filterBlocked(page.items, options.includeBlocked));
			nextHref = page.nextHref;
			s.nextHref = nextHref;
			storeActionState(staticData, s);
			if (!nextHref) break;
		}
		return all;
	}

	const page = await deps.fetchPage({
		userId,
		limit: Math.min(Math.max(Math.trunc(options.pageSize) || 1, 1), MAX_PAGE_SIZE),
		nextHref: s.started ? s.nextHref ?? undefined : undefined,
	});
	s.started = true;
	s.nextHref = page.nextHref;
	storeActionState(staticData, s);
	return filterBlocked(page.items, options.includeBlocked);
}
