/* //File System caching
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename, stat, readdir, unlink, utimes } from "node:fs/promises";
import path from "node:path";

const CACHE_DIR = process.env.TTS_CACHE_DIR ?? path.resolve("tts-cache");
const MAX_BYTES = 500 * 1024 * 1024; // 500 MB cap

await mkdir(CACHE_DIR, { recursive: true });

const inFlight = new Map(); // key -> Promise<Buffer>

export function cacheKey({ text, voiceId, modelId, format }) {
  // Normalize so trivial whitespace differences still hit the cache
  const normalized = text.trim().replace(/\s+/g, " ");
  return createHash("sha256")
    .update(`${modelId}|${voiceId}|${format}|${normalized}`)
    .digest("hex");
}

export async function getOrCreate(params, generate) {
  const key = cacheKey(params);
  const file = path.join(CACHE_DIR, `${key}.mp3`);

  // 1. Cache hit
  try {
    const audio = await readFile(file);
    const now = new Date();
    utimes(file, now, now).catch(() => {}); // mark as recently used
    return { audio, key, cached: true };
  } catch {
    // miss, fall through
  }

  // 2. Same phrase already being generated? Share that request
  if (inFlight.has(key)) {
    return { audio: await inFlight.get(key), key, cached: true };
  }

  // 3. Miss: call ElevenLabs once
  const promise = (async () => {
    const audio = await generate();
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, audio);
    await rename(tmp, file); // atomic, so readers never see a partial file
    return audio;
  })();

  inFlight.set(key, promise);
  try {
    const audio = await promise;
    evictIfNeeded().catch(() => {});
    return { audio, key, cached: false };
  } finally {
    inFlight.delete(key);
  }
}

// Delete least-recently-used files once the folder exceeds MAX_BYTES
async function evictIfNeeded() {
  const names = (await readdir(CACHE_DIR)).filter((n) => n.endsWith(".mp3"));
  const entries = await Promise.all(
    names.map(async (n) => {
      const p = path.join(CACHE_DIR, n);
      const s = await stat(p);
      return { p, size: s.size, mtime: s.mtimeMs };
    })
  );

  let total = entries.reduce((sum, e) => sum + e.size, 0);
  if (total <= MAX_BYTES) return;

  entries.sort((a, b) => a.mtime - b.mtime); // oldest first
  for (const e of entries) {
    if (total <= MAX_BYTES) break;
    await unlink(e.p).catch(() => {});
    total -= e.size;
  }
}
*/

// /S3 Caching
import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";

console.log("bucket:", JSON.stringify(process.env.TTS_BUCKET), "region:", JSON.stringify(process.env.AWS_REGION));

const s3 = new S3Client({});               // reads region and keys from env vars
const BUCKET = process.env.TTS_BUCKET;
const inFlight = new Map();

export function cacheKey({ text, voiceId, modelId, format }) {
  const normalized = text.trim().replace(/\s+/g, " ");
  return createHash("sha256")
    .update(`${modelId}|${voiceId}|${format}|${normalized}`)
    .digest("hex");
}

export async function getOrCreate(params, generate) {
  const key = cacheKey(params);
  const objectKey = `tts/${key}.mp3`;

  // 1. Cache hit
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: objectKey }));
    return { audio: Buffer.from(await res.Body.transformToByteArray()), key, cached: true };
  } catch (err) {
    if (err.name !== "NoSuchKey") throw err;   // real problem (permissions, bucket name...)
  }

  // 2. Share an in-progress generation for the same phrase
  if (inFlight.has(key)) {
    return { audio: await inFlight.get(key), key, cached: true };
  }

  // 3. Miss: call ElevenLabs once, then store the result
  const promise = (async () => {
    const audio = await generate();
    await s3.send(new PutObjectCommand({
      Bucket: BUCKET, Key: objectKey, Body: audio, ContentType: "audio/mpeg",
    }));
    return audio;
  })();

  inFlight.set(key, promise);
  try {
    return { audio: await promise, key, cached: false };
  } finally {
    inFlight.delete(key);
  }
}