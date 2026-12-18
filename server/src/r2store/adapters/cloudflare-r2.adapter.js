import { Readable, addAbortSignal } from 'node:stream';
import {
  AbortMultipartUploadCommand, CopyObjectCommand, CreateMultipartUploadCommand,
  DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  abortError, createDeadline, isMissingObject, normalizeError, StorageError, StorageErrorCode,
} from '../errors/storage.errors.js';
import { checkUploadSize } from '../policies/storage.policy.js';

function metadataOf(response) {
  return {
    size: response.ContentLength,
    contentType: response.ContentType,
    etag: response.ETag,
    lastModified: response.LastModified,
    metadata: { ...response.Metadata },
  };
}

function encodePath(path) {
  return path.split('/').map(segment => encodeURIComponent(segment)
    .replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())).join('/');
}

const streamChunkSize = 64 * 1024;

async function* readUpload(source, maxSize, contentLength, signal, countBytes, fail) {
  let length = 0;
  try {
    for await (const chunk of addAbortSignal(signal, source)) {
      if (!(chunk instanceof Uint8Array) && typeof chunk !== 'string') {
        throw new StorageError(StorageErrorCode.INVALID_INPUT, { message: 'Upload stream must yield bytes or strings.' });
      }
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      length += bytes.byteLength;
      countBytes(bytes.byteLength);
      checkUploadSize(length, maxSize, contentLength !== undefined && length > contentLength ? contentLength : undefined);
      for (let offset = 0; offset < bytes.byteLength; offset += streamChunkSize) {
        if (signal.aborted) throw abortError(signal);
        yield bytes.subarray(offset, offset + streamChunkSize);
      }
    }
    checkUploadSize(length, maxSize, contentLength);
  } catch (error) {
    throw fail(error);
  }
}

export class CloudflareR2Adapter {
  constructor(client, policy, cleanupTimeoutMs, startSpan) {
    this.client = client;
    this.policy = policy;
    this.cleanupTimeoutMs = cleanupTimeoutMs;
    this.startSpan = startSpan;
  }

  async send(command, { signal, span }) {
    if (signal.aborted) throw abortError(signal);
    let result;
    try {
      result = await this.client.send(command, { abortSignal: signal });
      return result;
    } catch (error) {
      result = error;
      throw error;
    } finally {
      const attempts = result?.$metadata?.attempts;
      if (Number.isInteger(attempts) && attempts > 1) span.addRetries(attempts - 1);
    }
  }

  async upload(key, input, context) {
    if (input.ifAbsent) {
      context.span.addBytes(input.size);
      const result = await this.send(new PutObjectCommand({
        Bucket: this.policy.bucket,
        Key: key,
        Body: input.body,
        ContentLength: input.size,
        ContentType: input.contentType,
        CacheControl: input.cacheControl,
        Metadata: input.metadata,
        IfNoneMatch: '*',
      }), context);
      return { size: input.size, etag: result.ETag };
    }
    const transfer = new AbortController();
    const signal = AbortSignal.any([context.signal, transfer.signal]);
    let uploadId;
    let failure;
    let size = input.size ?? 0;
    const countBytes = bytes => {
      size += bytes;
      context.span.addBytes(bytes);
    };
    const fail = error => {
      if (!failure) {
        failure = normalizeError(error, context.signal);
        transfer.abort(failure);
      }
      return failure;
    };
    const body = input.size === undefined
      ? Readable.from(readUpload(input.body, this.policy.maxObjectBytes, input.contentLength, signal, countBytes, fail),
        { objectMode: false, highWaterMark: streamChunkSize })
      : input.body;
    if (input.size !== undefined) context.span.addBytes(input.size);

    // Keep Upload's promise attached to its workers so cleanup runs after they settle.
    // Its requests receive the transfer signal individually.
    const client = {
      config: this.client.config,
      send: async command => {
        try {
          const result = await this.send(command, { signal, span: context.span });
          if (command instanceof CreateMultipartUploadCommand) {
            uploadId = result.UploadId;
            if (!uploadId) throw new StorageError(StorageErrorCode.STORAGE_ERROR);
          }
          return result;
        } catch (error) {
          throw fail(error);
        }
      },
    };

    try {
      const result = await new Upload({
        client,
        params: {
          Bucket: this.policy.bucket,
          Key: key,
          Body: body,
          ContentLength: input.size ?? input.contentLength,
          ContentType: input.contentType,
          CacheControl: input.cacheControl,
          Metadata: input.metadata,
        },
        partSize: this.policy.partSize,
        queueSize: this.policy.queueSize,
        leavePartsOnError: true,
      }).done();
      return { size, etag: result.ETag };
    } catch (error) {
      const original = fail(error);
      if (uploadId) await this.abortUpload(key, uploadId, context.span.correlationId);
      throw original;
    }
  }

