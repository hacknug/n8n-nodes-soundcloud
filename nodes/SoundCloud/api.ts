import { createHash } from 'crypto';
import type { IHttpRequestOptions } from 'n8n-workflow';

export type AuthMode = 'app' | 'web';
export type LikeResource = 'track' | 'playlist' | 'systemPlaylist';

export interface SoundCloudCredentials {
	authMode: AuthMode;
	clientId: string;
	clientSecret: string;
}

export interface NormalizedUser {
	id: number | null;
	urn: string | null;
	username: string | null;
	permalink: string | null;
	permalink_url: string | null;
	avatar_url: string | null;
}

export interface NormalizedLike {
	resource: LikeResource;
	id: number;
	urn: string | null;
	kind: string;
	title: string;
	description: string | null;
	user: NormalizedUser | null;
	permalink_url: string | null;
	artwork_url: string | null;
	duration: number | null;
	track_count: number | null;
	liked_at: string | null;
	blocked: boolean;
	access: 'playable' | 'preview' | 'blocked' | null;
	downloadable: boolean;
}

export interface LikePage {
	items: NormalizedLike[];
	nextHref: string | null;
}

export type HttpRequest = (options: IHttpRequestOptions) => Promise<unknown>;

export class SoundCloudApiError extends Error {
	readonly status?: number;
	readonly body?: unknown;

	constructor(message: string, status?: number, body?: unknown) {
		super(message);
		this.name = 'SoundCloudApiError';
		this.status = status;
		this.body = body;
	}
}

export const MAX_PAGE_SIZE = 200;

const OFFICIAL_BASE = 'https://api.soundcloud.com';
const WEB_BASE = 'https://api-v2.soundcloud.com';
const TOKEN_URL = 'https://secure.soundcloud.com/oauth/token';
const WEB_HOME_URL = 'https://soundcloud.com/';
const WEB_CLIENT_TTL_MS = 60 * 60 * 1000;
const WEB_HEADERS = {
	Accept: 'application/json',
	Origin: 'https://soundcloud.com',
	Referer: 'https://soundcloud.com/',
};

const tokenCache = new Map<string, { token: string; expiresAt: number }>();
const tokenInFlight = new Map<string, Promise<string>>();
let webClientCache: { id: string; fetchedAt: number } | undefined;

export function clearSoundCloudCaches(): void {
	tokenCache.clear();
	tokenInFlight.clear();
	webClientCache = undefined;
}

export function readCredentials(raw: unknown): SoundCloudCredentials {
	const record = isRecord(raw) ? raw : {};
	return {
		authMode: record.authMode === 'app' ? 'app' : 'web',
		clientId: typeof record.clientId === 'string' ? record.clientId.trim() : '',
		clientSecret: typeof record.clientSecret === 'string' ? record.clientSecret.trim() : '',
	};
}

export function filterBlocked(items: NormalizedLike[], includeBlocked: boolean): NormalizedLike[] {
	return includeBlocked ? items : items.filter((item) => !item.blocked);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null {
	return typeof value === 'string' && value.length > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
	if (typeof value === 'number' && Number.isFinite(value)) return value;
	if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
		return Number(value);
	}
	return null;
}

function toText(body: unknown): string {
	if (typeof body === 'string') return body;
	if (body && typeof Buffer !== 'undefined' && Buffer.isBuffer(body)) {
		return body.toString('utf8');
	}
	if (body instanceof Uint8Array) return Buffer.from(body).toString('utf8');
	return typeof body === 'object' ? JSON.stringify(body) : String(body ?? '');
}

function parseJsonBody(body: unknown): unknown {
	if (typeof body === 'string') {
		try {
			return JSON.parse(body);
		} catch {
			return body;
		}
	}
	if (body && typeof Buffer !== 'undefined' && Buffer.isBuffer(body)) {
		return parseJsonBody(body.toString('utf8'));
	}
	if (body instanceof Uint8Array) return parseJsonBody(Buffer.from(body).toString('utf8'));
	return body;
}

interface FullResponse {
	statusCode: number;
	headers: Record<string, unknown>;
	body: unknown;
}

async function doRequest(
	request: HttpRequest,
	options: IHttpRequestOptions,
): Promise<FullResponse> {
	const response = await request({
		...options,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	});
	if (isRecord(response) && typeof response.statusCode === 'number') {
		return {
			statusCode: response.statusCode,
			headers: isRecord(response.headers) ? response.headers : {},
			body: response.body,
		};
	}
	return { statusCode: 200, headers: {}, body: response };
}

function getHeader(headers: Record<string, unknown>, name: string): string | undefined {
	const wanted = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === wanted) {
			if (Array.isArray(value)) return value.length ? String(value[0]) : undefined;
			if (value === undefined || value === null) return undefined;
			return String(value);
		}
	}
	return undefined;
}

