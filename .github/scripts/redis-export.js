'use strict';
// node redis-export.js OUT.json   Exports every key. Prints a count only (the repository and its logs are public).
const fs = require('fs');
const { createClient } = require(require.resolve('redis', { paths: [process.cwd()] }));
(async () => {
  const c = createClient({ url: process.env.REDIS_URL });
  c.on('error', () => {});
  await c.connect();
  const read = { string: k => c.get(k), hash: k => c.hGetAll(k), list: k => c.lRange(k, 0, -1), set: k => c.sMembers(k), zset: k => c.zRangeWithScores(k, 0, -1) };
  const out = {};
  for await (const key of c.scanIterator({ COUNT: 200 })) {
    const type = await c.type(key);
    if (type === 'none') continue;
    if (!read[type]) throw new Error(`unsupported Redis type ${type}`);
    out[key] = { type, ttl: await c.ttl(key), value: await read[type](key) };
  }
  await c.quit();
  fs.writeFileSync(process.argv[2], JSON.stringify(out));
  console.log(`Redis export: ${Object.keys(out).length} keys`);
})().catch(() => { console.error('Redis export failed'); process.exit(1); });
