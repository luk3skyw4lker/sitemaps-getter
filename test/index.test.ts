import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { getSitemapEntries } from '../src';

type Route = (base: string) => string | { redirect: string };
type Routes = Record<string, Route>;

interface TestServer {
	base: string;
	hits: Map<string, number>;
	total: () => number;
	close: () => Promise<void>;
}

const startServer = (routes: Routes): Promise<TestServer> =>
	new Promise(resolve => {
		const hits = new Map<string, number>();
		let base = '';
		const server = http.createServer((req, res) => {
			const path = req.url ?? '/';
			hits.set(path, (hits.get(path) ?? 0) + 1);
			const route = routes[path];
			if (!route) {
				res.statusCode = 404;
				res.end();
				return;
			}
			const body = route(base);
			if (typeof body !== 'string') {
				res.statusCode = 302;
				res.setHeader('location', body.redirect);
				res.end();
				return;
			}
			res.setHeader('content-type', 'application/xml');
			res.end(body);
		});
		server.listen(0, '127.0.0.1', () => {
			base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
			resolve({
				base,
				hits,
				total: () => [...hits.values()].reduce((a, b) => a + b, 0),
				close: () =>
					new Promise(done => {
						server.closeAllConnections();
						server.close(() => done());
					})
			});
		});
	});

const sitemapIndex = (...locs: string[]) =>
	`<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex>\n${locs
		.map(loc => `  <sitemap><loc>${loc}</loc></sitemap>`)
		.join('\n')}\n</sitemapindex>`;

const urlset = (...locs: string[]) =>
	`<?xml version="1.0" encoding="UTF-8"?>\n<urlset>\n${locs
		.map(loc => `  <url><loc>${loc}</loc></url>`)
		.join('\n')}\n</urlset>`;

let server: TestServer;
let otherHost: TestServer;
let foreignBase: string;

before(async () => {
	server = await startServer({
		'/urlset.xml': () =>
			urlset(
				'https://example.com/posts/a',
				'https://example.com/posts/b',
				'https://example.com/about'
			),
		'/self.xml': base => sitemapIndex(`${base}/self.xml`),
		'/cycle-a.xml': base => sitemapIndex(`${base}/cycle-b.xml`),
		'/cycle-b.xml': base => sitemapIndex(`${base}/cycle-a.xml`),
		'/nested.xml': base =>
			sitemapIndex(`${base}/nested-1.xml`, `${base}/nested-2.xml`),
		'/nested-1.xml': base => sitemapIndex(`${base}/leaf-1.xml`),
		'/nested-2.xml': base => sitemapIndex(`${base}/leaf-2.xml`),
		'/leaf-1.xml': () => urlset('https://example.com/one'),
		'/leaf-2.xml': () => urlset('https://example.com/two'),
		'/deep-0.xml': base => sitemapIndex(`${base}/deep-1.xml`),
		'/deep-1.xml': base => sitemapIndex(`${base}/deep-2.xml`),
		'/deep-2.xml': base => sitemapIndex(`${base}/deep-3.xml`),
		'/deep-3.xml': () => urlset('https://example.com/deep'),
		'/redirect-index.xml': base => sitemapIndex(`${base}/redirect-leaf.xml`),
		'/redirect-leaf.xml': base => ({ redirect: `${base}/leaf-1.xml` }),
		'/redirect-loop.xml': base => ({ redirect: `${base}/redirect-loop.xml` })
	});
	otherHost = await startServer({
		'/foreign.xml': () => urlset('https://example.com/foreign')
	});
	// Different hostname (localhost vs 127.0.0.1) for the cross-host test.
	foreignBase = otherHost.base.replace('127.0.0.1', 'localhost');
});

after(async () => {
	await server.close();
	await otherHost.close();
});

test('plain urlset returns all locs', async () => {
	const entries = await getSitemapEntries(`${server.base}/urlset.xml`);
	assert.deepEqual(entries.sort(), [
		'https://example.com/about',
		'https://example.com/posts/a',
		'https://example.com/posts/b'
	]);
});

test('filteringRegex still filters entries', async () => {
	const entries = await getSitemapEntries(
		`${server.base}/urlset.xml`,
		/posts/g
	);
	assert.deepEqual(entries.sort(), [
		'https://example.com/posts/a',
		'https://example.com/posts/b'
	]);
});

test('self-referencing sitemap index terminates', { timeout: 5000 }, async () => {
	server.hits.clear();
	const entries = await getSitemapEntries(`${server.base}/self.xml`);
	assert.deepEqual(entries, []);
	assert.equal(server.hits.get('/self.xml'), 1);
});

