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

/** A tap on a reply button or a list row. `id` is what WE put on it, so it is checked before anything is done with it. */
export interface InboundReply {
  id: string;
  /** The label the person saw. For display and the audit trail only; never used to decide anything. */
  title: string | null;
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
  /** Set when the person tapped a button or picked a list row instead of typing. */
  reply?: InboundReply | null;
  /** When the person really sent it, if the provider says (WhatsApp does). Otherwise the time we received it is used. */
  sentAt?: Date | null;
}

/** A reply button. WhatsApp allows up to 3 per message and 20 characters per title. */
export interface ReplyButton {
  id: string;
  title: string;
}

/** One row of a list. WhatsApp allows up to 10 rows, 24 characters per title. */
export interface ListRow {
  id: string;
  title: string;
  description?: string;
}

/**
 * Everything the system can say. A channel that cannot show buttons or lists says `fallbackText` instead, which
 * names the typed commands that do the same thing, so no channel loses a feature.
 */
export type OutgoingMessage =
  | { kind: 'text'; text: string }
  | { kind: 'buttons'; text: string; buttons: ReplyButton[]; fallbackText: string }
  | { kind: 'list'; text: string; buttonLabel: string; rows: ListRow[]; fallbackText: string };

export interface ChannelAdapter {
  readonly channel: MessageChannel;
  /** True when the channel can show reply buttons and lists (WhatsApp). */
  readonly interactive?: boolean;
  /** Downloads the attachment's bytes. May throw; the pipeline retries and then apologises. */
  fetchAttachment(ref: Record<string, unknown>): Promise<Buffer>;
  /**
   * Sends a plain-text reply to the sender. Returns the provider's id for the message when it has one. An accepted
   * request is NOT a delivered message: delivery is reported later by the provider.
   */
  send(externalId: string, text: string): Promise<string | void>;
  /** Sends reply buttons or a list. Only channels with `interactive` set implement it. */
  sendInteractive?(externalId: string, message: Exclude<OutgoingMessage, { kind: 'text' }>): Promise<string | void>;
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
