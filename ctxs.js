class CtxsNovelSource extends NovelSource {
    name = '顶点小说网';
    key = 'ctxs';
    apiVersion = 1;
    version = '1.0.1';
    minAppVersion = '1.6.3';
    url = 'https://raw.githubusercontent.com/yybwx/yurt-config-novel/main/ctxs.js';
    capabilities = ['discover', 'categories', 'bookMetadata'];
    base = 'https://www.ctxs.cc';
    categoriesById = {'1': '玄幻修真', '2': '重生穿越', '3': '都市小说', '4': '军史小说',
        '5': '网游小说', '6': '科幻小说', '7': '灵异小说', '8': '言情小说', '9': '其他小说'};
    feeds = {popular: 'monthvisit', latest: 'lastupdate', new: 'postdate'};

    validId(id) { return typeof id === 'string' && /^[0-9]{1,9}$/.test(id); }

    bookUrl(id) { return this.base + '/book/' + id + '/'; }

    percentEncode(value) {
        return Array.from(new Uint8Array(Convert.encodeUtf8(value)))
            .map(b => '%' + b.toString(16).padStart(2, '0').toUpperCase()).join('');
    }

    async html(url) {
        const response = await Network.fetchBytes('GET', url,
            {Referer: this.base + '/', Accept: 'text/html'}, null);
        if (response.status !== 200) throw new Error('HTTP ' + response.status + '：顶点小说网请求失败 ' + url);
        const markup = Convert.decodeUtf8(response.body);
        if (!markup || /索引文件不存在/.test(markup)) throw new Error('顶点小说网页面不存在');
        return markup;
    }

    // Chapter titles carry spaced-out promo fragments like "j iz ai6 co m";
    // drop trailing runs of short lowercase tokens that never occur in real titles.
    cleanChapterTitle(title) {
        return title.replace(/\s+[a-z0-9]{1,3}(?:\s+[a-z0-9]{1,3}){2,}\s*$/, '').trim();
    }

    // Search is a single-page form POST capped by the site (~50 hits).
    async search(keyword, cursor) {
        if (cursor != null) throw new Error('顶点小说网搜索结果只有一页');
        const q = keyword.trim();
        if (!q) throw new Error('请输入搜索关键词');
        const response = await Network.fetchBytes('POST', this.base + '/search.html',
            {Referer: this.base + '/', Accept: 'text/html',
                'Content-Type': 'application/x-www-form-urlencoded'},
            Convert.encodeUtf8('s=' + this.percentEncode(q)));
        if (response.status !== 200) throw new Error('HTTP ' + response.status + '：顶点小说网搜索失败');
        const markup = Convert.decodeUtf8(response.body);
        const doc = new HtmlDocument(markup), books = [], seen = new Set();
        try {
            for (const item of doc.querySelectorAll('li')) {
                const link = item.querySelector('.s2 a');
                const match = (link ? link.attributes.href : '').match(/(?:https?:\/\/www\.ctxs\.cc)?\/book\/(\d{1,9})\/?$/);
                const title = link ? link.text.trim() : '';
                if (!match || !title || seen.has(match[1])) continue;
                seen.add(match[1]);
                const author = (item.querySelector('.s3') || {text: ''}).text.trim();
                books.push({id: match[1], title, author, url: this.bookUrl(match[1])});
            }
        } finally { doc.dispose(); }
        return {books, nextCursor: null,
            notice: books.length ? '顶点小说网搜索结果只有一页。' : '没有找到相关小说。'};
    }

    async loadNovelInfo(id) {
        if (!this.validId(id)) throw new Error('无效小说 ID');
        const markup = await this.html(this.bookUrl(id));
        const doc = new HtmlDocument(markup);
        try {
            // Book facts ship as og:novel meta tags; a live page always has them.
            const meta = {};
            for (const tag of doc.querySelectorAll('meta')) {
                const key = tag.attributes.property || '';
                if (key.indexOf('og:novel:') === 0 || key === 'og:description' || key === 'og:image') {
                    meta[key] = (tag.attributes.content || '').trim();
                }
            }
            const title = meta['og:novel:book_name'];
            if (!title || !meta['og:novel:author']) throw new Error('小说详情页未返回书籍信息');
            const cover = meta['og:image']
                ? (meta['og:image'].indexOf('http') === 0 ? meta['og:image'] : this.base + meta['og:image'])
                : '';
            const status = meta['og:novel:status'] === '连载中' ? '连载中'
                : (meta['og:novel:status'] || '');
            return {id, title, author: meta['og:novel:author'],
                status,
                updated: meta['og:novel:update_time'] || '',
                cover, description: meta['og:description'] || '',
                url: this.bookUrl(id), metadata: {category: meta['og:novel:category'] || ''}};
        } finally { doc.dispose(); }
    }

    // The book page embeds a reverse "latest chapters" preview on top of the
    // full ascending catalog; dedupe by chapter id and sort numerically.
    parseChapters(markup, id) {
        const doc = new HtmlDocument(markup), chapters = new Map();
        try {
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(
                    new RegExp('(?:https?://www\\.ctxs\\.cc)?/book/' + id + '/([0-9]{1,10})\\.html'));
                const title = this.cleanChapterTitle(link.text.trim());
                if (!match || !title || title === '...') continue;
                if (!chapters.has(match[1])) chapters.set(match[1], title);
            }
        } finally { doc.dispose(); }
        return [...chapters.entries()]
            .sort((a, b) => Number(a[0]) - Number(b[0]))
            .map(([cid, title]) => ({id: cid, title,
                url: this.base + '/book/' + id + '/' + cid + '.html'}));
    }

    async loadCatalog(id, cursor) {
        if (!this.validId(id)) throw new Error('无效小说 ID');
        if (cursor != null) throw new Error('无效目录续页');
        const chapters = this.parseChapters(await this.html(this.bookUrl(id)), id);
        if (!chapters.length) throw new Error('目录未返回章节，不能标为完整');
        return {chapters, nextCursor: null, complete: true};
    }

    // Body paragraphs ship base64-encoded behind document.writeln; decode them
    // as inert text instead of executing the page's scripts.
    decodeParagraphs(markup) {
        const blocks = [];
        const pattern = /qsbs\.bb\('([A-Za-z0-9+/=]+)'\)/g;
        let match;
        while ((match = pattern.exec(markup)) !== null) {
            const fragment = Convert.decodeUtf8(Convert.decodeBase64(match[1]));
            for (const part of fragment.split(/<\/?p>/i)) {
                const text = part.replace(/<[^>]*>/g, '').replace(/\u00a0/g, ' ')
                    .replace(/\s+/g, ' ').trim();
                if (text) blocks.push(text);
            }
        }
        return blocks;
    }

    // Pagination walks {cid}.html -> {cid}/1.html -> {cid}/2.html...; the pager
    // button always says "下一章" (even for the book end), so the decision
    // rides on the keyboard-nav URL — the last location assignment is the
    // right-arrow target, which stays inside the chapter id while pages remain.
    nextChapterCursor(markup, id, cid) {
        const targets = [];
        const nav = /location\s*=\s*"([^"]+)"/g;
        let match;
        while ((match = nav.exec(markup)) !== null) targets.push(match[1]);
        if (targets.length) {
            const right = targets[targets.length - 1];
            const cont = right.match(new RegExp('(?:https?://www\\.ctxs\\.cc)?/book/' + id + '/' + cid + '/([0-9]{1,4})\\.html'));
            if (cont) return cont[1];
            return null;
        }
        // Fallback for pages without the keyboard handler: a same-chapter
        // {cid}/N.html link behind a pager button is the next page.
        const doc = new HtmlDocument(markup);
        let next = null;
        try {
            for (const link of doc.querySelectorAll('a')) {
                if (link.text.trim() !== '下一章') continue;
                const m = (link.attributes.href || '').match(
                    new RegExp('(?:https?://www\\.ctxs\\.cc)?/book/' + id + '/' + cid + '/([0-9]{1,4})\\.html'));
                if (m && (!next || Number(m[1]) > Number(next))) next = m[1];
            }
        } finally { doc.dispose(); }
        return next;
    }

    async loadChapter(id, cid, cursor) {
        if (!this.validId(id) || !/^[0-9]{1,10}$/.test(cid)) throw new Error('无效章节地址');
        let page = 0;
        if (cursor != null) {
            if (!/^[0-9]{1,4}$/.test(cursor)) throw new Error('无效正文续页');
            page = Number(cursor);
        }
        const url = this.base + '/book/' + id + '/' + cid + (page ? '/' + page : '') + '.html';
        const markup = await this.html(url);
        const paragraphs = this.decodeParagraphs(markup);
        if (!paragraphs.length) throw new Error('章节没有可读正文');
        const blocks = paragraphs.map((text, index) => ({
            id: cid + ':' + page + ':' + index, type: 'text', text}));
        const nextCursor = this.nextChapterCursor(markup, id, cid);
        return {schemaVersion: 1, blocks, nextCursor, complete: !nextCursor,
            hasMissingContent: false, notice: ''};
    }

    parseBooks(markup) {
        const doc = new HtmlDocument(markup), books = [], seen = new Set();
        try {
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(/(?:https?:\/\/www\.ctxs\.cc)?\/book\/(\d{1,9})\/?$/);
                const title = link.text.trim();
                if (!match || !title || title === '...' || seen.has(match[1])) continue;
                seen.add(match[1]);
                books.push({id: match[1], title, url: this.bookUrl(match[1])});
            }
        } finally { doc.dispose(); }
        return books;
    }

    async discover(kind, cursor) {
        const page = Number(cursor || '1');
        if (!Number.isInteger(page) || page < 1 || page > 10000) throw new Error('无效分页');
        let url;
        if (kind in this.feeds) {
            url = this.base + '/list/' + this.feeds[kind] + '_0_0_0_' + page + '.html';
        } else if (kind.indexOf('category:') === 0) {
            const category = kind.substring(9);
            if (!this.categoriesById[category]) throw new Error('未知小说分类');
            url = this.base + '/list/' + category + '/' + page + '/';
        } else {
            throw new Error('未知小说栏目');
        }
        const response = await Network.fetchBytes('GET', url,
            {Referer: this.base + '/', Accept: 'text/html'}, null);
        // Out-of-range list pages 301 back to the site root; that ends the list.
        if (response.status === 301 || response.status === 302) return {books: [], nextCursor: null};
        if (response.status !== 200) throw new Error('HTTP ' + response.status + '：顶点小说网点播请求失败');
        const markup = Convert.decodeUtf8(response.body);
        if (!markup || /索引文件不存在/.test(markup)) return {books: [], nextCursor: null};
        const books = this.parseBooks(markup);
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
