// @vitest-environment node
import { getEventListeners } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SettingsStorageArea } from '../../src/settings/settings-repository';
import {
  ChromeRerankSettingsRepository,
  DEFAULT_RERANK_SETTINGS,
  RERANK_SETTINGS_KEY
} from '../../src/search/reranking/settings';
import type { RerankSettings } from '../../src/search/reranking/settings';
import {
  SearchReranker,
  type RerankCandidate,
  type RerankOutcome
} from '../../src/search/reranking/search-reranker';

function candidate(bookmarkId: string): RerankCandidate {
  return {
    bookmarkId,
    title: `标题 ${bookmarkId}`,
    tags: ['技术'],
    summary: `摘要 ${bookmarkId}`
  };
}

function createReranker(
  settings: unknown = enabledSettings(),
  fetcher = vi.fn<typeof fetch>()
) {
  const storage = createStorage(settings);
  return {
    storage,
    fetcher,
    reranker: new SearchReranker(
      new ChromeRerankSettingsRepository(storage),
      fetcher
    )
  };
}

function response(scores = [0.1, 0.9]): Response {
  return new Response(
    JSON.stringify({
      results: scores
        .map((relevance_score, index) => ({
          index,
          relevance_score,
          document: { text: 'provider text must be ignored' }
        }))
        .reverse()
    }),
    { headers: { 'Content-Type': 'application/json' } }
  );
}

function enabledSettings(patch: Partial<RerankSettings> = {}): RerankSettings {
  return {
    ...DEFAULT_RERANK_SETTINGS,
    enabled: true,
    endpoint: 'https://rerank.example.test/v2/rerank',
    model: 'rerank-v3.5',
    apiKey: '',
    allowCandidateContent: true,
    ...patch
  };
}

function createStorage(value?: unknown) {
  let stored = value;
  const storage = {
    get: vi.fn<SettingsStorageArea['get']>(async (key) => ({
      [key]: stored
    })),
    set: vi.fn<SettingsStorageArea['set']>(async (items) => {
      stored = items[RERANK_SETTINGS_KEY];
    })
  };
  return storage;
}

const invalidSettings: Array<[string, unknown]> = [
  ['null', null],
  ['array', []],
  ['non-object', 'enabled'],
  [
    'missing API key after backup redaction',
    {
      enabled: true,
      endpoint: 'https://rerank.example.test/v2/rerank',
      model: 'rerank-v3.5',
      timeoutMs: 3000,
      candidateLimit: 30,
      allowCandidateContent: true,
      externalQueries: false
    }
  ],
  ['unknown property', { ...enabledSettings(), note: 'private' }],
  ['truthy enabled', { ...enabledSettings(), enabled: 'true' }],
  [
    'truthy content consent',
    { ...enabledSettings(), allowCandidateContent: 1 }
  ],
  [
    'truthy external consent',
    { ...enabledSettings(), externalQueries: 'true' }
  ],
  ['non-string key', { ...enabledSettings(), apiKey: null }],
  ['non-string endpoint', { ...enabledSettings(), endpoint: 12 }],
  ['non-string model', { ...enabledSettings(), model: null }],
  ['enabled without endpoint', enabledSettings({ endpoint: '' })],
  ['enabled without model', enabledSettings({ model: ' \n' })],
  [
    'enabled without content consent',
    enabledSettings({ allowCandidateContent: false })
  ],
  ...[
    '/v2/rerank',
    'https:example.test',
    'https://',
    'ftp://example.test',
    'https://user:pass@example.test/rerank',
    'https://@example.test/rerank',
    'https://example.test/rerank#secret',
    'https://example.test/rerank#',
    ' https://example.test/rerank',
    'https:///example.test/rerank'
  ].map((endpoint): [string, unknown] => [
    `unsafe endpoint ${endpoint}`,
    { ...DEFAULT_RERANK_SETTINGS, endpoint }
  ]),
  ...[499, 8001, 500.5, NaN, Infinity, '3000'].map(
    (timeoutMs): [string, unknown] => [
      'invalid timeout',
      { ...enabledSettings(), timeoutMs }
    ]
  ),
  ...[1, 41, 2.5, NaN, Infinity, '30'].map(
    (candidateLimit): [string, unknown] => [
      'invalid candidate limit',
      { ...enabledSettings(), candidateLimit }
    ]
  )
];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ChromeRerankSettingsRepository', () => {
  it('returns disabled privacy defaults without writing missing settings', async () => {
    const storage = createStorage();
    const repository = new ChromeRerankSettingsRepository(storage);

    expect(await repository.get()).toEqual({
      enabled: false,
      endpoint: '',
      model: '',
      apiKey: '',
      timeoutMs: 3000,
      candidateLimit: 30,
      allowCandidateContent: false,
      externalQueries: false
    });
    expect(DEFAULT_RERANK_SETTINGS).toEqual(await repository.get());
    expect(storage.set).not.toHaveBeenCalled();
  });

  it('persists independent settings and round-trips local endpoints without an API key', async () => {
    const storage = createStorage();
    const repository = new ChromeRerankSettingsRepository(storage);
    const settings = enabledSettings({
      endpoint: 'http://localhost:8080/custom/rerank',
      externalQueries: true
    });

    expect(await repository.save(settings)).toEqual(settings);
    expect(storage.set).toHaveBeenCalledWith({
      [RERANK_SETTINGS_KEY]: settings
    });
    expect(await repository.get()).toEqual(settings);
  });

  it.each(invalidSettings)(
    'fails closed on %s without reading back or persisting invalid data',
    async (_label, value) => {
      const storage = createStorage(value);
      const repository = new ChromeRerankSettingsRepository(storage);

      expect(await repository.get()).toEqual(DEFAULT_RERANK_SETTINGS);
      await expect(repository.save(value as RerankSettings)).rejects.toThrow();
      expect(storage.set).not.toHaveBeenCalled();
    }
  );
});

