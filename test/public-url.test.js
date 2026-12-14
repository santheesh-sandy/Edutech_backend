// PUBLIC_API_URL left at http://localhost:8787 on the live server: links still use the site the visitor came to.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connect } from '../src/config/database.js';
import { readConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.service.js';
import { Course } from '../src/models/index.js';

let mongo, client, server, port;
const PIC = 'data:image/png;base64,iVBORw0KGgo=';

before(async () => {
  mongo = await MongoMemoryServer.create();
  ({ client } = await connect(mongo.getUri(), 'ingage_publicurl'));
  const config = readConfig({ JWT_SECRET: 'p'.repeat(40), PUBLIC_API_URL: 'http://localhost:8787', SITE_URL: 'http://localhost:5173',
    ALLOWED_ORIGINS: 'http://localhost:5173,https://www.ingageedutech.com,https://ingageedutech.com' });
  const { app } = createApp({ config, mailer: createMailer(config, () => {}), log: () => {} });
  server = app.listen(0); await new Promise((r) => server.once('listening', r));
  port = server.address().port;
  await Course.collection.insertMany([
    { courseNumber: 5, title: 'Digital Twin', courseType: 'portal', coverImage: PIC, isDeleted: false },
    { courseNumber: 6, title: 'Drone', courseType: 'portal', coverImage: PIC, isDeleted: false },
  ]);
});
after(async () => { server && server.close(); client && (await client.close()); mongo && (await mongo.stop()); });

// a request as nginx passes it on (Host + X-Forwarded-Proto)
const get = (path, host, proto = 'https') => new Promise((ok, no) => {
  http.get({ port, path, headers: { Host: host, 'X-Forwarded-Proto': proto } }, (r) => {
    let s = ''; r.on('data', (c) => (s += c)); r.on('end', () => ok({ status: r.statusCode, body: s }));
  }).on('error', no);
});
const links = (s) => [...new Set(s.match(/https?:\/\/[^/"]+\/api\/course-image/g) || [])];

test('course links use the site address when PUBLIC_API_URL is a local one', async () => {
  // first asked locally (the list is then kept for a minute with local links)
  assert.deepEqual(links((await get('/rest/v1/course-catalog', '127.0.0.1:' + port, 'http')).body), ['http://localhost:8787/api/course-image']);
  // the live site: its own address, also from the kept list
  assert.deepEqual(links((await get('/rest/v1/course-catalog', 'ingageedutech.com')).body), ['https://ingageedutech.com/api/course-image']);
  assert.deepEqual(links((await get('/rest/v1/course-catalog', 'www.ingageedutech.com')).body), ['https://www.ingageedutech.com/api/course-image']);
  // any other Host (not in ALLOWED_ORIGINS / SITE_URL) is never put in links
  assert.deepEqual(links((await get('/rest/v1/course-catalog', 'evil.test')).body), ['http://localhost:8787/api/course-image']);
  // the picture itself still answers
  assert.equal((await get('/api/course-image/5', 'ingageedutech.com')).status, 200);
});
