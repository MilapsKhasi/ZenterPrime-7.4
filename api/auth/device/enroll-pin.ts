import { handleEnrollPin, type ApiRequest, type ApiResponse } from '../../../server/deviceApiHandlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  await handleEnrollPin(req, res);
}