  async abortUpload(key, uploadId, correlationId) {
    const span = this.startSpan('abortMultipartUpload', this.policy.domain, correlationId);
    const deadline = createDeadline(this.cleanupTimeoutMs);
    try {
      await this.send(new AbortMultipartUploadCommand({
        Bucket: this.policy.bucket, Key: key, UploadId: uploadId,
      }), { signal: deadline.signal, span });
      span.finish('success');
    } catch (error) {
      span.finish(error?.name === 'NoSuchUpload' ? 'success' : normalizeError(error, deadline.signal).code);
    } finally {
      deadline.clear();
    }
  }

  async get(key, range, context) {
    const response = await this.send(new GetObjectCommand({ Bucket: this.policy.bucket, Key: key, Range: range }), context);
    return { ...metadataOf(response), body: response.Body, contentRange: response.ContentRange };
  }

  async head(key, context) {
    const response = await this.send(new HeadObjectCommand({ Bucket: this.policy.bucket, Key: key }), context);
    return metadataOf(response);
  }

  async exists(key, context) {
    try {
      await this.head(key, context);
      return true;
    } catch (error) {
      if (isMissingObject(error)) return false;
      if (error?.$metadata?.httpStatusCode !== 404 || error.name === 'NoSuchBucket') throw error;
    }

    // A bodyless HEAD 404 cannot distinguish a missing object from a missing bucket.
    try {
      const object = await this.get(key, undefined, context);
      object.body?.destroy();
      return true;
    } catch (error) {
      if (isMissingObject(error)) return false;
      throw error;
    }
  }

  async delete(key, context) {
    try {
      await this.send(new DeleteObjectCommand({ Bucket: this.policy.bucket, Key: key }), context);
    } catch (error) {
      if (!isMissingObject(error)) throw error;
    }
  }

  async list(prefix, token, limit, context) {
    const response = await this.send(new ListObjectsV2Command({
      Bucket: this.policy.bucket, Prefix: prefix, ContinuationToken: token, MaxKeys: limit,
    }), context);
    const nextToken = response.IsTruncated ? response.NextContinuationToken : undefined;
    if (response.IsTruncated && (typeof nextToken !== 'string' || !nextToken || nextToken === token
        || Buffer.byteLength(nextToken) > 8_192)) {
      throw new StorageError(StorageErrorCode.STORAGE_ERROR);
    }
    return {
      items: (response.Contents ?? []).filter(item => typeof item.Key === 'string' && item.Key.startsWith(prefix))
        .slice(0, limit).map(item => ({
          key: item.Key, size: item.Size, etag: item.ETag, lastModified: item.LastModified,
        })),
      nextToken,
    };
  }

  async copy(source, destination, context) {
    const response = await this.send(new CopyObjectCommand({
      Bucket: this.policy.bucket, Key: destination, CopySource: encodePath(this.policy.bucket + '/' + source),
    }), context);
    return { etag: response.CopyObjectResult?.ETag, lastModified: response.CopyObjectResult?.LastModified };
  }

  signDownload(key, expiresIn) {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.policy.bucket, Key: key }), { expiresIn });
  }
}
