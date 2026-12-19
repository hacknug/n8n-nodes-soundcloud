import type {
	IAuthenticate,
	ICredentialDataDecryptedObject,
	ICredentialTestRequest,
	ICredentialType,
	IHttpRequestHelper,
	Icon,
	INodeProperties,
} from 'n8n-workflow';

import type { HttpRequest } from '../nodes/SoundCloud/api';
import { getOfficialToken, getWebClientId, readCredentials } from '../nodes/SoundCloud/api';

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
			displayName: 'Session Token',
			name: 'sessionToken',
			type: 'hidden',
			typeOptions: {
				expirable: true,
				password: true,
			},
			default: '',
		},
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

	async preAuthentication(
		this: IHttpRequestHelper,
		credentials: ICredentialDataDecryptedObject,
	): Promise<ICredentialDataDecryptedObject> {
		const auth = readCredentials(credentials);
		const request: HttpRequest = (options) => this.helpers.httpRequest(options);
		const sessionToken =
			auth.authMode === 'app'
				? await getOfficialToken(request, auth)
				: await getWebClientId(request);
		return { sessionToken };
	}

	authenticate: IAuthenticate = async (credentials, requestOptions) => {
		const auth = readCredentials(credentials);
		const sessionToken =
			typeof credentials.sessionToken === 'string' ? credentials.sessionToken : '';
		if (auth.authMode === 'app') {
			requestOptions.headers = {
				...requestOptions.headers,
				Authorization: `OAuth ${sessionToken}`,
			};
		} else {
			requestOptions.qs = {
				...requestOptions.qs,
				client_id: sessionToken,
			};
		}
		return requestOptions;
	};

	test: ICredentialTestRequest = {
		request: {
			method: 'GET',
			url: "={{ $credentials.authMode === 'app' ? 'https://api.soundcloud.com/resolve' : 'https://api-v2.soundcloud.com/resolve' }}",
			qs: {
				url: 'https://soundcloud.com/soundcloud',
			},
			headers: {
				Accept: 'application/json',
			},
		},
	};
}
