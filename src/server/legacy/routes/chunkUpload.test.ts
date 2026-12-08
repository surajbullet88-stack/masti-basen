import { afterEach, describe, expect, it } from 'vitest';
import { db } from '../db';
import { handleLegacy } from '../handler';
import jwt from '../shims/jsonwebtoken';
import { getJwtSecret } from '../middleware/auth';

const USER_ID = 'usr_chunk_test';
const USER_KEY = 'mb_live_chunk_test_key_123456';

function withIsolatedDb<T>(fn: () => Promise<T>): Promise<T> {
  const prev = JSON.parse(JSON.stringify(db.__snapshot()));
  db.__hydrate({
    users: [
      {
        id: USER_ID,
        name: 'Chunk Tester',
        username: 'chunktester',
        email: 'chunk@example.com',
        role: 'user',
        apiKey: USER_KEY,
        createdAt: new Date().toISOString(),
      },
    ],
    mediaFiles: [],
  });
  return fn().finally(() => {
    db.__hydrate(prev);
  });
}

describe('Chunked Media Upload', () => {
  afterEach(() => {
    db.__dirty = false;
  });

  it('assembles multi-part chunks into a valid MP4 upload and serves it via /uploads/', async () => {
    await withIsolatedDb(async () => {
      const token = jwt.sign({ id: USER_ID, role: 'user' }, getJwtSecret(), { expiresIn: '1h' });
      const uploadId = `mb_chunk_${Date.now()}`;
      const part1 = new Uint8Array([
        0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
        0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
        0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d,
      ]);
      const part2 = new Uint8Array([0x00, 0x00, 0x00, 0x08, 0x6d, 0x64, 0x61, 0x74]);

      for (const [idx, bytes] of [[0, part1], [1, part2]] as const) {
        const fd = new FormData();
        fd.append('uploadId', uploadId);
        fd.append('chunkIndex', String(idx));
        fd.append('totalChunks', '2');
        fd.append('chunk', new Blob([bytes], { type: 'video/mp4' }), 'part.bin');

        const chunkRes = await handleLegacy(
          new Request('http://localhost:3000/api/v1/media/upload-chunk', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: fd,
          })
        );
        expect(chunkRes.status).toBe(200);
        const chunkJson = await chunkRes.json();
        expect(chunkJson.success).toBe(true);
      }

      const completeRes = await handleLegacy(
        new Request('http://localhost:3000/api/v1/media/upload-complete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            uploadId,
            totalChunks: 2,
            fileName: 'video_20261205_225730.mp4',
            mimeType: 'video/mp4',
            title: 'video 20261205 225730',
            folder: 'general',
          }),
        })
      );

      expect(completeRes.status).toBe(201);
      const completeJson = await completeRes.json();
      expect(completeJson.success).toBe(true);
      expect(completeJson.data.title).toBe('video 20261205 225730');
      expect(completeJson.data.fileSize).toBe(part1.byteLength + part2.byteLength);

      const filePath = new URL(completeJson.data.fileUrl, 'http://localhost:3000').pathname;
      const serveRes = await handleLegacy(new Request(`http://localhost:3000${filePath}`, { method: 'GET' }));
      expect(serveRes.status).toBe(200);
      const servedBytes = new Uint8Array(await serveRes.arrayBuffer());
      expect(servedBytes.byteLength).toBe(part1.byteLength + part2.byteLength);

      const fs = await import('node:fs');
      const uploadedPath = `/tmp/mastibase-uploads/${completeJson.data.storedName}`;
      if (fs.existsSync(uploadedPath)) fs.unlinkSync(uploadedPath);
    });
  });

  it('allows multi-hundred-MB and GB video uploads above 256 chunks while rejecting disguised scripts', async () => {
    const { validateUploadFile, MAX_UPLOAD_FILE_BYTES } = await import('../services/uploadSafety');
    expect(MAX_UPLOAD_FILE_BYTES).toBeGreaterThanOrEqual(5 * 1024 * 1024 * 1024);
    expect(
      validateUploadFile({ originalname: 'movie.mp4', mimetype: 'video/mp4', size: 1500 * 1024 * 1024 }, 'media').ok
    ).toBe(true);

    await withIsolatedDb(async () => {
      const token = jwt.sign({ id: USER_ID, role: 'user' }, getJwtSecret(), { expiresIn: '1h' });
      const uploadId = `mb_many_${Date.now()}`;
      const totalChunks = 260; // exceeds old 256-chunk (1 GB) limit
      const mp4Head = new Uint8Array([
        0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
        0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
      ]);
      const tailChunk = new Uint8Array([0x00, 0x00, 0x00, 0x08]);

      for (let i = 0; i < totalChunks; i++) {
        const fd = new FormData();
        fd.append('uploadId', uploadId);
        fd.append('chunkIndex', String(i));
        fd.append('totalChunks', String(totalChunks));
        fd.append('chunk', new Blob([i === 0 ? mp4Head : tailChunk], { type: 'video/mp4' }), 'part.bin');

        const chunkRes = await handleLegacy(
          new Request('http://localhost:3000/api/v1/media/upload-chunk', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: fd,
          })
        );
        expect(chunkRes.status).toBe(200);
      }

      const completeRes = await handleLegacy(
        new Request('http://localhost:3000/api/v1/media/upload-complete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            uploadId,
            totalChunks,
            fileName: 'big_movie.mp4',
            mimeType: 'video/mp4',
          }),
        })
      );
      expect(completeRes.status).toBe(201);
      const completeJson = await completeRes.json();
      expect(completeJson.data.fileSize).toBe(mp4Head.byteLength + (totalChunks - 1) * tailChunk.byteLength);

      const fs = await import('node:fs');
      const bigUploadedPath = `/tmp/mastibase-uploads/${completeJson.data.storedName}`;
      if (fs.existsSync(bigUploadedPath)) fs.unlinkSync(bigUploadedPath);

      // Disguised script in chunk 0 must be rejected during assembly
      const badUploadId = `mb_bad_${Date.now()}`;
      const badFd = new FormData();
      badFd.append('uploadId', badUploadId);
      badFd.append('chunkIndex', '0');
      badFd.append('totalChunks', '1');
      badFd.append('chunk', new Blob([new TextEncoder().encode('#!/bin/sh\necho pwned\n')], { type: 'video/mp4' }), 'bad.part');
      const badChunkRes = await handleLegacy(
        new Request('http://localhost:3000/api/v1/media/upload-chunk', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: badFd,
        })
      );
      expect(badChunkRes.status).toBe(200);

      const badComplete = await handleLegacy(
        new Request('http://localhost:3000/api/v1/media/upload-complete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            uploadId: badUploadId,
            totalChunks: 1,
            fileName: 'evil.mp4',
            mimeType: 'video/mp4',
          }),
        })
      );
      expect(badComplete.status).toBe(400);
    });
  });
});
