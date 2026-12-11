import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

// Provider clients acquire shared token buckets; with no reachable Dapr state they
// fall back to a local limiter whose default delay would dominate these tests.
process.env.DAPR_HTTP_ENDPOINT = 'http://dapr.test:3500';
process.env.RATE_LIMIT_FALLBACK_DELAY_MS = '1';
process.env.RATE_LIMIT_DEEZER_BURST = '1000';
process.env.RATE_LIMIT_DEEZER_REFILL_PER_SECOND = '1000';
process.env.RATE_LIMIT_DEEZER_STAGGER_MS = '0';
process.env.RATE_LIMIT_TIDAL_MAX_CONCURRENT = '8';
process.env.RATE_LIMIT_TIDAL_DELAY_MS = '0';

import { closeMusicDb } from '../../../src/infrastructure/musicDb/musicDbClient.js';
import { resetEntityImageRepositoryForTests } from '../../../src/infrastructure/musicDb/entityImageRepository.js';
import { createMusicDbFixture, type MusicDbSeed } from '../../helpers/musicDbFixture.js';

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };

const ARTIST_ID = '66120159-5fe7-4cdb-8c9a-7ac68e393c6f';
const GROUP_ID = 'e06540ef-1343-4c6d-982c-ed33339bbef8';
const RELEASE_WITH_ART = 'd7ffee2f-c783-4bfd-8f7c-7492675fc71f';
const RELEASE_WITHOUT_ART = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const RELEASE_COVER_TOKEN = 'cover/41fa7c11c9dbd52991c80b1a534403da/1000x1000-000000-80-0-0.jpg';

const releaseCoverUrl = `https://cdn-images.dzcdn.net/images/${RELEASE_COVER_TOKEN}`;

const imageRow = (
    entityType: 'artist' | 'release' | 'release_group',
    entityMbid: string,
    serviceId: number,
    imageToken = '',
    fetchedAt = 0,
) => ({
    entity_type: entityType,
    entity_mbid: entityMbid,
    service_id: serviceId,
    image_token: imageToken,
    fetched_at: fetchedAt,
});

const useMirror = (seed: MusicDbSeed): void => {
    const path = createMusicDbFixture({
        artists: [{ mbid: ARTIST_ID, name: 'Czarface' }],
        releaseGroups: [{ mbid: GROUP_ID, title: 'Every Hero Needs a Villain' }],
        releases: [
            {
                mbid: RELEASE_WITH_ART,
                title: 'Every Hero Needs a Villain',
                release_group_mbid: GROUP_ID,
                date: '2015-06-16',
            },
            {
                mbid: RELEASE_WITHOUT_ART,
                title: 'Every Hero Needs a Villain (Deluxe)',
                release_group_mbid: GROUP_ID,
                date: '2015-10-30',
            },
        ],
        ...seed,
    });
    process.env.MUSIC_DB_PATH = path;
    closeMusicDb();
    resetEntityImageRepositoryForTests();
};

/** Fails the test if any provider/cache call is attempted. */
const forbidProviderCalls = (): void => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        throw new Error(`unexpected provider call ${String(input)}`);
    }) as typeof fetch;
};

beforeEach(async () => {
    const { getRateLimiter } = await import('../../../src/services/musicApi/rateLimiter.js');
    getRateLimiter('deezer').resetBackoff();
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
    closeMusicDb();
    resetEntityImageRepositoryForTests();
});

