import express, { Router } from 'express';
import { wrap } from '../lib';
import { ingestMessage } from '../channels/ingest';
import { normalizeSlackEvent, slackConfigured, verifySlackSignature } from '../channels/slack';

export const slackWebhook = Router();

// Slack signs the exact bytes it sends, so this route reads the raw body. It must be mounted before express.json.
slackWebhook.post(
  '/webhooks/slack',
  express.raw({ type: '*/*', limit: '1mb' }),
  wrap(async (req, res) => {
    const secret = process.env.SLACK_SIGNING_SECRET?.trim();
    if (!slackConfigured() || !secret) {
      res.status(503).json({ message: 'Slack is not configured' });
      return;
    }
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!verifySlackSignature(secret, req.header('x-slack-request-timestamp'), req.header('x-slack-signature'), raw)) {
      res.status(401).json({ message: 'Invalid signature' });
      return;
    }
    let payload: any;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      res.status(400).json({ message: 'Invalid body' });
      return;
    }
    // The one-time check Slack makes when the request URL is saved.
    if (payload?.type === 'url_verification' && typeof payload.challenge === 'string') {
      res.type('text/plain').send(payload.challenge);
      return;
    }
    const msg = normalizeSlackEvent(payload);
    if (msg) {
      try {
        await ingestMessage(msg);
      } catch (e) {
        // A 5xx makes Slack retry later; the event id keeps a retry from creating a duplicate.
        console.error('[slack] could not accept an event:', e instanceof Error ? e.message : e);
        res.status(500).json({ message: 'Try again' });
        return;
      }
    }
    res.status(200).json({ ok: true });
  }),
);
