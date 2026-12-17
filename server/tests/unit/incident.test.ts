import { describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { IncidentModel } from '../../src/modules/incidents/incident.model.js';
import {
  recordFailureForService,
  resolveActiveIncidentForService,
} from '../../src/modules/incidents/incident.service.js';

const serviceId = new Types.ObjectId().toString();
const ownerId = new Types.ObjectId().toString();

describe('incident transitions', () => {
  it('opens exactly one active incident under concurrent failures and counts every failure', async () => {
    // Make sure the partial unique index exists before racing writers.
    await IncidentModel.init();

    const input = {
      serviceId,
      ownerId,
      failedAt: new Date(),
      error: 'Request timed out after 5000 ms',
      errorType: 'timeout',
    };
    const [first, second] = await Promise.all([
      recordFailureForService(input),
      recordFailureForService(input),
    ]);

    const incidents = await IncidentModel.find({ service: serviceId }).lean();
    expect(incidents).toHaveLength(1);
    expect(incidents[0]).toMatchObject({ active: true, status: 'open', failureCount: 2 });
    expect(incidents[0]?.startedAt).toBeInstanceOf(Date);
    expect(first.incident._id.toString()).toBe(second.incident._id.toString());

    // A later failure attaches to the same incident and updates the latest error.
    const third = await recordFailureForService({
      ...input,
      failedAt: new Date(Date.now() + 1000),
      error: 'HTTP 503 Service Unavailable',
      errorType: 'http_status',
    });
    expect(third.opened).toBe(false);
    expect(third.incident.failureCount).toBe(3);
    expect(third.incident.lastError).toBe('HTTP 503 Service Unavailable');
    // The original failure reason is preserved.
    expect(third.incident.failureReason).toBe('Request timed out after 5000 ms');
    expect(third.incident.errorType).toBe('http_status');
  });

  it('resolves the active incident with a computed duration and cannot resolve twice', async () => {
    const startedAt = new Date(Date.now() - 65_000);
    const opened = await recordFailureForService({
      serviceId,
      ownerId,
      failedAt: startedAt,
      error: 'HTTP 503 Service Unavailable',
      errorType: 'http_status',
    });

    // Acknowledging does not prevent automatic resolution but keeps the timestamp.
    await IncidentModel.updateOne(
      { _id: opened.incident._id },
      { $set: { status: 'acknowledged', acknowledgedAt: new Date() } },
    );

    const resolved = await resolveActiveIncidentForService(serviceId, new Date());
    expect(resolved).not.toBeNull();
    expect(resolved?.status).toBe('resolved');
    expect(resolved?.active).toBe(false);
    expect(resolved?.resolvedAt).toBeInstanceOf(Date);
    expect(resolved?.durationSec).toBeGreaterThanOrEqual(64);

    const again = await resolveActiveIncidentForService(serviceId, new Date());
    expect(again).toBeNull();
  });

  it('allows a new active incident to open after the previous one was resolved', async () => {
    const first = await recordFailureForService({
      serviceId,
      ownerId,
      failedAt: new Date(),
      error: 'Connection refused by the target',
      errorType: 'connection',
    });
    await resolveActiveIncidentForService(serviceId, new Date());

    const second = await recordFailureForService({
      serviceId,
      ownerId,
      failedAt: new Date(),
      error: 'HTTP 502 Bad Gateway',
      errorType: 'http_status',
    });
    expect(second.opened).toBe(true);
    expect(second.incident._id.toString()).not.toBe(first.incident._id.toString());
    expect(await IncidentModel.countDocuments({ service: serviceId })).toBe(2);
    expect(await IncidentModel.countDocuments({ service: serviceId, active: true })).toBe(1);
  });
});
