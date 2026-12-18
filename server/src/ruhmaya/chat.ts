import { z } from 'zod';
import { scopedKey } from '../brainer/security.js';
import type { Access, Principal } from './access.js';
import { forbidden, Problem, text, unavailable, uuid } from './http.js';
import type { RecordBase, Records } from './records.js';

const messageId = z.string().regex(/^[a-f0-9]{64}$/);
const sendInput = z.strictObject({ threadId: uuid, requestId: uuid, text: text(5000) });

interface Message extends RecordBase {
  threadId: string;
  senderId: string;
  senderKind: 'staff' | 'client';
  text: string;
}

export class Chat {
  private readonly messages;

  constructor(records: Records, private readonly access: Access, private readonly enabled: boolean) {
    this.messages = records.table<Message>('messages', [{ key: { threadId: 1, createdAt: -1, _id: -1 } }]);
  }

  async reference(principal: Principal, clientId: string) {
    if (!this.enabled || !await this.access.can(principal, 'chat:read', { clientId })) return null;
    const { record } = await this.access.require(principal, 'chat:read', { clientId });
    return { threadId: record!.assignmentId!, clientId, instructorId: record!.instructorId! };
  }

  async history(principal: Principal, clientId: string, threadId: string, before?: unknown) {
    const { record } = await this.membership(principal, clientId, threadId, 'chat:read');
    const rows = await this.messages.list({ threadId: record!.assignmentId! }, messageId.optional().parse(before), 51);
    return { items: rows.slice(0, 50).reverse().map(this.view), nextCursor: rows.length > 50 ? rows[49]._id : null };
  }

  async send(principal: Principal, clientId: string, body: unknown) {
    const input = sendInput.parse(body);
    const { actor } = await this.membership(principal, clientId, input.threadId, 'chat:send');
    const record: Message = {
      _id: scopedKey(input.threadId, actor.kind, actor.id, input.requestId),
      createdAt: Date.now(), threadId: input.threadId, senderId: actor.id, senderKind: actor.kind, text: input.text
    };
    let saved: Message | null;
    try {
      saved = await this.messages.insert(record) ? record : await this.messages.get(record._id);
    } catch {
      throw new Problem(503, 'SEND_FAILED', 'The message could not be acknowledged. Retry with the same request ID.');
    }
    if (!saved) throw new Problem(503, 'SEND_FAILED', 'The message could not be acknowledged. Retry with the same request ID.');
    if (saved.text !== input.text) throw new Problem(409, 'CONFLICT', 'This request ID already belongs to a different message.');
    return this.view(saved);
  }

  private async membership(principal: Principal, clientId: string, threadId: string, action: 'chat:read' | 'chat:send') {
    if (!this.enabled) throw unavailable('Private chat is currently unavailable.');
    const result = await this.access.require(principal, action, { clientId });
    if (result.record?.assignmentId !== threadId) throw forbidden();
    return result;
  }

  private view(message: Message) {
    const { _id, createdAt, threadId, senderId, senderKind, text } = message;
    return { messageId: _id, createdAt, threadId, senderId, senderKind, text, status: 'accepted' as const };
  }
}
