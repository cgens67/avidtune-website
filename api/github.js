const REPO = 'cgens67/avidtune';

function buildHeaders() {
    const headers = {
        'User-Agent': 'AvidTune-Website/1.0',
        'Accept': 'application/vnd.github+json'
    };
    if (process.env.GITHUB_TOKEN) {
        headers['Authorization'] = `Bearer ${process.env.GITHUB_TOKEN}`;
    }
    return headers;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

async function fetchReleasesFromAtom() {
    const res = await fetchWithTimeout(`https://github.com/${REPO}/releases.atom`, {
        headers: { 'User-Agent': 'AvidTune-Website/1.0' }
    });
    if (!res.ok) throw new Error(`Atom HTTP ${res.status}`);
    const xml = await res.text();

    const entries = [];
    const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;
    let match;
    while ((match = entryRegex.exec(xml)) !== null) {
        const block = match[1];
        const linkMatch = block.match(/href="https:\/\/github\.com\/[^"]+\/releases\/tag\/([^"]+)"/i);
        const updatedMatch = block.match(/<updated>([^<]+)<\/updated>/i);
        if (!linkMatch) continue;

        const tag = decodeURIComponent(linkMatch[1]);
        const isPre = /-(rc|alpha|beta)|^b\d/i.test(tag);
        entries.push({
            tag_name: tag,
            name: tag,
            prerelease: isPre,
            published_at: updatedMatch ? updatedMatch[1] : null,
            html_url: `https://github.com/${REPO}/releases/tag/${encodeURIComponent(tag)}`,
            assets: []
        });
    }
    return entries;
}

module.exports = async function handler(req, res) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=900, stale-while-revalidate=3600');

    const headers = buildHeaders();
    let repo = null;
    let releases = [];
    let source = 'api';

    try {
        const [repoRes, relRes] = await Promise.all([
            fetchWithTimeout(`https://api.github.com/repos/${REPO}`, { headers }),
            fetchWithTimeout(`https://api.github.com/repos/${REPO}/releases?per_page=30`, { headers })
        ]);

        if (repoRes.ok) {
            const r = await repoRes.json();
            repo = { stargazers_count: r.stargazers_count };
        }

        if (relRes.ok) {
            const rawList = await relRes.json();
            if (Array.isArray(rawList)) {
                releases = rawList.map(rel => ({
                    tag_name: rel.tag_name,
                    name: rel.name,
                    prerelease: !!rel.prerelease,
                    published_at: rel.published_at,
                    html_url: rel.html_url,
                    assets: Array.isArray(rel.assets)
                        ? rel.assets.map(a => ({
                            name: a.name,
                            browser_download_url: a.browser_download_url,
                            download_count: a.download_count || 0
                        }))
                        : []
                }));
            }
        } else {
            source = 'atom-fallback';
            releases = await fetchReleasesFromAtom();
        }
    } catch (_) {
        try {
            source = 'atom-fallback';
            releases = await fetchReleasesFromAtom();
        } catch (atomErr) {
            return res.status(200).json({
                repo: null,
                releases: [],
                fallbackUrl: `https://github.com/${REPO}/releases/latest`,
                source: 'error'
            });
        }
    }

    return res.status(200).json({
        repo,
        releases,
        fallbackUrl: `https://github.com/${REPO}/releases/latest`,
        source
    });
};