// The one shape every messaging channel (WhatsApp, Slack, email, and the development simulator) is reduced to.
// An adapter only does three things: verify and normalise what the provider sends, fetch an attachment, and send a reply.
// Everything else (who is this, what do they want, policies, approvals) is the common pipeline and is the same for all channels.

export type MessageChannel = 'WHATSAPP' | 'SLACK' | 'EMAIL' | 'CONSOLE';

/** A file that came with a message. `ref` is whatever the provider needs to download it later (a media id, a URL, a storage key). */
export interface InboundAttachment {
  mimeType?: string | null;
  filename?: string | null;
  ref: Record<string, unknown>;
}

/** What a webhook hands to the pipeline once it has verified the provider's signature. */
export interface NormalizedMessage {
  channel: MessageChannel;
  /** The sender on that channel: an E.164 phone number, a Slack user id, an email address. */
  externalId: string;
  /** The provider's own id for this message. The same id is only ever processed once. */
  providerMessageId: string;
  text?: string | null;
  attachment?: InboundAttachment | null;
}

export interface ChannelAdapter {
  readonly channel: MessageChannel;
  /** Downloads the attachment's bytes. May throw; the pipeline retries and then apologises. */
  fetchAttachment(ref: Record<string, unknown>): Promise<Buffer>;
  /** Sends a plain-text reply to the sender. */
  send(externalId: string, text: string): Promise<void>;
}

const adapters = new Map<MessageChannel, ChannelAdapter>();

export function registerAdapter(adapter: ChannelAdapter) {
  adapters.set(adapter.channel, adapter);
}

export function getAdapter(channel: MessageChannel): ChannelAdapter {
  const a = adapters.get(channel);
  if (!a) throw new Error(`No adapter is registered for channel ${channel}`);
  return a;
}

/** The simulator is for development and tests only. It must never be reachable in production. */
export function simulatorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ENABLE_DEV_SIMULATOR === 'true' && env.NODE_ENV !== 'production';
}
