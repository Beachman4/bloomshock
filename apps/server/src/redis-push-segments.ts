import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { groupSegmentDevices, matchesSegment, readSegmentEntries, readTargetDevices, recipientPageSize } from './push-segments.js';
import type { PushSegmentIndex, SegmentEntry } from './push-segments.js';
import type { Store } from './store/index.js';

const shardSize = 8192;
const batchSize = 250;

// A generation is published only after the full SQL snapshot is installed. Incremental writes
// compare the SQL revision, including tombstones, so two workers can apply changes out of order.
const applyEntries = `
local active = redis.call('GET', KEYS[1])
local generation, namespace, observed_at, rebuild = ARGV[1], ARGV[2], tonumber(ARGV[3]), ARGV[4] == '1'
if rebuild then
  if active then return active end
  redis.call('HSET', namespace .. 'groups', 'ready', 1)
elseif active ~= generation or redis.call('HEXISTS', namespace .. 'groups', 'ready') == 0 then
  return false
end

local members = namespace .. 'members'
local groups = namespace .. 'groups'
local function set_member(group, bit, value, delta)
  local bitmap = namespace .. 'bitmap:' .. group
  redis.call('SETBIT', bitmap, bit, value)
  if redis.call('HINCRBY', groups, group, delta) == 0 then
    redis.call('HDEL', groups, group)
    redis.call('DEL', bitmap)
  end
end

for _, entry in ipairs(cjson.decode(ARGV[5])) do
  local slot = tostring(entry.slot)
  local encoded = redis.call('HGET', members, slot)
  local previous = encoded and cjson.decode(encoded)
  if not previous or entry.revision > previous[1] or (entry.revision == previous[1] and observed_at >= previous[2]) then
    local shard_size = tonumber(ARGV[6])
    local bit = entry.slot % shard_size
    local group = entry.segment == '' and '' or tostring(math.floor(entry.slot / shard_size)) .. ':' .. entry.segment
    local old_group = previous and previous[3] or ''
    if old_group ~= group then
      if old_group ~= '' then set_member(old_group, bit, 0, -1) end
      if group ~= '' then set_member(group, bit, 1, 1) end
    end
    redis.call('HSET', members, slot, cjson.encode({entry.revision, observed_at, group, entry.device}))
  end
end
if rebuild then redis.call('SET', KEYS[1], generation) end
return generation`;

const invalidate = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return end
redis.call('DEL', KEYS[1])
local namespace = ARGV[2]
for _, group in ipairs(redis.call('HKEYS', namespace .. 'groups')) do
  redis.call('UNLINK', namespace .. 'bitmap:' .. group)
