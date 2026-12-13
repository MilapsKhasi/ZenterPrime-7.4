import { handleLicenseVerifyPassword } from '../../server/licenseApiHandlers.js';
import type { ApiRequest, ApiResponse } from '../../server/deviceApiHandlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  await handleLicenseVerifyPassword(req, res);
}
