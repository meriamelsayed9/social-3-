import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Types } from 'mongoose';
import { startContext } from './helpers.js';

let t: Awaited<ReturnType<typeof startContext>>;
// imported after startContext has set the environment and connected
let Notification: typeof import('../src/models/notification.model.js').Notification;
let valid: { recipient_id: string; sender_id: string; type: 'comment'; target_id: Types.ObjectId };

before(async () => {
  t = await startContext();
  ({ Notification } = await import('../src/models/notification.model.js'));
  const recipient = await t.createUser('recipient');
  const sender = await t.createUser('sender');
  valid = { recipient_id: recipient.id, sender_id: sender.id, type: 'comment', target_id: new Types.ObjectId() };
});
beforeEach(() => Notification.deleteMany({}));
after(() => t.close());

const rejects = (data: object, field: string) =>
  assert.rejects(Notification.create(data), (e: Error) => e.message.includes(field), field);

describe('Notification model', () => {
  it('stores all seven fields with their types and defaults', async () => {
    const start = Date.now();
    const doc = await Notification.create(valid);
    const stored = (await Notification.collection.findOne({ _id: doc._id }))!;
    assert.deepEqual(
      Object.keys(stored).sort(),
      ['__v', '_id', 'created_at', 'is_read', 'notification_id', 'recipient_id', 'sender_id', 'target_id', 'type'],
    );
    assert.equal(typeof stored.notification_id, 'string');
    assert.ok(stored.recipient_id instanceof Types.ObjectId && stored.sender_id instanceof Types.ObjectId);
    assert.equal(stored.is_read, false);
    assert.ok(stored.created_at.getTime() >= start && stored.created_at.getTime() <= Date.now());
    assert.equal((await doc.populate<{ sender_id: { username: string } }>('sender_id')).sender_id.username, 'sender');
  });

  it('keeps notification_id unique and generates different ones', async () => {
    const first = await Notification.create(valid);
    const second = await Notification.create({ ...valid, target_id: new Types.ObjectId() });
    assert.notEqual(first.notification_id, second.notification_id);
    await assert.rejects(
      Notification.create({ ...valid, target_id: new Types.ObjectId(), notification_id: first.notification_id }),
      { code: 11000 },
    );
  });

  it('requires each input field', async () => {
    for (const field of ['recipient_id', 'sender_id', 'type', 'target_id']) {
      await rejects({ ...valid, [field]: undefined }, field);
    }
    await rejects({ ...valid, notification_id: '' }, 'notification_id');
    await rejects({ ...valid, is_read: null }, 'is_read');
  });

  it('rejects invalid data', async () => {
    await rejects({ ...valid, recipient_id: new Types.ObjectId() }, 'recipient_id');
    await rejects({ ...valid, sender_id: new Types.ObjectId() }, 'sender_id');
    await rejects({ ...valid, recipient_id: 'abc' }, 'recipient_id');
    await rejects({ ...valid, target_id: 'abc' }, 'target_id');
    await rejects({ ...valid, type: 'like' }, 'type');
    await rejects({ ...valid, is_read: 'maybe' }, 'is_read');
    await rejects({ ...valid, message: 'extra' }, 'message');
    await rejects({ ...valid, sender_id: valid.recipient_id }, 'sender_id');
    assert.equal(await Notification.countDocuments(), 0);
  });

  it('rejects the same event twice', async () => {
    await Notification.create(valid);
    await assert.rejects(Notification.create(valid), { code: 11000 });
  });

  it('allows marking as read but not rewriting the record', async () => {
    const doc = await Notification.create(valid);
    doc.is_read = true;
    await doc.save();
    assert.equal((await Notification.findById(doc._id))!.is_read, true);
    await Notification.updateOne({ _id: doc._id }, { type: 'follow' }).catch(() => {});
    assert.equal((await Notification.findById(doc._id))!.type, 'comment');
  });

  it('creates the expected indexes at startup', async () => {
    const indexes = await Notification.collection.indexes();
    const keys = indexes.map((i) => `${JSON.stringify(i.key)}${i.unique ? ' unique' : ''}`);
    for (const expected of [
      '{"notification_id":1} unique',
      '{"recipient_id":1,"created_at":-1}',
      '{"recipient_id":1,"is_read":1,"created_at":-1}',
      '{"recipient_id":1,"sender_id":1,"type":1,"target_id":1} unique',
    ]) {
      assert.ok(keys.includes(expected), expected);
    }
  });
});
