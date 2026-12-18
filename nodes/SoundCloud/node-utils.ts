import type { INode } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

import { SoundCloudApiError } from './api';

export function toNodeError(node: INode, error: unknown, itemIndex?: number): Error {
	if (error instanceof NodeOperationError || error instanceof NodeApiError) return error;
	if (error instanceof SoundCloudApiError) {
		if (error.status !== undefined) {
			return new NodeApiError(
				node,
				{ message: error.message, statusCode: error.status },
				{
					message: error.message,
					httpCode: String(error.status),
					itemIndex,
				},
			);
		}
		return new NodeOperationError(node, error.message, { itemIndex });
	}
	return new NodeOperationError(
		node,
		error instanceof Error ? error : new Error(String(error)),
		{ itemIndex },
	);
}
