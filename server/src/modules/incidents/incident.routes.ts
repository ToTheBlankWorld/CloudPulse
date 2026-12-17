import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import * as incidentController from './incident.controller.js';

export const incidentsRouter = Router();

incidentsRouter.use(requireAuth);
incidentsRouter.get('/', incidentController.listIncidents);
incidentsRouter.get('/:id', incidentController.getIncident);
incidentsRouter.post('/:id/acknowledge', incidentController.acknowledgeIncident);
incidentsRouter.post('/:id/resolve', incidentController.resolveIncident);
