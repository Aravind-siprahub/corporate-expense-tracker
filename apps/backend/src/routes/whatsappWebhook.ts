import express, { Router } from 'express';
import { wrap } from '../lib';
import { ingestMessage } from '../channels/ingest';
import { normalizeWhatsAppPayload, normalizeWhatsAppStatuses, verifyWhatsAppSignature, whatsappConfigured, whatsappVerifyChallenge } from '../channels/whatsapp';
import { recordFailedDeliveries } from '../channels/deliveryStatus';

export const whatsappWebhook = Router();

// Meta calls this once with a GET when the callback URL is saved in the dashboard.
whatsappWebhook.get('/webhooks/whatsapp', (req, res) => {
  const challenge = whatsappVerifyChallenge(req.query, process.env.WHATSAPP_VERIFY_TOKEN?.trim());
  if (challenge === null) {
    res.status(403).json({ message: 'Verification failed' });
    return;
  }
  res.type('text/plain').send(challenge);
});

// Meta signs the exact bytes it sends, so this route reads the raw body. It must be mounted before express.json.
whatsappWebhook.post(
  '/webhooks/whatsapp',
  express.raw({ type: '*/*', limit: '1mb' }),
  wrap(async (req, res) => {
    const secret = process.env.WHATSAPP_APP_SECRET?.trim();
    if (!whatsappConfigured() || !secret) {
      res.status(503).json({ message: 'WhatsApp is not configured' });
      return;
    }
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!verifyWhatsAppSignature(secret, req.header('x-hub-signature-256'), raw)) {
      res.status(401).json({ message: 'Invalid signature' });
      return;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      res.status(400).json({ message: 'Invalid body' });
      return;
    }
    for (const msg of normalizeWhatsAppPayload(payload)) {
      try {
        await ingestMessage(msg);
      } catch (e) {
        // A 5xx makes Meta retry the whole delivery; the message id keeps already-stored messages from duplicating.
        console.error('[whatsapp] could not accept a message:', e instanceof Error ? e.message : e);
        res.status(500).json({ message: 'Try again' });
        return;
      }
    }
    // Meta's reports about messages we sent. Only failures are recorded; this can never fail the delivery.
    await recordFailedDeliveries(normalizeWhatsAppStatuses(payload));
    res.status(200).json({ ok: true });
  }),
);
