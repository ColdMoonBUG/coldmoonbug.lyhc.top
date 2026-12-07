/**
 * 蓝奏云文件夹解析 —— Cloudflare Worker
 *
 * 部署方式（免费，约 2 分钟）：
 *   1. 打开 https://dash.cloudflare.com → Workers & Pages → Create → Worker；
 *   2. 把本文件全部内容粘进去，Deploy；
 *   3. 复制形如 https://lz.你的子域.workers.dev 的地址；
 *   4. 打开 js/lanzou-share.js，把 CONFIG.endpoint 填成该地址即可实时解析。
 *
 * 请求：GET https://<worker>/?share=<分享链接>&pwd=<密码>
 * 返回：{ folder, updatedAt, pwd, shareUrl, files:[{name,size,time,url}] }
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json; charset=utf-8'
};

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: CORS });
const pick = (source, re) => {
    const m = source.match(re);
    return m ? m[1] : '';
};

async function getText(url) {
    const res = await fetch(url, {
        headers: {
            'user-agent': UA,
            'accept': 'text/html,application/json,*/*',
            'accept-language': 'zh-CN,zh;q=0.9'
        },
        cf: { cacheTtl: 0 }
    });
    if (!res.ok) throw new Error(`请求失败 ${res.status}`);
    return res.text();
}

/* 蓝奏云偶发返回 JS 风控挑战页，缓一下重试 */
async function getPage(url) {
    for (let i = 0; i < 4; i++) {
        const html = await getText(url);
        if (html.includes('filemoreajax')) return html;
        await new Promise((r) => setTimeout(r, 1200 + i * 800));
    }
    throw new Error('分享页被风控拦截，请稍后重试');
}

async function parse(share, pwd) {
    if (!/^https?:\/\//.test(share || '')) throw new Error('缺少 share 参数');
    const origin = share.replace(/\/[^/]*$/, '');
    const html = await getPage(share);

    const session = {
        fid: pick(html, /filemoreajax\.php\?file=(\d+)/),
        uid: pick(html, /'uid'\s*:\s*'(\d+)'/),
        puid: pick(html, /'puid'\s*:\s*'([A-Za-z0-9_]+)'/),
        t: pick(html, /ibf30d\s*=\s*'([^']+)'/),
        k: pick(html, /_hdf26\s*=\s*'([^']+)'/),
        folder: pick(html, /var\s+inbr3z\s*=\s*'([^']*)'/)
    };
    if (!session.fid || !session.puid) throw new Error('分享页解析失败，链接可能已失效');

    const files = [];
    for (let pg = 1; pg <= 10; pg++) {
        const body = new URLSearchParams({
            lx: '2',
            fid: session.fid,
            uid: session.uid,
            puid: session.puid,
            pg: String(pg),
            rep: '0',
            t: session.t,
            k: session.k,
            up: '1',
            ls: '1',
            pwd: pwd || ''
        }).toString();

        const res = await fetch(`${origin}/filemoreajax.php?file=${session.fid}`, {
            method: 'POST',
            headers: {
                'user-agent': UA,
                'content-type': 'application/x-www-form-urlencoded',
                'referer': share
            },
            body,
            cf: { cacheTtl: 0 }
        });

        const text = await res.text();
        let data;
        try {
            data = JSON.parse(text);
        } catch {
            throw new Error('接口返回异常，可能被风控拦截');
        }

        const zt = String(data.zt);
        if (zt === '3') throw new Error('密码错误');
        if (zt === '4') throw new Error('请求被限流，请稍后重试');
        if (zt === '2') break;
        if (zt !== '1') throw new Error(data.info || '接口返回异常');

        const list = data.text || [];
        list.forEach((f) => {
            if (!f.id || f.id === '-1') return;
            files.push({
                name: String(f.name_all || '').replace(/<[^>]+>/g, '').trim(),
                size: f.size || '',
                time: f.time || '',
                url: `${origin}/${f.id}`
            });
        });
        if (list.length < 50) break;
    }

    return {
        folder: session.folder || '蓝奏云文件夹',
        updatedAt: new Date().toISOString(),
        pwd: pwd || '',
        shareUrl: share,
        files
    };
}

export default {
    async fetch(request) {
        if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

        const url = new URL(request.url);
        const share = url.searchParams.get('share');
        const pwd = url.searchParams.get('pwd') || '';

        try {
            return json(await parse(share, pwd));
        } catch (err) {
            return json({ error: err.message || '解析失败' }, 502);
        }
    }
};
