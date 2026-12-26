import { INestApplication } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { TableMedia } from '@/modules/tables/entities/table-media.entity';
import { TableMediaJobs } from '@/modules/tables/table-media.jobs';
import { TableMediaService } from '@/modules/tables/table-media.service';
import { TableMediaStatus } from '@/modules/tables/types/table-media-status.enum';
import { FakeStorageGateway } from './utils/fake-storage-gateway';
import { fakeJpeg, fakePng } from './utils/images';
import {
  api,
  createTestApp,
  loginAsSuperadmin,
  registerUser,
  resetDatabase,
} from './utils/test-app';

type Created = { id: string };
type Ticket = { mediaId: string; uploadUrl: string; expiresAt: string };

describe('Table media (e2e)', () => {
  let app: INestApplication;
  const storage = new FakeStorageGateway();
  let adminToken: string;
  let tableId: string;

  const media = () => app.get(DataSource).getRepository(TableMedia);
  const uploadUrl = (id: string, body: object, token = adminToken) =>
    api(app)
      .post(`/api/v1/admin/tables/${id}/media/upload-url`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  beforeAll(async () => {
    app = await createTestApp({ storageGateway: storage });
  });

  beforeEach(async () => {
    storage.reset();
    await resetDatabase(app);
    adminToken = await loginAsSuperadmin(app);
    const auth = { Authorization: `Bearer ${adminToken}` };
    const club = await api(app)
      .post('/api/v1/admin/clubs')
      .set(auth)
      .send({ name: 'Carambol', address: 'Kyiv', lat: 50.4501, lng: 30.5234 })
      .expect(201);
    const room = await api(app)
      .post(`/api/v1/admin/clubs/${(club.body as Created).id}/rooms`)
      .set(auth)
      .send({ name: 'Main hall', widthCm: 3000, lengthCm: 3000 })
      .expect(201);
    const table = await api(app)
      .post('/api/v1/admin/tables')
      .set(auth)
      .send({
        roomId: (room.body as Created).id,
        number: 1,
        type: 'pool',
        lengthCm: 300,
        widthCm: 150,
        x: 500,
        y: 500,
      })
      .expect(201);
    tableId = (table.body as Created).id;
  });

  // A spy left by a failed test would silently replace the fake in the next ones.
  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await app.close();
  });

  describe('POST /admin/tables/:tableId/media/upload-url', () => {
    it('remembers a pending row with a server-made key and returns a URL signed for that key', async () => {
      const before = Date.now();
      const res = await uploadUrl(tableId, { contentType: 'image/jpeg' }).expect(201);
      const ticket = res.body as Ticket;

      const row = await media().findOneByOrFail({ id: ticket.mediaId });
      expect(row).toMatchObject({ tableId, contentType: 'image/jpeg', status: 'pending' });
      // tables/<table id>/<uuid>.jpg: the client never chooses the key
      expect(row.key).toMatch(new RegExp(`^tables/${tableId}/[0-9a-f-]{36}\\.jpg$`));

      expect(storage.presignedUploads).toEqual([
        { key: row.key, contentType: 'image/jpeg', expiresInSeconds: 300 },
      ]);
      // exactly the URL presignUpload signed: a GET (download) URL for the same key would make S3 refuse the PUT
      expect(ticket.uploadUrl).toBe(`https://fake-s3.test/${row.key}?op=put&expires=300`);

      const expiresAt = new Date(ticket.expiresAt).getTime();
      expect(expiresAt).toBeGreaterThanOrEqual(before + 300_000 - 1000);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + 300_000 + 1000);
    });

    it('the extension follows the type; every request gets a new key', async () => {
      await uploadUrl(tableId, { contentType: 'image/png' }).expect(201);
      await uploadUrl(tableId, { contentType: 'image/png' }).expect(201);

      const rows = await media().findBy({ tableId });
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.key.endsWith('.png'))).toBe(true);
      expect(rows[0].key).not.toBe(rows[1].key);
    });

    it('an unknown table: 404, nothing remembered, nothing signed', async () => {
      await uploadUrl('00000000-0000-4000-8000-000000000000', { contentType: 'image/jpeg' }).expect(
        404,
      );
      expect(await media().count()).toBe(0);
      expect(storage.presignedUploads).toHaveLength(0);
    });

    it('a deleted table: 404', async () => {
      await api(app)
        .delete(`/api/v1/admin/tables/${tableId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(204);

      await uploadUrl(tableId, { contentType: 'image/jpeg' }).expect(404);
      expect(await media().count()).toBe(0);
    });

    it('a type that is not an allowed image: 400 before anything else', async () => {
      await uploadUrl(tableId, { contentType: 'application/x-msdownload' }).expect(400);
      await uploadUrl(tableId, {}).expect(400);
      expect(await media().count()).toBe(0);
      expect(storage.presignedUploads).toHaveLength(0);
    });

    it('only admins: a player 403, no token 401', async () => {
      const player = await registerUser(app);
      await uploadUrl(tableId, { contentType: 'image/jpeg' }, player.accessToken).expect(403);
      await api(app)
        .post(`/api/v1/admin/tables/${tableId}/media/upload-url`)
        .send({ contentType: 'image/jpeg' })
        .expect(401);
    });
  });

  describe('POST /admin/tables/:tableId/media/:mediaId/confirm', () => {
    const MB = 1024 * 1024;

    const confirm = (id: string, mediaId: string) =>
      api(app)
        .post(`/api/v1/admin/tables/${id}/media/${mediaId}/confirm`)
        .set('Authorization', `Bearer ${adminToken}`);

    // Step 1 of an upload; returns the ticket and the key the server chose.
    const startUpload = async () => {
      const ticket = (await uploadUrl(tableId, { contentType: 'image/jpeg' }).expect(201))
        .body as Ticket;
      const { key } = await media().findOneByOrFail({ id: ticket.mediaId });
      return { mediaId: ticket.mediaId, key };
    };

    it('the file is in S3: the media becomes ready', async () => {
      const { mediaId, key } = await startUpload();
      storage.putObject(key, 2 * MB, 'image/jpeg'); // the browser PUTs the file

      const res = await confirm(tableId, mediaId).expect(200);

      expect(res.body).toMatchObject({ id: mediaId, tableId, key, status: 'ready' });
      expect((await media().findOneByOrFail({ id: mediaId })).status).toBe('ready');
    });

    it('the real size is read from the file and saved', async () => {
      const { mediaId, key } = await startUpload();
      storage.putObject(key, MB, 'image/jpeg', fakeJpeg(1600, 900));

      const res = await confirm(tableId, mediaId).expect(200);

      expect(res.body).toMatchObject({ status: 'ready', width: 1600, height: 900 });
      expect(await media().findOneByOrFail({ id: mediaId })).toMatchObject({
        width: 1600,
        height: 900,
      });
    });

    it('a phone photo turned by EXIF: the size as it is shown (portrait)', async () => {
      const { mediaId, key } = await startUpload();
      storage.putObject(key, MB, 'image/jpeg', fakeJpeg(4000, 3000, 6));

      await confirm(tableId, mediaId).expect(200);

      expect(await media().findOneByOrFail({ id: mediaId })).toMatchObject({
        width: 3000,
        height: 4000,
      });
    });

    it('only the beginning of the file is read from S3, not the whole file', async () => {
      const { mediaId, key } = await startUpload();
      storage.putObject(key, 9 * MB, 'image/jpeg');

      await confirm(tableId, mediaId).expect(200);

      expect(storage.headReads).toEqual([{ key, bytes: 256 * 1024 }]);
    });

    it('declared a JPEG but it is not an image: 400, the file is deleted, the media stays pending', async () => {
      const { mediaId, key } = await startUpload();
      storage.putObject(key, MB, 'image/jpeg', Buffer.from('%PDF-1.7 a document, not a photo'));

      await confirm(tableId, mediaId).expect(400);

      expect(storage.deleted).toEqual([key]);
      expect(await media().findOneByOrFail({ id: mediaId })).toMatchObject({
        status: 'pending',
        width: null,
      });
    });

    it('a PNG sent as a JPEG: 400 and deleted (the key ends in .jpg, the type must match)', async () => {
      const { mediaId, key } = await startUpload();
      storage.putObject(key, MB, 'image/jpeg', fakePng(640, 480));

      await confirm(tableId, mediaId).expect(400);

      expect(storage.deleted).toEqual([key]);
    });

    it('too large is refused before reading anything', async () => {
      const { mediaId, key } = await startUpload();
      storage.putObject(key, 10 * MB + 1, 'image/jpeg');

      await confirm(tableId, mediaId).expect(400);

      expect(storage.headReads).toHaveLength(0);
    });

    it('the browser says "uploaded" but S3 has nothing: 409 and the media stays pending', async () => {
      const { mediaId } = await startUpload();

      await confirm(tableId, mediaId).expect(409);

      expect((await media().findOneByOrFail({ id: mediaId })).status).toBe('pending');
    });

    it('a file bigger than the limit: 400, the file is deleted from S3, the media stays pending', async () => {
      const { mediaId, key } = await startUpload();
      storage.putObject(key, 10 * MB + 1, 'image/jpeg');

      await confirm(tableId, mediaId).expect(400);

      expect(storage.deleted).toEqual([key]);
      expect(storage.objects.has(key)).toBe(false);
      expect((await media().findOneByOrFail({ id: mediaId })).status).toBe('pending');
    });

    it('exactly the limit is fine', async () => {
      const { mediaId, key } = await startUpload();
      storage.putObject(key, 10 * MB, 'image/jpeg');

      await confirm(tableId, mediaId).expect(200);
    });

    it('confirming twice is safe: 200 both times, S3 is asked only once', async () => {
      const { mediaId, key } = await startUpload();
      storage.putObject(key, MB, 'image/jpeg');
      const head = jest.spyOn(storage, 'head');

      await confirm(tableId, mediaId).expect(200);
      await confirm(tableId, mediaId).expect(200);

      expect(head).toHaveBeenCalledTimes(1);
      head.mockRestore();
    });

    it('two confirms at the same moment: both 200, the media is ready', async () => {
      const { mediaId, key } = await startUpload();
      storage.putObject(key, MB, 'image/jpeg');

      // Both requests must pass the "already ready?" check before either updates: S3 answers only when
      // both of them are waiting for it. Then exactly one UPDATE changes the row, the other finds 0 rows.
      let waiting = 0;
      let releaseBoth!: () => void;
      const bothWaiting = new Promise<void>((resolve) => (releaseBoth = resolve));
      const realHead = storage.head.bind(storage);
      const head = jest.spyOn(storage, 'head').mockImplementation(async (headKey: string) => {
        waiting += 1;
        if (waiting === 2) releaseBoth();
        await bothWaiting;
        return realHead(headKey);
      });

      const results = await Promise.all([confirm(tableId, mediaId), confirm(tableId, mediaId)]);
      head.mockRestore();

      expect(waiting).toBe(2);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect((await media().findOneByOrFail({ id: mediaId })).status).toBe('ready');
    });

    it('an unknown media: 404', async () => {
      await confirm(tableId, '00000000-0000-4000-8000-000000000000').expect(404);
    });

    it('a media of ANOTHER table through this table address: 404, and it stays pending', async () => {
      const { mediaId, key } = await startUpload();
      storage.putObject(key, MB, 'image/jpeg');

      await confirm('00000000-0000-4000-8000-000000000000', mediaId).expect(404);

      expect((await media().findOneByOrFail({ id: mediaId })).status).toBe('pending');
    });

    it('S3 does not answer: 500 (not "file is missing"), the media stays pending', async () => {
      const { mediaId, key } = await startUpload();
      storage.putObject(key, MB, 'image/jpeg');
      storage.failHead = true;

      await confirm(tableId, mediaId).expect(500);

      expect((await media().findOneByOrFail({ id: mediaId })).status).toBe('pending');
    });
  });

  describe('GET /tables/:id (the gallery inside the table)', () => {
    // Uploads and confirms one image; returns its id and key.
    const addReady = async () => {
      const ticket = (await uploadUrl(tableId, { contentType: 'image/jpeg' }).expect(201))
        .body as Ticket;
      const { key } = await media().findOneByOrFail({ id: ticket.mediaId });
      storage.putObject(key, 1024, 'image/jpeg');
      await api(app)
        .post(`/api/v1/admin/tables/${tableId}/media/${ticket.mediaId}/confirm`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      return { id: ticket.mediaId, key };
    };

    it('any logged-in user sees the confirmed media, oldest first, with signed URLs and no keys', async () => {
      const first = await addReady();
      const second = await addReady();
      await uploadUrl(tableId, { contentType: 'image/png' }).expect(201); // pending: not shown
      const player = await registerUser(app);

      const res = await api(app)
        .get(`/api/v1/tables/${tableId}`)
        .set('Authorization', `Bearer ${player.accessToken}`)
        .expect(200);
      expect(res.body).toMatchObject({ id: tableId, number: 1 });
      const items = (res.body as { media: Array<Record<string, unknown>> }).media;

      expect(items.map((i) => i.id)).toEqual([first.id, second.id]);
      expect(items[0]).toMatchObject({
        contentType: 'image/jpeg',
        width: 640,
        height: 480,
        url: `https://fake-s3.test/${first.key}?op=get&expires=3600`,
      });
      expect(items[0]).not.toHaveProperty('key');
    });

    it('no media: media is [], an unknown table 404, no token 401', async () => {
      const auth = { Authorization: `Bearer ${adminToken}` };
      const res = await api(app).get(`/api/v1/tables/${tableId}`).set(auth).expect(200);
      expect((res.body as { media: unknown[] }).media).toEqual([]);
      await api(app)
        .get('/api/v1/tables/00000000-0000-4000-8000-000000000000')
        .set(auth)
        .expect(404);
      await api(app).get(`/api/v1/tables/${tableId}`).expect(401);
    });
  });

  describe('DELETE /admin/tables/:tableId/media/:mediaId', () => {
    const remove = (id: string, mediaId: string, token = adminToken) =>
      api(app)
        .delete(`/api/v1/admin/tables/${id}/media/${mediaId}`)
        .set('Authorization', `Bearer ${token}`);

    const addReady = async () => {
      const ticket = (await uploadUrl(tableId, { contentType: 'image/jpeg' }).expect(201))
        .body as Ticket;
      const { key } = await media().findOneByOrFail({ id: ticket.mediaId });
      storage.putObject(key, 1024, 'image/jpeg');
      await api(app)
        .post(`/api/v1/admin/tables/${tableId}/media/${ticket.mediaId}/confirm`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      return { id: ticket.mediaId, key };
    };

    it('deletes the row and the file; the gallery no longer shows it', async () => {
      const { id, key } = await addReady();

      await remove(tableId, id).expect(204);

      expect(await media().countBy({ id })).toBe(0);
      expect(storage.deleted).toEqual([key]);
      const table = await api(app)
        .get(`/api/v1/tables/${tableId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect((table.body as { media: unknown[] }).media).toEqual([]);
    });

    it('the row is marked first: when S3 is asked, the row is already "deleting" (seen by others)', async () => {
      const { id } = await addReady();
      let statusWhenS3Called: string | undefined;
      const del = jest.spyOn(storage, 'delete').mockImplementation(async () => {
        statusWhenS3Called = (await media().findOneBy({ id }))?.status;
      });

      await remove(tableId, id).expect(204);

      expect(statusWhenS3Called).toBe(TableMediaStatus.DELETING);
      expect(await media().countBy({ id })).toBe(0); // and removed once S3 said yes
      del.mockRestore();
    });

    it('S3 fails: still 204, the row stays "deleting" for the cleanup job, the gallery hides it', async () => {
      const { id, key } = await addReady();
      storage.failDelete = true;

      await remove(tableId, id).expect(204);

      expect((await media().findOneByOrFail({ id })).status).toBe(TableMediaStatus.DELETING);
      expect(storage.objects.has(key)).toBe(true); // the job will retry
      const table = await api(app)
        .get(`/api/v1/tables/${tableId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect((table.body as { media: unknown[] }).media).toEqual([]);
    });

    it('a media that is already "deleting": 404 and S3 is not asked again', async () => {
      const { id } = await addReady();
      await media().update({ id }, { status: TableMediaStatus.DELETING });

      await remove(tableId, id).expect(404);

      expect(storage.deleted).toHaveLength(0);
    });

    it('a pending media can be deleted too', async () => {
      const ticket = (await uploadUrl(tableId, { contentType: 'image/jpeg' }).expect(201))
        .body as Ticket;

      await remove(tableId, ticket.mediaId).expect(204);

      expect(await media().count()).toBe(0);
    });

    it('unknown media: 404 and S3 is not touched; a second delete: 404', async () => {
      await remove(tableId, '00000000-0000-4000-8000-000000000000').expect(404);
      expect(storage.deleted).toHaveLength(0);

      const { id } = await addReady();
      await remove(tableId, id).expect(204);
      await remove(tableId, id).expect(404);
    });

    it('a media of ANOTHER table through this table address: 404, nothing deleted', async () => {
      const { id, key } = await addReady();

      await remove('00000000-0000-4000-8000-000000000000', id).expect(404);

      expect(await media().countBy({ id })).toBe(1);
      expect(storage.objects.has(key)).toBe(true);
    });

    it('only admins: a player 403', async () => {
      const { id } = await addReady();
      const player = await registerUser(app);

      await remove(tableId, id, player.accessToken).expect(403);
      expect(await media().countBy({ id })).toBe(1);
    });
  });

  describe('the cleanup job', () => {
    const HOUR = 60 * 60 * 1000;
    const now = new Date();
    const cleanUp = () => app.get(TableMediaService).cleanUpMedia(now);

    // A media row in a given state, created "ageMs" ago; with a file in S3 if asked.
    const seed = async (status: TableMediaStatus, ageMs: number, withFile = false) => {
      const ticket = (await uploadUrl(tableId, { contentType: 'image/jpeg' }).expect(201))
        .body as Ticket;
      await media().update(
        { id: ticket.mediaId },
        { status, createdAt: new Date(now.getTime() - ageMs) },
      );
      const { key } = await media().findOneByOrFail({ id: ticket.mediaId });
      if (withFile) storage.putObject(key, 1024, 'image/jpeg');
      return { id: ticket.mediaId, key };
    };

    it('removes a pending upload older than an hour: its row and its file (uploaded but never confirmed)', async () => {
      const noFile = await seed(TableMediaStatus.PENDING, 2 * HOUR);
      const withFile = await seed(TableMediaStatus.PENDING, 2 * HOUR, true);

      await expect(cleanUp()).resolves.toBe(2);

      expect(await media().count()).toBe(0);
      expect(storage.deleted.sort()).toEqual([noFile.key, withFile.key].sort());
      expect(storage.objects.has(withFile.key)).toBe(false);
    });

    it('the age boundary: exactly an hour old is removed, a minute younger stays', async () => {
      const old = await seed(TableMediaStatus.PENDING, HOUR);
      const young = await seed(TableMediaStatus.PENDING, HOUR - 60_000);

      await expect(cleanUp()).resolves.toBe(1);

      expect(await media().countBy({ id: old.id })).toBe(0);
      expect((await media().findOneByOrFail({ id: young.id })).status).toBe(
        TableMediaStatus.PENDING,
      );
    });

    it('never touches ready media, however old', async () => {
      const ready = await seed(TableMediaStatus.READY, 100 * HOUR, true);

      await expect(cleanUp()).resolves.toBe(0);

      expect(await media().countBy({ id: ready.id })).toBe(1);
      expect(storage.deleted).toHaveLength(0);
    });

    it('finishes a failed delete: a "deleting" row of any age goes with its file', async () => {
      const left = await seed(TableMediaStatus.DELETING, 0, true);

      await expect(cleanUp()).resolves.toBe(1);

      expect(await media().countBy({ id: left.id })).toBe(0);
      expect(storage.objects.has(left.key)).toBe(false);
    });

    it('S3 fails for one file: that row stays "deleting" for the next run, the others are removed', async () => {
      const bad = await seed(TableMediaStatus.DELETING, 0, true);
      const good = await seed(TableMediaStatus.DELETING, 0, true);
      const realDelete = storage.delete.bind(storage);
      jest
        .spyOn(storage, 'delete')
        .mockImplementation((key: string) =>
          key === bad.key ? Promise.reject(new Error('S3 is down')) : realDelete(key),
        );

      await expect(cleanUp()).resolves.toBe(1);

      expect((await media().findOneByOrFail({ id: bad.id })).status).toBe(
        TableMediaStatus.DELETING,
      );
      expect(await media().countBy({ id: good.id })).toBe(0);
    });

    it('running twice is safe: the second run finds nothing', async () => {
      await seed(TableMediaStatus.PENDING, 2 * HOUR, true);

      await expect(cleanUp()).resolves.toBe(1);
      await expect(cleanUp()).resolves.toBe(0);
    });

    it('a late confirm of an upload the job already took: 409, the media is not revived', async () => {
      const late = await seed(TableMediaStatus.PENDING, 2 * HOUR, true);
      // the job marked it, but S3 has not answered yet
      jest.spyOn(storage, 'delete').mockImplementation(async () => {
        await api(app)
          .post(`/api/v1/admin/tables/${tableId}/media/${late.id}/confirm`)
          .set('Authorization', `Bearer ${adminToken}`)
          .expect(409);
      });

      await cleanUp();

      expect(await media().countBy({ id: late.id })).toBe(0);
    });

    it('the job runs through the lock and is registered as a cron job', async () => {
      await seed(TableMediaStatus.PENDING, 2 * HOUR);

      await app.get(TableMediaJobs).cleanUpMedia(now);

      expect(await media().count()).toBe(0);
      expect(app.get(SchedulerRegistry).getCronJob('clean-up-media')).toBeDefined();
    });
  });
});
