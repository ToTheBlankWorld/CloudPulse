import type { Request, Response } from 'express';
import { requireUser } from '../../middleware/auth.js';
import { assertObjectId } from '../../middleware/validate.js';
import { AppError } from '../../middleware/errorHandler.js';
import { ServiceModel } from '../services/service.model.js';
import * as checkService from './check.service.js';
import { listChecksQuerySchema } from './check.validators.js';

/** POST /api/v1/services/:id/check — runs a real check right now and returns the updated service. */
export async function runManualCheck(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const serviceId = assertObjectId(req.params.id, 'service id');

  const owned = await ServiceModel.exists({ _id: serviceId, owner: user.id });
  if (!owned) {
    throw new AppError(404, 'Service not found', 'SERVICE_NOT_FOUND');
  }

  const result = await checkService.runManualCheck(serviceId);
  res.json({
    service: result.service,
    check: result.check,
    incidentOpened: result.incidentOpened,
    incidentResolved: result.incidentResolved,
  });
}

/** GET /api/v1/services/:id/checks — paginated check history for one owned service. */
export async function listServiceChecks(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const serviceId = assertObjectId(req.params.id, 'service id');
  const query = listChecksQuerySchema.parse(req.query);

  const owned = await ServiceModel.exists({ _id: serviceId, owner: user.id });
  if (!owned) {
    throw new AppError(404, 'Service not found', 'SERVICE_NOT_FOUND');
  }

  const result = await checkService.listChecks(
    { ownerId: user.id, serviceId },
    { ...query, serviceId: undefined },
  );
  res.json(result);
}

/** GET /api/v1/monitoring/checks — paginated check history across all of the user's services. */
export async function listAllChecks(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const query = listChecksQuerySchema.parse(req.query);
  const result = await checkService.listChecks({ ownerId: user.id }, query);
  res.json(result);
}
