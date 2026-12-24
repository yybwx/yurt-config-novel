class QianqianNovelSource extends NovelSource {
    name = '千千小说网';
    key = 'qianqian';
    version = '1.0.2';
    url = 'https://raw.githubusercontent.com/yybwx/yurt-config-novel/main/qianqian.js';
    capabilities = ['discover', 'categories', 'bookMetadata'];
    base = 'https://www.77xsw.cc';
    categoriesById = {'1': '玄幻小说', '2': '修真小说', '3': '都市小说', '4': '历史小说',
        '5': '网游小说', '6': '科幻小说', '7': '恐怖小说', '8': '其他小说'};

    validId(id) { return typeof id === 'string' && /^[0-9]{1,9}$/.test(id); }

    bookUrl(id) { return this.base + '/article/' + id + '/'; }

    percentEncode(value) {
        return Array.from(new Uint8Array(Convert.encodeUtf8(value)))
            .map(b => '%' + b.toString(16).padStart(2, '0').toUpperCase()).join('');
    }

    async html(url) {
        const response = await Network.fetchBytes('GET', url,
            {Referer: this.base + '/', Accept: 'text/html', 'http_client': 'dart:io'}, null);
        if (response.status !== 200) throw new Error('HTTP ' + response.status + '：千千小说网请求失败 ' + url);
        return Convert.decodeUtf8(response.body);
    }

    // Search is a form POST; result rows mix title links with a repeated
    // reading button, so books are deduped by id.
    async search(keyword, cursor) {
        if (cursor != null) throw new Error('千千小说网搜索结果只有一页');
        const q = keyword.trim();
        if (!q) throw new Error('请输入搜索关键词');
        const response = await Network.fetchBytes('POST', this.base + '/search.html',
            {Referer: this.base + '/', Accept: 'text/html',
                'Content-Type': 'application/x-www-form-urlencoded', 'http_client': 'dart:io'},
            Convert.encodeUtf8('s=' + this.percentEncode(q)));
        if (response.status !== 200) throw new Error('HTTP ' + response.status + '：千千小说网搜索失败');
        const doc = new HtmlDocument(Convert.decodeUtf8(response.body));
        const books = [], seen = new Set();
        try {
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(/(?:https?:\/\/www\.77xsw\.cc)?\/article\/(\d{1,9})\/?$/);
                const title = (link.attributes.title || link.text || '').trim();
                if (!match || !title || title === '阅读' || seen.has(match[1])) continue;
                seen.add(match[1]);
                books.push({id: match[1], title, url: this.bookUrl(match[1])});
            }
        } finally { doc.dispose(); }
        return {books, nextCursor: null, notice: ''};
    }

    cleanDescription(text) {
        let value = text.replace(/\s+/g, ' ').trim();
        value = value.replace(/《[^》]{1,40}》是[^ ]{1,16}精心创作的[^ ]{1,12}类?小说。?\s*$/, '');
        return value;
    }

    async loadNovelInfo(id) {
        if (!this.validId(id)) throw new Error('无效小说 ID');
        const markup = await this.html(this.bookUrl(id));
        const doc = new HtmlDocument(markup);
        try {
            const info = doc.querySelector('#info');
            const heading = info ? info.querySelector('h1') : null;
            if (!info || !heading) throw new Error('小说详情结构已变化');
            const title = heading.text.trim();
            if (!title) throw new Error('小说详情结构已变化');
            const fields = info.text.replace(/\u00a0/g, ' ');
            if (!/作\s*者[：:]/.test(fields)) throw new Error('小说详情页未返回书籍信息');
            const pick = pattern => { const m = fields.match(pattern); return m ? m[1].trim() : ''; };
            const intro = (doc.querySelector('#intro') || {text: ''}).text;
            const image = doc.querySelector('#fmimg img');
            const cover = image ? this.absolute(image.attributes['data-original'] || image.attributes.src) : '';
            const category = doc.querySelector('meta[property="og:novel:category"]')?.attributes.content || '';
            return {id, title,
                author: pick(/作\s*者[：:]\s*([^\n]{1,30}?)(?:\s*字数[：:]|\s*状态[：:]|\n|$)/),
                status: pick(/状态[：:]\s*(连载中|已完结|完结|全本)/) ||
                    (fields.match(/(连载中|已完结|完结|全本)/) || [])[1] || '',
                updated: pick(/最后更新[：:]\s*([0-9\-: ]{8,20})/),
                cover,
                description: this.cleanDescription(intro),
                url: this.bookUrl(id),
                metadata: {category, wordCount: pick(/字\s*[数數][：:]\s*([\d,]+(?:\.\d+)?(?:\s*[万萬亿億])?)/)}};
        } finally { doc.dispose(); }
    }

    absolute(value) {
        if (!value) return '';
        if (/^https?:/i.test(value)) return value;
        return this.base + '/' + value.replace(/^\//, '');
    }

    // On the book page the latest preview precedes the full catalog
    // heading. Only the latter belongs in Yurt's append-only chapter order.
    parseChapters(markup, id) {
        const doc = new HtmlDocument(markup), chapters = new Map();
        try {
            const list = doc.querySelector('#list dl');
            const rows = list ? list.children : [];
            const heading = rows.findIndex(row => (row.localName === 'dt' || row.querySelector('dt')) &&
                row.text.includes('全部章节目录'));
            const links = heading < 0 ? doc.querySelectorAll('a') : rows.slice(heading + 1);
            const path = new RegExp('^(?:https?://www\\.77xsw\\.cc)?/article/' + id + '/(\\d{1,10})\\.html$');
            for (const link of links) {
                if (link.localName !== 'a') continue;
                const match = (link.attributes.href || '').match(path);
                const title = link.text.trim();
                if (!match || !title || title === '开始阅读' || title === '...') continue;
                chapters.set(match[1], title);
            }
        } finally { doc.dispose(); }
        return [...chapters.entries()].sort((a, b) => Number(a[0]) - Number(b[0]))
            .map(([cid, title]) => ({id: cid, title,
                url: this.base + '/article/' + id + '/' + cid + '.html'}));
    }

    // Continuation pages are /article/{id}/ml_{n}.html; follow only higher
    // numbered pages bound to this book.
    nextCatalogPage(markup, id, current) {
        const doc = new HtmlDocument(markup);
        let next = null;
        try {
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(
                    new RegExp('(?:https?://www\\.77xsw\\.cc)?/article/' + id + '/ml_(\\d{1,4})\\.html'));
                if (match && Number(match[1]) > current && (!next || Number(match[1]) < Number(next))) {
                    next = match[1];
                }
            }
            if (!next) {
                for (const option of doc.querySelectorAll('option')) {
                    const match = (option.attributes.value || '').match(
                        new RegExp('(?:https?://www\\.77xsw\\.cc)?/article/' + id + '/ml_(\\d{1,4})\\.html'));
                    if (match && Number(match[1]) > current && (!next || Number(match[1]) < Number(next))) {
                        next = match[1];
                    }
                }
            }
        } finally { doc.dispose(); }
        return next;
    }

    async loadCatalog(id, cursor) {
        if (!this.validId(id)) throw new Error('无效小说 ID');
        let url = this.bookUrl(id), current = 0;
        if (cursor != null) {
            const match = cursor.match(/^ml:(\d{1,4})$/);
            if (!match) throw new Error('无效目录续页');
            current = Number(match[1]);
            url = this.base + '/article/' + id + '/ml_' + current + '.html';
        }
        const markup = await this.html(url);
        const chapters = this.parseChapters(markup, id);
        if (!chapters.length) throw new Error('目录未返回章节，不能标为完整');
        const next = this.nextCatalogPage(markup, id, current);
        return {chapters, nextCursor: next ? 'ml:' + next : null, complete: !next};
    }

    // Real chapters split into <p> paragraphs; some pages use <br> lines.
    parseParagraphs(fragment) {
        const blocks = [];
        const normalized = fragment.replace(/<\/p>/gi, '<br/>');
        for (const part of normalized.split(/<br\s*\/?>/i)) {
            const text = part.replace(/<[^>]*>/g, '')
                .replace(/&nbsp;/gi, ' ').replace(/\u00a0/g, ' ')
                .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
                .replace(/&quot;/gi, '"').replace(/&#0?39;/g, '\'')
                .replace(/&amp;/gi, '&')
                .replace(/\s+/g, ' ').trim();
            if (text) blocks.push(text);
        }
        return blocks;
    }

    // Page suffixes number from the second page on: {cid}.html, {cid}_1.html,
    // {cid}_2.html... The "next page" button keeps its label on the final
    // page but then points at another chapter, so only same-chapter suffix
    // links with a higher number continue the pagination.
    async loadChapter(id, cid, cursor) {
        if (!this.validId(id) || !/^[0-9]{1,10}$/.test(cid)) throw new Error('无效章节地址');
        let page = 0;
        if (cursor != null) {
            page = Number(cursor);
            if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw new Error('无效正文续页');
        }
        const url = this.base + '/article/' + id + '/' + cid + (page ? '_' + page : '') + '.html';
        const markup = await this.html(url);
        const doc = new HtmlDocument(markup);
        let fragment = '', nextCursor = null;
        try {
            const container = doc.querySelector('#booktxt') || doc.querySelector('#content');
            if (!container) throw new Error('章节正文结构已变化');
            fragment = container.innerHTML;
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(
                    new RegExp('(?:https?://www\\.77xsw\\.cc)?/article/' + id + '/' + cid + '_(\\d{1,4})\\.html'));
                if (match && Number(match[1]) > page && (!nextCursor || Number(match[1]) < Number(nextCursor))) {
                    nextCursor = match[1];
                }
            }
        } finally { doc.dispose(); }
        const paragraphs = this.parseParagraphs(fragment);
        if (!paragraphs.length) throw new Error('章节没有可读正文');
        const blocks = paragraphs.map((text, index) => ({
            id: cid + ':' + page + ':' + index, type: 'text', text}));
        return {schemaVersion: 1, blocks, nextCursor, complete: !nextCursor,
            hasMissingContent: false, notice: ''};
    }

    homeSection(markup, heading) {
        const start = markup.search(new RegExp('<h[1-4][^>]*>\\s*' + heading + '\\s*</h[1-4]>'));
        if (start < 0) return '';
        const rest = markup.substring(start);
        const end = rest.substring(heading.length + 10).search(/<h[1-4][^>]*>|<footer/i);
        return end < 0 ? rest : rest.substring(0, end + heading.length + 10);
    }

    parseSectionBooks(markup) {
        const doc = new HtmlDocument(markup), books = [], seen = new Set();
        try {
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(/(?:https?:\/\/www\.77xsw\.cc)?\/article\/(\d{1,9})\/?$/);
                const title = (link.attributes.title || link.text || '').trim();
                if (!match || !title || seen.has(match[1])) continue;
                seen.add(match[1]);
                books.push({id: match[1], title, url: this.bookUrl(match[1])});
            }
        } finally { doc.dispose(); }
        return books;
    }

    async discover(kind, cursor) {
        const feeds = {popular: '人气小说榜', new: '最新入库小说', latest: '最近更新小说列表'};
        if (kind in feeds) {
            if (cursor != null) throw new Error('该栏目只有一页');
            const books = this.parseSectionBooks(
                this.homeSection(await this.html(this.base + '/'), feeds[kind]));
            if (!books.length) throw new Error('首页栏目结构已变化');
            return {books, nextCursor: null};
        }
        if (!kind.startsWith('category:')) throw new Error('未知小说栏目');
        const category = kind.substring(9);
        const title = this.categoriesById[category];
        if (!title) throw new Error('未知小说分类');
        const page = Number(cursor || '1');
        if (!Number.isInteger(page) || page < 1 || page > 10000) throw new Error('无效分页');
        const url = this.base + '/fenlei/' + category + '_' + page + '/';
        // Out-of-range pages redirect to the home page; that ends the list.
        const response = await Network.fetchBytes('GET', url,
            {Referer: this.base + '/', Accept: 'text/html', 'http_client': 'dart:io'}, null);
        if (response.status !== 200) return {books: [], nextCursor: null};
        const markup = Convert.decodeUtf8(response.body);
        const doc = new HtmlDocument(markup);
        let pageTitle = '';
        try { pageTitle = (doc.querySelector('title') || {text: ''}).text.trim(); }
        finally { doc.dispose(); }
        if (pageTitle.indexOf('更新列表') < 0) return {books: [], nextCursor: null};
        const books = this.parseSectionBooks(markup);
        if (!books.length) return {books: [], nextCursor: null};
        return {books, nextCursor: String(page + 1)};
    }

    categories() {
        return Object.entries(this.categoriesById).map(([id, title]) => ({id, title}));
    }

    imageHeaders() {
        return {Accept: 'image/*', Referer: this.base + '/'};
    }
}
