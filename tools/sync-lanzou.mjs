#!/usr/bin/env node
/**
 * 蓝奏云文件夹 → 静态文件清单
 *
 * 解析思路参考 https://github.com/HurryBy/CloudDiskAnalysis ：
 *   1. 取分享页 HTML，解析 fid / uid / puid / t / k；
 *   2. 带 pwd POST filemoreajax.php，服务端校验密码后返回文件列表（含每个文件的可下载页面 id）；
 *   3. 写出 data/lanzou-files.json 供静态页面直接读取，访客无需输入密码、无需第三方代理。
 *
 * 用法：
 *   node tools/sync-lanzou.mjs
 *   node tools/sync-lanzou.mjs --share https://lyhc.lanzouc.com/b0umq647g --pwd fxyb
 */

import fs from 'node:fs/promises';
import path from 'node:path';

const DEFAULTS = {
    share: 'https://lyhc.lanzouc.com/b0umq647g',
    pwd: 'fxyb',
    out: 'data/lanzou-files.json'
};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function parseArgs(argv) {
    const opts = { ...DEFAULTS };
    for (let i = 2; i < argv.length; i += 2) {
        const key = String(argv[i]).replace(/^--/, '');
        const value = argv[i + 1];
        if (key === 'share') opts.share = value;
        if (key === 'pwd') opts.pwd = value;
        if (key === 'out') opts.out = value;
    }
    return opts;
}

const pick = (source, re) => {
    const m = source.match(re);
    return m ? m[1] : '';
};

async function getText(url, init = {}) {
    const res = await fetch(url, {
        ...init,
        headers: {
            'user-agent': UA,
            'accept': 'text/html,application/json,*/*',
            'accept-language': 'zh-CN,zh;q=0.9',
            ...(init.headers || {})
        }
    });
    if (!res.ok) throw new Error(`请求失败 ${res.status}：${url}`);
    return res.text();
}

/* 蓝奏云偶发返回 JS 风控挑战页（var arg1=... 且不含业务代码），稍等重试一般即可拿到真页面 */
const isChallenge = (html) => html.includes('var arg1=') && !html.includes('filemoreajax');

async function getPage(url, tries = 3) {
    let last = '';
    for (let i = 0; i < tries; i++) {
        const html = await getText(url);
        if (!isChallenge(html)) return html;
        last = html;
        await new Promise((r) => setTimeout(r, 5000 + i * 8000));
    }
    throw new Error('分享页持续返回风控挑战，请稍后再试（' + last.length + ' bytes）');
}

async function sync({ share, pwd }) {
    const origin = share.replace(/\/[^/]*$/, '');
    const html = await getPage(share);

    const session = {
        fid: pick(html, /filemoreajax\.php\?file=(\d+)/),
        uid: pick(html, /'uid'\s*:\s*'(\d+)'/),
        puid: pick(html, /'puid'\s*:\s*'([A-Za-z0-9_]+)'/),
        t: pick(html, /ibf30d\s*=\s*'([^']+)'/),
        k: pick(html, /_hdf26\s*=\s*'([^']+)'/),
        name: pick(html, /var\s+inbr3z\s*=\s*'([^']*)'/)
    };

    if (!session.fid || !session.puid || !session.t || !session.k) {
        throw new Error('分享页参数解析失败，链接或密码可能已变更');
    }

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
            pwd
        }).toString();

        const text = await getText(`${origin}/filemoreajax.php?file=${session.fid}`, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body
        });

        let data;
        try {
            data = JSON.parse(text);
        } catch {
            throw new Error('接口返回的不是 JSON，可能被风控拦截');
        }

        if (String(data.zt) === '3') throw new Error('密码错误：' + (data.info || ''));
        if (String(data.zt) === '4') throw new Error('请求被风控拦截，请稍后重试：' + (data.info || ''));
        if (String(data.zt) === '2') break;
        if (String(data.zt) !== '1') throw new Error('接口返回异常：' + (data.info || JSON.stringify(data)));

        const list = data.text || [];
        list.forEach((f) => {
            if (!f.id || f.id === '-1') return;
            const name = String(f.name_all || '').replace(/<span class="s_ad">推广<\/span>/g, '').trim();
            files.push({
                name,
                size: f.size || '',
                time: f.time || '',
                url: `${origin}/${f.id}`
            });
        });

        if (list.length < 50) break;
    }

    return {
        updatedAt: new Date().toISOString(),
        folder: session.name || '蓝奏云文件夹',
        shareUrl: share,
        pwd,
        count: files.length,
        files
    };
}

const opts = parseArgs(process.argv);
const result = await sync(opts);

const outPath = path.resolve(process.cwd(), opts.out);
await fs.mkdir(path.dirname(outPath), { recursive: true });
await fs.writeFile(outPath, JSON.stringify(result, null, 2) + '\n', 'utf8');

console.log(`已同步 ${result.count} 个文件 → ${opts.out}`);
result.files.forEach((f) => console.log(` - ${f.name}  ${f.size}`));
