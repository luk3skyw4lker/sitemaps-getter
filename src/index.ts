import axios, { AxiosError } from 'axios';

export interface GetSitemapEntriesOptions {
	/**
	 * Maximum number of nested sitemap index levels to follow below the root
	 * sitemap. Defaults to 5.
	 */
	maxDepth?: number;
	/**
	 * Maximum total number of sitemaps fetched (including the root) during a
	 * single call. Defaults to 1000.
	 */
	maxSitemaps?: number;
	/**
	 * Follow child sitemaps hosted on a different hostname than the root
	 * sitemap. The sitemaps protocol requires child sitemaps to be on the same
	 * host, so this is disabled by default.
	 */
	allowCrossOrigin?: boolean;
	/**
	 * Request timeout in milliseconds for each sitemap fetch. Defaults to
	 * 10000 (10 seconds). Use 0 to disable.
	 */
	timeout?: number;
	/**
	 * Maximum size in bytes of each sitemap response. Defaults to 50 MB, the
	 * maximum uncompressed sitemap size allowed by the sitemaps protocol.
	 */
	maxContentLength?: number;
}

const DEFAULT_OPTIONS: Required<GetSitemapEntriesOptions> = {
	maxDepth: 5,
	maxSitemaps: 1000,
	allowCrossOrigin: false,
	timeout: 10_000,
	maxContentLength: 50 * 1024 * 1024
};

interface Context {
	options: Required<GetSitemapEntriesOptions>;
	rootHostname: string;
	visited: Set<string>;
	fetched: number;
}

const parseUrl = (url: string) => {
	try {
		return new URL(url);
	} catch {
		return undefined;
	}
};

const normalizeUrl = (url: URL) => {
	const normalized = new URL(url.href);
	normalized.hash = '';
	return normalized.href;
};

const MAX_REDIRECTS = 5;

const stripBrackets = (hostname: string) => hostname.replace(/^\[|\]$/g, '');

const isHttp = (protocol: string) =>
	protocol === 'http:' || protocol === 'https:';

const isAllowedHost = (hostname: string, context: Context) =>
	context.options.allowCrossOrigin ||
	stripBrackets(hostname) === stripBrackets(context.rootHostname);

const isAllowedChild = (url: URL, context: Context) =>
	isHttp(url.protocol) && isAllowedHost(url.hostname, context);

const stripUndefined = <T extends object>(value: T): Partial<T> =>
	Object.fromEntries(
		Object.entries(value).filter(([, v]) => v !== undefined)
	) as Partial<T>;

const fetchEntries = async (
	url: string,
	filteringRegex: RegExp | undefined,
	depth: number,
	context: Context
): Promise<string[]> => {
	const locRegex = /(?<=<loc>)(.+?)(?=<\/loc>)/g;

	try {
		const allResults: string[] = [];
		const { data: xml } = await axios.get<string>(url, {
			timeout: context.options.timeout,
			maxContentLength: context.options.maxContentLength,
			maxRedirects: MAX_REDIRECTS,
			beforeRedirect: options => {
				// Child sitemaps must not escape the root host via redirects. The
				// root sitemap itself may redirect anywhere over http(s).
				if (
					!isHttp(options.protocol) ||
					(depth > 0 && !isAllowedHost(options.hostname ?? '', context))
				) {
					throw new Error(
						`redirect to ${options.protocol}//${options.hostname} not allowed`
					);
				}
			}
		});

		const indexes = [...new Set(xml.replace(/\n|\r/g, '').match(locRegex))];

		if (indexes.length === 0 || !indexes[0].endsWith('.xml')) {
			return filteringRegex
				? indexes.filter(index => index.match(filteringRegex))
				: indexes;
		}

		const children = indexes.filter(index => {
			const parsed = parseUrl(index);

			if (!parsed || !isAllowedChild(parsed, context)) {
				return false;
			}

			const key = normalizeUrl(parsed);

			if (
				depth + 1 > context.options.maxDepth ||
				context.visited.has(key) ||
				context.fetched >= context.options.maxSitemaps
			) {
				return false;
			}

			context.visited.add(key);
			context.fetched++;
			return true;
		});

		await Promise.allSettled(
			children.map(async index => {
				allResults.push(
					...(await fetchEntries(index, filteringRegex, depth + 1, context))
				);
			})
		);

		return allResults;
	} catch (error) {
		throw new Error(
			`fetching sitemap.xml from ${url} failed: ${
				(error as AxiosError).message ?? error
			}`
		);
	}
};

export const getSitemapEntries = async (
	url: string,
	filteringRegex?: RegExp,
	options: GetSitemapEntriesOptions = {}
): Promise<string[]> => {
	const rootUrl = parseUrl(url);
	const context: Context = {
		options: { ...DEFAULT_OPTIONS, ...stripUndefined(options) },
		rootHostname: rootUrl?.hostname ?? '',
		visited: new Set(rootUrl ? [normalizeUrl(rootUrl)] : []),
		fetched: 1
	};

	return fetchEntries(url, filteringRegex, 0, context);
};
