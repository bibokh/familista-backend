// Familista — Fusion controller (Phase D-IP, read-only)

import { Request, Response, NextFunction } from 'express';
import * as svc from '../fusion/fusion.service';
import { sendSuccess } from '../utils/response';
import { mayReadBiometrics, withoutBiometrics } from '../security/biometric-telemetry';

export async function getFusionFrame(req: Request, res: Response, next: NextFunction) {
  try {
    const frame = await svc.computeFusionFrameForMatch(req.params.id, req.user!.clubId);
    // BLI and TAI fold heart rate in; a role that may not read biometrics gets
    // the frame without them (biometric-telemetry.ts).
    if (mayReadBiometrics(req.user!.role)) return sendSuccess(res, frame);
    return sendSuccess(res, { ...withoutBiometrics(frame), biometricsWithheld: true });
  } catch (err) { return next(err); }
}
