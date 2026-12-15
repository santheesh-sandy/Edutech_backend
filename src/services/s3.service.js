// Amazon S3 (course videos and slides, bucket AWS_S3_BUCKET, e.g. "ingage-lms" in ap-south-1).
// With AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY set, every file is opened through a short-lived signed link, so the
// bucket can be private. Without them the plain S3 address is used (the bucket must then allow public reads).
import { S3Client, GetObjectCommand, PutObjectCommand, HeadObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const S3_URL = /^https:\/\/([a-z0-9.-]+?)\.s3(?:[.-]([a-z0-9-]+))?\.amazonaws\.com\/(.+)$/i;

// key path as written in a link ("PCB+Design/Videos/1.+Intro.mp4") → the real object key ("PCB Design/Videos/1. Intro.mp4")
export const keyOf = (keyPath) => String(keyPath).split('?')[0].split('/').map((s) => decodeURIComponent(s.replace(/\+/g, '%20'))).join('/');

export function createS3Service(config) {
  const a = config.aws;
  const configured = !!(a.accessKeyId && a.secretAccessKey);
  const client = configured ? new S3Client({ region: a.region, credentials: { accessKeyId: a.accessKeyId, secretAccessKey: a.secretAccessKey } }) : null;

  return {
    configured,
    bucket: a.bucket,
    // { bucket, keyPath } for a link to an object in our bucket, else null
    parse(url) {
      const m = S3_URL.exec(String(url || ''));
      if (!m || m[1].toLowerCase() !== a.bucket.toLowerCase()) return null;
      return { bucket: m[1], keyPath: m[3] };
    },
    // the S3 address of an object key ("PCB Design/Module 01/x.mp4" → https://bucket.s3.region.amazonaws.com/PCB+Design/…)
    urlOf(key) { return `https://${a.bucket}.s3.${a.region}.amazonaws.com/` + String(key).split('/').map((p) => encodeURIComponent(p).replace(/%20/g, '+')).join('/'); },
    // a link the browser can PUT one file to (Admin uploads go straight to S3); needs the bucket's CORS to allow PUT
    async uploadUrl(key, contentType, seconds = 3600) {
      if (!client) throw new Error('S3 is not set up (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY)');
      return getSignedUrl(client, new PutObjectCommand({ Bucket: a.bucket, Key: key, ContentType: contentType }), { expiresIn: seconds });
    },
    // the file sent through the backend (when the browser cannot reach S3 itself): stream it on, never kept in memory
    async put(key, body, length, contentType) {
      if (!client) throw new Error('S3 is not set up');
      await client.send(new PutObjectCommand({ Bucket: a.bucket, Key: key, Body: body, ContentLength: length, ContentType: contentType }));
    },
    // { size, contentType } of an object, or null when it is not there
    async head(key) {
      if (!client) return null;
      try { const r = await client.send(new HeadObjectCommand({ Bucket: a.bucket, Key: key })); return { size: r.ContentLength, contentType: r.ContentType }; }
      catch (e) { if (e && (e.name === 'NotFound' || (e.$metadata && e.$metadata.httpStatusCode === 404))) return null; throw e; }
    },
    // the objects in a folder ("course-image/"): [{ key, etag, lastModified }] (needs s3:ListBucket); [] without AWS keys
    async list(prefix) {
      if (!client) return [];
      const out = [];
      let token;
      do {
        const r = await client.send(new ListObjectsV2Command({ Bucket: a.bucket, Prefix: prefix, ContinuationToken: token }));
        for (const o of r.Contents || []) out.push({ key: o.Key, etag: String(o.ETag || '').replace(/"/g, ''), lastModified: o.LastModified ? +new Date(o.LastModified) : 0 });
        token = r.IsTruncated ? r.NextContinuationToken : undefined;
      } while (token && out.length < 5000);
      return out;
    },
    // delete objects (needs s3:DeleteObject); the keys that could not be deleted are returned
    async remove(keys) {
      if (!client) return [...keys];
      const failed = [];
      for (let i = 0; i < keys.length; i += 1000) {
        const part = keys.slice(i, i + 1000);
        const r = await client.send(new DeleteObjectsCommand({ Bucket: a.bucket, Delete: { Objects: part.map((Key) => ({ Key })), Quiet: true } }));
        for (const e of r.Errors || []) failed.push(e.Key);
      }
      return failed;
    },
    // a signed link straight to S3 for reading one object (keyPath as written in a link), valid from signingDate for
    // expiresIn seconds; the plain S3 address without AWS keys (the bucket must then allow public reads)
    async signedGet(keyPath, expiresIn, signingDate) {
      if (!client) return `https://${a.bucket}.s3.${a.region}.amazonaws.com/${keyPath}`;
      return getSignedUrl(client, new GetObjectCommand({ Bucket: a.bucket, Key: keyOf(keyPath) }), { expiresIn, signingDate });
    },
    // where the browser should fetch the object now
    async openUrl(keyPath) {
      if (!client) return `https://${a.bucket}.s3.${a.region}.amazonaws.com/${keyPath}`;
      return getSignedUrl(client, new GetObjectCommand({ Bucket: a.bucket, Key: keyOf(keyPath) }), { expiresIn: a.signedUrlSeconds });
    },
  };
}
