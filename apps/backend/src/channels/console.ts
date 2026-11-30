// The development simulator channel. It behaves like a chat app: you "send" a message and read the reply.
// Replies are recorded on the message itself (InboundMessage.replies), so there is nothing to deliver.
import { storage } from '../storage';
import { registerAdapter, type ChannelAdapter } from './types';

export const consoleAdapter: ChannelAdapter = {
  channel: 'CONSOLE',
  async fetchAttachment(ref) {
    const key = ref.storageKey;
    if (typeof key !== 'string') throw new Error('The simulator attachment has no storage key');
    return storage.getBuffer(key);
  },
  async send() {
    /* nothing to deliver: the reply is saved on the message */
  },
};

registerAdapter(consoleAdapter);