function extractErrorMessage(body: unknown): string {
	const parsed = parseJsonBody(body);
	if (isRecord(parsed)) {
		for (const key of ['error_description', 'message', 'error']) {
			const value = parsed[key];
			if (typeof value === 'string' && value.trim()) return value.trim();
		}
	}
	if (typeof parsed === 'string' && parsed.trim()) return parsed.trim().slice(0, 200);
	return '';
}

function apiError(prefix: string, response: FullResponse, body: unknown): SoundCloudApiError {
	const parsed = parseJsonBody(body);
	const detail = extractErrorMessage(parsed);
	let message = `${prefix} (HTTP ${response.statusCode})`;
	if (response.statusCode === 429) {
		const retryAfter = getHeader(response.headers, 'retry-after');
		message =
			'SoundCloud rate limit exceeded (HTTP 429). Increase the poll interval or use smaller batches';
		if (retryAfter) message += `; retry after ${retryAfter} seconds`;
	} else if (response.statusCode === 401 || response.statusCode === 403) {
		message = `${prefix}: credentials or access rejected (HTTP ${response.statusCode})`;
	} else if (response.statusCode === 404) {
		message = `${prefix}: resource not found (HTTP 404)`;
	}
	if (detail && response.statusCode !== 429) message += `: ${detail}`;
	return new SoundCloudApiError(message, response.statusCode, parsed);
}

function tokenKey(credentials: SoundCloudCredentials): string {
	return createHash('sha256')
		.update(`${credentials.clientId}:${credentials.clientSecret}`)
		.digest('hex');
}

function requireAppCredentials(credentials: SoundCloudCredentials): {
	clientId: string;
	clientSecret: string;
} {
	if (!credentials.clientId || !credentials.clientSecret) {
		throw new SoundCloudApiError(
			'SoundCloud app credentials are incomplete. Add a Client ID and Client Secret in the SoundCloud API credential, or switch its Authentication to Personal Web Fallback.',
		);
	}
	return { clientId: credentials.clientId, clientSecret: credentials.clientSecret };
}

export async function getOfficialToken(
	request: HttpRequest,
	credentials: SoundCloudCredentials,
): Promise<string> {
	const { clientId, clientSecret } = requireAppCredentials(credentials);
	const key = tokenKey(credentials);
	const cached = tokenCache.get(key);
	if (cached && cached.expiresAt > Date.now() + 30_000) return cached.token;
	const inflight = tokenInFlight.get(key);
	if (inflight) return inflight;

	const promise = (async () => {
		const response = await doRequest(request, {
			method: 'POST',
			url: TOKEN_URL,
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/x-www-form-urlencoded',
				Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
			},
			body: new URLSearchParams({
				grant_type: 'client_credentials',
			}).toString(),
		});
		const body = parseJsonBody(response.body);
		if (response.statusCode >= 400) {
			throw apiError('SoundCloud token request failed', response, body);
		}
		if (!isRecord(body) || typeof body.access_token !== 'string' || !body.access_token) {
			throw new SoundCloudApiError('SoundCloud token response did not include an access_token');
		}
		const expiresInRaw = numberOrNull(body.expires_in);
		const expiresIn = expiresInRaw && expiresInRaw > 0 ? expiresInRaw : 3600;
		tokenCache.set(key, {
			token: body.access_token,
			expiresAt: Date.now() + expiresIn * 1000,
		});
		return body.access_token;
	})();

	tokenInFlight.set(key, promise);
	try {
		return await promise;
	} finally {
		tokenInFlight.delete(key);
	}
}

function rememberWebClientId(id: string): string {
	webClientCache = { id, fetchedAt: Date.now() };
	return id;
}

function forgetWebClientId(): void {
	webClientCache = undefined;
}

export async function getWebClientId(request: HttpRequest): Promise<string> {
	if (webClientCache && Date.now() - webClientCache.fetchedAt < WEB_CLIENT_TTL_MS) {
		return webClientCache.id;
	}
	const response = await doRequest(request, {
		method: 'GET',
		url: WEB_HOME_URL,
		headers: {
			Accept: 'text/html,application/xhtml+xml',
			'User-Agent':
				'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
		},
	});
	if (response.statusCode >= 400) {
		throw apiError('Could not load SoundCloud website', response, response.body);
	}
	const html = toText(response.body);
	const match =
		html.match(
			/"hydratable"\s*:\s*"apiClient"\s*,\s*"data"\s*:\s*\{\s*"id"\s*:\s*"([^"]+)"/,
		) ?? html.match(/"apiClient"[^}]{0,200}?"id"\s*:\s*"([A-Za-z0-9_-]{8,})"/);
	if (!match) {
		throw new SoundCloudApiError(
			'Could not extract SoundCloud web client ID. SoundCloud may have changed their website; use SoundCloud app credentials instead.',
		);
	}
	return rememberWebClientId(match[1]);
}

