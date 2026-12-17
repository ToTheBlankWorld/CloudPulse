import type { Request, Response } from 'express';
import { requireUser } from '../../middleware/auth.js';
import { assertObjectId } from '../../middleware/validate.js';
import * as serviceService from './service.service.js';
import {
  createServiceSchema,
  listServicesQuerySchema,
  updateServiceSchema,
} from './service.validators.js';

export async function createService(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const input = createServiceSchema.parse(req.body ?? {});
  const service = await serviceService.createService(user.id, input);
  res.status(201).json({ service });
}

export async function listServices(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const query = listServicesQuerySchema.parse(req.query);
  const result = await serviceService.listServices(user.id, query);
  res.json(result);
}

export async function getService(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const serviceId = assertObjectId(req.params.id, 'service id');
  const service = await serviceService.getService(user.id, serviceId);
  res.json({ service });
}

export async function updateService(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const serviceId = assertObjectId(req.params.id, 'service id');
  const input = updateServiceSchema.parse(req.body ?? {});
  const service = await serviceService.updateService(user.id, serviceId, input);
  res.json({ service });
}

export async function deleteService(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const serviceId = assertObjectId(req.params.id, 'service id');
  await serviceService.deleteService(user.id, serviceId);
  res.status(204).send();
}
