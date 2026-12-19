import type {
	ICredentialDataDecryptedObject,
	ICredentialTestFunction,
	ICredentialTestFunctions,
	ICredentialsDecrypted,
	ICredentialType,
	Icon,
	INodeCredentialTestResult,
	INodeProperties,
} from 'n8n-workflow';

import type { HttpRequest } from '../nodes/SoundCloud/api';
import { readCredentials, resolveUserId } from '../nodes/SoundCloud/api';

export class SoundCloudApi implements ICredentialType {
	name = 'soundCloudApi';

	displayName = 'SoundCloud API';

	icon: Icon = {
		light: 'file:soundcloud.svg',
		dark: 'file:soundcloud.dark.svg',
	};

	documentationUrl = 'https://github.com/hacknug/n8n-nodes-soundcloud#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'Authentication',
			name: 'authMode',
			type: 'options',
			default: 'web',
			options: [
				{
					name: 'Personal Web Fallback (No App)',
					value: 'web',
					description:
						'Unofficial public web API. No app needed, but unsupported by SoundCloud and may break.',
				},
				{
					name: 'SoundCloud App',
					value: 'app',
					description:
						'Use your own SoundCloud app (requires an active Artist Pro subscription)',
				},
			],
			description: 'Choose how to authenticate with SoundCloud',
		},
		{
			displayName: 'Client ID',
			name: 'clientId',
			type: 'string',
			default: '',
			displayOptions: {
				show: {
					authMode: ['app'],
				},
			},
			description: 'Client ID of your SoundCloud app',
		},
		{
			displayName: 'Client Secret',
			name: 'clientSecret',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			displayOptions: {
				show: {
					authMode: ['app'],
				},
			},
			description: 'Client secret of your SoundCloud app',
		},
	];

	test: ICredentialTestFunction = async function (
		this: ICredentialTestFunctions,
		credential: ICredentialsDecrypted<ICredentialDataDecryptedObject>,
	): Promise<INodeCredentialTestResult> {
		const credentials = readCredentials(credential.data);
		const request: HttpRequest = async (options) => {
			// ICredentialTestFunctions currently exposes only the legacy request helper.
			// eslint-disable-next-line @n8n/community-nodes/no-deprecated-workflow-functions
			return this.helpers.request({
				method: options.method ?? 'GET',
				uri: options.url,
				headers: options.headers,
				qs: options.qs,
				body: options.body,
				json: true,
				resolveWithFullResponse: true,
				simple: false,
				followRedirect: !options.disableFollowRedirect,
				timeout: options.timeout ?? 30_000,
			});
		};

		try {
			await resolveUserId(request, credentials, 'soundcloud');
			return {
				status: 'OK',
				message:
					credentials.authMode === 'app'
						? 'SoundCloud app credentials are valid'
						: 'SoundCloud web fallback is reachable',
			};
		} catch (error) {
			return {
				status: 'Error',
				message: error instanceof Error ? error.message : 'Could not connect to SoundCloud',
			};
		}
	};
}