function buildUrl(base: string, nextHref: string | null | undefined, params: Record<string, string | undefined>): string {
	const url = nextHref ? new URL(nextHref, base) : new URL(base);
	// Preserve the cursor/offset params from nextHref; override only what this call needs.
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined) continue;
		if (key === 'client_id') url.searchParams.set(key, value);
		else url.searchParams.set(key, value);
	}
	return url.toString();
}

async function webGet(
	request: HttpRequest,
	buildUrl: (clientId: string) => string,
): Promise<unknown> {
	let refreshed = false;
	for (;;) {
		const clientId = await getWebClientId(request);
		const response = await doRequest(request, {
			method: 'GET',
			url: buildUrl(clientId),
			headers: WEB_HEADERS,
		});
		if ((response.statusCode === 401 || response.statusCode === 403) && !refreshed) {
			forgetWebClientId();
			refreshed = true;
			continue;
		}
		const body = parseJsonBody(response.body);
		if (response.statusCode >= 400) {
			throw apiError('SoundCloud web request failed', response, body);
		}
		return body;
	}
}

export function normalizeLike(rawItem: unknown, resource: LikeResource): NormalizedLike | null {
	if (!isRecord(rawItem)) return null;
	const wrapper = rawItem;
	const wrapperKey =
		resource === 'track' ? 'track' : resource === 'playlist' ? 'playlist' : 'system_playlist';
	const wrapped = wrapper[wrapperKey];
	const raw: Record<string, unknown> = isRecord(wrapped) ? wrapped : wrapper;

	const id = numberOrNull(raw.id);
	if (id === null) return null;

	const isLikeWrapper = raw !== wrapper && (wrapper.kind === 'like' || 'created_at' in wrapper);
	const likedAt =
		stringOrNull(raw.liked_at) ??
		(isLikeWrapper ? stringOrNull(wrapper.created_at) : null) ??
		stringOrNull(wrapper.liked_at);

	const blocked = raw.access === 'blocked' || raw.policy === 'BLOCK';
	const rawAccess = raw.access;
	const access =
		rawAccess === 'playable' || rawAccess === 'preview' || rawAccess === 'blocked'
			? rawAccess
			: blocked
				? 'blocked'
				: null;

	const userRecord = isRecord(raw.user) ? raw.user : null;
	const user: NormalizedUser | null = userRecord
		? {
				id: numberOrNull(userRecord.id),
				urn: stringOrNull(userRecord.urn),
				username: stringOrNull(userRecord.username),
				permalink: stringOrNull(userRecord.permalink),
				permalink_url: stringOrNull(userRecord.permalink_url),
				avatar_url: stringOrNull(userRecord.avatar_url),
			}
		: null;

	const defaultKind =
		resource === 'track' ? 'track' : resource === 'playlist' ? 'playlist' : 'system-playlist';

	return {
		resource,
		id,
		urn: stringOrNull(raw.urn),
		kind: stringOrNull(raw.kind) ?? defaultKind,
		title: stringOrNull(raw.title) ?? '',
		description: stringOrNull(raw.description),
		user,
		permalink_url: stringOrNull(raw.permalink_url),
		artwork_url: stringOrNull(raw.artwork_url),
		duration: numberOrNull(raw.duration),
		track_count: numberOrNull(raw.track_count),
		liked_at: likedAt,
		blocked,
		access,
		downloadable: raw.downloadable === true,
	};
}

