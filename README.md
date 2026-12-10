# Sitemaps Getter

This is a package built to fetch and parse sitemaps from websites, it currently supports only sitemap.xml files and it errors out at any given error in the sitemap request.

You can find examples in the examples folder, the package is built using Typescript. It also uses Axios due to the better error handling it has, error handling with only fetch was being painful.

## Usage

```ts
import { getSitemapEntries } from 'sitemaps-getter';

// All entries
const entries = await getSitemapEntries('https://example.com/sitemap.xml');

// Only entries matching a regex
const posts = await getSitemapEntries(
	'https://example.com/sitemap.xml',
	/posts/
);

// With options
const limited = await getSitemapEntries(
	'https://example.com/sitemap.xml',
	undefined,
	{ maxDepth: 2, timeout: 5000 }
);
```

If the sitemap is a sitemap index, every child sitemap is fetched and their entries are returned together. Errors fetching a child sitemap are ignored; an error fetching the root sitemap is thrown.

### Options

The optional third argument (`GetSitemapEntriesOptions`) accepts:

| Option             | Default             | Description                                                                                                                                                 |
| ------------------ | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `maxDepth`         | `5`                 | Maximum number of nested sitemap index levels followed below the root sitemap.                                                                             |
| `maxSitemaps`      | `1000`              | Maximum total number of sitemaps fetched in one call, including the root. Further child sitemaps are skipped.                                              |
| `allowCrossOrigin` | `false`             | Follow child sitemaps on a different hostname than the root sitemap. By default (as the sitemaps protocol requires) only same-host children are followed. |
| `timeout`          | `10000`             | Timeout in milliseconds for each sitemap request. `0` disables it.                                                                                         |
| `maxContentLength` | `52428800` (50 MB)  | Maximum size in bytes of each sitemap response.                                                                                                             |

Each sitemap URL is fetched at most once per call, so sitemap indexes that reference themselves or each other do not loop.

At most 5 redirects are followed per request, and only to http(s) URLs. Redirects of child sitemaps must stay on the root sitemap's hostname unless `allowCrossOrigin` is `true`; the root sitemap itself may redirect to any host.
