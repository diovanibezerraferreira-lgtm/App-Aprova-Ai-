
import type { IncomingMessage, ServerResponse } from 'http';
import crypto from 'crypto';
import { getAdminFirestore } from './_firebaseAdmin.js';
import { evaluatePremiumAccess } from './_premiumValidity.js';
import { sendCampaignEmailWithGuards } from './_emailService.js';

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown
): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader(
    'Cache-Control',
    'no-store, no-cache, must-revalidate, private'
  );
  res.end(JSON.stringify(payload));
}

function timingSafeCompare(
  provided: string,
  expected: string
): boolean {
  try {
    const bufA = Buffer.from(provided);
    const bufB = Buffer.from(expected);

    if (bufA.length === 0 || bufA.length !== bufB.length) {
      return false;
    }

    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function verifyCronSecret(req: IncomingMessage): boolean {
  const expected = (process.env.CRON_SECRET || '').trim();

  if (!expected) return false;

  const customHeader = req.headers['x-cron-secret'];
  const customToken =
    typeof customHeader === 'string' ? customHeader.trim() : '';

  const authorization = req.headers.authorization;
  const bearerToken =
    typeof authorization === 'string' &&
    authorization.toLowerCase().startsWith('bearer ')
      ? authorization.slice(7).trim()
      : '';

  const presented = customToken || bearerToken;

  return Boolean(presented) &&
    timingSafeCompare(presented, expected);
}

function getTimestampMs(value: any): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  try {
    if (typeof value.toMillis === 'function') {
      const result = value.toMillis();
      return Number.isFinite(result) ? result : null;
    }

    if (value instanceof Date) {
      const result = value.getTime();
      return Number.isFinite(result) ? result : null;
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }

    if (typeof value === 'string' && value.trim()) {
      const result = Date.parse(value);
      return Number.isFinite(result) ? result : null;
    }
  } catch {
    return null;
  }

  return null;
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, {
      error: 'METHOD_NOT_ALLOWED'
    });
  }

  if (!verifyCronSecret(req)) {
    return sendJson(res, 401, {
      error: 'UNAUTHORIZED_CRON_SECRET',
      message: 'Acesso restrito a chamadas de cron autorizadas.'
    });
  }

  const db = getAdminFirestore();

  if (!db) {
    return sendJson(res, 500, {
      error: 'DATABASE_NOT_INITIALIZED'
    });
  }

  const dispatchEnabled =
    process.env.CAMPAIGN_DISPATCH_ENABLED === 'true';

  try {
    const usersSnap = await db
      .collection('users')
      .limit(100)
      .get();

    const nowMs = Date.now();

    const results: Array<{
      campaignId: string;
      ageDays: number;
      outcome: 'SIMULATED' | 'SENT' | 'SKIPPED';
      reason?: string;
    }> = [];

    let skippedInvalidDate = 0;
    let skippedInvalidEmail = 0;
    let skippedNoConsent = 0;
    let skippedPremium = 0;

    const targetMilestones = [0, 1, 3, 5, 7];

    for (const doc of usersSnap.docs) {
      const userData = doc.data() || {};

      const email = userData.email;

      if (typeof email !== 'string' || !email.trim()) {
        skippedInvalidEmail++;
        continue;
      }

      if (userData.consents?.email !== true) {
        skippedNoConsent++;
        continue;
      }

      const premiumEval = evaluatePremiumAccess(
        userData,
        nowMs
      );

      if (premiumEval.isPremium) {
        skippedPremium++;
        continue;
      }

      const createdAtMs = getTimestampMs(userData.createdAt);

      if (
        createdAtMs === null ||
        createdAtMs > nowMs
      ) {
        skippedInvalidDate++;
        continue;
      }

      const ageDays = Math.floor(
        (nowMs - createdAtMs) / (1000 * 60 * 60 * 24)
      );

      const matchedMilestone = targetMilestones.find(
        milestone => milestone === ageDays
      );

      if (matchedMilestone === undefined) {
        continue;
      }

      const campaignId = `campaign-day-${matchedMilestone}`;

      const dispatchResult = await sendCampaignEmailWithGuards({
        uid: doc.id,
        to: email,
        campaignId,
        userName: userData.name,
        dryRun: !dispatchEnabled
      });

      results.push({
        campaignId,
        ageDays,
        outcome: dispatchResult.success
          ? (dispatchEnabled ? 'SENT' : 'SIMULATED')
          : 'SKIPPED',
        ...(dispatchResult.error
          ? { reason: dispatchResult.error }
          : {})
      });
    }

    return sendJson(res, 200, {
      success: true,
      dispatchEnabled,
      mode: dispatchEnabled ? 'live' : 'dry-run',
      scannedCount: usersSnap.size,
      processedCount: results.length,
      skipped: {
        invalidEmail: skippedInvalidEmail,
        noEmailConsent: skippedNoConsent,
        activePremium: skippedPremium,
        invalidOrMissingCreatedAt: skippedInvalidDate
      },
      results,
      timestamp: new Date().toISOString()
    });

  } catch (err: any) {
    console.error(
      'Error in /api/campaign-dispatch:',
      err?.message || 'INTERNAL_ERROR'
    );

    return sendJson(res, 500, {
      error: 'INTERNAL_ERROR'
    });
  }
}
