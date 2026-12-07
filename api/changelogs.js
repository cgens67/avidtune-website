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

function compareVersionsDesc(aStr, bStr) {
    const parse = (s) => {
        const clean = String(s || '').replace(/^v/i, '');
        const [core, pre] = clean.split('-', 2);
        const nums = core.split('.').map(n => parseInt(n, 10) || 0);
        return { nums: [nums[0] || 0, nums[1] || 0, nums[2] || 0], pre: pre || '' };
    };
    const a = parse(aStr);
    const b = parse(bStr);
    for (let i = 0; i < 3; i++) {
        if (a.nums[i] !== b.nums[i]) return b.nums[i] - a.nums[i];
    }
    if (!a.pre && b.pre) return -1;
    if (a.pre && !b.pre) return 1;
    return b.pre.localeCompare(a.pre);
}

function resolveApk(rel) {
    if (!rel || !Array.isArray(rel.assets) || rel.assets.length === 0) {
        return rel?.html_url || `https://github.com/${REPO}/releases/latest`;
    }
    const universal = rel.assets.find(
        a => a.name === 'app-universal-release.apk' || (a.name.includes('universal') && a.name.endsWith('.apk'))
    );
    if (universal) return universal.browser_download_url;
    const anyApk = rel.assets.find(a => a.name.endsWith('.apk'));
    return anyApk ? anyApk.browser_download_url : (rel.html_url || `https://github.com/${REPO}/releases/latest`);
}

async function getReleaseList() {
    try {
        const res = await fetchWithTimeout(`https://api.github.com/repos/${REPO}/releases?per_page=20`, {
            headers: buildHeaders()
        });
        if (res.ok) {
            const list = await res.json();
            if (Array.isArray(list)) return list;
        }
    } catch (_) {}

    // Fallback to GitHub Releases Atom feed if API returns 403
    const atomRes = await fetchWithTimeout(`https://github.com/${REPO}/releases.atom`, {
        headers: { 'User-Agent': 'AvidTune-Website/1.0' }
    });
    if (!atomRes.ok) return [];
    const xml = await atomRes.text();

    const entries = [];
    const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;
    let match;
    while ((match = entryRegex.exec(xml)) !== null) {
        const block = match[1];
        const linkMatch = block.match(/href="https:\/\/github\.com\/[^"]+\/releases\/tag\/([^"]+)"/i);
        const updatedMatch = block.match(/<updated>([^<]+)<\/updated>/i);
        if (!linkMatch) continue;
        const tag = decodeURIComponent(linkMatch[1]);
        entries.push({
            tag_name: tag,
            prerelease: /-(rc|alpha|beta)|^b\d/i.test(tag),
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

    try {
        const releases = await getReleaseList();
        const candidates = releases.slice(0, 15);

        const results = await Promise.all(candidates.map(async (rel) => {
            const tag = rel.tag_name;
            if (!tag) return null;

            // Prefer exact asset URL from API, otherwise construct standard release asset URL
            const asset = Array.isArray(rel.assets)
                ? rel.assets.find(a => a.name.toLowerCase() === 'changelog.json')
                : null;
            const assetUrl = asset
                ? asset.browser_download_url
                : `https://github.com/${REPO}/releases/download/${encodeURIComponent(tag)}/changelog.json`;

            // If API returned assets and changelog.json isn't among them, skip unnecessary download
            if (Array.isArray(rel.assets) && rel.assets.length > 0 && !asset) {
                return null;
            }

            try {
                const jsonRes = await fetchWithTimeout(assetUrl, {
                    headers: { 'User-Agent': 'AvidTune-Website/1.0', 'Accept': 'application/json' },
                    redirect: 'follow'
                });
                if (!jsonRes.ok) return null;

                const data = await jsonRes.json();
                if (!data || (!data.version && !Array.isArray(data.changelog))) return null;

                const cleanVer = String(data.version || tag).replace(/^v/i, '');
                return {
                    version: cleanVer,
                    description: data.description || '',
                    image: data.image || null,
                    changelog: Array.isArray(data.changelog) ? data.changelog : [],
                    htmlUrl: rel.html_url || `https://github.com/${REPO}/releases/tag/${encodeURIComponent(tag)}`,
                    downloadUrl: resolveApk(rel),
                    prerelease: !!rel.prerelease,
                    publishedAt: rel.published_at || null
                };
            } catch (_) {
                return null;
            }
        }));

        const entries = results
            .filter(Boolean)
            .sort((a, b) => compareVersionsDesc(a.version, b.version));

        return res.status(200).json({ entries });
    } catch (_) {
        return res.status(200).json({ entries: [] });
    }
};