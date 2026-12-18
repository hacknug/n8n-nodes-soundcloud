import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { runActionBatch } from './action-core';
import type { HttpRequest, LikeResource } from './api';
import { fetchLikesPage, readCredentials, resolveUserId } from './api';
import { toNodeError } from './node-utils';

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

const operationProperty: INodeProperties = {
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	noDataExpression: true,
	default: 'getAll',
	options: [
		{
			name: 'Get Many',
			value: 'getAll',
			action: 'Get many liked items',
			description: 'Get liked items from a public SoundCloud profile',
		},
	],
};

export class SoundCloud implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'SoundCloud',
		name: 'soundCloud',
		icon: {
			light: 'file:soundcloud.svg',
			dark: 'file:soundcloud.dark.svg',
		},
		group: ['input'],
		version: [1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Get publicly liked tracks, playlists and stations from SoundCloud',
		defaults: {
			name: 'SoundCloud',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'soundCloudApi',
				required: true,
				testedBy: 'SoundCloud',
			},
		],
		properties: [
			resourceProperty,
			operationProperty,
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
				displayName: 'Return All Remaining',
				name: 'returnAll',
				type: 'boolean',
				default: false,
				required: true,
				description: 'Whether to return all results or only up to a given limit',
			},
			{
				displayName: 'Batch Size',
				name: 'batchSize',
				type: 'number',
				default: 200,
				typeOptions: {
					minValue: 1,
					maxValue: 200,
				},
				displayOptions: {
					show: {
						returnAll: [false],
					},
				},
				required: true,
				description:
					'Maximum number of items to return in this run. SoundCloud allows up to 200 per page.',
			},
			{
				displayName: 'Include Blocked',
				name: 'includeBlocked',
				type: 'boolean',
				default: false,
				required: true,
				description: 'Whether to include likes that SoundCloud reports as blocked/unplayable',
			},
			{
				displayName: 'Reset Cursor',
				name: 'resetCursor',
				type: 'boolean',
				default: false,
				required: true,
				description:
					'Whether to discard the saved backfill position and start again from the most recent like',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const inputItems = items.length > 0 ? items : [{ json: {}, pairedItem: { item: 0 } }];
		const returnData: INodeExecutionData[] = [];
		const staticData = this.getWorkflowStaticData('node') as IDataObject;

		for (let itemIndex = 0; itemIndex < inputItems.length; itemIndex++) {
			try {
				const credentials = readCredentials(
					await this.getCredentials('soundCloudApi', itemIndex),
				);
				const resource = this.getNodeParameter('resource', itemIndex) as LikeResource;
				const operation = this.getNodeParameter('operation', itemIndex) as string;
				if (operation !== 'getAll') {
					throw new NodeOperationError(this.getNode(), `Unsupported operation: ${operation}`, {
						itemIndex,
					});
				}
				const account = this.getNodeParameter('account', itemIndex) as string;
				const returnAll = this.getNodeParameter('returnAll', itemIndex) as boolean;
				const batchSize = this.getNodeParameter('batchSize', itemIndex, 200) as number;
				const includeBlocked = this.getNodeParameter(
					'includeBlocked',
					itemIndex,
				) as boolean;
				const resetCursor = this.getNodeParameter('resetCursor', itemIndex) as boolean;

				const request: HttpRequest = (options) => this.helpers.httpRequest(options);
				const results = await runActionBatch(
					staticData,
					{
						authMode: credentials.authMode,
						resource,
						account,
						pageSize: batchSize,
						includeBlocked,
						returnAll,
						resetCursor,
					},
					{
						resolveUser: (identifier) => resolveUserId(request, credentials, identifier),
						fetchPage: ({ userId, limit: pageLimit, nextHref }) =>
							fetchLikesPage(request, credentials, {
								resource,
								userId,
								limit: pageLimit,
								nextHref,
								includeBlocked,
							}),
					},
				);

				for (const result of results) {
					returnData.push({
						json: result as unknown as IDataObject,
						pairedItem: { item: itemIndex },
					});
				}
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: error instanceof Error ? error.message : String(error) },
						pairedItem: { item: itemIndex },
					});
					continue;
				}
				throw toNodeError(this.getNode(), error, itemIndex);
			}
		}

		return [returnData];
	}
}
