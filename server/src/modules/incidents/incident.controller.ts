import type { Request, Response } from 'express';
import { requireUser } from '../../middleware/auth.js';
import { assertObjectId } from '../../middleware/validate.js';
import * as incidentService from './incident.service.js';
import { listIncidentsQuerySchema } from './incident.validators.js';

export async function listIncidents(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const query = listIncidentsQuerySchema.parse(req.query);
  const result = await incidentService.listIncidents(user.id, query);
  res.json(result);
}

export async function getIncident(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const incidentId = assertObjectId(req.params.id, 'incident id');
  const incident = await incidentService.getIncident(user.id, incidentId);
  res.json({ incident });
}

export async function acknowledgeIncident(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const incidentId = assertObjectId(req.params.id, 'incident id');
  const incident = await incidentService.acknowledgeIncident(user.id, user.id, incidentId);
  res.json({ incident });
}

export async function resolveIncident(req: Request, res: Response): Promise<void> {
  const user = requireUser(req);
  const incidentId = assertObjectId(req.params.id, 'incident id');
  const incident = await incidentService.resolveIncidentManually(user.id, user.id, incidentId);
  res.json({ incident });
}
