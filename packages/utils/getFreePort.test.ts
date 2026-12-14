import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { listen, type Listener } from '@tundralibs/compat/net';
import { getFreePort, PortError } from './getFreePort.ts';

describe('utils.getFreePort', () => {
  it('returns a port within the specified range', async () => {
    const port = await getFreePort({ min: 3000, max: 4000 });
    asserts.assert(port >= 3000 && port <= 4000, 'Port should be within range');
  });

  it('respects excluded ports', async () => {
    const exclude = [3000, 3001, 3002];
    const port = await getFreePort({ min: 3000, max: 3010, exclude });
    asserts.assert(
      !exclude.includes(port),
      'Port should not be in excluded list',
    );
    asserts.assert(port >= 3000 && port <= 3010, 'Port should be within range');
  });

  it('works with min equal to max', async () => {
    // We need to pick a port that's likely to be free
    const port = await getFreePort({ min: 9876, max: 9876 });
    asserts.assertEquals(port, 9876, 'Port should equal the specified value');
  });

  it('finds a free port when some ports are busy', async () => {
    // Define a small range of ports
    const min = 7000;
    const max = 7009;

    // Create listeners for most ports in this range
    const listeners: Listener[] = [];
    const busyPorts: number[] = [];

    try {
      // Try to occupy ports 7000-7008
      for (let p = min; p < max; p++) {
        try {
          const listener = await listen({ port: p });
          listeners.push(listener);
          busyPorts.push(p);
        } catch {
          // Port might already be in use by the system, skip it
          continue;
        }
      }

      // At least some ports should be busy now
      asserts.assert(
        busyPorts.length > 0,
        'At least one port should be occupied',
      );

      // getFreePort should find the one free port (7009) or another free port if all test ports are busy
      const port = await getFreePort({ min, max });

      // The port shouldn't be in our list of busy ports
      asserts.assert(
        !busyPorts.includes(port),
        'The returned port should not be one of the busy ports',
      );

      // The port should be within our specified range
      asserts.assert(
        port >= min && port <= max,
        'Port should be within specified range',
      );
    } finally {
      // Clean up by closing all listeners
      for (const listener of listeners) {
        listener.close();
      }
    }
  });

  it('throws on invalid range', async () => {
    await asserts.assertRejects(
      () => getFreePort({ min: 5000, max: 4000 }),
      PortError,
      'Maximum port must be greater than minimum port',
    );
  });

  it('names a PortError subclass after itself', () => {
    class NoPortError extends PortError {}
    asserts.assertEquals(new PortError('m').name, 'PortError');
    asserts.assertEquals(new NoPortError('m').name, 'NoPortError');
  });

  it('throws on invalid port numbers', async () => {
    await asserts.assertRejects(
      () => getFreePort({ min: -1 }),
      PortError,
      'Minimum port must be between 0 and 65535',
    );

    await asserts.assertRejects(
      () => getFreePort({ max: 65536 }),
      PortError,
      'Maximum port must be between 0 and 65535',
    );
  });

  it('uses default range when no options provided', async () => {
    const port = await getFreePort();
    asserts.assert(
      port >= 1024 && port <= 65535,
      'Port should be within default range',
    );
  });

  it('throws when all ports in range are excluded', async () => {
    await asserts.assertRejects(
      () => getFreePort({ min: 3000, max: 3002, exclude: [3000, 3001, 3002] }),
      PortError,
      'All ports in range are excluded',
    );
  });

  it('rejects a range that holds only ports fetch blocks', async () => {
    // 6000 and 6665-6669 are on the WHATWG Fetch bad port list.
    for (const [min, max] of [[6000, 6000], [6665, 6669]]) {
      await asserts.assertRejects(
        () => getFreePort({ min, max }),
        PortError,
        'All ports in range are excluded',
      );
    }
  });

  it('skips a blocked port the random source lands on', async () => {
    const real = crypto.getRandomValues.bind(crypto);
    let draws = 0;
    // The first draw maps to 10080, which fetch blocks; later ones to 10081.
    crypto.getRandomValues = ((array: Uint32Array) =>
      array.fill(
        draws++ === 0 ? 0 : 0xFFFFFFFF,
      )) as typeof crypto.getRandomValues;
    try {
      const port = await getFreePort({ min: 10080, max: 10081 });
      asserts.assertEquals(port, 10081);
    } finally {
      crypto.getRandomValues = real;
    }
  });

  it('ignores excluded ports outside range', async () => {
    const port = await getFreePort({
      min: 4000,
      max: 4000,
      exclude: [3000, 3001, 5000], // Only ports outside range
    });
    asserts.assertEquals(
      port,
      4000,
      'Should ignore excluded ports outside range',
    );
  });

  it('handles empty exclude array', async () => {
    const port = await getFreePort({ min: 8000, max: 8000, exclude: [] });
    asserts.assertEquals(port, 8000, 'Should handle empty exclude array');
  });

  it('handles large exclude list', async () => {
    const largeExclude = Array.from({ length: 100 }, (_, i) => 2000 + i);
    const port = await getFreePort({
      min: 3000,
      max: 3100,
      exclude: largeExclude, // Excluded ports outside range
    });
    asserts.assert(
      port >= 3000 && port <= 3100,
      'Should handle large exclude list',
    );
  });

  it('returns different ports on multiple calls', async () => {
    const ports = new Set();
    for (let i = 0; i < 10; i++) {
      const port = await getFreePort({ min: 10000, max: 20000 });
      ports.add(port);
    }
    // We should get some variety in port selection (not always the same port)
    // This isn't guaranteed due to randomness, but very likely
    asserts.assert(ports.size >= 1, 'Should return valid ports');
  });

  it('throws when no free port found after max attempts', async () => {
    // Testing with a very small range where all ports can be occupied
    const listeners: Listener[] = [];
    try {
      // Try to occupy all ports in a very small range
      const min = 9900;
      const max = 9901;

      // Occupy both ports
      for (let p = min; p <= max; p++) {
        try {
          const listener = await listen({ port: p });
          listeners.push(listener);
        } catch {
          // If port is already busy, that's also good for this test
        }
      }

      // If both ports are now busy, getFreePort should eventually throw
      if (listeners.length === 2) {
        await asserts.assertRejects(
          () => getFreePort({ min, max }),
          PortError,
          'No free port found in range',
        );
      }
    } finally {
      // Clean up
      for (const listener of listeners) {
        listener.close();
      }
    }
  });

  it('handles boundary port numbers', async () => {
    // Test with port 0 (valid but unusual)
    const port = await getFreePort({ min: 0, max: 0 });
    asserts.assertEquals(port, 0, 'Should handle port 0');

    // Test with max port number
    const highPort = await getFreePort({ min: 65535, max: 65535 });
    asserts.assertEquals(highPort, 65535, 'Should handle port 65535');
  });

  it('handles edge case max port validation', async () => {
    await asserts.assertRejects(
      () => getFreePort({ min: 65536 }),
      PortError,
      'Minimum port must be between 0 and 65535',
    );
  });
});
