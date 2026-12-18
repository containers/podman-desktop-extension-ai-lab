/**********************************************************************
 * Copyright (C) 2024 Red Hat, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * SPDX-License-Identifier: Apache-2.0
 ***********************************************************************/

import { getDurationSecondsSince } from './utils';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import crypto from 'node:crypto';
import https from 'node:https';
import type { CompletionEvent, ProgressEvent } from '../models/baseEvent';
import { Downloader } from './downloader';

export class URLDownloader extends Downloader {
  private requestedIdentifier: string | undefined;

  constructor(
    url: string,
    target: string,
    private sha256?: string,
    private abortSignal?: AbortSignal,
  ) {
    super(url, target);
  }

  async perform(id: string): Promise<void> {
    //ensure parent folder exists
    if (!existsSync(dirname(this.target))) {
      await mkdir(dirname(this.target), { recursive: true });
    }
    this.requestedIdentifier = id;
    const startTime = performance.now();

    try {
      await this.download(this.url);
      const durationSeconds = getDurationSecondsSince(startTime);
      this._onEvent.fire({
        id: this.requestedIdentifier,
        status: 'completed',
        message: `Duration ${durationSeconds}s.`,
        duration: durationSeconds,
      } as CompletionEvent);
    } catch (err: unknown) {
      if (!this.abortSignal?.aborted) {
        this._onEvent.fire({
          id: this.requestedIdentifier,
          status: 'error',
          message: `Something went wrong: ${String(err)}.`,
        });
      } else {
        this._onEvent.fire({
          id: this.requestedIdentifier,
          status: 'canceled',
          message: `Request cancelled: ${String(err)}.`,
        });
      }
      throw err;
    } finally {
      this.completed = true;
    }
  }

  private download(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const callback = (result: { ok?: boolean; error?: string }): void => {
        if (result.ok) {
          resolve();
        } else {
          reject(result.error);
        }
      };
      this.followRedirects(url, callback);
    });
  }

  /**
   * This file takes as argument a location, either a full url or a path
   * if a path is provided, the url will be used as origin.
   * @param url
   * @param location
   * @protected
   */
  protected getRedirect(url: string, location: string): string {
    if (URL.canParse(location)) return location;

    const origin = new URL(url).origin;
    if (URL.canParse(location, origin)) return new URL(location, origin).href;

    return location;
  }

  private followRedirects(url: string, callback: (message: { ok?: boolean; error?: string }) => void): void {
    const tmpFile = `${this.target}.tmp`;

    let totalFileSize = 0;
    let progress = 0;
    let previousProgressValue = -1;
    let checkSum: crypto.Hash;
    if (this.sha256) {
      checkSum = crypto.createHash('sha256');
    }

    const request = https.get(url, { signal: this.abortSignal }, resp => {
      // Determine the total size
      if (resp.headers.location) {
        const redirect = this.getRedirect(url, resp.headers.location);
        this.followRedirects(redirect, callback);
        return;
      }

      if (totalFileSize === 0 && resp.headers['content-length']) {
        totalFileSize = parseFloat(resp.headers['content-length']);
      }

      const stream = createWriteStream(tmpFile, {
        signal: this.abortSignal,
      });

      // Capture potential errors
      resp.on('error', (err: Error) => {
        stream.destroy(err); // propagate to stream
      });

      // On data
      resp.on('data', chunk => {
        if (checkSum) {
          checkSum.update(chunk);
        }
        progress += chunk.length;
        const progressValue = (progress * 100) / totalFileSize;

        // Only fire events for progress greater than 1
        if (progressValue === 100 || progressValue - previousProgressValue > 1) {
          previousProgressValue = progressValue;
          this._onEvent.fire({
            id: this.requestedIdentifier,
            status: 'progress',
            value: progressValue,
            total: totalFileSize,
          } as ProgressEvent);
        }
      });
      // Pipe to stream
      resp.pipe(stream);

      // Handle error case
      stream.on('error', (err: Error) => {
        rm(tmpFile)
          .then(() => {
            callback({
              error: err.message,
            });
          })
          .catch((err: unknown) => {
            console.error(`Something went wrong while trying to delete ${tmpFile}`, err);
          });
      });

      // On close event
      stream.on('finish', () => {
        // check if _parent_ is errored
        if (resp.errored) {
          return;
        }

        if (checkSum) {
          const actualSha = checkSum.digest('hex');
          if (this.sha256 !== actualSha) {
            callback({
              error: `The file's security hash (SHA-256) does not match the expected value. The file may have been altered or corrupted during the download process`,
            });
            rm(tmpFile).catch((err: unknown) => {
              console.error(`Something went wrong while trying to delete ${tmpFile}`, err);
            });
            return;
          }
        }

        // If everything is fine we simply rename the tmp file to the expected one
        rename(tmpFile, this.target)
          .then(() => {
            callback({ ok: true });
          })
          .catch((err: unknown) => {
            callback({ error: `Something went wrong while trying to rename downloaded file: ${String(err)}.` });
          });
      });
    });

    // A request that fails before any response (DNS, connection refused, reset, abort) emits 'error' on the
    // request. Without a listener it is an unhandled error event and the download promise never settles.
    request.on('error', (err: Error) => {
      callback({ error: err.message });
    });
  }
}
