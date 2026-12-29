/**
 * @fileoverview Which release the CLI pins.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { installableVersion } from './latestVersion.ts';

const hoursAgo = (hours: number): { createdAt: string } => ({
  createdAt: new Date(Date.now() - hours * 60 * 60 * 1000).toISOString(),
});

describe('modulator.cli installableVersion', () => {
  it('is the newest release that is a day old, whatever their order', () => {
    asserts.assertEquals(
      installableVersion({
        latest: '1.11.0',
        versions: {
          '1.11.0': hoursAgo(23),
          '1.9.0': hoursAgo(500),
          '1.10.0': hoursAgo(25),
          '1.10.1': { ...hoursAgo(25), yanked: true },
          '2.0.0-rc.1': hoursAgo(25),
        },
      }),
      '1.10.0',
    );
  });

  it('is the latest one of a package with none that old', () => {
    asserts.assertEquals(
      installableVersion({
        latest: '0.1.1',
        versions: { '0.1.0': hoursAgo(3), '0.1.1': hoursAgo(1) },
      }),
      '0.1.1',
    );
    asserts.assertEquals(installableVersion({ latest: '0.1.1' }), '0.1.1');
    asserts.assertEquals(installableVersion({}), null);
  });
});
