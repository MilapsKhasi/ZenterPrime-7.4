import { handleRevokeDevice, type ApiRequest, type ApiResponse } from '../../../server/deviceApiHandlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  await handleRevokeDevice(req, res);
}