test('cyclic sitemap indexes terminate', { timeout: 5000 }, async () => {
	server.hits.clear();
	const entries = await getSitemapEntries(`${server.base}/cycle-a.xml`);
	assert.deepEqual(entries, []);
	assert.equal(server.hits.get('/cycle-a.xml'), 1);
	assert.equal(server.hits.get('/cycle-b.xml'), 1);
});

test('nested sitemap index across 2 levels', async () => {
	const entries = await getSitemapEntries(`${server.base}/nested.xml`);
	assert.deepEqual(entries.sort(), [
		'https://example.com/one',
		'https://example.com/two'
	]);
});

test('maxDepth limits how deep indexes are followed', async () => {
	const url = `${server.base}/deep-0.xml`;
	assert.deepEqual(await getSitemapEntries(url, undefined, { maxDepth: 3 }), [
		'https://example.com/deep'
	]);
	assert.deepEqual(
		await getSitemapEntries(url, undefined, { maxDepth: 2 }),
		[]
	);
});

test('maxSitemaps caps the total number of fetches', async () => {
	server.hits.clear();
	const entries = await getSitemapEntries(
		`${server.base}/nested.xml`,
		undefined,
		{ maxSitemaps: 3 }
	);
	assert.deepEqual(entries, []);
	assert.equal(server.total(), 3);
});

test('cross-host child sitemaps are skipped by default', async () => {
	const indexServer = await startServer({
		'/index.xml': () => sitemapIndex(`${foreignBase}/foreign.xml`)
	});
	try {
		otherHost.hits.clear();
		const entries = await getSitemapEntries(`${indexServer.base}/index.xml`);
		assert.deepEqual(entries, []);
		assert.equal(otherHost.total(), 0);

		const allowed = await getSitemapEntries(
			`${indexServer.base}/index.xml`,
			undefined,
			{ allowCrossOrigin: true }
		);
		assert.deepEqual(allowed, ['https://example.com/foreign']);
		assert.equal(otherHost.hits.get('/foreign.xml'), 1);
	} finally {
		await indexServer.close();
	}
});

test('times out on a slow server', async () => {
	const slow = http.createServer(() => {
		/* never respond */
	});
	await new Promise<void>(r => slow.listen(0, '127.0.0.1', () => r()));
	const port = (slow.address() as AddressInfo).port;
	try {
		await assert.rejects(
			getSitemapEntries(`http://127.0.0.1:${port}/sitemap.xml`, undefined, {
				timeout: 200
			}),
			/timeout/i
		);
	} finally {
		slow.closeAllConnections();
		await new Promise(r => slow.close(r));
	}
});

test('rejects responses larger than maxContentLength', async () => {
	const big = await startServer({
		'/big.xml': () =>
			urlset(
				...Array.from({ length: 1000 }, (_, i) => `https://example.com/${i}`)
			)
	});
	try {
		await assert.rejects(
			getSitemapEntries(`${big.base}/big.xml`, undefined, {
				maxContentLength: 1024
			}),
			/maxContentLength/
		);
	} finally {
		await big.close();
	}
});

test('child redirects to another host are not followed by default', async () => {
	const indexServer = await startServer({
		'/index.xml': base => sitemapIndex(`${base}/child.xml`),
		'/child.xml': () => ({ redirect: `${foreignBase}/foreign.xml` })
	});
	try {
		otherHost.hits.clear();
		const entries = await getSitemapEntries(`${indexServer.base}/index.xml`);
		assert.deepEqual(entries, []);
		assert.equal(indexServer.hits.get('/child.xml'), 1);
		assert.equal(otherHost.total(), 0);

		const allowed = await getSitemapEntries(
			`${indexServer.base}/index.xml`,
			undefined,
			{ allowCrossOrigin: true }
		);
		assert.deepEqual(allowed, ['https://example.com/foreign']);
		assert.equal(otherHost.hits.get('/foreign.xml'), 1);
	} finally {
		await indexServer.close();
	}
});

test('child redirects on the same host are followed', async () => {
	const entries = await getSitemapEntries(
		`${server.base}/redirect-index.xml`
	);
	assert.deepEqual(entries, ['https://example.com/one']);
});

test('root sitemap may redirect to another host', async () => {
	const rootServer = await startServer({
		'/sitemap.xml': () => ({ redirect: `${foreignBase}/foreign.xml` })
	});
	try {
		const entries = await getSitemapEntries(`${rootServer.base}/sitemap.xml`);
		assert.deepEqual(entries, ['https://example.com/foreign']);
	} finally {
		await rootServer.close();
	}
});

test('redirect loops are capped', { timeout: 5000 }, async () => {
	server.hits.clear();
	await assert.rejects(
		getSitemapEntries(`${server.base}/redirect-loop.xml`),
		/redirect/i
	);
	assert.ok((server.hits.get('/redirect-loop.xml') ?? 0) <= 6);
});
