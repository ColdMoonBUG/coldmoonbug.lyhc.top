/**
 * 冷月的UU破解工具 —— 蓝奏云文件夹清单渲染
 *
 * 数据来源优先级：
 *   1. CONFIG.endpoint —— 可选的自建解析接口（Cloudflare Worker，见 worker/lanzou-worker.js）。
 *      配好之后访客点开就是实时列表，最准。
 *   2. data/lanzou-files.json —— 构建时/定时任务生成的同源静态清单（默认走这条）。
 *      蓝奏云的文件页链接（?webpage=...）是稳定的，所以清单即使稍旧，链接也照常能下载。
 *   3. 两者都不可用时，退回“密码已复制 + 打开蓝奏云原页面”的手动方案。
 */
(function () {
    'use strict';

    var CONFIG = {
        endpoint: '',                       /* 例如 'https://lz.example.workers.dev'，留空则用静态清单 */
        snapshot: 'data/lanzou-files.json', /* 静态清单路径 */
        shareUrl: 'https://lyhc.lanzouc.com/b0umq647g',
        pwd: 'fxyb',
        timeout: 15000
    };

    var el = {
        pwdChip: document.getElementById('pwdChip'),
        pwdValue: document.getElementById('pwdValue'),
        pwdTip: document.getElementById('pwdTip'),
        folderName: document.getElementById('folderName'),
        folderMeta: document.getElementById('folderMeta'),
        state: document.getElementById('state'),
        list: document.getElementById('fileList'),
        updated: document.getElementById('updatedAt'),
        openRaw: document.getElementById('openRaw')
    };

    if (el.pwdValue) el.pwdValue.textContent = CONFIG.pwd;
    if (el.openRaw) el.openRaw.href = CONFIG.shareUrl;

    var origin = CONFIG.shareUrl.replace(/\/[^/]*$/, '');

    function fetchJSON(url) {
        var init = { cache: 'no-store' };
        if (typeof AbortController === 'function') {
            var ctrl = new AbortController();
            init.signal = ctrl.signal;
            setTimeout(function () { ctrl.abort(); }, CONFIG.timeout);
        }
        return fetch(url, init).then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json();
        });
    }

    function absolutize(url) {
        if (!url) return CONFIG.shareUrl;
        if (/^https?:/i.test(url)) return url;
        return origin + (url.charAt(0) === '/' ? url : '/' + url);
    }

    function extBadge(name) {
        var m = /\.([a-z0-9]{1,5})$/i.exec(name || '');
        return (m ? m[1] : 'FILE').toUpperCase().slice(0, 4);
    }

    function formatTime(iso) {
        if (!iso) return '';
        var d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
            ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }

    function render(data) {
        var files = (data && data.files) || [];

        el.list.innerHTML = '';
        el.list.hidden = files.length === 0;

        files.forEach(function (f) {
            var li = document.createElement('li');

            var badge = document.createElement('span');
            badge.className = 'badge';
            badge.textContent = extBadge(f.name);

            var info = document.createElement('div');
            var name = document.createElement('a');
            name.className = 'fname';
            name.href = absolutize(f.url);
            name.target = '_blank';
            name.rel = 'noopener noreferrer';
            name.textContent = f.name || '未命名文件';

            var meta = document.createElement('div');
            meta.className = 'fmeta';
            meta.textContent = [f.size, f.time].filter(Boolean).join(' · ') || '大小未知';

            info.appendChild(name);
            info.appendChild(meta);

            var dl = document.createElement('a');
            dl.className = 'dl';
            dl.href = name.href;
            dl.target = '_blank';
            dl.rel = 'noopener noreferrer';
            dl.textContent = '下载';

            li.appendChild(badge);
            li.appendChild(info);
            li.appendChild(dl);
            el.list.appendChild(li);
        });

        if (el.folderName) el.folderName.textContent = data.folder || '蓝奏云文件夹';
        if (el.folderMeta) el.folderMeta.textContent = files.length + ' 个文件 · 免密码';
        if (el.updated) {
            var t = formatTime(data.updatedAt);
            el.updated.textContent = t ? '清单更新于 ' + t : '';
        }
        el.state.hidden = true;
    }

    function showManual(reason) {
        el.state.hidden = false;
        el.state.innerHTML =
            '<b>没拿到文件清单</b><br>' +
            (reason ? reason + '<br>' : '') +
            '别急，密码已放到剪贴板：<b>' + CONFIG.pwd + '</b>，点下面的按钮粘贴一次就能解锁。' +
            '<div class="actions">' +
            '<button class="btn" type="button" id="retryBtn">重新加载</button>' +
            '<a class="btn" href="' + CONFIG.shareUrl + '" target="_blank" rel="noopener noreferrer">打开蓝奏云文件夹</a>' +
            '</div>';
        var retry = document.getElementById('retryBtn');
        if (retry) retry.addEventListener('click', load);
        copyPassword();
    }

    function copyPassword() {
        try {
            var ta = document.createElement('textarea');
            ta.value = CONFIG.pwd;
            ta.style.position = 'fixed';
            ta.style.top = '-1000px';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
        } catch (e) { /* 复制失败不影响打开原页面 */ }
    }

    function fromEndpoint() {
        if (!CONFIG.endpoint) return Promise.reject(new Error('未配置解析接口'));
        var url = CONFIG.endpoint + (CONFIG.endpoint.indexOf('?') === -1 ? '?' : '&') +
            'share=' + encodeURIComponent(CONFIG.shareUrl) + '&pwd=' + encodeURIComponent(CONFIG.pwd);
        return fetchJSON(url);
    }

    function fromSnapshot() {
        var url = CONFIG.snapshot + '?t=' + Date.now();
        return fetchJSON(url);
    }

    function load() {
        if (el.list) el.list.hidden = true;
        el.state.hidden = false;
        el.state.innerHTML = '<div class="spin"></div>正在加载文件清单…';

        return fromEndpoint().catch(function () {
            return fromSnapshot();
        }).then(function (data) {
            if (!data || !data.files) throw new Error('清单格式异常');
            render(data);
        }).catch(function (err) {
            showManual(err && err.message ? err.message : '');
        });
    }

    if (el.pwdChip) {
        el.pwdChip.addEventListener('click', function () {
            copyPassword();
            el.pwdChip.classList.add('is-copied');
            if (el.pwdTip) el.pwdTip.textContent = '已复制';
            setTimeout(function () {
                el.pwdChip.classList.remove('is-copied');
                if (el.pwdTip) el.pwdTip.textContent = '点击复制';
            }, 2000);
        });
    }

    load();
})();
