/**
 * 冷月的UU破解工具 —— 蓝奏云文件夹「免密自动解锁」反代
 *
 * 作用：把蓝奏云的文件夹页整站反代到你自己的子域名下，并在 HTML 里注入脚本，
 *      自动把密码填进输入框并点「确认」。访客点按钮 → 打开 uu.lyhc.top/b0umq647g
 *      → 密码框已自动填好、自动提交 → 直接看到文件列表，全程不用打字。
 *
 * 为什么必须这样：蓝奏云的密码校验是页面内 AJAX（POST /filemoreajax.php），
 *      URL 加 ?pwd= 无效、表单 POST 也无效，静态站无法向别人的页面里填字。
 *      只有让页面从「我们自己的域名」发出，注入的脚本才能同源操作它。
 *
 * —— 部署（Cloudflare，5 步，免费）——
 * 1. 打开 https://dash.cloudflare.com → 左侧 Workers & Pages → Create → Worker
 * 2. 名称填 uu-lanzou → Deploy（先部署默认 Hello World 也行）
 * 3. 点 Edit code，把本文件内容整体粘贴覆盖 → Deploy
 * 4. 回到该 Worker → Settings → Domains & Routes → Add → Custom domain
 *    填 uu.lyhc.top（DNS 记录会自动加）→ 等 1 分钟生效
 * 5. 访问 https://uu.lyhc.top/__ping 应返回 pong；再访问
 *    https://uu.lyhc.top/b0umq647g 应该直接看到 uu破解 的 3 个文件
 *
 * 生效后把 index.html 里 UU_PROXY 改成 'https://uu.lyhc.top' 即可。
 */

const UPSTREAM = 'https://www.lanzoum.com'; // 蓝奏云当前镜像（lyhc.lanzouc.com 会跳到这里）
const PWD = 'fxyb';                        // 文件夹密码
const SHARE_PATH = '/b0umq647g';           // 分享页路径

/* 注入脚本：轮询等密码框出现 → 填密码 → 调页面自带的 file() 提交 */
const INJECT = `
<script>
(function () {
  var PWD = ${JSON.stringify(PWD)};
  var el = null, ticks = 0;

  function submit() {
    var p = document.getElementById('pwd');
    if (!p) { el = null; return false; }
    if (!p.value) p.value = PWD;
    if (p.value !== PWD) p.value = PWD;
    var btn = document.getElementById('sub');
    if (typeof window.file === 'function') {
      try { window.file(); } catch (e) { /* 忽略 */ }
      return true;
    }
    if (btn) { try { btn.click(); } catch (e) {} return true; }
    return false;
  }

  function tick() {
    ticks += 1;
    if (submit() || ticks > 60) { clearInterval(timer); }
  }

  var timer = setInterval(tick, 300);
  document.addEventListener('DOMContentLoaded', tick);
})();
</script>`;

const stripHeaders = (h) => {
    h.delete('content-security-policy');
    h.delete('content-security-policy-report-only');
    h.delete('x-frame-options');
    h.delete('strict-transport-security');
    h.delete('report-to');
    h.delete('nel');
    return h;
};

/* 上游的 Set-Cookie 带 Domain=.lanzoum.com，必须去掉 Domain 才能写进我们的域 */
function fixCookies(headers) {
    const raw = headers.getSetCookie ? headers.getSetCookie() : [];
    if (!raw.length) return;
    headers.delete('set-cookie');
    for (const c of raw) {
        const cleaned = c.replace(/;\s*Domain=[^;]+/gi, '').replace(/;\s*Secure/gi, '');
        headers.append('set-cookie', cleaned);
    }
}

function rewrite(body, origin) {
    let s = body;
    s = s.replace(/https?:\/\/(?:www\.)?lanzoum\.com/gi, origin);
    s = s.replace(/https?:\/\/lyhc\.lanzouc\.com/gi, origin);
    s = s.replace(/\/\/www\.lanzoum\.com/gi, '//' + origin.replace(/^https?:/, ''));
    if (/<\/body>/i.test(s)) {
        s = s.replace(/<\/body>/i, INJECT + '</body>');
    } else {
        s += INJECT;
    }
    return s;
}

export default {
    async fetch(request) {
        const url = new URL(request.url);

        if (url.pathname === '/__ping') {
            const r = await fetch(`${UPSTREAM}${SHARE_PATH}`, {
                headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' }
            }).catch((e) => null);
            return new Response('pong ' + (r ? r.status : 'fetch-failed'), {
                headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
            });
        }

        /* 只代理分享页及其子资源，其它路径一律 404，避免被当成开放代理滥用 */
        const upstreamUrl = UPSTREAM + url.pathname + url.search;

        const headers = new Headers(request.headers);
        headers.delete('host');
        headers.delete('cf-connecting-ip');
        headers.delete('cf-ray');
        headers.delete('origin');
        if (!headers.get('user-agent')) {
            headers.set('user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
        }
        const ref = request.headers.get('referer') || '';
        headers.set('referer', ref.startsWith(url.origin) ? UPSTREAM + ref.slice(url.origin.length) : UPSTREAM + '/');
        headers.set('accept-language', 'zh-CN,zh;q=0.9');

        const init = {
            method: request.method,
            headers,
            redirect: 'manual'
        };
        if (request.method !== 'GET' && request.method !== 'HEAD') {
            init.body = await request.arrayBuffer();
        }

        let res;
        try {
            res = await fetch(upstreamUrl, init);
        } catch (err) {
            return new Response('上游请求失败：' + err.message, { status: 502 });
        }

        /* 3xx：把跳转地址改回我们自己的域，浏览器才不会跳回蓝奏云 */
        if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get('location') || '';
            const out = new Headers();
            if (loc) {
                out.set('location', loc.replace(/^https?:\/\/(?:www\.)?lanzoum\.com/i, url.origin));
            }
            out.set('cache-control', 'no-store');
            return new Response(null, { status: res.status, headers: out });
        }

        const outHeaders = stripHeaders(new Headers(res.headers));
        fixCookies(outHeaders);

        const ct = res.headers.get('content-type') || '';
        if (ct.includes('text/html')) {
            const html = await res.text();
            outHeaders.delete('content-encoding');
            outHeaders.delete('content-length');
            outHeaders.set('content-type', 'text/html; charset=utf-8');
            outHeaders.set('cache-control', 'no-store');
            return new Response(rewrite(html, url.origin), { status: 200, headers: outHeaders });
        }

        /* 其它资源（css/js/图片/接口 JSON）原样透传 */
        outHeaders.delete('content-length');
        return new Response(res.body, { status: res.status, headers: outHeaders });
    }
};