export function parseAccountIdentifier(identifier: string): {
	numericId?: number;
	slug?: string;
} {
	const trimmed = identifier.trim();
	if (!trimmed) {
		throw new SoundCloudApiError('SoundCloud account slug or numeric user ID is required');
	}
	if (/^\d+$/.test(trimmed)) return { numericId: Number(trimmed) };
	const fromUrl = trimmed.match(/soundcloud\.com\/([^/?#]+)/i);
	let slug = fromUrl ? fromUrl[1] : trimmed;
	slug = slug.replace(/^@+/, '').replace(/^\/+|\/+$/g, '');
	if (!slug) {
		throw new SoundCloudApiError('SoundCloud account slug or numeric user ID is required');
	}
	return { slug };
}

function extractUserIdFromLocation(location: string): number | null {
	const decoded = decodeURIComponent(location);
	const match =
		decoded.match(/users(?:\/|:)+(?:soundcloud:users:)?(\d+)/i) ??
		decoded.match(/(\d+)\s*$/);
	return match ? Number(match[1]) : null;
}

function extractUserIdFromPayload(payload: unknown): number | null {
	if (!isRecord(payload)) return null;
	const id = numberOrNull(payload.id);
	if (id !== null) return id;
	if (typeof payload.urn === 'string') {
		const match = payload.urn.match(/soundcloud:users:(\d+)/);
		if (match) return Number(match[1]);
	}
	return null;
}

export async function resolveUserId(
	request: HttpRequest,
	credentials: SoundCloudCredentials,
	identifier: string,
): Promise<number> {
	const parsed = parseAccountIdentifier(identifier);
	if (parsed.numericId !== undefined) return parsed.numericId;
	const slug = parsed.slug!;
	const profileUrl = `https://soundcloud.com/${encodeURIComponent(slug)}`;

	if (credentials.authMode === 'app') {
		const token = await getOfficialToken(request, credentials);
		const response = await doRequest(request, {
			method: 'GET',
			url: `${OFFICIAL_BASE}/resolve`,
			qs: { url: profileUrl },
			headers: { Accept: 'application/json', Authorization: `OAuth ${token}` },
			disableFollowRedirect: true,
		});
		if (response.statusCode >= 300 && response.statusCode < 400) {
			const location = getHeader(response.headers, 'location');
			if (location) {
				const fromLocation = extractUserIdFromLocation(location);
				if (fromLocation !== null) return fromLocation;
				const followed = await doRequest(request, {
					method: 'GET',
					url: new URL(location, OFFICIAL_BASE).toString(),
					headers: { Accept: 'application/json', Authorization: `OAuth ${token}` },
				});
				const followedBody = parseJsonBody(followed.body);
				const followedId = extractUserIdFromPayload(followedBody);
				if (followedId !== null) return followedId;
			}
		}
		const body = parseJsonBody(response.body);
		if (response.statusCode >= 400) {
			throw apiError(`Could not resolve SoundCloud account "${slug}"`, response, body);
		}
		const id = extractUserIdFromPayload(body);
		if (id !== null) return id;
		throw new SoundCloudApiError(`Could not resolve SoundCloud account "${slug}"`);
	}

	const body = await webGet(
		request,
		(clientId) =>
			`${WEB_BASE}/resolve?url=${encodeURIComponent(profileUrl)}&client_id=${encodeURIComponent(clientId)}`,
	);
	const id = extractUserIdFromPayload(body);
	if (id === null) {
		throw new SoundCloudApiError(`Could not resolve SoundCloud account "${slug}"`);
	}
	return id;
}

export async function fetchLikesPage(
	request: HttpRequest,
	credentials: SoundCloudCredentials,
	args: {
		resource: LikeResource;
		userId: number;
		limit: number;
		nextHref?: string | null;
		includeBlocked?: boolean;
	},
): Promise<LikePage> {
	const limit = Math.min(Math.max(Math.trunc(args.limit) || 1, 1), MAX_PAGE_SIZE);
	let body: unknown;

	if (credentials.authMode === 'app') {
		const token = await getOfficialToken(request, credentials);
		const suffix =
			args.resource === 'track'
				? 'tracks'
				: args.resource === 'playlist'
					? 'playlists'
					: 'system-playlists';
		const userUrn = `soundcloud:users:${args.userId}`;
		const defaultUrl = `${OFFICIAL_BASE}/users/${userUrn}/likes/${suffix}`;
		const params: Record<string, string | undefined> = {
			limit: String(limit),
			linked_partitioning: 'true',
		};
		if (args.resource === 'track') {
			params.access = args.includeBlocked ? 'playable,preview,blocked' : 'playable,preview';
		}
		const url = buildUrl(defaultUrl, args.nextHref, params);
		const response = await doRequest(request, {
			method: 'GET',
			url,
			headers: { Accept: 'application/json', Authorization: `OAuth ${token}` },
		});
		body = parseJsonBody(response.body);
		if (response.statusCode >= 400) {
			throw apiError('SoundCloud API request failed', response, body);
		}
	} else {
		if (args.resource === 'systemPlaylist') {
			throw new SoundCloudApiError(
				'Liked System Playlists require SoundCloud app credentials (Client ID and Client Secret from a SoundCloud app). Personal Web Fallback cannot access them.',
			);
		}
		const suffix = args.resource === 'track' ? 'track_likes' : 'playlist_likes';
		const defaultUrl = `${WEB_BASE}/users/${args.userId}/${suffix}`;
		body = await webGet(request, (clientId) =>
			buildUrl(defaultUrl, args.nextHref, {
				limit: String(limit),
				client_id: clientId,
			}),
		);
	}

	if (!isRecord(body) || !Array.isArray(body.collection)) {
		throw new SoundCloudApiError('Unexpected SoundCloud response: missing collection');
	}
	const items = body.collection
		.map((item) => normalizeLike(item, args.resource))
		.filter((item): item is NormalizedLike => item !== null);
	return {
		items,
		nextHref: stringOrNull(body.next_href),
	};
}
