import { Response, NextFunction } from 'express';
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js';
import { storeDocument } from './clientDocumentController.js';

/** Legacy upload alias — delegates directly to the real, validated storeDocument handler. */
export async function uploadDocumentHandler(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  return storeDocument(req, res, next);
}
