#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把蓝奏云分享文件夹解析成可直接下载的直链，输出 data/lanzou.json。

为什么需要它：蓝奏云的密码校验是页面内 AJAX，纯静态站无法跨域完成；
而直链（developer*.lanrar.com）带有阿里云 WAF 的 JS 挑战，也必须服务端换取。
所以由 GitHub Actions 定时跑本脚本，把结果写成同源 JSON，页面读静态数据即可。

流程：
  1. GET 分享页，遇 WAF 挑战（var arg1=...）就计算 acw_sc__v2 重试
  2. POST /filemoreajax.php 带密码 → 文件列表
  3. 逐个文件页 → /fn 框架页 → POST /ajaxfiles.php 换直链
  4. 写 data/lanzou.json
"""

import gzip
import http.cookiejar
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36')

SHARE = os.environ.get('LANZOU_SHARE', 'https://lyhc.lanzouc.com/b0umq647g')
PWD = os.environ.get('LANZOU_PWD', 'fxyb')
OUT = os.environ.get('LANZOU_OUT', 'data/lanzou.json')

# 阿里云 WAF 挑战（acw_sc__v2）的两个常量
WAF_KEY = '3000176000856006061501533003690027800375'
WAF_BOX = [0xf, 0x23, 0x1d, 0x18, 0x21, 0x10, 0x1, 0x26, 0xa, 0x9, 0x13, 0x1f,
           0x28, 0x1b, 0x16, 0x17, 0x19, 0xd, 0x6, 0xb, 0x27, 0x12, 0x14, 0x8,
           0xe, 0x15, 0x20, 0x1a, 0x2, 0x1e, 0x7, 0x4, 0x11, 0x5, 0x3, 0x1c,
           0x22, 0x25, 0xc, 0x24]

JAR = http.cookiejar.CookieJar()


def log(*a):
    print(*a, flush=True)


def solve_waf(arg1):
    """把挑战里的 arg1 还原成 acw_sc__v2 cookie 值"""
    slots = [''] * len(WAF_BOX)
    for i, ch in enumerate(arg1):
        for j, v in enumerate(WAF_BOX):
            if v == i + 1:
                slots[j] = ch
    unscrambled = ''.join(slots)
    n = min(len(unscrambled), len(WAF_KEY)) // 2
    return ''.join('%02x' % (int(unscrambled[i * 2:i * 2 + 2], 16)
                             ^ int(WAF_KEY[i * 2:i * 2 + 2], 16)) for i in range(n))


def fetch(url, referer=None, data=None, extra=None, timeout=40, tries=6, expect_json=False):
    """带 WAF 自动过挑战的请求，返回 (bytes, status, headers, final_url)"""
    for attempt in range(tries):
        headers = {
            'User-Agent': UA,
            'Accept': 'application/json, text/javascript, */*' if expect_json else 'text/html,application/xhtml+xml,*/*',
            'Accept-Language': 'zh-CN,zh;q=0.9',
            'Accept-Encoding': 'gzip, identity',
        }
        if referer:
            headers['Referer'] = referer
        if data is not None:
            headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
            headers['X-Requested-With'] = 'XMLHttpRequest'
        if extra:
            headers.update(extra)

        req = urllib.request.Request(url, data=data, headers=headers)
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(JAR))
        opener.addheaders = []
        try:
            resp = opener.open(req, timeout=timeout)
            raw, code, hdr, final = resp.read(), resp.status, dict(resp.headers), resp.geturl()
        except urllib.error.HTTPError as e:
            raw, code, hdr, final = e.read(), e.code, dict(e.headers), url
        except Exception as e:  # 网络抖动
            log('  请求异常(%d): %s' % (attempt + 1, e))
            time.sleep(4 + attempt * 3)
            continue

        body = raw
        if body[:2] == b'\x1f\x8b':
            try:
                body = gzip.decompress(body)
            except Exception:
                pass

        m = re.search(rb"var arg1='([0-9A-F]+)'", body[:4000])
        if m:
            host = final.split('/')[2] if '//' in final else 'www.lanzoum.com'
            JAR.set_cookie(http.cookiejar.Cookie(
                0, 'acw_sc__v2', solve_waf(m.group(1).decode()), None, False,
                host, False, False, '/', True, False, None, False, None, None, {}))
            log('  WAF 挑战已解 (%s)' % host)
            time.sleep(0.8)
            continue

        if body:
            return body, code, hdr, final
        time.sleep(3 + attempt * 2)

    return b'', 0, {}, url


def text(*a, **kw):
    b, c, h, u = fetch(*a, **kw)
    return b.decode('utf-8', 'replace'), c, u


def parse_share(html):
    def one(pat, default=''):
        m = re.search(pat, html)
        return m.group(1) if m else default

    def var_of(tag):
        m = re.search(r"'" + tag + r"'\s*:\s*([A-Za-z_]\w*)", html)
        if not m:
            return ''
        return one(r'\b' + re.escape(m.group(1)) + r"\s*=\s*'([^']+)'")

    return {
        'fid': one(r'filemoreajax\.php\?file=(\d+)'),
        'uid': one(r"'uid'\s*:\s*'(\d+)'"),
        'puid': one(r"'puid'\s*:\s*'([A-Za-z0-9_]+)'"),
        't': var_of('t'),
        'k': var_of('k'),
        'name': one(r"var\s+\w+\s*=\s*'([^']*)';\s*\n\s*document\.title") or one(r"var\s+inyw\w*\s*=\s*'([^']*)'"),
    }


def list_files(share_html):
    p = parse_share(share_html)
    if not (p['fid'] and p['t'] and p['k']):
        raise RuntimeError('分享页参数缺失：%s' % p)

    body = ('lx=2&fid={fid}&uid={uid}&puid={puid}&pg=1&rep=0&t={t}&k={k}'
            '&up=1&ls=1&pwd={pwd}').format(pwd=PWD, **p)
    raw, code, _ = text('%s/filemoreajax.php?file=%s' % (SHARE.rsplit('/', 1)[0], p['fid']),
                        referer=SHARE, data=body.encode(), expect_json=True)
    data = json.loads(raw)
    if str(data.get('zt')) != '1':
        raise RuntimeError('密码校验失败：%s' % (data.get('info') or data))

    files = []
    for f in data.get('text') or []:
        fid = str(f.get('id') or '')
        if not fid or fid == '-1':
            continue
        files.append({
            'name': re.sub(r'<[^>]+>', '', f.get('name_all', '')).strip(),
            'size': f.get('size', ''),
            'time': f.get('time', ''),
            'page': 'https://lyhc.lanzouc.com/' + fid,
        })
    return p, files


def resolve_direct(page_url):
    """文件页 → /fn → /ajaxfiles.php，返回可下载的直链"""
    html, code, _ = text(page_url, referer=SHARE)
    afid = re.search(r'ajaxfile\.php\?file=(\d+)', html)
    fn = re.search(r'src="(/fn\?[^"]+)"', html)
    fid = re.search(r'var\s+fid\s*=\s*(\d+)', html)

    # 新模板：/fn 框架页 + ajaxfiles.php
    if fn and (fid or afid):
        file_id = fid.group(1) if fid else afid.group(1)
        fn_url = 'https://lyhc.lanzouc.com' + fn.group(1)
        frame, _, _ = text(fn_url, referer=page_url)

        wsign = re.search(r"wp_sign\s*=\s*'([^']+)'", frame)
        ajaxdata = re.search(r"ajaxdata\s*=\s*'([^']*)'", frame)
        if wsign:
            payload = ('action=downprocess&websignkey={a}&signs={a}&sign={s}'
                       '&websign=2&kd=1&ves=1').format(
                           a=(ajaxdata.group(1) if ajaxdata else ''), s=wsign.group(1))
            raw, _, _ = text('https://lyhc.lanzouc.com/ajaxfiles.php?file=%s' % file_id,
                             referer=fn_url, data=payload.encode(), expect_json=True,
                             extra={'Origin': 'https://www.lanzoum.com'})
            try:
                j = json.loads(raw)
            except Exception:
                j = {}
            if str(j.get('zt')) == '1' and j.get('dom') and j.get('url'):
                return (j['dom'].rstrip('/') + '/file/' + j['url']), file_id

    # 旧模板：isngis + apifile2
    sign = (re.findall(r"isngis\s*=\s*'([^']+)'", html) or [''])[-1]
    if sign and afid:
        payload = 'action=downprocess&sign=%s&kd=1&p=1' % sign
        raw, _, _ = text('https://apifile2.woozooo.com/ajaxfile.php?file=%s' % afid.group(1),
                         referer=page_url, data=payload.encode(), expect_json=True,
                         extra={'Origin': 'https://www.lanzoum.com'})
        try:
            j = json.loads(raw)
        except Exception:
            j = {}
        if str(j.get('zt')) == '1' and j.get('dom') and j.get('url'):
            return (j['dom'].rstrip('/') + '/file/' + j['url']), afid.group(1)

    raise RuntimeError('未取到直链（模板可能变化）')


def link_alive(url, timeout=25):
    """轻量探测：能拿到 206/200 且带数据，就算这条直链仍然有效"""
    try:
        body, code, hdr, _ = fetch(url, extra={'Range': 'bytes=0-1023'},
                                   timeout=timeout, tries=3)
        return code in (200, 206) and len(body) > 256
    except Exception:
        return False


def load_previous():
    """读上一次的清单，能复用的直链就不重新换，减少无谓改动"""
    try:
        with open(OUT, 'r', encoding='utf-8') as fp:
            data = json.load(fp)
        return {(f.get('name'), f.get('size')): f.get('direct')
                for f in data.get('files', []) if f.get('direct')}
    except Exception:
        return {}


def main():
    log('分享页：%s' % SHARE)
    share_html = ''
    for i in range(8):
        html, code, url = text(SHARE)
        if 'filemoreajax' in html:
            share_html = html
            log('分享页读取成功（第 %d 次，%d 字节）' % (i + 1, len(html)))
            break
        log('分享页被风控（第 %d 次，%d 字节），等待重试' % (i + 1, len(html)))
        time.sleep(6 + i * 4)

    if not share_html:
        log('多次重试仍拿不到分享页，保留旧清单')
        return 1

    params, files = list_files(share_html)
    log('文件夹「%s」，共 %d 个文件' % (params.get('name') or '', len(files)))

    previous = load_previous()
    ok = 0
    for f in files:
        old = previous.get((f['name'], f['size']))
        if old and link_alive(old):
            f['direct'] = old
            ok += 1
            log('  = %s 沿用上一条直链' % f['name'])
            continue
        for attempt in range(3):
            try:
                link, _ = resolve_direct(f['page'])
                f['direct'] = link
                ok += 1
                log('  ✓ %s -> %s…' % (f['name'], link[:48]))
                break
            except Exception as e:
                log('  ✗ %s 第 %d 次：%s' % (f['name'], attempt + 1, e))
                time.sleep(3 + attempt * 3)

    if ok == 0:
        log('一个直链都没换到，保留旧清单')
        return 1

    out = {
        'updatedAt': datetime.now(timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z'),
        'folder': params.get('name') or 'uu破解',
        'shareUrl': SHARE,
        'pwd': PWD,
        'count': len(files),
        'resolved': ok,
        'files': files,
    }
    os.makedirs(os.path.dirname(OUT) or '.', exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as fp:
        json.dump(out, fp, ensure_ascii=False, indent=2)
        fp.write('\n')
    log('写入 %s：%d/%d 个文件有直链' % (OUT, ok, len(files)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