describe('SearchReranker', () => {
  it('keeps the original order without HTTP when disabled by default', async () => {
    const { reranker, fetcher } = createReranker(DEFAULT_RERANK_SETTINGS);

    expect(
      await reranker.rank('技术', [candidate('b'), candidate('a')])
    ).toEqual({
      orderedIds: ['b', 'a'],
      info: { state: 'disabled' }
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ['blank query', ' \n\t', [candidate('a'), candidate('b')]],
    ['empty candidates', '技术', []],
    ['single candidate', '技术', [candidate('a')]]
  ] as const)('skips HTTP for %s', async (_label, text, candidates) => {
    const { reranker, fetcher } = createReranker();

    expect(await reranker.rank(text, candidates)).toEqual({
      orderedIds: candidates.map((entry) => entry.bookmarkId),
      info: { state: 'skipped', reason: 'not_needed' }
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('requires separate opt-in before an external query can send content', async () => {
    const { reranker, fetcher } = createReranker();

    expect(
      await reranker.rank('技术', [candidate('a'), candidate('b')], {
        external: true
      })
    ).toEqual({
      orderedIds: ['a', 'b'],
      info: { state: 'skipped', reason: 'external_not_allowed' }
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['', 'local-test-key'])(
    'uses Cohere JSON and stably reranks only the candidate prefix (key=%s)',
    async (apiKey) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(response([0.5, 0.9, 0.5]));
      const settings = enabledSettings({
        apiKey,
        candidateLimit: 3,
        externalQueries: true
      });
      const { reranker } = createReranker(settings, fetcher);
      const candidates = ['a', 'b', 'c', 'd', 'e'].map(candidate);
      const snapshot = structuredClone(candidates);

      expect(
        await reranker.rank('技术', candidates, {
          external: true,
          signal: controller.signal
        })
      ).toEqual({
        orderedIds: ['b', 'a', 'c', 'd', 'e'],
        info: { state: 'reranked' }
      });
      expect(candidates).toEqual(snapshot);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
      expect(controller.signal.aborted).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      const [endpoint, request] = fetcher.mock.calls[0]!;
      expect(endpoint).toBe(settings.endpoint);
      expect(request).toMatchObject({
        method: 'POST',
        credentials: 'omit',
        redirect: 'error'
      });
      const headers = new Headers(request?.headers);
      expect(headers.get('Content-Type')).toBe('application/json');
      expect(headers.get('Authorization')).toBe(
        apiKey ? `Bearer ${apiKey}` : null
      );
      expect(JSON.parse(request?.body as string)).toEqual({
        model: settings.model,
        query: '技术',
        documents: candidates
          .slice(0, 3)
          .map(({ title, tags, summary }) =>
            JSON.stringify({ title, tags, summary })
          ),
        top_n: 3
      });
    }
  );

  it('redacts before Unicode truncation and sends only bounded title, tags and summary', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response());
    const { reranker } = createReranker(enabledSettings(), fetcher);
    const privateCandidate = {
      bookmarkId: 'bookmark-private-id',
      title: `sk-abcdefghijklmnop1234 ${'😀'.repeat(300)}`,
      tags: Array.from(
        { length: 12 },
        () => `Bearer abcdefghijklmnop1234 ${'😀'.repeat(90)}`
      ),
      summary: `password=SUMMARY_SECRET_123 ${'😀'.repeat(1100)}`,
      get note(): string {
        throw new Error('note must never be read');
      },
      url: 'https://private.example.test/',
      folderPath: ['private-folder']
    };

    await reranker.rank(`password=QUERY_SECRET_123 ${'😀'.repeat(2100)}`, [
      privateCandidate,
      candidate('b')
    ]);

    const requestBody = fetcher.mock.calls[0]![1]?.body as string;
    const payload = JSON.parse(requestBody);
    expect(Array.from(payload.query)).toHaveLength(2000);
    expect(payload.query).toMatch(/^password=\[REDACTED_PASSWORD\] 😀/u);
    const document = JSON.parse(payload.documents[0]);
    expect(Object.keys(document)).toEqual(['title', 'tags', 'summary']);
    expect(Array.from(document.title)).toHaveLength(256);
    expect(document.title).toMatch(/^\[REDACTED_API_KEY\] 😀/u);
    expect(document.tags).toHaveLength(10);
    expect(
      document.tags.every(
        (tag: string) =>
          Array.from(tag).length === 64 &&
          tag.startsWith('Bearer [REDACTED_TOKEN] 😀')
      )
    ).toBe(true);
    expect(Array.from(document.summary)).toHaveLength(1024);
    expect(document.summary).toMatch(/^password=\[REDACTED_PASSWORD\] 😀/u);
    expect(requestBody).not.toMatch(
      /_SECRET|abcdefghijklmnop1234|bookmark-private-id|private\.example|private-folder|folderPath|"note"/
    );
  });

  it.each([
    ['UTF-8 expansion', '😀', 'rerank-v3.5'],
    ['JSON escaping', '\\', 'rerank-v3.5'],
    ['large model identifier', 'a', 'm'.repeat(61_000)]
  ])(
    'falls back without HTTP when %s exceeds the entire input byte budget',
    async (_label, character, model) => {
      const { reranker, fetcher } = createReranker(
        enabledSettings({
          candidateLimit: 40,
          model
        })
      );
      const candidates = Array.from({ length: 40 }, (_, index) => ({
        ...candidate(`id-${index}`),
        title: character.repeat(256),
        tags: Array.from({ length: 10 }, () => character.repeat(64)),
        summary: character.repeat(1024)
      }));

      expect(await reranker.rank(character.repeat(2000), candidates)).toEqual({
        orderedIds: candidates.map((entry) => entry.bookmarkId),
        info: { state: 'fallback', reason: 'unavailable' }
      });
      expect(fetcher).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['invalid JSON', '{'],
    ['null root', 'null'],
    ['missing results', '{}'],
    ['non-array results', '{"results":{}}'],
    ['missing candidate', '{"results":[{"index":0,"relevance_score":0.7}]}'],
    ['empty results', '{"results":[]}'],
    [
      'extra candidate',
      '{"results":[{"index":0,"relevance_score":0.1},{"index":1,"relevance_score":0.9},{"index":2,"relevance_score":0.5}]}'
    ],
    [
      'duplicate index',
      '{"results":[{"index":0,"relevance_score":0.1},{"index":0,"relevance_score":0.9}]}'
    ],
    [
      'out-of-range index',
      '{"results":[{"index":0,"relevance_score":0.1},{"index":2,"relevance_score":0.9}]}'
    ],
    [
      'negative index',
      '{"results":[{"index":-1,"relevance_score":0.1},{"index":1,"relevance_score":0.9}]}'
    ],
    [
      'fractional index',
      '{"results":[{"index":0.5,"relevance_score":0.1},{"index":1,"relevance_score":0.9}]}'
    ],
    [
      'string index',
      '{"results":[{"index":"0","relevance_score":0.1},{"index":1,"relevance_score":0.9}]}'
    ],
    ['null entry', '{"results":[null,{"index":1,"relevance_score":0.9}]}'],
    [
      'missing score',
      '{"results":[{"index":0},{"index":1,"relevance_score":0.9}]}'
    ],
    [
      'string score',
      '{"results":[{"index":0,"relevance_score":"0.1"},{"index":1,"relevance_score":0.9}]}'
    ],
    [
      'null score',
      '{"results":[{"index":0,"relevance_score":null},{"index":1,"relevance_score":0.9}]}'
    ],
    [
      'infinite score',
      '{"results":[{"index":0,"relevance_score":1e309},{"index":1,"relevance_score":0.9}]}'
    ],
    [
      'negative score',
      '{"results":[{"index":0,"relevance_score":-0.1},{"index":1,"relevance_score":0.9}]}'
    ],
    [
      'score above one',
      '{"results":[{"index":0,"relevance_score":1.1},{"index":1,"relevance_score":0.9}]}'
    ]
  ])('preserves all original candidates on %s', async (_label, body) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
    const { reranker } = createReranker(
      enabledSettings({ candidateLimit: 2 }),
      fetcher
    );

    expect(await reranker.rank('技术', ['a', 'b', 'c'].map(candidate))).toEqual(
      {
        orderedIds: ['a', 'b', 'c'],
        info: { state: 'fallback', reason: 'invalid_response' }
      }
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([302, 400, 401, 403, 429, 500, 503])(
    'falls back once without exposing HTTP %s content',
    async (status) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response('provider-private-content api-key-private-value', {
          status
        })
      );
      const { reranker } = createReranker(
        enabledSettings({ apiKey: 'test-private-key' }),
        fetcher
      );

      expect(await reranker.rank('技术', ['a', 'b'].map(candidate))).toEqual({
        orderedIds: ['a', 'b'],
        info: { state: 'fallback', reason: 'unavailable' }
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    'storage',
    'fetch rejection',
    'synchronous fetch',
    'response stream'
  ])('redacts %s failures and never retries', async (boundary) => {
    const fetcher = vi.fn<typeof fetch>();
    const { reranker, storage } = createReranker(enabledSettings(), fetcher);
    const privateError = new Error('provider raw content / key=private-value');
    if (boundary === 'storage') {
      storage.get.mockRejectedValue(privateError);
    } else if (boundary === 'fetch rejection') {
      fetcher.mockRejectedValue(privateError);
    } else if (boundary === 'synchronous fetch') {
      fetcher.mockImplementation(() => {
        throw privateError;
      });
    } else {
      fetcher.mockResolvedValue(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(privateError);
            }
          })
        )
      );
    }

    expect(await reranker.rank('技术', ['a', 'b'].map(candidate))).toEqual({
      orderedIds: ['a', 'b'],
      info: { state: 'fallback', reason: 'unavailable' }
    });
    expect(fetcher).toHaveBeenCalledTimes(boundary === 'storage' ? 0 : 1);
  });

  it.each(['a', '😀'])(
    'rejects responses exceeding 1 MiB of UTF-8 including ignored document text (%s)',
    async (character) => {
      const body = JSON.stringify({
        results: [
          {
            index: 0,
            relevance_score: 0.1,
            document: { text: character.repeat(300_000) }
          },
          { index: 1, relevance_score: 0.9 }
        ],
        padding: ' '.repeat(800_000)
      });
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(body, {
          headers: { 'Content-Length': '2' }
        })
      );
      const { reranker } = createReranker(enabledSettings(), fetcher);

      expect(await reranker.rank('技术', ['a', 'b'].map(candidate))).toEqual({
        orderedIds: ['a', 'b'],
        info: { state: 'fallback', reason: 'invalid_response' }
      });
    }
  );

  it.each(['pending fetch', 'pending response body'])(
    'enforces a local timeout through %s even when abort is ignored and rejection is late',
    async (boundary) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      let rejectFetch!: (reason: unknown) => void;
      let streamController!: ReadableStreamDefaultController<Uint8Array>;
      const fetcher = vi.fn<typeof fetch>();
      if (boundary === 'pending fetch') {
        fetcher.mockImplementation(
          () =>
            new Promise<Response>((_resolve, reject) => {
              rejectFetch = reject;
            })
        );
      } else {
        fetcher.mockImplementation(
          async () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(stream) {
                  streamController = stream;
                }
              })
            )
        );
      }
      const { reranker } = createReranker(
        enabledSettings({ timeoutMs: 500 }),
        fetcher
      );
      let observed: RerankOutcome | undefined;
      const pending = reranker
        .rank('技术', ['a', 'b'].map(candidate), {
          signal: controller.signal
        })
        .then((outcome) => {
          observed = outcome;
          return outcome;
        });

      await vi.advanceTimersByTimeAsync(499);
      expect(observed).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(observed).toEqual({
        orderedIds: ['a', 'b'],
        info: { state: 'fallback', reason: 'timeout' }
      });
      await pending;
      expect(fetcher.mock.calls[0]![1]?.signal?.aborted).toBe(true);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
      expect(controller.signal.aborted).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(fetcher).toHaveBeenCalledTimes(1);
      if (boundary === 'pending fetch') {
        rejectFetch(new Error('late provider-private rejection'));
      } else {
        streamController.error(
          new Error('late provider-private body rejection')
        );
      }
      await vi.advanceTimersByTimeAsync(0);
    }
  );

  it('checks elapsed time after body reading and JSON parsing even before the timer can run', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              vi.setSystemTime(501);
              controller.enqueue(
                new TextEncoder().encode(
                  '{"results":[{"index":0,"relevance_score":0.1},{"index":1,"relevance_score":0.9}]}'
                )
              );
              controller.close();
            }
          })
        )
    );
    const { reranker } = createReranker(
      enabledSettings({ timeoutMs: 500 }),
      fetcher
    );

    expect(await reranker.rank('技术', ['a', 'b'].map(candidate))).toEqual({
      orderedIds: ['a', 'b'],
      info: { state: 'fallback', reason: 'timeout' }
    });
    expect(fetcher.mock.calls[0]![1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])(
    'throws AbortError before storage or HTTP for a pre-aborted caller (enabled=%s)',
    async (enabled) => {
      const controller = new AbortController();
      controller.abort(new Error('private caller reason'));
      const { reranker, storage, fetcher } = createReranker({
        ...enabledSettings(),
        enabled
      });

      await expect(
        reranker.rank('技术', ['a', 'b'].map(candidate), {
          signal: controller.signal
        })
      ).rejects.toMatchObject({
        name: 'AbortError',
        message: 'The operation was aborted.'
      });
      expect(storage.get).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    }
  );

  it.each(['pending fetch', 'pending response body'])(
    'propagates caller cancellation during %s without waiting for timeout',
    async (boundary) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      let rejectFetch!: (reason: unknown) => void;
      let streamController!: ReadableStreamDefaultController<Uint8Array>;
      const fetcher = vi.fn<typeof fetch>();
      if (boundary === 'pending fetch') {
        fetcher.mockImplementation(
          () =>
            new Promise<Response>((_resolve, reject) => {
              rejectFetch = reject;
            })
        );
      } else {
        fetcher.mockImplementation(
          async () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(stream) {
                  streamController = stream;
                }
              })
            )
        );
      }
      const { reranker } = createReranker(enabledSettings(), fetcher);
      let observed: unknown;
      const pending = reranker
        .rank('技术', ['a', 'b'].map(candidate), {
          signal: controller.signal
        })
        .then(
          (value) => {
            observed = value;
          },
          (error: unknown) => {
            observed = error;
          }
        );
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher).toHaveBeenCalledTimes(1);
      controller.abort('private caller reason');
      await vi.advanceTimersByTimeAsync(0);

      expect(observed).toMatchObject({
        name: 'AbortError',
        message: 'The operation was aborted.'
      });
      await pending;
      expect(fetcher.mock.calls[0]![1]?.signal?.aborted).toBe(true);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
      if (boundary === 'pending fetch') {
        rejectFetch(new Error('private late fetch failure'));
      } else {
        streamController.error(new Error('private late body failure'));
      }
      await vi.advanceTimersByTimeAsync(0);
    }
  );

  it.each(['resolve', 'reject'])(
    'can cancel pending storage and safely ignore its late %s',
    async (completion) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const { reranker, storage, fetcher } = createReranker();
      let resolveStorage!: (value: Record<string, unknown>) => void;
      let rejectStorage!: (reason: unknown) => void;
      storage.get.mockImplementation(
        () =>
          new Promise((resolve, reject) => {
            resolveStorage = resolve;
            rejectStorage = reject;
          })
      );
      let observed: unknown;
      const pending = reranker
        .rank('技术', ['a', 'b'].map(candidate), {
          signal: controller.signal
        })
        .then(
          (value) => {
            observed = value;
          },
          (error: unknown) => {
            observed = error;
          }
        );
      await vi.advanceTimersByTimeAsync(0);
      controller.abort();
      await vi.advanceTimersByTimeAsync(0);

      expect(observed).toMatchObject({ name: 'AbortError' });
      await pending;
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
      if (completion === 'resolve') {
        resolveStorage({ [RERANK_SETTINGS_KEY]: enabledSettings() });
      } else {
        rejectStorage(new Error('private late storage failure'));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher).not.toHaveBeenCalled();
    }
  );

  it('skips a query that becomes blank after applying the Unicode query limit', async () => {
    const { reranker, fetcher } = createReranker();

    expect(
      await reranker.rank(`${' '.repeat(2000)}技术`, ['a', 'b'].map(candidate))
    ).toEqual({
      orderedIds: ['a', 'b'],
      info: { state: 'skipped', reason: 'not_needed' }
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
