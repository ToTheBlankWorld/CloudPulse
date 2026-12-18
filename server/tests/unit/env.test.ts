import { describe, expect, it } from 'vitest';
import { resolveClientOrigins } from '../../src/config/env.js';

describe('resolveClientOrigins', () => {
  it('keeps only configured origins outside Vercel Preview', () => {
    expect(
      resolveClientOrigins(['https://app.example.test'], {
        VERCEL_ENV: 'production',
        VERCEL_URL: 'cloudpulse-abc.vercel.app',
        VERCEL_BRANCH_URL: 'cloudpulse-git-main.vercel.app',
      } as NodeJS.ProcessEnv),
    ).toEqual(['https://app.example.test']);

    expect(
      resolveClientOrigins(['https://app.example.test'], {
        VERCEL_URL: 'cloudpulse-abc.vercel.app',
      } as NodeJS.ProcessEnv),
    ).toEqual(['https://app.example.test']);
  });

  it('adds normalized Vercel Preview deployment and branch origins', () => {
    expect(
      resolveClientOrigins(['https://preview.example.test'], {
        VERCEL_ENV: 'preview',
        VERCEL_URL: 'cloudpulse-abc-blankusers-projects.vercel.app',
        VERCEL_BRANCH_URL: 'https://cloudpulse-git-topic-blankusers-projects.vercel.app/path',
      } as NodeJS.ProcessEnv),
    ).toEqual([
      'https://preview.example.test',
      'https://cloudpulse-abc-blankusers-projects.vercel.app',
      'https://cloudpulse-git-topic-blankusers-projects.vercel.app',
    ]);
  });

  it('deduplicates and ignores malformed system origins', () => {
    expect(
      resolveClientOrigins(
        ['https://cloudpulse-preview-blankusers-projects.vercel.app'],
        {
          VERCEL_ENV: 'preview',
          VERCEL_URL: 'https://cloudpulse-preview-blankusers-projects.vercel.app/',
          VERCEL_BRANCH_URL: 'not a valid url::',
        } as NodeJS.ProcessEnv,
      ),
    ).toEqual(['https://cloudpulse-preview-blankusers-projects.vercel.app']);
  });
});