describe('artist release-group cover planning', () => {
    it('serves a mirrored group cover without any provider call', async () => {
        useMirror({
            entityImages: [imageRow('release_group', GROUP_ID, 3, GROUP_ID, 1_700_000_000)],
        });
        forbidProviderCalls();

        const { partitionArtistReleaseGroupCovers } =
            await import('../../../src/services/cache/partitionCachedAssets.js');
        const partition = await partitionArtistReleaseGroupCovers(ARTIST_ID, [
            { releaseGroupId: GROUP_ID, releaseIds: [] },
        ]);

        assert.equal(
            partition.resolved[GROUP_ID],
            `https://coverartarchive.org/release-group/${GROUP_ID}/front-500`,
        );
        assert.deepEqual(partition.pending, []);
    });

    it('recovers the cover of a pressing when the group row is a confirmed miss', async () => {
        // The regression: the group endpoint recorded "no cover", so the artist grid
        // rendered the app default while the release-group screen — which inherits a
        // pressing's cover — showed the real artwork.
        useMirror({
            entityImages: [
                imageRow('release_group', GROUP_ID, 0, '', 1_700_000_000),
                imageRow('release', RELEASE_WITHOUT_ART, 0, '', 1_700_000_000),
                imageRow('release', RELEASE_WITH_ART, 4, RELEASE_COVER_TOKEN, 1_700_000_000),
            ],
        });
        forbidProviderCalls();

        const { partitionReleaseGroupReleaseCovers, partitionArtistReleaseGroupCovers } =
            await import('../../../src/services/cache/partitionCachedAssets.js');
        // The release-level partitioner already recovers a pressing's own cover; the
        // group tile must agree with it instead of trusting the group's miss.
        const releasePartition = await partitionReleaseGroupReleaseCovers([
            { releaseGroupId: GROUP_ID, releaseIds: [RELEASE_WITH_ART] },
        ]);
        assert.equal(releasePartition.resolved[RELEASE_WITH_ART], releaseCoverUrl);

        const partition = await partitionArtistReleaseGroupCovers(ARTIST_ID, [
            { releaseGroupId: GROUP_ID, releaseIds: [] },
        ]);
        assert.equal(partition.resolved[GROUP_ID], releaseCoverUrl);
        assert.deepEqual(partition.pending, []);
    });

    it('queues the group when a pressing has never been probed', async () => {
        // A group miss plus a pressing with no row is not "no artwork": the pressing
        // may still resolve one, so the tile must keep its spinner instead of
        // settling on the default image forever.
        useMirror({
            entityImages: [
                imageRow('release_group', GROUP_ID, 0, '', 1_700_000_000),
                imageRow('release', RELEASE_WITHOUT_ART, 0, '', 1_700_000_000),
            ],
        });
        forbidProviderCalls();

        const { partitionArtistReleaseGroupCovers } =
            await import('../../../src/services/cache/partitionCachedAssets.js');
        const partition = await partitionArtistReleaseGroupCovers(ARTIST_ID, [
            { releaseGroupId: GROUP_ID, releaseIds: [] },
        ]);

        assert.deepEqual(partition.pending, [{ releaseGroupId: GROUP_ID, releaseIds: [] }]);
        assert.equal(partition.resolved[GROUP_ID], undefined);
    });

    it('settles to null when the group and every pressing are confirmed misses', async () => {
        useMirror({
            entityImages: [
                imageRow('release_group', GROUP_ID, 0, '', 1_700_000_000),
                imageRow('release', RELEASE_WITH_ART, 0, '', 1_700_000_000),
                imageRow('release', RELEASE_WITHOUT_ART, 0, '', 1_700_000_000),
            ],
        });
        forbidProviderCalls();

        const { partitionArtistReleaseGroupCovers } =
            await import('../../../src/services/cache/partitionCachedAssets.js');
        const partition = await partitionArtistReleaseGroupCovers(ARTIST_ID, [
            { releaseGroupId: GROUP_ID, releaseIds: [] },
        ]);

        assert.equal(partition.resolved[GROUP_ID], null);
        assert.deepEqual(partition.pending, []);
    });

    it('leaves a group with no mirror row pending', async () => {
        useMirror({});
        forbidProviderCalls();

        const { partitionArtistReleaseGroupCovers } =
            await import('../../../src/services/cache/partitionCachedAssets.js');
        const partition = await partitionArtistReleaseGroupCovers(ARTIST_ID, [
            { releaseGroupId: GROUP_ID, releaseIds: [] },
        ]);

        assert.deepEqual(partition.pending, [{ releaseGroupId: GROUP_ID, releaseIds: [] }]);
        assert.equal(partition.resolved[GROUP_ID], undefined);
    });
});
