import type {
	IDataObject,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
	IPollFunctions,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import type { HttpRequest, LikeResource } from './api';
import { fetchLikesPage, filterBlocked, readCredentials, resolveUserId } from './api';
import { toNodeError } from './node-utils';
import { runTriggerPoll } from './trigger-core';

const resourceProperty: INodeProperties = {
	displayName: 'Resource',
	name: 'resource',
	type: 'options',
	noDataExpression: true,
	default: 'track',
	options: [
		{
			name: 'Liked Track',
			value: 'track',
			description: 'Tracks liked by the account',
		},
		{
			name: 'Liked Playlist or Album',
			value: 'playlist',
			description: 'Playlists and albums liked by the account',
		},
		{
			name: 'Liked System Playlist (Station)',
			value: 'systemPlaylist',
			description: 'Liked stations; requires SoundCloud app credentials',
		},
	],
};

export class SoundCloudTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'SoundCloud Trigger',
		name: 'soundCloudTrigger',
		icon: {
			light: 'file:soundcloud.svg',
			dark: 'file:soundcloud.dark.svg',
		},
		group: ['trigger'],
		version: [1],
		subtitle: '={{$parameter["resource"]}}',
		description: 'Starts a workflow when a SoundCloud profile likes a new track, playlist or station',
		defaults: {
			name: 'SoundCloud Trigger',
		},
		polling: true,
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'soundCloudApi',
				required: true,
				testedBy: 'SoundCloud Trigger',
			},
		],
		properties: [
			resourceProperty,
			{
				displayName: 'Account',
				name: 'account',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. hack_nug or 445857',
				description:
					'SoundCloud profile slug or numeric user ID. Numeric IDs keep working if the profile is renamed.',
			},
			{
				displayName: 'Batch Size',
				name: 'pageSize',
				type: 'number',
				default: 50,
				required: true,
				typeOptions: {
					minValue: 1,
					maxValue: 200,
				},
				description:
					"Maximum number of likes to emit per poll and request. SoundCloud's default page size is 50; its maximum is 200.",
			},
			{
				displayName: 'Poll Interval (Minutes)',
				name: 'pollIntervalMinutes',
				type: 'number',
				default: 30,
				required: true,
				typeOptions: {
					minValue: 1,
					maxValue: 10080,
				},
				description:
					"How often to check for new likes. SoundCloud's official API allows 500 likes requests per 24 hours per app (shared with backfills); 30 minutes is about 48 requests/day. The node skips API calls until this interval has passed.",
			},
			{
				displayName: 'Include Blocked',
				name: 'includeBlocked',
				type: 'boolean',
				default: false,
				required: true,
				description: 'Whether to include likes that SoundCloud reports as blocked/unplayable',
			},
		],
	};

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		try {
			const credentials = readCredentials(await this.getCredentials('soundCloudApi'));
			const resource = this.getNodeParameter('resource') as LikeResource;
			const account = this.getNodeParameter('account') as string;
			const pageSize = this.getNodeParameter('pageSize') as number;
			const pollIntervalMinutes = this.getNodeParameter('pollIntervalMinutes') as number;
			const includeBlocked = this.getNodeParameter('includeBlocked') as boolean;
			const request: HttpRequest = (options) => this.helpers.httpRequest(options);
			const resolveUser = (identifier: string) => resolveUserId(request, credentials, identifier);
			const fetchPage = (args: {
				userId: number;
				limit: number;
				nextHref?: string | null;
			}) =>
				fetchLikesPage(request, credentials, {
					resource,
					userId: args.userId,
					limit: args.limit,
					nextHref: args.nextHref,
					includeBlocked,
				});

			if (this.getMode() === 'manual') {
				const userId = await resolveUser(account);
				const page = await fetchPage({ userId, limit: pageSize });
				const sample = filterBlocked(page.items, includeBlocked);
				if (sample.length === 0) return null;
				return [sample.map((item) => ({ json: item as unknown as IDataObject }))];
			}

			const staticData = this.getWorkflowStaticData('node') as IDataObject;
			const items = await runTriggerPoll(
				staticData,
				{
					authMode: credentials.authMode,
					resource,
					account,
					pageSize,
					pollIntervalMinutes,
					includeBlocked,
				},
				{ now: Date.now(), resolveUser, fetchPage },
			);
			if (!items || items.length === 0) return null;
			return [items.map((item) => ({ json: item as unknown as IDataObject }))];
		} catch (error) {
			throw toNodeError(this.getNode(), error);
		}
	}
}
