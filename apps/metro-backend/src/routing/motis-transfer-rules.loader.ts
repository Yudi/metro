import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  parseRoutingTransferRules,
  type RoutingTransferRule,
} from '@metro/shared/routing-contracts';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

const MAX_RULE_FILE_BYTES = 8 * 1024 * 1024;

@Injectable()
export class MotisTransferRulesLoader {
  private cached?: { version: string; rules: Promise<readonly RoutingTransferRule[]> };

  constructor(private readonly config: ConfigService) {}

  async load(): Promise<readonly RoutingTransferRule[] | undefined> {
    const configuredPath = this.config.get<string>('MOTIS_TRANSFER_RULES_PATH')?.trim();
    if (!configuredPath) return undefined;
    const path = resolve(configuredPath);
    try {
      // Atomic replacement changes the inode even for identical rules. A missing
      // file gates searches while the worker switches to a different graph.
      const file = await stat(path, { bigint: true });
      if (!file.isFile() || file.size > MAX_RULE_FILE_BYTES) throw new InvalidTransferRulesError();
      const version = [file.dev, file.ino, file.ctimeNs, file.size].join(':');
      if (this.cached?.version !== version) {
        this.cached = { version, rules: this.readAndValidate(path) };
      }
      return await this.cached.rules;
    } catch {
      this.cached = undefined;
      throw new InvalidTransferRulesError();
    }
  }

  private async readAndValidate(path: string): Promise<readonly RoutingTransferRule[]> {
    const content = await readFile(path);
    if (content.byteLength > MAX_RULE_FILE_BYTES) throw new InvalidTransferRulesError();
    return Object.freeze(parseRoutingTransferRules(JSON.parse(content.toString('utf8'))));
  }
}

export class InvalidTransferRulesError extends Error {
  constructor() {
    super('Configured transfer rules are invalid or unavailable.');
    this.name = 'InvalidTransferRulesError';
  }
}