end
redis.call('UNLINK', namespace .. 'groups', namespace .. 'members')`;

export function redisPushSegmentIndex(connection: Redis, store: Store, prefix = 'bloomshock:push-segments:v1:'): PushSegmentIndex {
  const active = prefix + 'active';
  let refreshing: Promise<string> | undefined;
  let redisRunId: string | undefined;
  connection.on('ready', () => { redisRunId = undefined; });

  async function sync(now: number): Promise<string> {
    if (connection.status !== 'ready') throw new Error('Redis is unavailable for push segmentation');
    redisRunId ??= /^run_id:([a-f0-9]+)\r?$/m.exec(await connection.info('server'))?.[1];
    if (!redisRunId) throw new Error('Redis did not report a server run ID');
    let generation = await connection.get(active);
    if (generation && (!generation.startsWith(redisRunId + '-') || !await connection.hexists(prefix + generation + ':groups', 'ready'))) {
      await discard(generation);
      generation = null;
    }
    if (!generation) {
      const snapshot = await store.read(reader => readSegmentEntries(reader, now));
      const candidate = redisRunId + '-' + randomUUID();
      const installed = await write(candidate, snapshot, now, true);
      if (!installed) throw new Error('Redis push index could not be rebuilt');
      generation = installed;
    }

    for (;;) {
      const changes = await store.read(async reader => {
        const [dirty, expired] = await Promise.all([
          reader.find('push_devices', { segment_dirty: true }, { limit: batchSize }),
          reader.find('push_devices', {}, { lte: { segment_refresh_at: now }, limit: batchSize }),
        ]);
        const devices = [...new Map([...dirty, ...expired].map(device => [device.id, device])).values()];
        return readSegmentEntries(reader, now, devices);
      });
      if (!changes.length) return generation;
      if (!await write(generation, changes, now)) throw new Error('Redis push index changed during refresh');
      await store.transaction(async tx => {
        for (const entry of changes) {
          const id = entry.device[1];
          const device = await tx.get('push_devices', id, { forUpdate: true });
          if (device?.segment_revision === entry.revision &&
            (device.segment_dirty || (device.segment_refresh_at !== null && device.segment_refresh_at <= now))) {
            await tx.update('push_devices', id, { segment_dirty: false, segment_refresh_at: entry.refreshAt });
          }
        }
      });
    }
  }

  async function write(generation: string, entries: readonly SegmentEntry[], now: number, rebuild = false) {
    const written = await connection.eval(applyEntries, 1, active, generation, prefix + generation + ':', now,
      rebuild ? '1' : '0', JSON.stringify(entries), shardSize);
    return typeof written === 'string' ? written : null;
  }

  function refresh(now: number) {
    return refreshing ??= sync(now).finally(() => { refreshing = undefined; });
  }

  async function discard(generation: string) {
    await connection.eval(invalidate, 1, active, generation, prefix + generation + ':');
  }

  return {
    async refresh(now) { await refresh(now); },
    async *recipientPages(audience, now, accountIds) {
      const targets = accountIds ? await store.read(reader => readTargetDevices(reader, accountIds)) : undefined;
      if (targets?.length === 0) return;
      const generation = await refresh(now);
      const namespace = prefix + generation + ':';
      const groupsKey = namespace + 'groups';
      const existing = await connection.hkeys(groupsKey);
      if (!existing.includes('ready')) throw new Error('Redis push segments were lost during selection');
      const groups = existing.filter(group =>
        group !== 'ready' && matchesSegment(group.slice(group.indexOf(':') + 1), audience));
      const targetSlots = new Set(targets?.map(device => device.segment_slot));
      const targetShards = new Set(targets?.map(device => Math.floor(device.segment_slot / shardSize)));
      for (const group of groups) {
        const shard = Number(group.slice(0, group.indexOf(':')));
        if (targets && !targetShards.has(shard)) continue;
        const bitmap = await connection.getBuffer(namespace + 'bitmap:' + group);
        if (!bitmap) {
          if (await connection.hexists(groupsKey, group)) {
            await discard(generation);
            throw new Error('Redis push bitmap was lost and will be rebuilt');
          }
          continue;
        }
        const base = shard * shardSize;
        const slots: string[] = [];
        for (const [byte, value] of bitmap.entries()) {
          if (!value) continue;
          for (let bit = 0; bit < 8; bit++) {
            const slot = base + byte * 8 + bit;
            if ((!targets || targetSlots.has(slot)) && (value & (128 >> bit))) slots.push(String(slot));
          }
        }
        for (let start = 0; start < slots.length; start += recipientPageSize) {
          const members = await connection.hmget(namespace + 'members', ...slots.slice(start, start + recipientPageSize));
          const devices: [string, string][] = [];
          for (const raw of members) {
            if (raw === null) {
              await discard(generation);
              throw new Error('Redis push bitmap membership was lost and will be rebuilt');
            }
            const [, , currentGroup, device] = JSON.parse(raw) as [number, number, string, [string, string]];
            if (group === currentGroup) devices.push(device);
          }
          if (await connection.get(active) !== generation) throw new Error('Redis push index changed during selection');
          if (devices.length) yield groupSegmentDevices(devices);
        }
      }
      if (await connection.get(active) !== generation) throw new Error('Redis push index changed during selection');
    },
  };
}
