import * as fs from 'node:fs';

const baseUrl = process.argv[2];

const CONCURRENCY = 10;
const TIMEOUT = 3000;

const readAll = async () => {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
};

(async () => {
  const urls = Object.fromEntries(
    (await readAll())
      .split('\n')
      .filter((line) => line.includes(' <= '))
      .map((line) => line.split(" <= "))
  );

  const results = {};

  // Normalize URLs and remove fragments.
  const urlsToCheck = [];

  for (const rawUrl of Object.keys(urls)) {
    let url;
    try {
      url = new URL(rawUrl, baseUrl);
    } catch {
      results[rawUrl] = ['MALFORMED URL', false];
      continue;
    }

    if (!['http:', 'https:'].includes(url.protocol)) {
      results[rawUrl] = ['INVALID PROTOCOL', false];
      continue;
    }

    url.hash = '';
    const normalized = url.href;

    urlsToCheck.push([normalized, rawUrl]);
  }

  const probe = async (url, rawUrl) => {
    const fetchArgs = {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; LinkChecker/1.0)',
        'Accept': 'text/html,application/xhtml+xml,*/*',
      },
      signal: AbortSignal.timeout(TIMEOUT),
      redirect: 'follow',
    };

    try {
      let response = await fetch(url, {
        method: 'HEAD',
        ...fetchArgs
      });

      // Some servers don't support HEAD.
      if (response.status === 405 || response.status === 501) {
        response = await fetch(url, {
          method: 'GET',
          ...fetchArgs
        });

        await response.body?.cancel();
      }

      const status = response.status;
      const ok = response.ok;

      results[rawUrl] = [status, ok];
    } catch (err) {
      results[rawUrl] = [
        err.message ? err.message.split('\n')[0] : 'Unknown Error',
        false,
      ];
    }
  };

  let urlPtr = 0;
  const worker = async () => {
    while (urlPtr < urlsToCheck.length) {
      const [url, rawUrl] = urlsToCheck[urlPtr++];
      await probe(url, rawUrl);
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(CONCURRENCY, urlsToCheck.length) },
      worker
    )
  );

  const brokenLinks = Object.values(results).filter(([, ok]) => !ok);

  const nChecked = Object.keys(results).length;

  let markdown = `**START_SUMMARY**
<h2>Results</h2>

**Report:** Checked ${nChecked} links.

`;

  if (brokenLinks.length === 0) {
    markdown += '\n**Status:** All links are valid.\n';
  } else {
    markdown += '\n**Status:** Found broken links.\n\n';
    markdown += '| Code | URL | Source URL |\n|---|---|---|\n';

    markdown += Object.entries(results)
      .filter(([, [, ok]]) => !ok)
      .map(([url, [status]]) =>
        `| ${status} | ${url} | ${urls[url]} |\n`
      )
      .join('');
  }

  markdown += `
<details><summary>List of checked URLs</summary>
<ul>
${Object.keys(results).map(url => `<li>${url}</li>`).join('\n')}
</ul>
</details>
**END_SUMMARY**
`;

  console.log(markdown);

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  }

  if (brokenLinks.length > 0) {
    console.error(`Found ${brokenLinks.length} broken links!`);
    process.exitCode = 1;
  } else {
    console.log('All links are healthy.');
  }
})();
