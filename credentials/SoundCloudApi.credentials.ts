import type { ICredentialType, Icon, INodeProperties } from 'n8n-workflow';

export class SoundCloudApi implements ICredentialType {
	name = 'soundCloudApi';

	displayName = 'SoundCloud API';

	icon: Icon = {
		light: 'file:soundcloud.svg',
		dark: 'file:soundcloud.dark.svg',
	};

	documentationUrl = 'https://github.com/nestorvera/n8n-nodes-soundcloud#credentials';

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
}
