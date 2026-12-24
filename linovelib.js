class LinovelibNovelSource extends NovelSource {
    name = '哔哩轻小说';
    key = 'linovelib';
    apiVersion = 1;
    version = '1.0.7';
    chapterRevision = '2';
    minAppVersion = '1.6.3';
    url = 'https://raw.githubusercontent.com/yybwx/yurt-config-novel/main/linovelib.js';
    capabilities = ['discover', 'categories', 'comments', 'bookMetadata'];
    base = 'https://www.linovelib.com';
    // The PC /wenku/ lists answer anonymous clients with a Cloudflare challenge;
    // the site's own mobile domain serves the same imprint lists openly.
    mobile = 'https://www.bilinovel.net';
    imprints = {
        dengekibunko: '电击文库', fujimibunko: '富士见文库', kadokawabunko: '角川文库',
        emuefubunkojei: 'MF文库J', famitsubunko: 'Fami通文库', gagraphicbunko: 'GA文库',
        hobbyjapanbunko: 'HJ文库', ichijinsha: '一迅社', shueisha: '集英社',
        shogakukan: '小学馆', kodansha: '讲谈社', teenagebunko: '少女文库',
        other: '其他文库', chineselightnovel: '华文轻小说', koreanlightnovel: '韩国轻小说',
        weblightnovel: 'Web轻小说'};
    // Volume categories used by the site's own 台版/网译/短篇 filter.
    volumeKinds = {'1': '台版', '2': '网译', '4': '短篇'};
    ranks = {popular: ['monthvisit', '月点击榜'], latest: ['lastupdate', '最近更新'],
        new: ['postdate', '最新入库']};
    interval = 1500;
    retryWaits = [8000, 10000, 10000];
    // Pages other than search are read as a desktop browser. The site hands its
    // Android WebView variant shortened chapters, and the client keeps the UA of
    // a browser verification for the site.
    agent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    _readerRules = new Map();
    _readerRequests = new Map();
    _queue = {};
    _readyAt = {};

    validId(id) { return typeof id === 'string' && /^[0-9]{1,8}$/.test(id); }

    bookUrl(id) { return this.base + '/novel/' + id + '.html'; }

    catalogUrl(id) { return this.base + '/novel/' + id + '/catalog'; }

    chapterUrl(id, cid, page) {
        return this.base + '/novel/' + id + '/' + cid + (page > 1 ? '_' + page : '') + '.html';
    }

    percentEncode(value) {
        return Array.from(new Uint8Array(Convert.encodeUtf8(value)))
            .map(b => '%' + b.toString(16).padStart(2, '0').toUpperCase()).join('');
    }

    sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

    // Requests to one host run one at a time with a gap between them; the site
    // answers bursts with short HTTP 429 blocks. The gap is awaited before the
    // next request rather than after the last one, so an idle source keeps no
    // pending timer.
    request(method, url, headers, data, retry) {
        const host = (url.match(/^https?:\/\/([^/?#]+)/) || [])[1] || url;
        const send = async () => {
            const wait = (this._readyAt[host] || 0) - Date.now();
            if (wait > 0) await this.sleep(wait);
            for (;;) {
                let response;
                try {
                    response = await Network.fetchBytes(method, url, headers, data);
                } finally {
                    this._readyAt[host] = Date.now() + this.interval;
                }
                const backoff = this.retryWaits[retry.attempt];
                if (response.status !== 429 || backoff == null || Date.now() + backoff > retry.deadline) return response;
                retry.attempt++;
                await this.sleep(backoff);
            }
        };
        const previous = this._queue[host] || Promise.resolve();
        const result = previous.then(send, send);
        this._queue[host] = result.then(() => undefined, () => undefined);
        return result;
    }

    retryBudget() { return {attempt: 0, deadline: Date.now() + 35000}; }

    // Requests without a browser-like Accept-Language get a shortened page that
    // ends in the site's "內容加載失敗" notice. Chapter pages may carry it and are
    // then reported as incomplete; any other page must fail instead of passing
    // for complete data. Search keeps the client's identity for the site, which
    // holds the session of the browser verification.
    async fetch(method, url, data, referer, options) {
        // Pages refer to themselves unless a reading path is given.
        const origin = (url.match(/^https?:\/\/[^/]+/) || [''])[0];
        const headers = {Referer: referer || origin + '/',
            Accept: 'text/html,application/xhtml+xml',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8', 'http_client': 'dart:io'};
        const browser = options != null && options.browser;
        const retry = options?.retry || this.retryBudget();
        if (!browser) headers['User-Agent'] = this.agent;
        if (data != null) headers['Content-Type'] = 'application/x-www-form-urlencoded';
        let markup;
        try {
            markup = await this.page(method, url, headers, data, retry);
        } catch (error) {
            // A Cloudflare clearance belongs to the browser that earned it. When
            // the desktop identity is challenged, try the identity the client
            // keeps for this site before reporting the verification.
            if (browser || !/浏览器验证/.test((error && error.message) || String(error))) throw error;
            delete headers['User-Agent'];
            markup = await this.page(method, url, headers, data, retry);
        }
        if (!(options != null && options.partial) && this.degraded(markup)) {
            throw new Error('哔哩轻小说返回了不完整的页面，请稍后重试 ' + url);
        }
        return markup;
    }

    degraded(markup) { return /內容加載失敗|内容加载失败/.test(markup); }

    async page(method, url, headers, data, retry) {
        const response = await this.request(method, url, headers, data, retry);
        // dart:io leaves a POST 302 to the caller. Follow the site's search
        // redirect with GET after Yurt has saved any cookies from the response.
        if (method === 'POST' && url === this.base + '/S6/' &&
            [301, 302, 303].includes(response.status)) {
            const path = this.sitePath(response.headers?.location || response.headers?.Location);
            if (!path) throw new Error('哔哩轻小说返回了无法打开的搜索跳转');
            return this.fetch('GET', this.base + path, null, url, {browser: true, retry});
        }
        if (response.status === 429) throw new Error('HTTP 429：哔哩轻小说请求过于频繁，被暂时限流，请稍后重试');
        if (response.status !== 200) throw new Error('HTTP ' + response.status + '：哔哩轻小说请求失败 ' + url);
        const body = response.body;
        if (body && (body.byteLength || body.length) > 8 * 1024 * 1024) throw new Error('哔哩轻小说页面过大');
        const markup = Convert.decodeUtf8(body);
        if (!markup) throw new Error('哔哩轻小说页面为空');
        if (/Sorry, you have been blocked|Attention Required/i.test(markup)) {
            throw new Error('哔哩轻小说拒绝访问，当前网络已被站点阻止 ' + url);
        }
        if (/Just a moment|cf-chl-|window\._cf_chl_opt/i.test(markup)) {
            throw new Error('哔哩轻小说要求浏览器验证 浏览器验证：' + url);
        }
        return markup;
    }

    absolute(value) {
        if (/^https?:\/\//i.test(value || '')) return value;
        if ((value || '').startsWith('//')) return 'https:' + value;
        if ((value || '').startsWith('/')) return this.base + value;
        return '';
    }

    sitePath(value) {
        const href = (value || '').trim();
        if (/[\\\s]/.test(href)) return '';
        if (href.startsWith('?')) return '/S6/' + href;
        const path = href.replace(/^(?:https?:)?\/\/www\.linovelib\.com(?=\/)/i, '');
        return /^\/(?!\/)/.test(path) ? path : '';
    }

    // Lazy images keep the real address in data-* attributes; src is a placeholder.
    firstImage(root) {
        for (const img of root.querySelectorAll('img')) {
            const attrs = img.attributes;
            const url = this.absolute(attrs['data-src'] || attrs['data-original'] || attrs.src);
            if (url && !/book-cover-no|sloading|loading\.(?:gif|png)/i.test(url)) return url;
        }
        return '';
    }

    // A pasted book address (or id:123) opens that book instead of searching.
    locate(value) {
        const url = value.match(/^https?:\/\/(?:[\w-]+\.)*(?:linovelib\.com|bilinovel\.(?:com|net))\/novel\/(\d{1,8})(?:\.html|\/catalog|\/vol_\d+\.html|\/\d+(?:_\d+)?\.html)?\/?(?:[?#].*)?$/i);
        if (url) return url[1];
        const short = value.match(/^(?:id:|#)(\d{1,8})$/i);
        return short ? short[1] : '';
    }

    async search(keyword, cursor) {
        const q = keyword.trim();
        if (!q) throw new Error('请输入书名、作者或哔哩轻小说网址');
        const direct = this.locate(q);
        if (direct) {
            if (cursor != null) throw new Error('网址定位只有一页');
            return {books: [await this.loadNovelInfo(direct)], nextCursor: null};
        }
        const state = cursor == null ? null : JSON.parse(cursor);
        if (state && (state.q !== q || !/^\/S6\//.test(state.u || ''))) throw new Error('无效搜索续页');
        const form = 'searchkey=' + this.percentEncode(q);
        const markup = state
            ? await this.fetch('GET', this.base + state.u, null, this.base + '/', {browser: true})
            : await this.fetch('POST', this.base + '/S6/', form, this.base + '/', {browser: true});
        const result = this.readSearchPage(q, markup);
        if (result?.requiresVerification) {
            throw new Error('哔哩轻小说搜索需要图片验证码，请在打开的网页中完成验证后返回重试。 浏览器验证：'
                + this.base + '/S6/?' + form);
        }
        if (!result) throw new Error('哔哩轻小说搜索结果结构已变化');
        return result;
    }

    // The browser has already submitted the verification form. Reuse the
    // loaded result so returning to search does not submit the keyword again.
    parseVerifiedSearch(keyword, url, markup) {
        const path = this.sitePath(url);
        if (!path || this.degraded(markup)) return null;
        const q = keyword.trim();
        const term = path.match(/[?&]searchkey=([^&#]*)/i);
        if (term && decodeURIComponent(term[1].replace(/\+/g, ' ')).trim() !== q) return null;
        const result = this.readSearchPage(q, markup);
        return result && !result.requiresVerification ? result : null;
    }

    readSearchPage(q, markup) {
        const doc = new HtmlDocument(markup);
        try {
            const title = doc.querySelector('title')?.text || '';
            const tips = doc.querySelector('.search-tips')?.text.replace(/\s+/g, ' ').trim() || '';
            const home = /^(?:哔哩轻小说|嗶哩輕小說)_/.test(title) &&
                doc.querySelector('form[action$="/S6/"]');
            if (home || /搜索验证|搜尋驗證/.test(title) ||
                doc.querySelector('input[name="search_challenge"], input[name="search_code"]') ||
                /为您推荐最新好看的小说|為您推薦最新好看的小說/.test(tips)) {
                return {requiresVerification: true};
            }
            const detail = this.parseNovelInfo(doc);
            if (detail) return {books: [detail], nextCursor: null};

            const search = doc.querySelector('.search-main');
            const noMatches = /(?:[沒没]有|未)(?:搜[索尋寻]?到|找到|查到)|(?:[沒没]有|[無无])(?:搜[索尋寻])?[結结]果/;
            const zeroMatches = /(?:^|\D)0\s*(?:[個个本部條条]|[結结]果)/;
            const isEmpty = text => noMatches.test(text) || zeroMatches.test(text);
            const empty = {books: [], nextCursor: null, notice: '没有找到相关小说。'};
            if (search && isEmpty(tips)) return empty;
            const list = search || doc;
            const cards = list.querySelectorAll('.search-result-list');
            const items = cards.length ? cards : list.querySelectorAll('.se-result-infos');
            const books = [], seen = new Set();
            // The titled link wins; cover and button links repeat the same id.
            const pick = links => {
                for (const a of links) {
                    const text = a.text.replace(/\s+/g, ' ').trim();
                    const match = this.sitePath(a.attributes.href)
                        .match(/^\/novel\/(\d{1,8})(?:\.html|\/catalog)(?:[?#].*)?$/);
                    if (match && text && !/^(查看目[錄录]|[書书]籍[詳详]情|加入[書书]架|立即[閱阅][讀读])$/.test(text)) {
                        return [a, match[1]];
                    }
                }
                return null;
            };
            for (const item of items) {
                const found = pick(item.querySelectorAll('.tit a')) || pick(item.querySelectorAll('a'));
                if (!found || seen.has(found[1])) continue;
                const link = found[0], bid = found[1];
                seen.add(bid);
                let author = '', status = '';
                for (const a of item.querySelectorAll('.bookinfo a')) {
                    if ((a.attributes.href || '').indexOf('/authorarticle/') >= 0) author = a.text.trim();
                }
                for (const span of item.querySelectorAll('.bookinfo span')) {
                    if (/^(连载|完结|完本|停更)/.test(span.text.trim())) status = span.text.trim();
                }
                const intro = item.querySelector('p');
                const cover = item.querySelector('.se-result-book');
                books.push({id: bid, title: link.text.replace(/\s+/g, ' ').trim(), author, status,
                    cover: this.firstImage(cover || item),
                    description: intro ? intro.text.trim() : '', url: this.bookUrl(bid)});
            }
            if (!books.length) {
                return search && !tips && isEmpty(search.text) ? empty : null;
            }
            let next = null;
            for (const a of doc.querySelectorAll('.search_d_pagesize a')) {
                if (!(a.classNames || []).some(name => name.indexOf('search_d_next') === 0)) continue;
                const path = this.sitePath((a.attributes.href || '').replace(/&amp;/g, '&'));
                if (/^\/S6\//.test(path)) next = JSON.stringify({q, u: path});
            }
            return {books, nextCursor: next,
                notice: '支持粘贴原书网址或 id:编号 直接打开。'};
        } finally { doc.dispose(); }
    }

    async loadNovelInfo(id) {
        if (!this.validId(id)) throw new Error('无效小说 ID');
        const markup = await this.fetch('GET', this.bookUrl(id));
        const doc = new HtmlDocument(markup);
        try {
            const book = this.parseNovelInfo(doc, id);
            if (!book) throw new Error('哔哩轻小说详情页未返回书籍信息');
            return book;
        } finally { doc.dispose(); }
    }

    parseNovelInfo(doc, id) {
        const meta = {};
        for (const tag of doc.querySelectorAll('meta')) {
            const key = tag.attributes.property || tag.attributes.name || '';
            if (key.indexOf('og:') === 0 || key === 'id' || key === 'update' || key === 'url') {
                meta[key] = (tag.attributes.content || '').trim();
            }
        }
        const bookId = id || meta.id;
        const title = meta['og:novel:book_name'];
        if (!title || !this.validId(bookId) || (meta.id && meta.id !== bookId)) return null;
        if (!id && this.sitePath(meta.url || meta['og:url']) !== '/novel/' + bookId + '.html') return null;
        const text = selector => doc.querySelector(selector)?.text.trim() || '';
        const legacyTags = meta['og:novel:tags'] || '';
        const tags = [...new Set(legacyTags.split(/\s+/).filter(Boolean))];
        const alternateTitle = text('.backupname .bkname-body').replace(/\s+/g, ' ');
        const facts = doc.querySelectorAll('.book-info .nums > span').map(node => node.text.trim());
        const sideWordCount = doc.querySelectorAll('.au-words > span')
            .find(node => /^全文字[数數]/.test(node.text.trim()))?.querySelector('i')?.text;
        const wordCount = (facts.find(value => /^字[数數][：:]/.test(value)) || sideWordCount || '')
            .trim().replace(/^字[数數][：:]\s*|字$/g, '').trim();
        const translator = (facts.find(value => /^[译譯]者[：:]/.test(value)) || '')
            .replace(/^[译譯]者[：:]\s*/, '');
        const illustrator = doc.querySelectorAll('.au-name a[href*="/illustratorarticle/"]')
            .map(node => node.text.replace(/\s*[（(]插[画畫][）)]\s*$/, '').trim()).filter(Boolean).join(' / ');
        const parts = [meta['og:description'] || ''];
        if (alternateTitle) parts.push('别名：' + alternateTitle);
        if (legacyTags) parts.push('标签：' + legacyTags);
        return {id: bookId, title, author: meta['og:novel:author'] || '',
            status: meta['og:novel:status'] || '', cover: meta['og:image'] || '',
            description: parts.filter(part => part.trim()).join('\n'),
            updated: meta.update ? meta.update.substring(0, 10) : '', url: this.bookUrl(bookId),
            metadata: {wordCount, tags, alternateTitle, translator, illustrator,
                category: text('.book-info .book-label a.label.rg'),
                imprint: text('.book-info .book-label a.label:not(.rg)')}};
    }

    // The catalog gives volume order and the number of rows expected in each
    // volume. Placeholder links there may have public addresses on the volume page.
    catalogVolumes(id, markup, chapterPath) {
        const doc = new HtmlDocument(markup);
        try {
            const list = doc.getElementById('volume-list');
            if (!list) throw new Error('哔哩轻小说目录结构已变化');
            const volumePath = new RegExp('^(?:https?://www\\.linovelib\\.com)?/novel/' + id + '/vol_(\\d{1,8})\\.html$');
            const volumes = [];
            for (const entry of list.children) {
                if (!(entry.classNames || []).includes('volume')) continue;
                const links = entry.querySelectorAll('ul.chapter-list a');
                if (!links.length) continue;
                const heading = entry.querySelector('h2 a');
                const volume = heading && (heading.attributes.href || '').match(volumePath);
                if (!volume) throw new Error('哔哩轻小说目录中的分卷地址不匹配');
                const kind = this.volumeKinds[entry.attributes['data-category']];
                const label = heading.text.replace(/\s+/g, ' ').trim() + (kind ? '（' + kind + '）' : '');
                const rows = [], seen = new Set();
                for (const link of links) {
                    const href = (link.attributes.href || '').trim();
                    const chapter = href.match(chapterPath);
                    const title = link.text.replace(/\s+/g, ' ').trim();
                    if (chapter) {
                        if (seen.has(chapter[1])) continue;
                        seen.add(chapter[1]);
                        rows.push({id: chapter[1], title});
                    } else {
                        rows.push({id: null, title: href === 'javascript:cid(0)' ? title : null});
                    }
                }
                volumes.push({id: volume[1], label, rows});
            }
            if (!volumes.length) throw new Error('目录未返回章节，不能标为完整');
            return volumes;
        } finally { doc.dispose(); }
    }

    validVolume(volume) {
        if (!volume || !this.validId(volume.id) || typeof volume.label !== 'string') return false;
        if (Array.isArray(volume.rows)) {
            return volume.rows.length > 0 && volume.rows.every(row => row && (row.id === null
                ? (row.title === null || typeof row.title === 'string')
                : (this.validId(row.id) && typeof row.title === 'string')));
        }
        // Older saved catalog cursors kept the known IDs and count only.
        return Array.isArray(volume.chapterIds) && volume.chapterIds.every(cid => this.validId(cid)) &&
            Number.isSafeInteger(volume.count) && volume.count > 0 && volume.count >= volume.chapterIds.length;
    }

    reconcileVolume(volume, chapters) {
        const positions = new Map(chapters.map((chapter, index) => [chapter.id, index]));
        if (!volume.rows) {
            const missing = chapters.length < volume.count || !volume.chapterIds.every(cid => positions.has(cid));
            return {chapters, missing};
        }
        if (chapters.length >= volume.rows.length && volume.rows.every(row =>
            row.id ? positions.has(row.id) : row.title != null)) return {chapters, missing: false};

        // Chapters named by both pages anchor the merge. Within each gap, fill
        // catalog placeholders only with matching volume titles in reading order.
        const merged = [];
        let offset = 0, missing = false;
        const flush = (end, rows) => {
            const candidates = chapters.slice(offset, end);
            const placeholders = rows.filter(row => row.id == null);
            if (!rows.length) {
                for (const chapter of candidates) merged.push(chapter);
            } else if (candidates.length === placeholders.length && placeholders.every((row, index) =>
                row.title && row.title === candidates[index].title)) {
                let index = 0;
                for (const row of rows) {
                    if (row.id == null) merged.push(candidates[index++]);
                    else if (row.title) merged.push(row);
                    else missing = true;
                }
            } else {
                missing = true;
                for (const chapter of candidates) merged.push(chapter);
                for (const row of rows) if (row.id && row.title) merged.push(row);
            }
            offset = end + 1;
        };
        let gap = [];
        for (const row of volume.rows) {
            const position = positions.get(row.id);
            if (position == null) {
                gap.push(row);
                continue;
            }
            if (position < offset) {
                const catalogOnly = volume.rows.filter(row => row.id && row.title && !positions.has(row.id));
                return {chapters: chapters.concat(catalogOnly), missing: true};
            }
            flush(position, gap);
            merged.push(chapters[position]);
            gap = [];
        }
        flush(chapters.length, gap);
        return {chapters: merged, missing};
    }

    // Return one volume per call. The remaining plan is retained in the cursor
    // so reads can continue after the runtime is reloaded.
    async loadCatalog(id, cursor) {
        if (!this.validId(id)) throw new Error('无效目录请求');
        const chapterPath = new RegExp('^(?:https?://www\\.linovelib\\.com)?/novel/' + id + '/(\\d{1,8})\\.html$');
        const retry = this.retryBudget();
        let volumes, missing = false;
        if (cursor == null) {
            const markup = await this.fetch('GET', this.catalogUrl(id), null, this.bookUrl(id), {retry});
            volumes = this.catalogVolumes(id, markup, chapterPath);
        } else {
            const state = JSON.parse(cursor);
            if (!state || state.id !== id || !Array.isArray(state.volumes) || !state.volumes.length ||
                (state.missing != null && typeof state.missing !== 'boolean') ||
                !state.volumes.every(volume => this.validVolume(volume))) {
                throw new Error('无效目录续页');
            }
            volumes = state.volumes;
            missing = state.missing === true;
        }

        const [volume, ...remaining] = volumes;
        const url = this.base + '/novel/' + id + '/vol_' + volume.id + '.html';
        const markup = await this.fetch('GET', url, null, this.catalogUrl(id), {retry});
        const doc = new HtmlDocument(markup);
        const chapters = [], seen = new Set();
        try {
            const canonical = doc.querySelector('meta[name="url"]');
            if (!canonical || this.absolute(canonical.attributes.content) !== url) {
                throw new Error('哔哩轻小说分卷页面身份不匹配 ' + url);
            }
            for (const link of doc.querySelectorAll('.book-new-chapter a')) {
                const match = (link.attributes.href || '').match(chapterPath);
                const title = link.text.replace(/\s+/g, ' ').trim();
                if (!match || !title || seen.has(match[1])) continue;
                const cid = match[1];
                seen.add(cid);
                chapters.push({id: cid, title});
            }
        } finally { doc.dispose(); }
        const reconciled = this.reconcileVolume(volume, chapters);
        missing = missing || reconciled.missing;
        return {chapters: reconciled.chapters.map(chapter => ({id: chapter.id, title: chapter.title,
                volume: volume.label, url: this.chapterUrl(id, chapter.id, 1)})),
            complete: !remaining.length && !missing,
            nextCursor: remaining.length ? JSON.stringify({id, volumes: remaining, missing}) : null,
            notice: missing ? '哔哩轻小说目录部分章节未取得，可刷新目录重试' : undefined};
    }

    readerError(url) {
        return new Error('NOVEL_SOURCE_RULES_CHANGED 哔哩轻小说段落还原规则无法确认，请更新小说源 ' + url);
    }

    readerVersion(doc, url) {
        let version;
        const scripts = doc.querySelectorAll('script[src]').map(script => script.attributes.src || '');
        for (const [i, src] of scripts.entries()) {
            // The new template names the reader independently of its embedded
            // version. Only accept a local JS filename in the reader slot.
            if (scripts[i - 1] === '/scripts/json2.js' && scripts[i + 1] === '/scripts/GB_BIG5.js' &&
                !src.includes('chapterlog.js')) {
                if (version || !/^\/scripts\/[a-zA-Z0-9_-]{1,64}\.js$/.test(src)) throw this.readerError(url);
                version = src;
                continue;
            }
            if (!/(?:^|\/)scripts\/chapterlog\.js(?=[?#]|$)/.test(src)) continue;
            const reference = src.match(/^(?:(?:https?:)?\/\/www\.linovelib\.com)?\/scripts\/chapterlog\.js\?([^#]+)$/);
            const values = reference ? reference[1].split('&').filter(part => part.startsWith('v=')) : [];
            const current = values.length === 1 && values[0].slice(2);
            if (!current || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(current) || (version && version !== current)) {
                throw this.readerError(url);
            }
            version = current;
        }
        return version;
    }

    async readerRule(version, url, retry) {
        // Keep the first audited version available for pages served from old caches.
        if (version === 'ab-4f0c72ac850f7efe436249ae') return [689, 149];
        const unversioned = version.startsWith('/');
        const cached = this._readerRules.get(version);
        if (cached && cached.expires > Date.now()) return cached.rule;
        let request = this._readerRequests.get(version);
        if (!request) {
            const path = this.base + (unversioned ? version : '/scripts/chapterlog.js?v=' + version);
            request = this.fetch('GET', path, null, url, {retry}).then(script => {
                try {
                    const rule = LinovelibReaderRule.parse(script, unversioned ? null : version);
                    if (this._readerRules.size >= 32) this._readerRules.delete(this._readerRules.keys().next().value);
                    this._readerRules.set(version, {rule, expires: unversioned ? Date.now() + 300000 : Infinity});
                    return rule;
                } catch (_) {
                    throw this.readerError(url);
                }
            }, error => {
                if (/^HTTP 404\b/.test(error?.message || String(error))) throw this.readerError(url);
                throw error;
            }).finally(() => this._readerRequests.delete(version));
            this._readerRequests.set(version, request);
        }
        return request;
    }

    // Restore only the paragraph slots. Other nodes keep their places.
    async readingOrder(content, version, cid, url, retry) {
        const units = [];
        for (const node of content.nodes) {
            if (node.type === 'text') units.push({text: node.text});
            else if (node.type === 'element') units.push({element: node.toElement()});
        }
        // The script counts a paragraph when its markup has more than whitespace;
        // the browser serializes U+00A0 as an entity.
        const filled = unit => unit.element && unit.element.localName === 'p' &&
            unit.element.innerHTML.replace(/\u00a0/g, '&nbsp;').replace(/\s+/g, '');
        const slots = units.filter(filled);
        if (!version && slots.length > 20) throw this.readerError(url);
        const rule = version ? await this.readerRule(version, url, retry) : null;
        if (slots.length <= 20) return units;
        let seed = Number(cid) * rule[0] + rule[1];
        if (!Number.isSafeInteger(seed * 9302 + 49397)) throw this.readerError(url);
        const tail = slots.map((_, i) => i).slice(20);
        for (let i = tail.length - 1; i > 0; i--) {
            seed = (seed * 9302 + 49397) % 233280;
            const j = Math.floor(seed / 233280 * (i + 1));
            [tail[i], tail[j]] = [tail[j], tail[i]];
        }
        // The story's paragraph k was sent in slot perm[k] of the page.
        const elements = [];
        slots.forEach((unit, k) => { elements[k < 20 ? k : tail[k - 20]] = unit.element; });
        let k = 0;
        return units.map(unit => (unit === slots[k] ? {element: elements[k++]} : unit));
    }

    // Read inert markup only. Ruby annotations stay out of the text; the ad
    // block and the "show more images" hint are not story content.
    collect(units, cid, page, out) {
        const skipped = ['rt', 'rp', 'script', 'style', 'noscript', 'ins'];
        const splitting = /^(p|div|center|h[1-6]|li|tr|td|th|blockquote|table|ul|ol|hr|section|article)$/;
        let text = '';
        const flush = () => {
            let value = text.replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
                // A shortened page ends mid-sentence with the site's own notice.
                .replace(/…*[（(]\s*(?:內容加載失敗|内容加载失败)[^）)]*[）)]\s*$/, '')
                .replace(/\s+/g, ' ').trim();
            text = '';
            while (value) {
                let end = Math.min(value.length, 8192);
                if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--;
                out.blocks.push({id: cid + ':' + page + ':' + out.blocks.length, type: 'text',
                    text: value.substring(0, end)});
                value = value.substring(end);
            }
        };
        const walk = element => {
            const name = element.localName;
            if (skipped.includes(name)) return;
            if (name === 'div' && (element.classNames || []).includes('dag')) return;
            if (name === 'center' && element.id === 'show-more-images') return;
            if (name === 'br') { flush(); return; }
            if (name === 'img') {
                flush();
                const attrs = element.attributes;
                const url = this.absolute(attrs['data-src'] || attrs['data-original'] || attrs.src);
                if (url && !/book-cover-no|sloading|loading\.(?:gif|png)/i.test(url)) {
                    out.blocks.push({id: cid + ':' + page + ':' + out.blocks.length, type: 'image', url});
                } else out.missing = true;
                return;
            }
            const block = splitting.test(name);
            if (block) flush();
            for (const node of element.nodes) {
                if (node.type === 'text') text += node.text;
                else if (node.type === 'element') walk(node.toElement());
            }
            if (block) flush();
            if (out.blocks.length > 40000) throw new Error('章节内容过多');
        };
        for (const unit of units) {
            if (unit.element) walk(unit.element);
            else text += unit.text;
        }
        flush();
        if (out.blocks.length > 40000) throw new Error('章节内容过多');
    }

    pagerPath(href, id) {
        const path = (href || '').trim().split(/[?#]/, 1)[0];
        if (!path || /[\\\s]/.test(path)) return '';
        // Old pages also link to this hostname with HTTP. Follow the path over HTTPS.
        const ownUrl = path.match(/^(?:https?:)?\/\/www\.linovelib\.com(?::443)?(\/.*)$/i);
        if (!ownUrl && /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(path)) return '';
        const rooted = ownUrl ? ownUrl[1] : path.startsWith('/') ? path : '/novel/' + id + '/' + path;
        const parts = [];
        for (const part of rooted.substring(1).split('/')) {
            if (part === '..') parts.pop();
            else if (part !== '.') parts.push(part);
        }
        return '/' + parts.join('/');
    }

    chapterPager(doc, id, cid, page, previousTotal) {
        const heading = doc.querySelector('#mlfy_main_text h1');
        const counter = heading && heading.text.match(/[（(]\s*(\d+)\s*\/\s*(\d+)\s*[）)]\s*$/);
        const total = counter ? Number(counter[2]) : previousTotal;
        const chapterPath = new RegExp('^/novel/' + id + '/(\\d{1,8})(?:_(\\d+))?\\.html$');
        let sequential = false, terminal = false, unrecognized = false;
        for (const link of doc.querySelectorAll('.mlfy_page a')) {
            const label = link.text.trim();
            if (!/^(?:下一[页頁]|返回[书書][页頁])$/.test(label)) continue;
            const path = this.pagerPath(link.attributes.href, id);
            const chapter = path.match(chapterPath);
            const targetPage = chapter && Number(chapter[2] || 1);
            if (label.startsWith('下一') && chapter && chapter[1] === cid && targetPage === page + 1 && page < 500) {
                sequential = true;
            } else if (path === '/novel/' + id + '.html' ||
                (label.startsWith('下一') && chapter && chapter[1] !== cid && targetPage === 1)) {
                terminal = true;
            } else {
                unrecognized = true;
            }
        }
        const missing = unrecognized || (sequential && terminal) ||
            (counter && (Number(counter[1]) !== page || !Number.isSafeInteger(total) || total < page ||
                (previousTotal != null && previousTotal !== total))) ||
            (total != null && sequential !== (page < total)) ||
            (!sequential && !terminal && total == null);
        return {next: !missing && sequential, missing: !!missing, total};
    }

    // An old cursor can already have crossed a gap. Restart it at page one.
    async loadChapter(id, cid, cursor) {
        if (!this.validId(id) || !this.validId(cid)) throw new Error('无效章节地址');
        const state = cursor == null ? {id, cid, page: 1} : JSON.parse(cursor);
        if (!state || state.id !== id || state.cid !== cid || !Number.isSafeInteger(state.page) ||
            state.page < (cursor == null ? 1 : 2) || state.page > 500) throw new Error('无效正文续页');
        if (cursor != null && state.revision !== this.chapterRevision) {
            throw new Error('NOVEL_CURSOR_EXPIRED 哔哩轻小说正文续页已失效，请从本章首页重新读取');
        }
        if (state.total != null && (!Number.isSafeInteger(state.total) || state.total < state.page)) {
            throw new Error('无效正文续页');
        }
        const page = state.page, url = this.chapterUrl(id, cid, page);
        const options = {partial: true, retry: this.retryBudget()};
        let markup = await this.fetch('GET', url, null, this.catalogUrl(id), options);
        // The shortened variant is not worth keeping while a fresh request may
        // still return the whole page.
        if (this.degraded(markup)) {
            try {
                markup = await this.fetch('GET', url, null, this.catalogUrl(id), options);
            } catch (error) {
                // Keep readable text if the retry hits a server error.
                if (!/^HTTP 5\d{2}\b/.test((error && error.message) || String(error))) throw error;
            }
        }
        const shortened = this.degraded(markup);
        const params = markup.match(/ReadParams=\{[^}]*\}/);
        const field = name => {
            const match = params && params[0].match(new RegExp('\\b' + name + ":'([^']*)'"));
            return match ? match[1] : '';
        };
        if (!params || field('articleid') !== id || field('chapterid') !== cid || field('page') !== String(page)) {
            throw new Error('哔哩轻小说章节身份不匹配 ' + url);
        }
        const doc = new HtmlDocument(markup);
        const out = {blocks: [], missing: false};
        let pager;
        try {
            const content = doc.getElementById('TextContent');
            if (!content) throw new Error('哔哩轻小说正文结构已变化');
            const note = content.querySelector('center.center-note');
            if (note && /[沒没]有可[閱阅][讀读]的章[節节]/.test(note.text)) {
                throw new Error('哔哩轻小说未提供本章正文，可能尚未公开或需要访问权限');
            }
            const version = this.readerVersion(doc, url);
            const units = await this.readingOrder(content, version, cid, url, options.retry);
            this.collect(units, cid, page, out);
            pager = this.chapterPager(doc, id, cid, page, state.total);
        } finally { doc.dispose(); }
        if (!out.blocks.length) throw new Error('章节没有可读正文，可能已被站点下架或未公开');
        const next = pager.next ? JSON.stringify({id, cid, page: page + 1, revision: this.chapterRevision, total: pager.total}) : null;
        const missing = out.missing || shortened || pager.missing;
        return {schemaVersion: 1, blocks: out.blocks, nextCursor: next,
            complete: next == null && !missing, hasMissingContent: missing,
            notice: shortened ? '站点未返回完整正文，可重试或结束保留'
                : pager.missing ? '无法确认正文续页，可重试或结束保留'
                    : out.missing ? '部分插图地址未取得，可重试或结束保留' : ''};
    }

    // The public list offers previews. The corresponding review threads require login.
    async loadComments(id, cursor) {
        if (!this.validId(id)) throw new Error('无效小说地址');
        const scope = 'reviews:' + id, path = '/reviews_' + id + '_';
        const state = cursor == null ? {scope, page: 1} : JSON.parse(cursor);
        if (!state || state.scope !== scope || !Number.isSafeInteger(state.page) ||
            state.page < (cursor == null ? 1 : 2) || state.page > 10000) throw new Error('无效书评续页');
        const {page} = state;
        const doc = new HtmlDocument(await this.fetch('GET', this.base + path + page + '.html', null, this.bookUrl(id)));
        try {
            const list = doc.querySelector('#JthreadList.forums-list');
            const links = doc.querySelectorAll('.crumb a');
            const pager = doc.querySelector('#pagelink');
            const stats = pager?.querySelector('#pagestats')?.text.trim().match(/^(\d{1,5})\s*\/\s*(\d{1,8})$/);
            const first = this.sitePath(pager?.querySelector('a.first')?.attributes.href);
            if (!list || !doc.querySelector('h1.forums-h3') ||
                !links.some(link => this.sitePath(link.attributes.href) === '/novel/' + id + '.html') ||
                first !== path + '1.html' || !stats || Number(stats[1]) !== page || Number(stats[2]) < 1) {
                throw new Error('哔哩轻小说书评页面身份不匹配或结构已变化');
            }
            const rows = list.children, last = Number(stats[2]);
            const next = pager.querySelector('a.next');
            if (rows.length > 100 || (!rows.length && page <= last && !(page === 1 && last === 1)) ||
                (rows.length && page > last) ||
                (page < last && this.sitePath(next?.attributes.href) !== path + (page + 1) + '.html') ||
                (page >= last && next)) throw new Error('哔哩轻小说书评分页结构已变化');
            const seen = new Set();
            const comments = rows.map(row => {
                const preview = row.querySelector('.for-rp-con .dec a');
                const match = this.sitePath(preview?.attributes.href).match(/^\/reviewshow_(\d{1,12})_1\.html$/);
                const content = preview ? this.reviewText(preview).trim() : '';
                if (!match || !content || seen.has(match[1])) throw new Error('哔哩轻小说书评条目结构已变化');
                seen.add(match[1]);
                const counts = row.querySelector('.for-comment')?.text.trim().match(/^\d+\s*\/\s*(\d{1,10})$/);
                const replyCount = counts ? Number(counts[1]) : 0;
                return {id: match[1], content,
                    author: row.querySelector('.for-rp-con .name')?.text.trim() || '',
                    time: row.querySelector('.for-rp-con .date')?.text.trim() || '',
                    avatar: this.absolute(row.querySelector('.user-head img')?.attributes.src),
                    replyCount: replyCount <= 1000000000 ? replyCount : 0};
            });
            if (page === 10000 && page < last) throw new Error('哔哩轻小说书评超过可读取页数');
            return {comments, nextCursor: page < last ? JSON.stringify({scope, page: page + 1}) : null};
        } finally { doc.dispose(); }
    }

    reviewText(element) {
        const tag = element.localName;
        if (tag === 'br') return '\n';
        if (tag === 'script' || tag === 'style') return '';
        let value = '';
        for (const node of element.nodes) {
            if (node.type === 'text') value += node.text;
            else if (node.type === 'element') value += this.reviewText(node.toElement());
        }
        return value;
    }

    parseRank(doc) {
        const books = [], seen = new Set();
        for (const item of doc.querySelectorAll('.rank_d_list')) {
            const name = item.querySelector('.rank_d_b_name a') || item.querySelector('a[href^="/novel/"]');
            const match = name && (name.attributes.href || '').match(/^\/novel\/(\d{1,8})\.html$/);
            const title = name ? (name.attributes.title || name.text).replace(/\s+/g, ' ').trim() : '';
            if (!match || !title || seen.has(match[1])) continue;
            seen.add(match[1]);
            let author = '', status = '';
            for (const a of item.querySelectorAll('.rank_d_b_cate a')) {
                const value = a.text.trim();
                if ((a.attributes.href || '').indexOf('/authorarticle/') >= 0) author = value;
                else if (/^(连载|完结|完本|停更)/.test(value)) status = value;
            }
            const intro = item.querySelector('.rank_d_b_info'), time = item.querySelector('.rank_d_b_time');
            books.push({id: match[1], title, author, status, cover: this.firstImage(item),
                description: intro ? intro.text.replace(/\s+/g, ' ').trim() : '',
                updated: time ? time.text.trim() : '', url: this.bookUrl(match[1])});
        }
        return books;
    }

    parseMobileList(doc) {
        const books = [], seen = new Set();
        for (const item of doc.querySelectorAll('li.book-li')) {
            let match = null;
            for (const a of item.querySelectorAll('a')) {
                match = (a.attributes.href || '').match(/^\/novel\/(\d{1,8})\.html$/);
                if (match) break;
            }
            const heading = item.querySelector('.book-title');
            const title = heading ? heading.text.replace(/\s+/g, ' ').trim() : '';
            if (!match || !title || seen.has(match[1])) continue;
            seen.add(match[1]);
            let author = '', status = '';
            for (const node of item.querySelectorAll('.book-author, .tag-small.red')) {
                const value = node.text.replace(/\s+/g, ' ').trim();
                // The author label starts with the icon title "作者".
                if ((node.classNames || []).includes('book-author')) author = value.replace(/^作者\s*/, '');
                else status = value;
            }
            const intro = item.querySelector('.book-desc');
            books.push({id: match[1], title, author, status, cover: this.firstImage(item),
                description: intro ? intro.text.replace(/\s+/g, ' ').trim() : '',
                url: this.bookUrl(match[1])});
        }
        return books;
    }

    async discover(kind, cursor) {
        let page = 1, lastIds = '';
        if (cursor != null) {
            const state = JSON.parse(cursor);
            if (!state || state.scope !== kind || !Number.isSafeInteger(state.page) || state.page < 2 || state.page > 10000) {
                throw new Error('无效列表续页');
            }
            page = state.page;
            lastIds = state.lastIds;
        }
        const rank = this.ranks[kind], slug = kind.startsWith('category:') ? kind.substring(9) : '';
        const completed = slug === 'completed';
        let heading, markup;
        if (completed) {
            heading = '全本小说 - 月点击榜';
            markup = await this.fetch('GET', this.base + '/topfull/allvisit/' + page + '.html');
        } else if (rank) {
            heading = rank[1];
            markup = await this.fetch('GET', this.base + '/top/' + rank[0] + '/' + page + '.html');
        } else if (this.imprints[slug]) {
            heading = this.imprints[slug];
            markup = await this.fetch('GET', this.mobile + '/wenku/' + slug + '/' + page + '.html');
        } else throw new Error('未知小说栏目');
        const doc = new HtmlDocument(markup);
        try {
            const title = doc.querySelector('title');
            if (!title || !title.text.includes(heading)) throw new Error('哔哩轻小说列表页面身份不匹配');
            if (completed) {
                const list = doc.querySelector('.rankpage_box');
                const banner = doc.querySelector('.rank_i_title_name .active');
                if (!list?.querySelector('.rank_d_pagesize') || banner?.text.trim() !== heading ||
                    (page > 1 && list.querySelector('.rank_d_b_num'))) {
                    throw new Error('哔哩轻小说完本榜页面身份不匹配或结构已变化');
                }
                const books = this.parseRank(list);
                if (books.length !== list.querySelectorAll('.rank_d_list').length ||
                    books.some(book => !/^(?:完结|完本)$/.test(book.status))) {
                    throw new Error('哔哩轻小说完本榜条目结构已变化');
                }
                const ids = books.map(book => book.id).join(',');
                if (ids && ids === lastIds) throw new Error('哔哩轻小说全本榜返回了上一页，请重试');
                if (books.length && page === 10000) throw new Error('哔哩轻小说全本榜超过可读取页数');
                return {books, nextCursor: books.length ? JSON.stringify({scope: kind, page: page + 1, lastIds: ids}) : null};
            }
            // Past the last page the site renders an empty list; that ends the walk.
            const books = rank ? this.parseRank(doc) : this.parseMobileList(doc);
            return {books, nextCursor: books.length ? JSON.stringify({scope: kind, page: page + 1}) : null};
        } finally { doc.dispose(); }
    }

    categories() {
        return [{id: 'completed', title: '全本小说'},
            ...Object.entries(this.imprints).map(([id, title]) => ({id, title}))];
    }

    // Inline illustrations on the image host require the site as referer.
    imageHeaders(url) {
        const site = /linovelib\.com|readpai\.com/i.test(url) ? this.base : this.mobile;
        return {Accept: 'image/*', Referer: site + '/'};
    }
}


// The site supplies the rule as an obfuscated script. Decode its data and verify
// the token shapes of the decoder and the reader. Do not run the downloaded JS.
class LinovelibReaderRule {
    static identifier = '_0x[0-9a-fA-F]+';
    static wrapper = 'rp_[A-Za-z0-9_]+';
    static number = '0x[0-9a-fA-F]+|[0-9]+';
    static quoted = String.raw`'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"`;
    static decoderShape = '2e5ad10d67a5ba1325646ed02c85682ab3d32a9c34db92c242757d4cba8c6f2b';
    static readerShape = '0379d2b106bd0b47e95c9ad40dda77e95f0724183851928facab6edfe602bb6b';

    static arithmetic(expression) {
        const tokens = expression.match(/0x[0-9a-fA-F]+|[0-9]+|\S/g) || [];
        if (!tokens.length || tokens.length > 600 || /\+\+|--|\*\*|\/\//.test(expression)) {
            throw new Error('unsupported arithmetic');
        }
        let index = 0;
        const operand = () => {
            const token = tokens[index++];
            if (token === '+') return operand();
            if (token === '-') return -operand();
            if (token === '(') {
                const value = calculate();
                if (tokens[index++] !== ')') throw new Error('unclosed number expression');
                return value;
            }
            if (!/^(?:0x[0-9a-fA-F]+|[0-9]+)$/.test(token) || /^0\d/.test(token)) {
                throw new Error('unexpected number expression');
            }
            return Number(token);
        };
        const precedence = {'+': 1, '-': 1, '*': 2, '/': 2};
        const calculate = (level = 0) => {
            let value = operand(), op = tokens[index];
            while ((precedence[op] || 0) > level) {
                index++;
                const right = calculate(precedence[op]);
                if (op === '+') value += right;
                else if (op === '-') value -= right;
                else if (op === '*') value *= right;
                else value /= right;
                op = tokens[index];
            }
            return value;
        };
        const result = calculate();
        if (index !== tokens.length || !Number.isFinite(result)) throw new Error('invalid arithmetic');
        return result;
    }

    static integer(expression) {
        const number = this.arithmetic(expression);
        if (!Number.isSafeInteger(number)) throw new Error('invalid integer');
        return number;
    }

    static foldNumbers(code) {
        const literal = new RegExp('(' + this.quoted + ')', 'g');
        const parenthesized = /\(([^()]*\b0x[0-9a-fA-F]+[^()]*)\)/g;
        const bare = /(?<![\w])(-?0x[0-9a-fA-F]+(?:\s*[+*-]\s*-?0x[0-9a-fA-F]+)*)/g;
        const fold = (match, expression, grouped) => {
            if (!/^(?:0x[0-9a-fA-F]+|[0-9+*()\s-])+$/.test(expression)) return match;
            const value = String(this.integer(expression));
            return grouped ? '(' + value + ')' : value;
        };
        for (let round = 0; round < 16; round++) {
            const next = code.split(literal).map((piece, i) => i % 2 ? piece : piece
                .replace(parenthesized, (match, expr) => fold(match, expr, true))
                .replace(bare, (match, expr) => fold(match, expr, false))).join('');
            if (code === next) return code;
            code = next;
        }
        throw new Error('too much numeric nesting');
    }

    static fingerprint(code) {
        const pattern = new RegExp(this.quoted + String.raw`|/\\s\+/g|` + this.number +
            String.raw`|[A-Za-z_$][A-Za-z0-9_$]*|===|!==|>>>|>>|\+\+|--|&&|\|\||\S`, 'g');
        const privateName = new RegExp('^(?:' + this.identifier + '|' + this.wrapper + ')$');
        const names = new Map(), escapes = {n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0'};
        const canonical = (code.match(pattern) || []).map(token => {
            if (token[0] === '"' || token[0] === "'") {
                return JSON.stringify(token.slice(1, -1).replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[\s\S])/g,
                    (_, raw) => /^[xu]/.test(raw) ? String.fromCharCode(parseInt(raw.slice(1), 16)) : escapes[raw] ?? raw));
            }
            if (!privateName.test(token)) return token;
            if (!names.has(token)) names.set(token, names.size);
            return '@' + names.get(token);
        }).join(' ');
        const bytes = new Uint8Array(Convert.sha256(Convert.encodeUtf8(canonical)));
        return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    }

    static strings(table, alphabet) {
        const standard = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
        if (alphabet.length !== standard.length || new Set(alphabet).size !== standard.length ||
            !alphabet.endsWith('=') || Array.from(alphabet).some(char => !standard.includes(char))) {
            throw new Error('unknown string alphabet');
        }
        const entries = table.split(',');
        if (entries.length > 128) throw new Error('unknown string table');
        return entries.map(entry => {
            const b64 = entry.slice(1, -1).replace(/./g, char => standard[alphabet.indexOf(char)]);
            return Convert.decodeUtf8(Convert.decodeBase64(b64 + '='.repeat((4 - b64.length % 4) % 4)));
        });
    }

    static parse(source, version) {
        const begin = '/* JIEQI_READER_RULES_BEGIN */', end = '/* JIEQI_READER_RULES_END */';
        const start = source.indexOf(begin), stop = source.indexOf(end);
        if (source.length > 65536 || start < 0 || stop <= start ||
            source.lastIndexOf(begin) !== start || source.lastIndexOf(end) !== stop) {
            throw new Error('missing or oversized reader block');
        }
        const envelope = source.slice(start + begin.length, stop).match(
            /^\s*\/\* chapterlog: ([A-Za-z0-9][A-Za-z0-9._-]{0,63}) \*\/\s*;\(function\(\)\{([\s\S]*)\}\)\(\);\s*$/);
        if (!envelope || (version !== null && envelope[1] !== version)) throw new Error('reader version mismatch');
        const block = envelope[2], n = this.identifier, w = this.wrapper;
        const decoder = block.match(new RegExp(String.raw`function (?<name>${w})\((?<a>${n}),(?<b>${n})\)\{` +
            String.raw`var ${n}=(?<table>${w})\(\);return \k<name>=function\((?<index>${n}),${n}\)\{` +
            String.raw`\k<index>=\k<index>-\((?<offset>[^()]*)\);`));
        const table = block.match(new RegExp(String.raw`function (?<name>${w})\(\)\{var (?<array>${n})=\[` +
            String.raw`(?<strings>'[A-Za-z0-9+/=]+'(?:,'[A-Za-z0-9+/=]+')*)\];` +
            String.raw`\k<name>=function\(\)\{return \k<array>;\};return \k<name>\(\);\}`));
        const rotation = block.match(new RegExp(
            String.raw`\(function\((?<factory>${n}),(?<wanted>${n})\)\{` +
            String.raw`var (?<lookup>${n})=(?<decoder>${w}),(?<array>${n})=\k<factory>\(\);` +
            String.raw`while\(!!\[\]\)\{try\{var (?<sum>${n})=(?<expression>[^;]+);` +
            String.raw`if\(\k<sum>===\k<wanted>\)break;else \k<array>\['push'\]\(\k<array>\['shift'\]\(\)\);\}` +
            String.raw`catch\(${n}\)\{\k<array>\['push'\]\(\k<array>\['shift'\]\(\)\);\}\}\}` +
            String.raw`\((?<table>${w}),(?<target>[^,]+)\),\s*(?=\(function\(\)\{)`));
        if (!decoder || !table || !rotation || decoder.groups.table !== table.groups.name ||
            rotation.groups.decoder !== decoder.groups.name || rotation.groups.table !== table.groups.name) {
            throw new Error('unknown reader wrapper');
        }
        const {name, a, b, offset} = decoder.groups;
        const afterDecoder = decoder.index + decoder[0].length;
        const tail = '},' + name + '(' + a + ',' + b + ');}';
        const decoderTail = block.indexOf(tail, afterDecoder);
        const readerStart = rotation.index + rotation[0].length;
        const readerTail = block.indexOf('}()));', readerStart);
        if (decoderTail < 0 || readerTail < 0) throw new Error('incomplete reader wrapper');
        const decoderStop = decoderTail + tail.length, readerStop = readerTail + '}()));'.length;
        const spans = [[decoder.index, decoderStop], [table.index, table.index + table[0].length],
            [rotation.index, readerStop]].sort((left, right) => left[0] - right[0]);
        let last = 0;
        for (const [from, to] of spans) {
            if (from < last || block.slice(last, from).trim()) throw new Error('extra code in reader wrapper');
            last = to;
        }
        if (block.slice(last).trim()) throw new Error('extra code in reader wrapper');
        const decoderCode = decoder[0].slice(0, -offset.length - 2) + 'OFFSET);' + block.slice(afterDecoder, decoderStop);
        const alphabet = decoderCode.match(/'([A-Za-z0-9+/=]{65})'/);
        if (!alphabet) throw new Error('missing string alphabet');
        const strings = this.strings(table.groups.strings, alphabet[1]);
        const properties = new Map();
        if (/[\r\n]/.test(decoderCode)) throw new Error('unexpected decoder line break');
        const normalizedDecoder = decoderCode.replace(alphabet[0], "'ALPHABET'").replace(
            new RegExp(name + String.raw`\['([A-Za-z]{6})'\]`, 'g'), (_, key) => {
                if (!properties.has(key)) properties.set(key, properties.size);
                return name + "['private" + properties.get(key) + "']";
            });
        if (this.fingerprint(this.foldNumbers(normalizedDecoder)) !== this.decoderShape) {
            throw new Error('unsupported string decoder');
        }

        const tableOffset = this.integer(offset);
        const {lookup, expression, target} = rotation.groups;
        const lookupCall = new RegExp(String.raw`parseInt\(${lookup}\((${this.number})\)\)`, 'g');
        const positions = Array.from(expression.matchAll(lookupCall), match => Number(match[1]) - tableOffset);
        const wanted = this.integer(target), shifts = [];
        if (!positions.length || positions.some(index => index < 0 || index >= strings.length)) {
            throw new Error('invalid rotation expression');
        }
        for (let shift = 0; shift < strings.length; shift++) {
            const values = positions.map(index => strings[(index + shift) % strings.length].match(/^\s*([+-]?\d+)/));
            if (!values.every(Boolean)) continue;
            let i = 0;
            const resolved = expression.replace(lookupCall, () => '(' + Number(values[i++][1]) + ')');
            if (this.arithmetic(resolved) === wanted) shifts.push(shift);
        }
        if (shifts.length !== 1) throw new Error('ambiguous string table rotation');

        let reader = block.slice(readerStart, readerStop);
        if (/[\r\n]/.test(reader)) throw new Error('unexpected reader line break');
        const aliases = new Set([name]);
        const assignments = Array.from(reader.matchAll(new RegExp(String.raw`\b(${n})=(${n}|${w})(?=[,;])`, 'g')));
        let previousSize;
        do {
            previousSize = aliases.size;
            for (const [, key, other] of assignments) if (aliases.has(other)) aliases.add(key);
        } while (previousSize !== aliases.size);
        const calls = new RegExp(String.raw`\b(?:${Array.from(aliases).join('|')})\((${this.number})\)`, 'g');
        reader = this.foldNumbers(reader.replace(calls, (_, index) => {
            const position = Number(index) - tableOffset;
            if (position < 0 || position >= strings.length) throw new Error('invalid reader string index');
            return JSON.stringify(strings[(position + shifts[0]) % strings.length]);
        }));
        const seed = new RegExp(String.raw`(Number\(${n}\)\*)\((0|[1-9]\d*)\)\+\((0|[1-9]\d*)\)(?=,${n}=\[\];)`);
        const parameters = reader.match(seed);
        if (!parameters || this.fingerprint(reader.replace(seed, '$1(@)+(@)')) !== this.readerShape) {
            throw new Error('unsupported reader structure');
        }
        const rule = parameters.slice(2).map(Number);
        if (!rule.every(Number.isSafeInteger)) throw new Error('invalid chapter seed');
        return rule;
    }
}
